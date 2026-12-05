import { categoryKey, importMenuSchema, matchMenuImport, newId, type ImportAddonGroup, type ImportMenuItem } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import { menuChanged } from './admin-support.js';
import { refreshStockOut } from './stock-out-support.js';

/**
 * Menu bulk upload (docs/03): every line or none. Add-on groups first (found by name, else added; their options
 * likewise), then dishes: one with the same code, else the same name, on the menu is updated, others are added.
 * Categories are matched by name ignoring capitals and spaces; missing ones are created. Sizes and options are never
 * deleted (bills refer to them); a dish with sizes costs its lowest size, as in Settings › Menu.
 */
export const importMenu = defineCommand({
  type: 'ImportMenu',
  schema: importMenuSchema,
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const { db } = ctx;
    const existing = {
      items: (db.prepare('SELECT m.id, m.name, m.short_code, m.active, EXISTS (SELECT 1 FROM combo_group c WHERE c.combo_item_id = m.id) AS combo FROM menu_item m').all() as Array<{
        id: string;
        name: string;
        short_code: string | null;
        active: number;
        combo: number;
      }>).map((i) => ({ id: i.id, name: i.name, shortCode: i.short_code, active: i.active === 1, combo: i.combo === 1 })),
      addonGroupNames: db.prepare('SELECT name FROM addon_group').pluck().all() as string[],
    };
    const { matches, problems } = matchMenuImport(p, existing);
    if (problems.length) {
      throw new PosError('VALIDATION', `${problems.length} problem(s) found. Nothing was imported.`, { problems: problems.slice(0, 100) });
    }

    const groupIds = saveGroups(ctx, p.addonGroups);
    const categories = new Map(
      (db.prepare('SELECT id, name FROM category ORDER BY sort, rowid').all() as Array<{ id: string; name: string }>).map((c) => [categoryKey(c.name), c.id]),
    );
    let sort = (db.prepare('SELECT coalesce(max(sort), 0) FROM category').pluck().get() as number) + 10;
    const newCategory = db.prepare('INSERT INTO category (id, name, sort) VALUES (?, ?, ?)');
    const createdCategories: string[] = [];
    const itemIds: string[] = [];
    let added = 0;
    p.items.forEach((it, i) => {
      const key = categoryKey(it.category);
      let categoryId = categories.get(key);
      if (!categoryId) {
        categoryId = newId();
        newCategory.run(categoryId, it.category.trim().replace(/\s+/g, ' '), sort);
        sort += 10;
        categories.set(key, categoryId);
        createdCategories.push(it.category);
      }
      const id = matches[i] ?? newId();
      if (matches[i]) updateItem(ctx, id, categoryId, it);
      else {
        insertItem(ctx, id, categoryId, it);
        added++;
      }
      saveSizes(ctx, id, it);
      if (it.addonGroups.length) {
        db.prepare('DELETE FROM item_addon_group WHERE item_id = ?').run(id);
        const link = db.prepare('INSERT OR IGNORE INTO item_addon_group (item_id, group_id) VALUES (?, ?)');
        for (const g of it.addonGroups) link.run(id, groupIds(g));
      }
      itemIds.push(id);
    });
    const updated = p.items.length - added;
    ctx.audit({ entity: 'menu', entityId: p.importId, action: 'menu.import', after: { added, updated, addonGroups: p.addonGroups.length, createdCategories } });
    menuChanged(ctx, itemIds);
    refreshStockOut(ctx);
    return { result: { imported: added, updated, addonGroupsSaved: p.addonGroups.length, categoriesCreated: createdCategories.length } };
  },
});

