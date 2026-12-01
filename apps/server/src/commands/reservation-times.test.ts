import { describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { useHarness } from '../testing/command-harness.js';

// Settings › Floor & tables: how long before a booking its tables are held, and how late guests may come.
describe('SetConfig reservation.holdMin / reservation.graceMin', () => {
  const h = useHarness();
  const floorEvents = () => h.db.prepare("SELECT count(*) FROM event_log WHERE event = 'reservations.changed' AND topic = 'floor'").pluck().get() as number;

  it('saves both times', () => {
    h.run('SetConfig', { values: { 'reservation.holdMin': 60, 'reservation.graceMin': 20 } });
    const c = getConfig(h.db);
    expect([c['reservation.holdMin'], c['reservation.graceMin']]).toEqual([60, 20]);
  });

  it('tells the floor screens to refresh (tables may turn Reserved or free)', () => {
    h.run('SetConfig', { values: { 'reservation.holdMin': 45 } });
    expect(floorEvents()).toBe(1);
  });

  it('other settings and unchanged times do not refresh the floor', () => {
    h.run('SetConfig', { values: { 'kds.amberMin': 12, 'reservation.holdMin': 30 } });
    expect(floorEvents()).toBe(0);
  });

  it('refuses times out of range', () => {
    h.fail('SetConfig', { values: { 'reservation.holdMin': 241 } }, 'VALIDATION');
    h.fail('SetConfig', { values: { 'reservation.graceMin': -1 } }, 'VALIDATION');
  });
});
