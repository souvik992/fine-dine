// Combos (migration 0024): what a combo brings, saving it from Settings › Menu, and putting one on an order as its
// priced line plus one ₹0 line per dish (components), which then go to the kitchens like any dish.
import { newId, pickCombo, type ComboInput, type MenuComboGroup } from '@dinepos/shared';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { priceItem, type ItemContext } from './order-support.js';

interface GroupRow {
  id: string;
  combo_item_id: string;
  name: string;
  fixed: number;
  min_select: number;
  max_select: number;
}
interface OptionRow {
  id: string;
  group_id: string;
  item_id: string;
  variant_id: string | null;
  qty: number;
  extra_paise: number;
  item_name: string | null;
  variant_name: string | null;
}

/** Every combo's groups, by combo item id (options named "Dish" or "Dish (Size)"). */
export function combosByItem(db: Db, onlyItemId?: string): Map<string, MenuComboGroup[]> {
  const groups = db
    .prepare(`SELECT * FROM combo_group ${onlyItemId ? 'WHERE combo_item_id = ?' : ''} ORDER BY sort, rowid`)
    .all(...(onlyItemId ? [onlyItemId] : [])) as GroupRow[];
  if (groups.length === 0) return new Map();
  const options = db
    .prepare(
      `SELECT o.*, m.name AS item_name, v.name AS variant_name FROM combo_option o
       LEFT JOIN menu_item m ON m.id = o.item_id LEFT JOIN variant v ON v.id = o.variant_id
       WHERE o.group_id IN (SELECT value FROM json_each(?)) ORDER BY o.sort, o.rowid`,
    )
    .all(JSON.stringify(groups.map((g) => g.id))) as OptionRow[];
  const byGroup = new Map<string, OptionRow[]>();
  for (const o of options) byGroup.set(o.group_id, [...(byGroup.get(o.group_id) ?? []), o]);
  const out = new Map<string, MenuComboGroup[]>();
  for (const g of groups) {
    const opts = (byGroup.get(g.id) ?? []).map((o) => ({
      id: o.id,
      itemId: o.item_id,
      ...(o.variant_id ? { variantId: o.variant_id } : {}),
      name: o.variant_name ? `${o.item_name ?? 'Dish'} (${o.variant_name})` : (o.item_name ?? 'Dish'),
      qty: o.qty,
      extraPaise: o.extra_paise,
    }));
    const group: MenuComboGroup = { id: g.id, name: g.name, fixed: g.fixed === 1, minSelect: g.fixed ? opts.length : g.min_select, maxSelect: g.fixed ? opts.length : g.max_select, options: opts };
    out.set(g.combo_item_id, [...(out.get(g.combo_item_id) ?? []), group]);
  }
  return out;
}

export const comboOf = (db: Db, itemId: string): MenuComboGroup[] | null => combosByItem(db, itemId).get(itemId) ?? null;

/**
 * Saves a combo's groups (undefined: unchanged; null: an ordinary dish again). A combo has no sizes or add-ons (they
 * could not reach a kitchen), and brings only ordinary dishes. Returns true when something changed.
 */
