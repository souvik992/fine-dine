// Takeaway and delivery at the POS per dish (migration 0031, packages/shared/src/order-type-menu.ts): the on/off switch
// (`menu_item_order_type_off`) and the dish's own prices (entries in the order type's built-in price list).
import { COUNTER_ORDER_TYPES, ORDER_TYPE_PRICE_LIST_ID, type CounterOrderType, type OrderTypeSetting } from '@dinepos/shared';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';

const isOff = (db: Db, itemId: string, orderType: CounterOrderType) =>
  db.prepare('SELECT 1 FROM menu_item_order_type_off WHERE item_id = ? AND order_type = ?').get(itemId, orderType) !== undefined;

/** Switches the dish on or off for one counter order type; audited. False when it was already so. */
export function setOrderTypeOn(ctx: CommandContext, itemId: string, orderType: CounterOrderType, on: boolean): boolean {
  const wasOn = !isOff(ctx.db, itemId, orderType);
  if (wasOn === on) return false;
  if (on) ctx.db.prepare('DELETE FROM menu_item_order_type_off WHERE item_id = ? AND order_type = ?').run(itemId, orderType);
  else ctx.db.prepare('INSERT INTO menu_item_order_type_off (item_id, order_type, off_at, off_by) VALUES (?, ?, ?, ?)').run(itemId, orderType, ctx.nowIso, ctx.actor.userId);
  ctx.audit({ entity: 'menu_item', entityId: itemId, action: on ? 'menu_item.order_type_on' : 'menu_item.order_type_off', before: { orderType, on: wasOn }, after: { orderType, on } });
  return true;
}

type Prices = OrderTypeSetting['prices'];

function readPrices(db: Db, itemId: string, orderType: CounterOrderType): Prices {
  const rows = db
    .prepare('SELECT variant_id AS variantId, price_paise AS pricePaise FROM price_list_entry WHERE price_list_id = ? AND item_id = ? ORDER BY variant_id')
    .all(ORDER_TYPE_PRICE_LIST_ID[orderType], itemId) as Array<{ variantId: string | null; pricePaise: number }>;
  return rows.length ? rows : null;
}

/**
 * Saves the dish's takeaway and delivery settings (UpsertMenuItem `orderTypes`): the switch, and its own prices replaced
 * as a set (null: same as dine-in). A price must be for one of the dish's sizes, or for the dish when it has none.
 */
export function saveOrderTypeSettings(ctx: CommandContext, itemId: string, settings: Record<CounterOrderType, OrderTypeSetting>): void {
  const { db } = ctx;
  const sizes = new Set(db.prepare('SELECT id FROM variant WHERE item_id = ?').pluck().all(itemId) as string[]);
  for (const orderType of COUNTER_ORDER_TYPES) {
    const s = settings[orderType];
    setOrderTypeOn(ctx, itemId, orderType, s.sold);
    for (const p of s.prices ?? []) {
      const fits = p.variantId === null ? sizes.size === 0 : sizes.has(p.variantId);
      if (!fits) throw new PosError('VALIDATION', p.variantId === null ? 'This dish has options: give each option its own price.' : 'That option is not one of this dish’s.', { field: `orderTypes.${orderType}.prices`, variantId: p.variantId });
    }
    const before = readPrices(db, itemId, orderType);
    const after = s.prices?.length ? [...s.prices].sort((a, b) => (a.variantId ?? '').localeCompare(b.variantId ?? '')) : null;
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const listId = ORDER_TYPE_PRICE_LIST_ID[orderType];
    db.prepare('DELETE FROM price_list_entry WHERE price_list_id = ? AND item_id = ?').run(listId, itemId);
    const insert = db.prepare('INSERT INTO price_list_entry (price_list_id, item_id, variant_id, price_paise) VALUES (?, ?, ?, ?)');
    for (const p of after ?? []) insert.run(listId, itemId, p.variantId, p.pricePaise);
    ctx.audit({ entity: 'menu_item', entityId: itemId, action: 'menu_item.order_type_prices', before: { orderType, prices: before }, after: { orderType, prices: after } });
  }
}

/** Every dish's takeaway and delivery settings, for Settings › Menu (admin catalog). */
export function orderTypeSettingsByItem(db: Db): Map<string, Record<CounterOrderType, OrderTypeSetting>> {
  const off = new Set((db.prepare('SELECT item_id, order_type FROM menu_item_order_type_off').all() as Array<{ item_id: string; order_type: string }>).map((r) => `${r.item_id}:${r.order_type}`));
  const prices = new Map<string, Array<{ variantId: string | null; pricePaise: number }>>();
  for (const orderType of COUNTER_ORDER_TYPES) {
    for (const r of db
      .prepare('SELECT item_id, variant_id, price_paise FROM price_list_entry WHERE price_list_id = ? ORDER BY variant_id')
      .all(ORDER_TYPE_PRICE_LIST_ID[orderType]) as Array<{ item_id: string; variant_id: string | null; price_paise: number }>) {
      const key = `${r.item_id}:${orderType}`;
      prices.set(key, [...(prices.get(key) ?? []), { variantId: r.variant_id, pricePaise: r.price_paise }]);
    }
  }
  const out = new Map<string, Record<CounterOrderType, OrderTypeSetting>>();
  for (const itemId of db.prepare('SELECT id FROM menu_item').pluck().all() as string[]) {
    const one = (t: CounterOrderType): OrderTypeSetting => ({ sold: !off.has(`${itemId}:${t}`), prices: prices.get(`${itemId}:${t}`) ?? null });
    out.set(itemId, { takeaway: one('takeaway'), delivery: one('delivery') });
  }
  return out;
}
