import { newId } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { denyAll, useHarness } from '../testing/command-harness.js';

// Settings › Menu › Kitchen mapping: many dishes sent to one kitchen station (or back to their category's) at once.
describe('SetItemStations', () => {
  const h = useHarness();
  const categoryId = newId();
  const grill = newId();
  const bar = newId();
  const a = newId();
  const b = newId();
  const c = newId();
  beforeEach(() => {
    h.run('UpsertStation', { id: grill, name: 'Grill' });
    h.run('UpsertStation', { id: bar, name: 'Bar' });
    h.run('UpsertCategory', { id: categoryId, name: 'Mains', stationId: grill });
    for (const [id, name] of [[a, 'Tikka'], [b, 'Kebab'], [c, 'Lassi']] as const) h.run('UpsertMenuItem', { id, categoryId, name, veg: true, basePricePaise: 10_000, taxRateBp: 500 });
  });
  const stationOf = (id: string) => h.db.prepare('SELECT station_id FROM menu_item WHERE id = ?').pluck().get(id);

  it('sets the station of the chosen dishes only, and tells the terminals the menu changed', () => {
    const version = h.db.prepare("SELECT value FROM counter WHERE name = 'menu_version'").pluck().get() as number;
    expect(h.run('SetItemStations', { itemIds: [a, c], stationId: bar }).result).toEqual({ changed: 2 });
    expect([stationOf(a), stationOf(b), stationOf(c)]).toEqual([bar, null, bar]);
    expect(h.db.prepare("SELECT value FROM counter WHERE name = 'menu_version'").pluck().get()).toBe(version + 1);
    expect(h.count('audit_event', "action = 'menu_item.stations'")).toBe(1);
  });

  it('null sends them back to the category station; unchanged dishes are not counted', () => {
    h.run('SetItemStations', { itemIds: [a, b], stationId: bar });
    expect(h.run('SetItemStations', { itemIds: [a, b, c], stationId: null }).result).toEqual({ changed: 2 });
    expect([stationOf(a), stationOf(b), stationOf(c)]).toEqual([null, null, null]);
  });

  it('NOT_FOUND for an unknown station or dish, and nothing changes', () => {
    h.fail('SetItemStations', { itemIds: [a], stationId: newId() }, 'NOT_FOUND');
    h.fail('SetItemStations', { itemIds: [a, newId()], stationId: bar }, 'NOT_FOUND');
    expect(stationOf(a)).toBeNull();
  });

  it('needs the admin right', () => {
    h.fail('SetItemStations', { itemIds: [a], stationId: bar }, 'FORBIDDEN', { rights: denyAll });
    h.fail('SetItemStations', { itemIds: [], stationId: bar }, 'VALIDATION');
  });
});
