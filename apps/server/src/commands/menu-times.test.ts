import type { MenuSnapshot } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { getMenu } from '../queries/menu.js';
import { devSeedCommands, seedId } from '../seed/dev-seed.js';
import { TEST_NOW, useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

// Menu timings: TEST_NOW is Monday 2026-11-02 13:30 in Kolkata.
const ALL = [0, 1, 2, 3, 4, 5, 6];
const breakfast = [{ days: ALL, from: '07:00', to: '11:00' }];
const lunch = [{ days: ALL, from: '12:00', to: '15:00' }];
const mains = seedId('category:mains');

describe('menu timings', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  const seedPayload = (type: string, id: string) => {
    const c = devSeedCommands().find((x) => x.type === type && (x.payload as { id: string }).id === id);
    if (!c) throw new Error(`no seed ${type} ${id}`);
    return c.payload;
  };
  const saveDish = (times: unknown) => h.run('UpsertMenuItem', { ...seedPayload('UpsertMenuItem', S.dalMakhani), ...(times === undefined ? {} : { times }) });
  const saveMains = (times: unknown) => h.run('UpsertCategory', { ...seedPayload('UpsertCategory', mains), ...(times === undefined ? {} : { times }) });
  const menu = () => getMenu(h.db) as MenuSnapshot;
  const add = (itemId = S.dalMakhani) => {
    const orderId = o.open(S.t1, 2).order!.id;
    return { orderId, run: () => o.run('AddItems', orderId, { items: [line(itemId)] }) };
  };

  it('a dish and a category keep their times; the menu sends them; left out keeps them, null clears them', () => {
    seedOutlet(h);
    saveDish(breakfast);
    saveMains(lunch);
    expect(menu().items.find((i) => i.id === S.dalMakhani)!.times).toEqual(breakfast);
    expect(menu().categories.find((c) => c.id === mains)!.times).toEqual(lunch);
    saveDish(undefined);
    expect(menu().items.find((i) => i.id === S.dalMakhani)!.times).toEqual(breakfast);
    saveDish(null);
    expect(menu().items.find((i) => i.id === S.dalMakhani)!.times).toBeUndefined();
    expect(h.count('audit_event', "action = 'menu_item.times'")).toBe(2);
  });

  it('a dish outside its own times cannot be added, naming when it is served', () => {
    seedOutlet(h);
    saveDish(breakfast);
    const { run } = add();
    expect(() => run()).toThrow(/Dal Makhani is not served at this time \(served 07:00–11:00\)/);
  });

  it('a dish whose category is closed cannot be added; inside the times it can', () => {
    seedOutlet(h);
    saveMains([{ days: ALL, from: '18:00', to: '23:00' }]);
    const { run } = add();
    expect(() => run()).toThrow(/not served at this time \(served 18:00–23:00\)/);
    saveMains(lunch); // 13:30 is lunch
    expect(run().ok).toBe(true);
  });

  it('dishes already on an order stay when their time ends', () => {
    seedOutlet(h);
    const { orderId, run } = add();
    run();
    saveDish(breakfast);
    expect(h.count('order_item', `order_id = '${orderId}'`)).toBe(1);
  });

  it('refuses times that are not real', () => {
    seedOutlet(h);
    h.fail('UpsertMenuItem', { ...seedPayload('UpsertMenuItem', S.dalMakhani), times: [{ days: [1], from: '25:00', to: '11:00' }] }, 'VALIDATION');
    h.fail('UpsertCategory', { ...seedPayload('UpsertCategory', mains), times: [] }, 'VALIDATION');
  });

  it('TEST_NOW is a Monday lunchtime in Kolkata (the cases above depend on it)', () => {
    expect(TEST_NOW().toISOString()).toBe('2026-11-02T08:00:00.000Z');
  });
});
