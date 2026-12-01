// Menu timings (migration 0023): stored per category or dish; a dish sells only when it and its categories allow it.
import { itemOnTime, menuTimesLabel, menuTimesSchema, type MenuTimes } from '@dinepos/shared';
import type { CommandContext } from '../core/context.js';
import type { Db } from '../db/connection.js';

export type TimesKind = 'category' | 'item';

/** Every stored timing of one kind, by id. A row that no longer reads as timings counts as all day. */
export function timesByRef(db: Db, kind: TimesKind): Map<string, MenuTimes> {
  const out = new Map<string, MenuTimes>();
  for (const r of db.prepare('SELECT ref_id, windows_json FROM menu_times WHERE kind = ?').all(kind) as Array<{ ref_id: string; windows_json: string }>) {
    try {
      const parsed = menuTimesSchema.safeParse(JSON.parse(r.windows_json));
      if (parsed.success && parsed.data) out.set(r.ref_id, parsed.data);
    } catch {
      // unreadable: all day
    }
  }
  return out;
}

/** Saves a category's or dish's timings (undefined: unchanged; null: all day) and audits the change. True when changed. */
export function saveTimes(ctx: CommandContext, kind: TimesKind, refId: string, times: MenuTimes | undefined): boolean {
  if (times === undefined) return false;
  const before = timesByRef(ctx.db, kind).get(refId) ?? null;
  if (JSON.stringify(before) === JSON.stringify(times)) return false;
  if (times) {
    ctx.db
      .prepare('INSERT INTO menu_times (kind, ref_id, windows_json) VALUES (?, ?, ?) ON CONFLICT(kind, ref_id) DO UPDATE SET windows_json = excluded.windows_json')
      .run(kind, refId, JSON.stringify(times));
  } else ctx.db.prepare('DELETE FROM menu_times WHERE kind = ? AND ref_id = ?').run(kind, refId);
  ctx.audit({ entity: kind === 'item' ? 'menu_item' : 'category', entityId: refId, action: `${kind === 'item' ? 'menu_item' : 'category'}.times`, before: { times: before }, after: { times } });
  return true;
}

/** Refuses a dish outside its menu timings (its own or its categories'), naming when it sells. */
export function offTimeReason(db: Db, item: { id: string; category_id: string; name: string }, at: Date, timeZone: string): string | null {
  const itemTimes = timesByRef(db, 'item');
  const catTimes = timesByRef(db, 'category');
  if (itemTimes.size === 0 && catTimes.size === 0) return null;
  const categories = (db.prepare('SELECT id, parent_id FROM category').all() as Array<{ id: string; parent_id: string | null }>).map((c) => ({
    id: c.id,
    parentId: c.parent_id,
    times: catTimes.get(c.id) ?? null,
  }));
  const dish = { categoryId: item.category_id, times: itemTimes.get(item.id) ?? null };
  if (itemOnTime(dish, categories, at, timeZone)) return null;
  // name the window that is closed: the dish's own first, else the first category's that is
  const own = dish.times ? menuTimesLabel(dish.times) : '';
  const cat = categories.find((c) => c.id === item.category_id);
  const when = own || (cat?.times ? menuTimesLabel(cat.times) : '');
  return `${item.name} is not served at this time${when ? ` (served ${when})` : ''}.`;
}
