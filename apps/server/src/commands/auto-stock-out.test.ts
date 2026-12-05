// Out of stock (config `stock.autoSoldOut`, migration 0030): dishes go off everywhere at zero stock and come back.
import { newId, type MenuItem, type MenuSnapshot } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { publishedMenu } from '../online/menu.js';
import { getMenu } from '../queries/menu.js';
import { denyAll, useHarness, type Harness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

const item = (h: Harness, id: string) => (getMenu(h.db) as MenuSnapshot).items.find((i) => i.id === id) as MenuItem;
const outRows = (h: Harness) => h.db.prepare('SELECT item_id FROM menu_item_stock_out ORDER BY item_id').pluck().all() as string[];
const menuVersion = (h: Harness) => (getMenu(h.db) as MenuSnapshot).menuVersion;

function material(h: Harness, name: string, qtyMilli: number) {
  const id = newId();
  h.run('UpsertStockItem', { id, name, unit: 'kg', reorderLevelMilli: 0, opening: qtyMilli ? { qtyMilli, unitCostPaise: 10_000 } : null });
  return id;
}
const autoOn = (h: Harness, on = true) => h.run('SetConfig', { values: { 'stock.autoSoldOut': on } });

describe('auto sold out from stock', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  let paneer: string;
  let flour: string;
  beforeEach(() => {
    seedOutlet(h);
    paneer = material(h, 'T paneer', 1000);
    flour = material(h, 'T flour', 5000);
    h.run('SetRecipe', { ownerKind: 'item', ownerId: S.dalMakhani, lines: [{ stockItemId: paneer, qtyMilli: 400 }, { stockItemId: flour, qtyMilli: 10 }] });
  });

  it('is off by default: stock at zero or below never touches the menu', () => {
    expect(getConfig(h.db)['stock.autoSoldOut']).toBe(false);
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 0 });
    expect(item(h, S.dalMakhani)).toMatchObject({ available: true });
    expect(item(h, S.dalMakhani).stockOut).toBeUndefined();
    expect(outRows(h)).toEqual([]);
  });

  it('firing a KOT that takes a material to zero turns the dish off everywhere; a purchase brings it back', () => {
    autoOn(h);
    const orderId = o.open(S.t1, 2).order!.id;
    o.run('AddItems', orderId, { items: [line(S.dalMakhani, { qty: 2 })] });
    const before = menuVersion(h);
    o.run('FireKOT', orderId, { all: true }); // 1000 - 800 = 200: still in stock
    expect(item(h, S.dalMakhani).available).toBe(true);
    expect(menuVersion(h)).toBe(before);

    o.run('AddItems', orderId, { items: [line(S.dalMakhani)] });
    o.run('FireKOT', orderId, { all: true }); // 200 - 400 = -200
    expect(item(h, S.dalMakhani)).toMatchObject({ available: false, stockOut: ['T paneer'] });
    expect(menuVersion(h)).toBeGreaterThan(before);
    expect(h.count('audit_event', "action = 'menu_item.stock_out'")).toBe(1);

    // every channel: the POS refuses it, and the hub menu (website, app, Swiggy, Zomato) has it unavailable
    const err = h.fail('AddItems', { items: [line(S.dalMakhani)] }, 'INVALID_STATE', { orderId, expectedVersion: h.db.prepare('SELECT version FROM "order" WHERE id = ?').pluck().get(orderId) as number });
    expect(err.message).toContain('out of stock (T paneer ran out)');
    const cfg = getConfig(h.db);
    const hub = publishedMenu(h.db, cfg['online.settings'], cfg).body.items.find((i) => i.id === S.dalMakhani);
    expect(hub?.available).toBe(false);

    // still at zero: not back yet
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 0 });
    expect(item(h, S.dalMakhani).available).toBe(false);

    h.run('RecordPurchase', {
      id: newId(),
      supplierName: 'Dairy',
      invoiceNo: 'D-1',
      invoiceDate: '2026-11-01',
      lines: [{ stockItemId: paneer, qtyMilli: 2000, unitCostPaise: 30_000 }],
    });
    expect(item(h, S.dalMakhani).available).toBe(true);
    expect(item(h, S.dalMakhani).stockOut).toBeUndefined();
    expect(h.count('audit_event', "action = 'menu_item.stock_back'")).toBe(1);
  });

  it('any material in the recipe counts; the dish lists every one at zero', () => {
    autoOn(h);
    h.run('AdjustStock', { kind: 'count', stockItemId: flour, qtyMilli: 0 });
    expect(item(h, S.dalMakhani).stockOut).toEqual(['T flour']);
    h.run('AdjustStock', { kind: 'wastage', stockItemId: paneer, qtyMilli: 1000, reason: 'Spoilt' });
    expect(item(h, S.dalMakhani).stockOut?.sort()).toEqual(['T flour', 'T paneer']);
    h.run('AdjustStock', { kind: 'count', stockItemId: flour, qtyMilli: 3000 });
    expect(item(h, S.dalMakhani).stockOut).toEqual(['T paneer']); // still out: paneer
  });

  it('switching it on applies at once; switching it off brings every dish back', () => {
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 0 });
    autoOn(h);
    expect(outRows(h)).toEqual([S.dalMakhani]);
    autoOn(h, false);
    expect(outRows(h)).toEqual([]);
    expect(item(h, S.dalMakhani).available).toBe(true);
  });

  it('a dish with sizes is off only when every size is out; a size without its own recipe uses the dish recipe', () => {
    autoOn(h);
    const chicken = material(h, 'T chicken', 1000);
    const spare = material(h, 'T half pack', 1000);
    h.run('SetRecipe', { ownerKind: 'item', ownerId: S.tandooriChicken, lines: [{ stockItemId: chicken, qtyMilli: 900 }] });
    h.run('SetRecipe', { ownerKind: 'variant', ownerId: S.tcHalf, lines: [{ stockItemId: spare, qtyMilli: 450 }] });
    h.run('AdjustStock', { kind: 'count', stockItemId: chicken, qtyMilli: 0 }); // Full (dish recipe) is out, Half is not
    expect(item(h, S.tandooriChicken).available).toBe(true);
    h.run('AdjustStock', { kind: 'count', stockItemId: spare, qtyMilli: 0 });
    expect(item(h, S.tandooriChicken)).toMatchObject({ available: false, stockOut: [chicken, spare].sort().map((id) => (id === chicken ? 'T chicken' : 'T half pack')) });
  });

  it('a recipe change is picked up; dishes without a recipe never go out', () => {
    autoOn(h);
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 0 });
    expect(outRows(h)).toEqual([S.dalMakhani]);
    h.run('SetRecipe', { ownerKind: 'item', ownerId: S.dalMakhani, lines: [{ stockItemId: flour, qtyMilli: 10 }] });
    expect(outRows(h)).toEqual([]);
    expect(item(h, S.butterNaan).available).toBe(true);
  });

  it('the sold-out switch people use stays separate', () => {
    autoOn(h);
    h.run('SetItemAvailability', { itemId: S.dalMakhani, available: false });
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 0 });
    h.run('AdjustStock', { kind: 'count', stockItemId: paneer, qtyMilli: 5000 });
    expect(item(h, S.dalMakhani).available).toBe(false); // stock came back, but it was sold out by hand
    expect(h.db.prepare('SELECT available FROM menu_item WHERE id = ?').pluck().get(S.dalMakhani)).toBe(0);
  });

  it('SetConfig needs the admin right', () => {
    h.fail('SetConfig', { values: { 'stock.autoSoldOut': true } }, 'FORBIDDEN', { rights: denyAll });
  });
});
