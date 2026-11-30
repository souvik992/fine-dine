import { newId } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

// Switching the kitchen display (KDS) on gives the outlet a default kitchen, so every dish has somewhere to go.
describe('SetConfig kds.enabled: the default kitchen', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  const enable = (on = true) => h.run('SetConfig', { values: { 'kds.enabled': on } });
  const stations = () => h.db.prepare('SELECT id, name, has_kds FROM station ORDER BY name').all() as Array<{ id: string; name: string; has_kds: number }>;

  it('kitchen screens are off by default', () => {
    expect(getConfig(h.db)['kds.enabled']).toBe(false);
  });

  it('with no stations, switching on creates "Kitchen" (with a screen) and makes it the default station', () => {
    enable();
    expect(stations().map(({ name, has_kds }) => ({ name, has_kds }))).toEqual([{ name: 'Kitchen', has_kds: 1 }]);
    expect(getConfig(h.db)['kot.default_station_id']).toBe(stations()[0]!.id);
    // off and on again: still one kitchen
    enable(false);
    enable();
    expect(stations()).toHaveLength(1);
  });

  it('an existing station called Kitchen is reused, and dishes without a station go to it', () => {
    seedOutlet(h);
    h.db.prepare('UPDATE category SET station_id = NULL WHERE station_id = ?').run(S.tandoor);
    h.db.prepare('UPDATE menu_item SET station_id = NULL WHERE station_id = ?').run(S.tandoor);
    const before = stations().length;
    enable();
    expect(stations()).toHaveLength(before);
    expect(getConfig(h.db)['kot.default_station_id']).toBe(S.kitchen);
    const orderId = o.open(S.t1, 2).order!.id;
    o.run('AddItems', orderId, { items: [line(S.butterNaan, { id: newId() })] });
    const res = o.run('FireKOT', orderId, { all: true }).result as { kots: Array<{ stationId: string }>; placed: string[] };
    expect(res.kots.map((k) => k.stationId)).toEqual([S.kitchen]);
    expect(res.placed).toEqual([]);
  });

  it('a default station chosen before is kept', () => {
    seedOutlet(h);
    h.run('SetConfig', { values: { 'kot.default_station_id': S.tandoor } });
    enable();
    expect(getConfig(h.db)['kot.default_station_id']).toBe(S.tandoor);
  });
});
