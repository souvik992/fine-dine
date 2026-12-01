import { setItemStationsSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { menuChanged, requireRef } from './admin-support.js';

/** Settings › Menu › Kitchen mapping: sends many dishes to one kitchen station at once (null: their category's station). */
export const setItemStations = defineCommand({
  type: 'SetItemStations',
  schema: setItemStationsSchema,
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const { db } = ctx;
    requireRef(db, 'station', p.stationId, 'stationId');
    const ids = [...new Set(p.itemIds)];
    const get = db.prepare('SELECT station_id FROM menu_item WHERE id = ?').pluck();
    const before: Record<string, string | null> = {};
    for (const id of ids) {
      const row = get.get(id) as string | null | undefined;
      if (row === undefined) throw new PosError('NOT_FOUND', 'One of the dishes does not exist.', { field: 'itemIds', id });
      if (row !== p.stationId) before[id] = row;
    }
    const changed = Object.keys(before);
    const set = db.prepare('UPDATE menu_item SET station_id = ? WHERE id = ?');
    for (const id of changed) set.run(p.stationId, id);
    if (changed.length) {
      ctx.audit({ entity: 'menu_item', entityId: changed[0]!, action: 'menu_item.stations', before, after: { stationId: p.stationId, itemIds: changed } });
      menuChanged(ctx, changed);
    }
    return { result: { changed: changed.length } };
  },
});
