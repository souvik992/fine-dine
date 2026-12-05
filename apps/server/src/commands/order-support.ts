// Helpers shared by the order commands (OpenTable … FireKOT).
import { deriveTableState, isCounterOrderType, ORDER_TYPE_PRICE_LIST_ID } from '@dinepos/shared';
import type { OrderRow } from '../core/command-handler.js';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { getOrderSnapshot } from '../queries/order-snapshot.js';
import { getConfig } from '../core/outlet-config.js';
import { kitchenCounts, screenStations } from '../queries/kitchen-status.js';
import { offTimeReason } from './menu-times-support.js';

/** States in which items may be added, edited or fired. */
export function requireEditable(order: OrderRow): void {
  if (order.state !== 'open' && order.state !== 'billed') {
    throw new PosError('INVALID_STATE', `This order is ${order.state}; it can no longer be changed.`, { state: order.state });
  }
}

/**
 * Adding or firing after the bill was printed returns the order to `open` and supersedes the unpaid bill
 * (docs/02 state machine). The bill number is reused at the next PrintBill (P1-10).
 */
export function reopenIfBilled(ctx: CommandContext, order: OrderRow): void {
  if (order.state !== 'billed') return;
  // A split bill with a paid part cannot change: billing it again would charge the paid items twice (P2-05).
  if (ctx.db.prepare(`SELECT 1 FROM bill WHERE order_id = ? AND state = 'settled'`).get(order.id)) {
    throw new PosError('INVALID_STATE', 'Part of this bill is already paid. Settle the other parts first; changes go on a new order.', { orderId: order.id });
  }
  // The printed bill no longer applies: the table shows its orders again, not "bill printed" (bill rows keep printed_at).
  ctx.db.prepare(`UPDATE "order" SET state = 'open', bill_printed_at = NULL WHERE id = ?`).run(order.id);
  const bills = ctx.db.prepare(`SELECT id FROM bill WHERE order_id = ? AND state = 'printed'`).pluck().all(order.id) as string[];
  ctx.db.prepare(`UPDATE bill SET state = 'superseded' WHERE order_id = ? AND state = 'printed'`).run(order.id);
  ctx.audit({ entity: 'order', entityId: order.id, action: 'order.reopen', before: { state: 'billed' }, after: { state: 'open', supersededBills: bills } });
}

export interface ItemContext {
  areaId: string | null;
  priceListId: string | null;
  /** The order's type: takeaway and delivery have their own on/off and prices (order-type-menu.ts). */
  orderType?: OrderRow['type'];
  /** An online order being accepted: the POS's own on/off (menu on/off, channel "pos") does not apply to it. */
  online?: boolean;
  /** When and where the line is added: dishes outside their menu timings are refused. Absent: not checked. */
  at?: { now: Date; timeZone: string };
}

export function orderItemContext(db: Db, order: OrderRow): ItemContext {
  // takeaway and delivery: their built-in price list (a dish's own price there, else the dine-in price)
  if (!order.table_id) return { areaId: null, priceListId: isCounterOrderType(order.type) ? ORDER_TYPE_PRICE_LIST_ID[order.type] : null, orderType: order.type };
  const row = db
    .prepare('SELECT a.id AS area_id, a.price_list_id FROM dining_table t JOIN area a ON a.id = t.area_id WHERE t.id = ?')
    .get(order.table_id) as { area_id: string; price_list_id: string | null } | undefined;
  return { areaId: row?.area_id ?? null, priceListId: row?.price_list_id ?? null, orderType: order.type };
}

interface MenuItemRow {
  id: string;
  category_id: string;
  name: string;
  base_price_paise: number;
  tax_rate_bp: number;
  station_id: string | null;
  available: number;
  active: number;
}

export interface PricedItem {
  itemId: string;
  variantId: string | null;
  nameSnapshot: string;
  unitPricePaise: number;
  taxRateBp: number;
}