/** Saves the file's add-on groups; returns the id of a group by name (in the file or on the menu). */
function saveGroups(ctx: CommandContext, groups: ImportAddonGroup[]): (name: string) => string {
  const { db } = ctx;
  const ids = new Map((db.prepare('SELECT id, name FROM addon_group').all() as Array<{ id: string; name: string }>).map((g) => [g.name.toLowerCase(), g.id]));
  for (const g of groups) {
    let id = ids.get(g.name.toLowerCase());
    if (id) db.prepare('UPDATE addon_group SET name = ?, min_select = ?, max_select = ? WHERE id = ?').run(g.name, g.minSelect, g.maxSelect, id);
    else {
      id = newId();
      db.prepare('INSERT INTO addon_group (id, name, min_select, max_select) VALUES (?, ?, ?, ?)').run(id, g.name, g.minSelect, g.maxSelect);
      ids.set(g.name.toLowerCase(), id);
    }
    const options = new Map((db.prepare('SELECT id, name FROM addon WHERE group_id = ?').all(id) as Array<{ id: string; name: string }>).map((a) => [a.name.toLowerCase(), a.id]));
    for (const a of g.addons) {
      const aid = options.get(a.name.toLowerCase());
      if (aid) db.prepare('UPDATE addon SET name = ?, price_paise = ?, description = coalesce(?, description) WHERE id = ?').run(a.name, a.pricePaise, a.description, aid);
      else db.prepare('INSERT INTO addon (id, group_id, name, price_paise, description) VALUES (?, ?, ?, ?, ?)').run(newId(), id, a.name, a.pricePaise, a.description);
    }
  }
  return (name) => ids.get(name.toLowerCase())!;
}

function insertItem(ctx: CommandContext, id: string, categoryId: string, it: ImportMenuItem) {
  const food = it.foodType ?? 'veg';
  const price = it.pricePaise ?? Math.min(...it.sizes.map((s) => s.pricePaise));
  ctx.db
    .prepare(
      `INSERT INTO menu_item (id, category_id, name, short_code, veg, egg, description, base_price_paise, tax_rate_bp, hsn_sac)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, categoryId, it.name, it.shortCode, food === 'veg' ? 1 : 0, food === 'egg' ? 1 : 0, it.description, price, it.taxRateBp ?? 500, it.hsnSac);
}

/** Blank cells (null) leave the dish's value as it is. */
function updateItem(ctx: CommandContext, id: string, categoryId: string, it: ImportMenuItem) {
  const set: Record<string, unknown> = { category_id: categoryId, name: it.name };
  if (it.pricePaise !== null) set.base_price_paise = it.pricePaise;
  if (it.taxRateBp !== null) set.tax_rate_bp = it.taxRateBp;
  if (it.shortCode !== null) set.short_code = it.shortCode;
  if (it.foodType !== null) Object.assign(set, { veg: it.foodType === 'veg' ? 1 : 0, egg: it.foodType === 'egg' ? 1 : 0 });
  if (it.hsnSac !== null) set.hsn_sac = it.hsnSac;
  if (it.description !== null) set.description = it.description;
  ctx.db.prepare(`UPDATE menu_item SET ${Object.keys(set).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id });
}

/** Sizes by name: price updated or size added; then a dish with sizes costs its lowest size. */
function saveSizes(ctx: CommandContext, itemId: string, it: ImportMenuItem) {
  const { db } = ctx;
  if (it.sizes.length) {
    const have = new Map((db.prepare('SELECT id, name FROM variant WHERE item_id = ?').all(itemId) as Array<{ id: string; name: string }>).map((v) => [v.name.toLowerCase(), v.id]));
    let sort = (db.prepare('SELECT coalesce(max(sort), -1) FROM variant WHERE item_id = ?').pluck().get(itemId) as number) + 1;
    for (const s of it.sizes) {
      const vid = have.get(s.name.toLowerCase());
      if (vid) db.prepare('UPDATE variant SET name = ?, price_paise = ? WHERE id = ?').run(s.name, s.pricePaise, vid);
      else db.prepare('INSERT INTO variant (id, item_id, name, price_paise, sort) VALUES (?, ?, ?, ?, ?)').run(newId(), itemId, s.name, s.pricePaise, sort++);
    }
  }
  const lowest = db.prepare('SELECT min(price_paise) FROM variant WHERE item_id = ?').pluck().get(itemId) as number | null;
  if (lowest !== null) db.prepare('UPDATE menu_item SET base_price_paise = ? WHERE id = ?').run(lowest, itemId);
}
