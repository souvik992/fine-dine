import { newId } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { getFloor } from '../queries/floor.js';
import { getOrderSnapshot } from '../queries/order-snapshot.js';
import { useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

// Kitchen display (KDS) off: "Order" places dishes that have no kitchen station without a KOT (docs/06 "KOT").
describe('Order with KDS off: dishes without a kitchen station are placed without a KOT', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  let orderId: string;
  let naan: string;
  let dal: string;
  const cfg = (k: string, v: unknown) => h.db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
  const snapshot = () => getOrderSnapshot(h.db, orderId)!;
  const flour = () => h.db.prepare("SELECT id FROM stock_item WHERE name = 'Maida'").pluck().get() as string;
  const onHand = (id: string) => h.db.prepare('SELECT on_hand_milli FROM stock_item WHERE id = ?').pluck().get(id) as number;

  beforeEach(() => {
    seedOutlet(h);
    // the Tandoor's dishes (Butter Naan, Paneer Tikka) lose their station; the Kitchen keeps Dal Makhani
    h.db.prepare('UPDATE category SET station_id = NULL WHERE station_id = ?').run(S.tandoor);
    h.db.prepare('UPDATE menu_item SET station_id = NULL WHERE station_id = ?').run(S.tandoor);
    orderId = o.open(S.t1, 4).order!.id;
    naan = newId();
    dal = newId();
    o.run('AddItems', orderId, { items: [line(S.butterNaan, { id: naan, qty: 4 }), line(S.dalMakhani, { id: dal, qty: 2 })] });
  });

  it('a dish with a station gets its KOT as before; one without is placed with no KOT and no print', () => {
    const maida = onHand(flour());
    const res = o.run('FireKOT', orderId, { all: true }).result as { kots: Array<{ stationId: string; orderItemIds: string[] }>; placed: string[] };
    expect(res.kots.map((k) => [k.stationId, k.orderItemIds])).toEqual([[S.kitchen, [dal]]]);
    expect(res.placed).toEqual([naan]);
    expect(h.count('kot')).toBe(1);
    expect(h.db.prepare('SELECT printer_id FROM print_job').pluck().all()).not.toContain(S.tandoorPrinter);
    const items = snapshot().items;
    expect(items.find((i) => i.id === naan)).toMatchObject({ status: 'fired' });
    expect(items.find((i) => i.id === naan)!.kotNo).toBeUndefined();
    expect(items.find((i) => i.id === dal)).toMatchObject({ status: 'fired', kotNo: 1 });
    // the recipe still uses stock (Butter Naan: 80 g maida each)
    expect(onHand(flour())).toBe(maida - 4 * 80);
    expect(o.tableState(S.t1)).toBe('KOT_RUNNING');
  });

  it('an order with only unmapped dishes is placed: no KOT at all, and it can be billed', () => {
    o.run('RemoveHeldItem', orderId, { orderItemId: dal });
    const res = o.run('FireKOT', orderId, { all: true }).result as { kots: unknown[]; placed: string[] };
    expect(res).toEqual({ kots: [], placed: [naan] });
    expect(h.count('kot')).toBe(0);
    expect(h.count('print_job')).toBe(0);
    expect(o.tableState(S.t1)).toBe('KOT_RUNNING'); // ordered, not just seated
    expect(getFloor(h.db, new Date(), 'Asia/Kolkata').tables.find((t) => t.id === S.t1)!.state).toBe('KOT_RUNNING');
    o.run('PrintBill', orderId, {});
    expect(snapshot().state).toBe('billed');
    expect(snapshot().totals.subtotalPaise).toBe(4 * 6_000);
  });

  it('with KDS on, a dish without a station is still refused (a kitchen screen could not show it)', () => {
    cfg('kds.enabled', true);
    const e = h.fail('FireKOT', { all: true }, 'INVALID_STATE', { orderId, expectedVersion: snapshot().version });
    expect(e.message).toMatch(/No kitchen station is set for Butter Naan/);
    expect(h.count('kot')).toBe(0);
  });

  it('reducing or cancelling a dish placed without a KOT prints no slip; stock comes back when not prepared', () => {
    o.run('FireKOT', orderId, { all: true });
    const jobs = h.count('print_job');
    const before = snapshot().totals.subtotalPaise;
    const maida = onHand(flour());
    const mod = o.run('ModifyFiredItem', orderId, { orderItemId: naan, newQty: 1, reason: 'Guest changed mind', returnToStock: true }).result;
    expect(mod).toMatchObject({ orderItemId: naan, qty: 1, kotId: null, kotNo: null });
    expect(onHand(flour())).toBe(maida + 3 * 80);
    expect(snapshot().totals.subtotalPaise).toBe(before - 3 * 6_000);
    const can = o.run('CancelFiredItem', orderId, { orderItemId: naan, reason: 'Gone' }).result;
    expect(can).toMatchObject({ orderItemId: naan, kotId: null, kotNo: null });
    expect(h.count('print_job')).toBe(jobs);
    expect(h.count('kot')).toBe(1); // only the Kitchen's KOT for the dal
    const naans = snapshot().items.filter((i) => i.itemId === S.butterNaan);
    expect(naans.map((i) => [i.qty, i.status])).toEqual([
      [1, 'cancelled'],
      [3, 'cancelled'],
    ]);
    // still leakage, like any change after ordering
    expect(h.db.prepare("SELECT count(*) FROM audit_event WHERE leakage_flag = 1 AND action IN ('item.modify_fired', 'item.cancel_fired')").pluck().get()).toBe(2);
  });
});
