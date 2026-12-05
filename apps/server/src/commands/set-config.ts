import { billNumberProblem, newId, setConfigSchema, type BillNumberFormat, type ConfigKey, type PrintDesign } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { getConfig, setConfigValue } from '../core/outlet-config.js';
import { menuChanged, requireRef } from './admin-support.js';
import { checkedDesign } from './print-designs.js';
import { refreshStockOut } from './stock-out-support.js';
import { bookingsChanged } from './reservation-support.js';
import type { CommandContext } from '../core/context.js';

/**
 * Kitchen screens switched on: every dish needs a station (docs/06 "Station routing"), so the outlet gets a default
 * one when it has none: the station called Kitchen, created when missing, with a kitchen screen. Dishes with no
 * station of their own go there. A default chosen before is kept. True when the default was set here.
 */
function ensureDefaultKitchen(ctx: CommandContext): boolean {
  const current = getConfig(ctx.db)['kot.default_station_id'];
  if (current && ctx.db.prepare('SELECT 1 FROM station WHERE id = ?').get(current)) return false;
  let id = ctx.db.prepare("SELECT id FROM station WHERE lower(trim(name)) = 'kitchen' ORDER BY id LIMIT 1").pluck().get() as string | undefined;
  if (id) ctx.db.prepare('UPDATE station SET has_kds = 1 WHERE id = ?').run(id);
  else {
    id = newId();
    ctx.db.prepare("INSERT INTO station (id, name, has_kds) VALUES (?, 'Kitchen', 1)").run(id);
    ctx.audit({ entity: 'station', entityId: id, action: 'station.create', after: { name: 'Kitchen', hasKds: true, reason: 'default kitchen' } });
  }
  setConfigValue(ctx.db, 'kot.default_station_id', id);
  ctx.audit({ entity: 'config', entityId: 'kot.default_station_id', action: 'config.set', before: { value: current }, after: { value: id } });
  menuChanged(ctx);
  return true;
}

/** Outlet and billing settings (docs/03 admin `SetConfig`). Only the keys sent are changed. */
export const setConfig = defineCommand({
  type: 'SetConfig',
  schema: setConfigSchema,
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const values = p.values as Partial<Record<ConfigKey, unknown>>;
    if (values['bill.printerId']) requireRef(ctx.db, 'printer', values['bill.printerId'] as string, 'bill.printerId');
    if (values['kot.default_station_id']) requireRef(ctx.db, 'station', values['kot.default_station_id'] as string, 'kot.default_station_id');

    const before = getConfig(ctx.db);
    // uploaded bill / KOT designs are read and checked here; one that cannot print a proper ticket is refused.
    // The same file sent again (the page saves all its settings) keeps its first upload time and is not a change.
    for (const kind of ['bill', 'kot'] as const) {
      const design = values[`${kind}.design`] as PrintDesign | null | undefined;
      const saved = before[`${kind}.design`];
      if (design) values[`${kind}.design`] = saved && saved.text === design.text ? saved : checkedDesign(kind, design, ctx.nowIso);
    }

    // the prefix and the number style together must stay within GST's 16 characters, whichever of the two changes
    if (values['bill.prefix'] !== undefined || values['bill.numberFormat'] !== undefined) {
      const problem = billNumberProblem((values['bill.prefix'] as string | undefined) ?? before['bill.prefix'], (values['bill.numberFormat'] as BillNumberFormat | undefined) ?? before['bill.numberFormat']);
      if (problem) throw new PosError('VALIDATION', problem, { key: 'bill.numberFormat' });
    }
    const changed: Partial<Record<ConfigKey, unknown>> = {};
    for (const [key, value] of Object.entries(values) as Array<[ConfigKey, unknown]>) {
      if (JSON.stringify(before[key]) === JSON.stringify(value)) continue;
      setConfigValue(ctx.db, key, value);
      changed[key] = value;
      ctx.audit({ entity: 'config', entityId: key, action: 'config.set', before: { value: before[key] }, after: { value } });
    }
    if (changed['kds.enabled'] === true && ensureDefaultKitchen(ctx)) changed['kot.default_station_id'] = getConfig(ctx.db)['kot.default_station_id'];
    // switched on: dishes whose materials are at zero go off now; switched off: they all come back
    if ('stock.autoSoldOut' in changed) refreshStockOut(ctx);
    if (Object.keys(changed).length > 0) ctx.emit('system', 'config.changed', { keys: Object.keys(changed) });
    // the booking hold times decide which tables show RESERVED: open floors and booking lists refresh
    if ('reservation.holdMin' in changed || 'reservation.graceMin' in changed) bookingsChanged(ctx, { config: true });
    return { result: { changed: Object.keys(changed) } };
  },
});