/** Resolves name, price (area price list first) and tax rate for a line. These are snapshotted on order_item. */
export function priceItem(db: Db, ictx: ItemContext, itemId: string, variantId: string | null): PricedItem {
  const item = db.prepare('SELECT * FROM menu_item WHERE id = ?').get(itemId) as MenuItemRow | undefined;
  if (!item || item.active !== 1) throw new PosError('NOT_FOUND', 'Menu item not found.', { itemId });
  if (item.available !== 1) throw new PosError('INVALID_STATE', `${item.name} is not available right now.`, { itemId });
  const ranOut = db.prepare('SELECT stock_item_ids FROM menu_item_stock_out WHERE item_id = ?').pluck().get(itemId) as string | undefined;
  if (ranOut !== undefined) {
    const names = (JSON.parse(ranOut) as string[]).map((id) => db.prepare('SELECT name FROM stock_item WHERE id = ?').pluck().get(id) as string);
    throw new PosError('INVALID_STATE', `${item.name} is out of stock (${names.join(', ')} ran out).`, { itemId, outOfStock: names });
  }
  if (!ictx.online && db.prepare("SELECT 1 FROM menu_item_channel_off WHERE item_id = ? AND channel = 'pos'").get(itemId))
    throw new PosError('INVALID_STATE', `${item.name} is switched off at the POS right now.`, { itemId });
  if (!ictx.online && isCounterOrderType(ictx.orderType) && db.prepare('SELECT 1 FROM menu_item_order_type_off WHERE item_id = ? AND order_type = ?').get(itemId, ictx.orderType))
    throw new PosError('INVALID_STATE', `${item.name} is not sold for ${ictx.orderType} right now.`, { itemId, orderType: ictx.orderType });
  if (ictx.at) {
    const closed = offTimeReason(db, item, ictx.at.now, ictx.at.timeZone);
    if (closed) throw new PosError('INVALID_STATE', closed, { itemId, reason: 'menu_times' });
  }

  const override = (vId: string | null) =>
    ictx.priceListId
      ? (db
          .prepare('SELECT price_paise FROM price_list_entry WHERE price_list_id = ? AND item_id = ? AND variant_id IS ?')
          .pluck()
          .get(ictx.priceListId, itemId, vId) as number | undefined)
      : undefined;

  if (variantId) {
    const v = db.prepare('SELECT name, price_paise FROM variant WHERE id = ? AND item_id = ?').get(variantId, itemId) as
      | { name: string; price_paise: number }
      | undefined;
    if (!v) throw new PosError('NOT_FOUND', `That option does not exist for ${item.name}.`, { itemId, variantId });
    return {
      itemId,
      variantId,
      nameSnapshot: `${item.name} (${v.name})`,
      unitPricePaise: override(variantId) ?? v.price_paise,
      taxRateBp: item.tax_rate_bp,
    };
  }
  const hasVariants = db.prepare('SELECT 1 FROM variant WHERE item_id = ? LIMIT 1').get(itemId);
  if (hasVariants) throw new PosError('VALIDATION', `Choose an option for ${item.name}.`, { itemId, field: 'variantId' });
  return { itemId, variantId: null, nameSnapshot: item.name, unitPricePaise: override(null) ?? item.base_price_paise, taxRateBp: item.tax_rate_bp };
}

export interface PricedAddon {
  addonId: string;
  nameSnapshot: string;
  qty: number;
  pricePaise: number;
}

/** Checks addons belong to the item's groups and every group's min/max selection; returns snapshots. */
export function priceAddons(db: Db, itemId: string, addons: ReadonlyArray<{ addonId: string; qty: number }>): PricedAddon[] {
  const ids = addons.map((a) => a.addonId);
  if (new Set(ids).size !== ids.length) throw new PosError('VALIDATION', 'An addon is listed twice.', { itemId });

  const groups = db
    .prepare(
      `SELECT g.id, g.name, g.min_select, g.max_select FROM item_addon_group l JOIN addon_group g ON g.id = l.group_id
       WHERE l.item_id = ?`,
    )
    .all(itemId) as Array<{ id: string; name: string; min_select: number | null; max_select: number | null }>;
  const byGroup = new Map(groups.map((g) => [g.id, 0]));
  const addonRow = db.prepare('SELECT id, group_id, name, price_paise FROM addon WHERE id = ?');

  const priced = addons.map((a) => {
    const row = addonRow.get(a.addonId) as { id: string; group_id: string; name: string; price_paise: number } | undefined;
    if (!row || !byGroup.has(row.group_id)) {
      throw new PosError('VALIDATION', 'That addon is not offered for this item.', { itemId, addonId: a.addonId });
    }
    byGroup.set(row.group_id, byGroup.get(row.group_id)! + 1);
    return { addonId: row.id, nameSnapshot: row.name, qty: a.qty, pricePaise: row.price_paise };
  });

  for (const g of groups) {
    const n = byGroup.get(g.id) ?? 0;
    const min = g.min_select ?? 0;
    const max = g.max_select ?? 1;
    if (n < min || n > max) {
      throw new PosError('VALIDATION', `${g.name}: choose ${min === max ? min : `${min} to ${max}`}.`, { itemId, groupId: g.id, min, max, chosen: n });
    }
  }
  return priced;
}

