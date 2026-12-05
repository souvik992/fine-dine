// Out of stock (config `stock.autoSoldOut`, migration 0030): a dish is off on every channel while a material in its
// recipe is at zero or below, and back on when stock is added. Kept in `menu_item_stock_out`, in step with stock inside
// the same command transaction; separate from the sold-out switch people use (`menu_item.available`).
import type { CommandContext } from '../core/context.js';
import { getConfig } from '../core/outlet-config.js';
import type { Db } from '../db/connection.js';
import { menuChanged } from './admin-support.js';

/** Item id → the materials (ids) that keep it out of stock. */
export type StockOutMap = Map<string, string[]>;

/**
 * Which active dishes are out of stock now. A dish is sold as its sizes when it has any, else as itself; each size uses
 * its own recipe when it has one, else the dish's (as recipeUseOf: only materials in use count). A size is out when a
 * material in that recipe is at zero or below; the dish is out when every size is. Add-ons do not count (the dish
 * still sells without them).
 */
export function computeStockOut(db: Db): StockOutMap {
  const empty = new Map<string, string[]>(); // owner "kind:id" → materials at zero or below in its recipe
  const hasRecipe = new Set<string>();
  for (const r of db
    .prepare(
      `SELECT r.owner_kind, r.owner_id, r.stock_item_id, s.on_hand_milli FROM recipe_line r
       JOIN stock_item s ON s.id = r.stock_item_id AND s.active = 1
       WHERE r.owner_kind IN ('item', 'variant') AND r.qty_milli > 0 ORDER BY r.stock_item_id`,
    )
    .all() as Array<{ owner_kind: string; owner_id: string; stock_item_id: string; on_hand_milli: number }>) {
    const key = `${r.owner_kind}:${r.owner_id}`;
    hasRecipe.add(key);
    if (r.on_hand_milli <= 0) empty.set(key, [...(empty.get(key) ?? []), r.stock_item_id]);
  }
  const variantsOf = new Map<string, string[]>();
  for (const v of db.prepare('SELECT id, item_id FROM variant').all() as Array<{ id: string; item_id: string }>) {
    variantsOf.set(v.item_id, [...(variantsOf.get(v.item_id) ?? []), v.id]);
  }

  const out: StockOutMap = new Map();
  for (const itemId of db.prepare('SELECT id FROM menu_item WHERE active = 1').pluck().all() as string[]) {
    const units = (variantsOf.get(itemId) ?? [null]).map((variantId) => (variantId && hasRecipe.has(`variant:${variantId}`) ? `variant:${variantId}` : `item:${itemId}`));
    const missing = units.map((u) => empty.get(u));
    if (missing.every((m) => m !== undefined)) out.set(itemId, [...new Set(missing.flat())].sort());
  }
  return out;
}

/**
 * Brings `menu_item_stock_out` in step with stock (or empties it when the setting is off). Each dish that goes out or
 * comes back gets an audit row; any change bumps the menu version, so terminals, captains and the order hub (website,
 * app, Swiggy, Zomato) hear of it after commit. Returns the item ids that changed.
 */
export function refreshStockOut(ctx: CommandContext): string[] {
  const on = getConfig(ctx.db)['stock.autoSoldOut'];
  const current = new Map(
    (ctx.db.prepare('SELECT item_id, stock_item_ids FROM menu_item_stock_out').all() as Array<{ item_id: string; stock_item_ids: string }>).map((r) => [r.item_id, r.stock_item_ids]),
  );
  if (!on && current.size === 0) return [];
  const next = on ? computeStockOut(ctx.db) : new Map<string, string[]>();

  const changed: string[] = [];
  for (const [itemId, materials] of [...next].sort(([a], [b]) => a.localeCompare(b))) {
    const json = JSON.stringify(materials);
    const was = current.get(itemId);
    if (was === json) continue;
    if (was === undefined) {
      ctx.db.prepare('INSERT INTO menu_item_stock_out (item_id, stock_item_ids, since) VALUES (?, ?, ?)').run(itemId, json, ctx.nowIso);
      ctx.audit({ entity: 'menu_item', entityId: itemId, action: 'menu_item.stock_out', after: { stockItemIds: materials } });
      changed.push(itemId);
    } else {
      // still out, now for other materials: no channel changes, the menu still shows which ones
      ctx.db.prepare('UPDATE menu_item_stock_out SET stock_item_ids = ? WHERE item_id = ?').run(json, itemId);
      changed.push(itemId);
    }
  }
  for (const [itemId, was] of [...current].sort(([a], [b]) => a.localeCompare(b))) {
    if (next.has(itemId)) continue;
    ctx.db.prepare('DELETE FROM menu_item_stock_out WHERE item_id = ?').run(itemId);
    ctx.audit({ entity: 'menu_item', entityId: itemId, action: 'menu_item.stock_back', before: { stockItemIds: JSON.parse(was) as string[] }, after: { reason: on ? 'stock added' : 'auto sold out switched off' } });
    changed.push(itemId);
  }
  if (changed.length) menuChanged(ctx, changed);
  return changed;
}

/** For the menu and order checks: item id → names of the materials that ran out. */
export function stockOutNames(db: Db): Map<string, string[]> {
  const names = new Map((db.prepare('SELECT id, name FROM stock_item').all() as Array<{ id: string; name: string }>).map((s) => [s.id, s.name]));
  const out = new Map<string, string[]>();
  for (const r of db.prepare('SELECT item_id, stock_item_ids FROM menu_item_stock_out').all() as Array<{ item_id: string; stock_item_ids: string }>) {
    out.set(r.item_id, (JSON.parse(r.stock_item_ids) as string[]).map((id) => names.get(id) ?? '?'));
  }
  return out;
}
