// Takeaway and delivery at the POS per dish (migration 0031): the switch and own prices.
import { ORDER_TYPE_PRICE_LIST_ID, type MenuItem, type MenuSnapshot } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { getAdminCatalog } from '../queries/admin-catalog.js';
import { getMenu } from '../queries/menu.js';
import { denyAll, useHarness, type Harness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

const menuItem = (h: Harness, id: string, orderType?: 'takeaway' | 'delivery') => (getMenu(h.db, orderType ? { orderType } : {}) as MenuSnapshot).items.find((i) => i.id === id) as MenuItem;
const linePrice = (h: Harness, orderId: string) => h.db.prepare('SELECT unit_price_paise FROM order_item WHERE order_id = ? ORDER BY added_at DESC, rowid DESC LIMIT 1').pluck().get(orderId) as number;

/** UpsertMenuItem for a seeded dish, as Settings › Menu sends it, with `orderTypes`. */
function saveDish(h: Harness, itemId: string, orderTypes: unknown, opts: Parameters<Harness['run']>[2] = {}) {
  const i = getAdminCatalog(h.db).items.find((x) => x.id === itemId)!;
  return h.run(
    'UpsertMenuItem',
    {
      id: i.id,
      categoryId: i.categoryId,
      name: i.name,
      shortCode: i.shortCode,
      veg: i.veg,
      basePricePaise: i.basePricePaise,
      taxRateBp: i.taxRateBp,
      hsnSac: i.hsnSac,
      stationId: i.stationId,
      available: i.available,
      active: i.active,
      sort: i.sort,
      variants: i.variants,
      addonGroupIds: i.addonGroupIds,
      orderTypes,
    },
    opts,
  );
}
const sold = { sold: true, prices: null };

describe('takeaway and delivery per dish', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  const counter = (type: 'takeaway' | 'delivery') =>
    h.run('OpenCounterOrder', type === 'delivery' ? { type, customerName: 'Ravi', customerPhone: '98300 12345', address: '12 Park Street, Kolkata' } : { type }).order!.id;

  it('a dish sells for takeaway and delivery at the dine-in price unless told otherwise', () => {
    seedOutlet(h);
    expect(getAdminCatalog(h.db).items.find((i) => i.id === S.dalMakhani)!.orderTypes).toEqual({ takeaway: sold, delivery: sold });
    const id = counter('delivery');
    o.run('AddItems', id, { items: [line(S.dalMakhani)] });
    expect(linePrice(h, id)).toBe(menuItem(h, S.dalMakhani).pricePaise);
  });

  it('own prices: takeaway and delivery orders use them, dine-in keeps its price; the menu shows them by order type', () => {
    seedOutlet(h);
    const dineIn = menuItem(h, S.dalMakhani).pricePaise;
    saveDish(h, S.dalMakhani, { takeaway: { sold: true, prices: [{ variantId: null, pricePaise: 26_000 }] }, delivery: { sold: true, prices: [{ variantId: null, pricePaise: 31_000 }] } });
    expect(menuItem(h, S.dalMakhani, 'takeaway').pricePaise).toBe(26_000);
    expect(menuItem(h, S.dalMakhani, 'delivery').pricePaise).toBe(31_000);
    expect(menuItem(h, S.dalMakhani).pricePaise).toBe(dineIn);

    const t = counter('takeaway');
    o.run('AddItems', t, { items: [line(S.dalMakhani)] });
    expect(linePrice(h, t)).toBe(26_000);
    const d = counter('delivery');
    o.run('AddItems', d, { items: [line(S.dalMakhani)] });
    expect(linePrice(h, d)).toBe(31_000);
    const table = o.open(S.t1, 2).order!.id;
    o.run('AddItems', table, { items: [line(S.dalMakhani)] });
    expect(linePrice(h, table)).toBe(dineIn);
    expect(h.count('audit_event', "action = 'menu_item.order_type_prices'")).toBe(2);

    // back to "same as dine-in"
    saveDish(h, S.dalMakhani, { takeaway: sold, delivery: sold });
    expect(menuItem(h, S.dalMakhani, 'delivery').pricePaise).toBe(dineIn);
    expect(h.count('price_list_entry', `price_list_id = '${ORDER_TYPE_PRICE_LIST_ID.delivery}'`)).toBe(0);
  });

  it('a dish with sizes is priced per size', () => {
    seedOutlet(h);
    const sizes = getAdminCatalog(h.db).items.find((i) => i.id === S.tandooriChicken)!.variants;
    saveDish(h, S.tandooriChicken, { takeaway: sold, delivery: { sold: true, prices: [{ variantId: S.tcHalf, pricePaise: 35_000 }] } });
    const d = counter('delivery');
    o.run('AddItems', d, { items: [line(S.tandooriChicken, { variantId: S.tcHalf })] });
    expect(linePrice(h, d)).toBe(35_000);
    const full = sizes.find((v) => v.id !== S.tcHalf)!;
    o.run('AddItems', d, { items: [line(S.tandooriChicken, { variantId: full.id })] });
    expect(linePrice(h, d)).toBe(full.pricePaise); // not priced for delivery: the dine-in price
    expect(getAdminCatalog(h.db).items.find((i) => i.id === S.tandooriChicken)!.orderTypes.delivery.prices).toEqual([{ variantId: S.tcHalf, pricePaise: 35_000 }]);
  });

  it('VALIDATION: a price for the dish when it has sizes, or for another dish’s size; a size priced twice', () => {
    seedOutlet(h);
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.tandooriChicken), orderTypes: { takeaway: { sold: true, prices: [{ variantId: null, pricePaise: 1 }] }, delivery: sold } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.dalMakhani), orderTypes: { takeaway: { sold: true, prices: [{ variantId: S.tcHalf, pricePaise: 1 }] }, delivery: sold } }, 'VALIDATION');
    h.fail('UpsertMenuItem', { ...payloadOf(h, S.tandooriChicken), orderTypes: { takeaway: { sold: true, prices: [{ variantId: S.tcHalf, pricePaise: 1 }, { variantId: S.tcHalf, pricePaise: 2 }] }, delivery: sold } }, 'VALIDATION');
  });

  it('switched off for delivery: delivery orders refuse it, takeaway and tables still sell it; the menu says so', () => {
    seedOutlet(h);
    saveDish(h, S.dalMakhani, { takeaway: sold, delivery: { sold: false, prices: null } });
    expect(menuItem(h, S.dalMakhani).offOrderTypes).toEqual(['delivery']);
    const d = counter('delivery');
    const err = h.fail('AddItems', { items: [line(S.dalMakhani)] }, 'INVALID_STATE', { orderId: d, expectedVersion: 1 });
    expect(err.message).toContain('not sold for delivery');
    o.run('AddItems', counter('takeaway'), { items: [line(S.dalMakhani)] });
    o.run('AddItems', o.open(S.t1, 2).order!.id, { items: [line(S.dalMakhani)] });
    expect(h.count('audit_event', "action = 'menu_item.order_type_off'")).toBe(1);
  });

  it('SetItemAvailability with orderType switches it from Menu on/off (menu.stock); no-op when unchanged', () => {
    seedOutlet(h);
    const before = (getMenu(h.db) as MenuSnapshot).menuVersion;
    expect(h.run('SetItemAvailability', { itemId: S.dalMakhani, available: false, orderType: 'takeaway' }).result).toMatchObject({ orderType: 'takeaway', available: false });
    expect(menuItem(h, S.dalMakhani).offOrderTypes).toEqual(['takeaway']);
    expect(menuItem(h, S.dalMakhani).available).toBe(true); // still sold everywhere else
    expect(getAdminCatalog(h.db).items.find((i) => i.id === S.dalMakhani)!.orderTypes.takeaway.sold).toBe(false);
    const v = (getMenu(h.db) as MenuSnapshot).menuVersion;
    expect(v).toBeGreaterThan(before);
    h.run('SetItemAvailability', { itemId: S.dalMakhani, available: false, orderType: 'takeaway' });
    expect((getMenu(h.db) as MenuSnapshot).menuVersion).toBe(v);
    h.run('SetItemAvailability', { itemId: S.dalMakhani, available: true, orderType: 'takeaway' });
    expect(menuItem(h, S.dalMakhani).offOrderTypes).toBeUndefined();
    h.fail('SetItemAvailability', { itemId: S.dalMakhani, available: false, orderType: 'takeaway', channel: 'pos' }, 'VALIDATION');
    h.fail('SetItemAvailability', { itemId: S.dalMakhani, available: false, orderType: 'delivery' }, 'FORBIDDEN', { rights: denyAll });
  });

  it('left out of UpsertMenuItem: unchanged', () => {
    seedOutlet(h);
    h.run('SetItemAvailability', { itemId: S.dalMakhani, available: false, orderType: 'delivery' });
    h.run('UpsertMenuItem', payloadOf(h, S.dalMakhani));
    expect(menuItem(h, S.dalMakhani).offOrderTypes).toEqual(['delivery']);
  });
});

function payloadOf(h: Harness, itemId: string) {
  const i = getAdminCatalog(h.db).items.find((x) => x.id === itemId)!;
  return { id: i.id, categoryId: i.categoryId, name: i.name, shortCode: i.shortCode, veg: i.veg, basePricePaise: i.basePricePaise, taxRateBp: i.taxRateBp, hsnSac: i.hsnSac, stationId: i.stationId, available: i.available, active: i.active, sort: i.sort, variants: i.variants, addonGroupIds: i.addonGroupIds };
}