export function saveCombo(ctx: CommandContext, itemId: string, combo: ComboInput | null | undefined, has: { variants: boolean; addonGroups: boolean }): boolean {
  if (combo === undefined) return false;
  const { db } = ctx;
  const before = comboOf(db, itemId);
  if (combo) {
    if (has.variants) throw new PosError('VALIDATION', 'A combo has one price: remove its options (sizes) first.', { field: 'variants' });
    if (has.addonGroups) throw new PosError('VALIDATION', 'A combo cannot have add-on groups.', { field: 'addonGroupIds' });
    const inside = db.prepare('SELECT m.name FROM combo_option o JOIN combo_group g ON g.id = o.group_id JOIN menu_item m ON m.id = g.combo_item_id WHERE o.item_id = ? LIMIT 1').pluck().get(itemId) as string | undefined;
    if (inside) throw new PosError('VALIDATION', `This dish is part of the combo ${inside}, so it cannot be a combo itself.`, { itemId });
    const item = db.prepare('SELECT id, name FROM menu_item WHERE id = ?');
    const variantOf = db.prepare('SELECT item_id FROM variant WHERE id = ?').pluck();
    const hasVariants = db.prepare('SELECT 1 FROM variant WHERE item_id = ? LIMIT 1');
    const isCombo = db.prepare('SELECT 1 FROM combo_group WHERE combo_item_id = ? LIMIT 1');
    const groupOwner = db.prepare('SELECT combo_item_id FROM combo_group WHERE id = ?').pluck();
    const optionOwner = db.prepare('SELECT g.combo_item_id FROM combo_option o JOIN combo_group g ON g.id = o.group_id WHERE o.id = ?').pluck();
    for (const g of combo.groups) {
      const gOwner = groupOwner.get(g.id) as string | undefined;
      if (gOwner !== undefined && gOwner !== itemId) throw new PosError('INVALID_STATE', 'That combo group belongs to another combo.', { groupId: g.id });
      for (const o of g.options) {
        const oOwner = optionOwner.get(o.id) as string | undefined;
        if (oOwner !== undefined && oOwner !== itemId) throw new PosError('INVALID_STATE', 'That combo choice belongs to another combo.', { optionId: o.id });
        const dish = item.get(o.itemId) as { id: string; name: string } | undefined;
        if (!dish) throw new PosError('NOT_FOUND', 'A dish in the combo is not on the menu.', { itemId: o.itemId });
        if (o.itemId === itemId || isCombo.get(o.itemId)) throw new PosError('VALIDATION', `${dish.name} is a combo; a combo brings ordinary dishes only.`, { itemId: o.itemId });
        if (o.variantId && variantOf.get(o.variantId) !== o.itemId) throw new PosError('VALIDATION', `That size is not one of ${dish.name}'s.`, { itemId: o.itemId });
        if (!o.variantId && hasVariants.get(o.itemId)) throw new PosError('VALIDATION', `Choose a size of ${dish.name} for the combo.`, { itemId: o.itemId });
      }
    }
  }
  // dishes that already were in it once are made combo of nothing: options are configuration, replaced as a set
  db.prepare('DELETE FROM combo_option WHERE group_id IN (SELECT id FROM combo_group WHERE combo_item_id = ?)').run(itemId);
  db.prepare('DELETE FROM combo_group WHERE combo_item_id = ?').run(itemId);
  if (combo) {
    const insG = db.prepare('INSERT INTO combo_group (id, combo_item_id, name, fixed, min_select, max_select, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insO = db.prepare('INSERT INTO combo_option (id, group_id, item_id, variant_id, qty, extra_paise, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
    combo.groups.forEach((g, gi) => {
      insG.run(g.id, itemId, g.name, g.fixed ? 1 : 0, g.fixed ? 0 : g.minSelect, g.fixed ? 0 : g.maxSelect, gi);
      g.options.forEach((o, oi) => insO.run(o.id, g.id, o.itemId, o.variantId, o.qty, g.fixed ? 0 : o.extraPaise, oi));
    });
  }
  const after = comboOf(db, itemId);
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  ctx.audit({ entity: 'menu_item', entityId: itemId, action: 'menu_item.combo', before: { combo: before }, after: { combo: after } });
  return true;
}

/** A combo line's extra (premium choices) and its dishes, checked; throws the problem in plain words. */
export function resolveCombo(db: Db, itemId: string, chosen: readonly string[]): { groups: MenuComboGroup[]; components: Array<{ optionId: string; itemId: string; variantId: string | null; qty: number }>; extraPaise: number } | null {
  const groups = comboOf(db, itemId);
  if (!groups) {
    if (chosen.length) throw new PosError('VALIDATION', 'That dish is not a combo.', { itemId });
    return null;
  }
  const pick = pickCombo(groups, chosen);
  if ('problem' in pick) throw new PosError('VALIDATION', pick.problem, { itemId });
  return {
    groups,
    components: pick.components.map((c) => ({ optionId: c.option.id, itemId: c.option.itemId, variantId: c.option.variantId ?? null, qty: c.option.qty })),
    extraPaise: pick.extraPaise,
  };
}

/**
 * The combo's dishes as ₹0 lines linked to the combo line (`parent`): same course and kitchen note (the dishes are
 * what the kitchen sees), quantity = combo qty × dish qty.
 * Each dish is checked like any dish (on the menu, not sold out, on time).
 */
export function insertComponents(
  ctx: CommandContext,
  ictx: ItemContext,
  orderId: string,
  parent: { id: string; qty: number; taxRateBp: number; course: number; note?: string | null; status?: 'held' | 'fired' },
  components: ReadonlyArray<{ optionId: string; itemId: string; variantId: string | null; qty: number }>,
): string[] {
  const ins = ctx.db.prepare(
    `INSERT INTO order_item (id, order_id, item_id, variant_id, name_snapshot, qty, unit_price_paise, tax_rate_bp, note, course, status, added_by, added_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
  );
  const link = ctx.db.prepare('INSERT INTO order_item_combo (order_item_id, parent_id, option_id, qty_per) VALUES (?, ?, ?, ?)');
  return components.map((c) => {
    const priced = priceItem(ctx.db, ictx, c.itemId, c.variantId);
    const id = newId();
    ins.run(id, orderId, priced.itemId, priced.variantId, priced.nameSnapshot, parent.qty * c.qty, parent.taxRateBp, parent.note ?? null, parent.course, parent.status ?? 'held', ctx.actor.userId, ctx.nowIso);
    link.run(id, parent.id, c.optionId, c.qty);
    return id;
  });
}

/** A combo line's dish lines (with how many come per combo). */
export function componentsOf(db: Db, parentId: string): Array<{ id: string; qtyPer: number; status: string }> {
  return db
    .prepare('SELECT c.order_item_id AS id, c.qty_per AS qtyPer, i.status FROM order_item_combo c JOIN order_item i ON i.id = c.order_item_id WHERE c.parent_id = ? ORDER BY i.rowid')
    .all(parentId) as Array<{ id: string; qtyPer: number; status: string }>;
}

/** The combo line a dish line belongs to, or null for an ordinary line. */
export const comboParentOf = (db: Db, orderItemId: string): string | null =>
  (db.prepare('SELECT parent_id FROM order_item_combo WHERE order_item_id = ?').pluck().get(orderItemId) as string | undefined) ?? null;

/** True when the line is a combo line (it has dish lines). */
export const isComboLine = (db: Db, orderItemId: string): boolean => db.prepare('SELECT 1 FROM order_item_combo WHERE parent_id = ? LIMIT 1').get(orderItemId) !== undefined;

/** A dish of a combo is changed through its combo only. */
export function refuseComponent(db: Db, orderItemId: string, what: string): void {
  if (comboParentOf(db, orderItemId)) throw new PosError('INVALID_STATE', `This dish is part of a combo: ${what} the combo instead.`, { orderItemId, reason: 'combo_component' });
}