export function writeAddons(db: Db, orderItemId: string, addons: PricedAddon[]): void {
  db.prepare('DELETE FROM order_item_addon WHERE order_item_id = ?').run(orderItemId);
  const ins = db.prepare('INSERT INTO order_item_addon (order_item_id, addon_id, name_snapshot, qty, price_paise) VALUES (?, ?, ?, ?, ?)');
  for (const a of addons) ins.run(orderItemId, a.addonId, a.nameSnapshot, a.qty, a.pricePaise);
}

/**
 * Station for a fired item (docs/06 routing): area override for the category → item → category (walking
 * up parents) → outlet default (`config` key `kot.default_station_id`). Null when none is set.
 */
export function resolveStation(db: Db, areaId: string | null, itemId: string): string | null {
  const item = db.prepare('SELECT category_id, station_id FROM menu_item WHERE id = ?').get(itemId) as
    | { category_id: string; station_id: string | null }
    | undefined;
  if (!item) return null;
  const parentOf = db.prepare('SELECT parent_id, station_id FROM category WHERE id = ?');
  const override = db.prepare('SELECT station_id FROM area_station_override WHERE area_id = ? AND category_id = ?').pluck();

  if (areaId) {
    const seen = new Set<string>();
    for (let c: string | null = item.category_id; c && !seen.has(c); ) {
      seen.add(c);
      const s = override.get(areaId, c) as string | undefined;
      if (s) return s;
      c = ((parentOf.get(c) as { parent_id: string | null } | undefined)?.parent_id ?? null);
    }
  }
  if (item.station_id) return item.station_id;
  const seen = new Set<string>();
  for (let c: string | null = item.category_id; c && !seen.has(c); ) {
    seen.add(c);
    const row = parentOf.get(c) as { parent_id: string | null; station_id: string | null } | undefined;
    if (row?.station_id) return row.station_id;
    c = row?.parent_id ?? null;
  }
  return getConfig(db)['kot.default_station_id'];
}

/** Next value of a gap-free counter (inside the command transaction). */
export function nextCounter(db: Db, name: string): number {
  db.prepare('INSERT INTO counter (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1').run(name);
  return db.prepare('SELECT value FROM counter WHERE name = ?').pluck().get(name) as number;
}

/** Announces the derived state of a table (docs/04 `table.state`). */
export function emitTableState(ctx: CommandContext, tableId: string | null): void {
  if (!tableId) return emitCounterOrders(ctx, null);
  const t = ctx.db.prepare('SELECT status, open_order_id FROM dining_table WHERE id = ?').get(tableId) as
    | { status: 'active' | 'reserved' | 'blocked'; open_order_id: string | null }
    | undefined;
  if (!t) return;
  const order = t.open_order_id ? ctx.db.prepare('SELECT * FROM "order" WHERE id = ?').get(t.open_order_id) as OrderRow | undefined : undefined;
  // Sent items count even when their KOT belongs to a merged order (P2-03), or when they were placed without a KOT.
  const hasKot = order
    ? ctx.db.prepare(`SELECT 1 FROM kot WHERE order_id = @id UNION ALL SELECT 1 FROM order_item WHERE order_id = @id AND (kot_id IS NOT NULL OR status = 'fired') LIMIT 1`).get({ id: order.id }) !== undefined
    : false;
  const kitchen = order && hasKot ? kitchenCounts(ctx.db, order.id, screenStations(ctx.db, ctx.now)) : null;
  const state = deriveTableState(
    { status: t.status },
    order ? { hasFiredKot: hasKot, lastKotAt: order.last_kot_at, billPrintedAt: order.bill_printed_at, kitchen } : null,
  );
  ctx.emit('floor', 'table.state', {
    tableId,
    state,
    since: order?.opened_at ?? null,
    amountPaise: order ? (getOrderSnapshot(ctx.db, order.id)?.totals.totalPaise ?? 0) : 0,
    captainId: order?.captain_id ?? null,
  });
}

/**
 * A takeaway or delivery order changed (opened, sent, billed, settled, cancelled): the floor's strip of counter orders
 * reloads. `orderId` null: some table-less order changed (the floor reloads either way).
 */
export function emitCounterOrders(ctx: CommandContext, orderId: string | null): void {
  ctx.emit('floor', 'counter.changed', { orderId });
}
