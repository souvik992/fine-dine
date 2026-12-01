import { DEFAULT_ONLINE_SETTINGS, newId, type HubOrder, type MenuSnapshot, type OrderSnapshot } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { priceOnlineOrder, publishedMenu } from '../online/menu.js';
import { getMenu } from '../queries/menu.js';
import { getOrderSnapshot } from '../queries/order-snapshot.js';
import { seedId } from '../seed/dev-seed.js';
import { TEST_NOW, useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';
import { billableItems } from './billing-support.js';

// Combos (2026-12-01): Lunch Combo ₹299 = Dal Makhani + 2 Butter Naan (always) + one starter (Paneer Tikka, or
// Virgin Mojito for ₹50 more). Its own GST rate; its dishes go to their own kitchens at ₹0.
const COMBO = newId();
const FIXED = newId();
const CHOICE = newId();
const OPT = { dal: newId(), naan: newId(), pt: newId(), vm: newId() };
const mains = seedId('category:mains');

const comboPayload = (over: Record<string, unknown> = {}) => ({
  id: COMBO,
  categoryId: mains,
  name: 'Lunch Combo',
  veg: true,
  basePricePaise: 29_900,
  taxRateBp: 500,
  combo: {
    groups: [
      { id: FIXED, name: 'Includes', fixed: true, options: [{ id: OPT.dal, itemId: S.dalMakhani }, { id: OPT.naan, itemId: S.butterNaan, qty: 2 }] },
      { id: CHOICE, name: 'Starter or drink', fixed: false, minSelect: 1, maxSelect: 1, options: [{ id: OPT.pt, itemId: S.paneerTikka }, { id: OPT.vm, itemId: S.virginMojito, extraPaise: 5_000 }] },
    ],
  },
  ...over,
});

describe('combos', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  let orderId: string;
  beforeEach(() => {
    seedOutlet(h);
    h.run('UpsertMenuItem', comboPayload());
    orderId = o.open(S.t1, 2).order!.id;
  });
  const snap = () => getOrderSnapshot(h.db, orderId) as OrderSnapshot;
  const lines = () => h.db.prepare('SELECT id, name_snapshot AS name, qty, unit_price_paise AS price, status, station_id AS station, kot_id FROM order_item WHERE order_id = ? ORDER BY rowid').all(orderId) as Array<{ id: string; name: string; qty: number; price: number; status: string; station: string | null; kot_id: string | null }>;
  const addCombo = (chosen: string[] = [OPT.pt], qty = 1) => {
    const id = newId();
    o.run('AddItems', orderId, { items: [line(COMBO, { id, qty, combo: chosen })] });
    return id;
  };

  it('the menu carries the combo with its dishes named; settings refuse nesting, sizes and add-ons', () => {
    const combo = (getMenu(h.db) as MenuSnapshot).items.find((i) => i.id === COMBO)!.combo!;
    expect(combo.map((g) => [g.name, g.fixed, g.options.map((x) => `${x.qty}x ${x.name}`)])).toEqual([
      ['Includes', true, ['1x Dal Makhani', '2x Butter Naan']],
      ['Starter or drink', false, ['1x Paneer Tikka', '1x Virgin Mojito']],
    ]);
    const other = newId();
    h.fail('UpsertMenuItem', { ...comboPayload({ id: other, name: 'Big combo' }), combo: { groups: [{ id: newId(), name: 'In', fixed: true, options: [{ id: newId(), itemId: COMBO }] }] } }, 'VALIDATION');
    h.fail('UpsertMenuItem', comboPayload({ addonGroupIds: [seedId('addon-group:extras')].filter(() => false).concat(h.db.prepare('SELECT id FROM addon_group LIMIT 1').pluck().get() as string) }), 'VALIDATION');
    // a dish inside a combo cannot become a combo itself
    const dal = h.db.prepare('SELECT * FROM menu_item WHERE id = ?').get(S.dalMakhani) as { category_id: string; name: string; base_price_paise: number };
    h.fail('UpsertMenuItem', { id: S.dalMakhani, categoryId: dal.category_id, name: dal.name, veg: true, basePricePaise: dal.base_price_paise, taxRateBp: 500, combo: { groups: [{ id: newId(), name: 'In', fixed: true, options: [{ id: newId(), itemId: S.butterNaan }] }] } }, 'VALIDATION');
  });

  it('a combo is one priced line with its dishes at ₹0; the choice is checked; a premium choice costs its extra', () => {
    h.fail('AddItems', { items: [line(COMBO)] }, 'VALIDATION', { orderId, expectedVersion: snap().version });
    addCombo([OPT.vm]);
    expect(lines().map((l) => [l.name, l.qty, l.price])).toEqual([
      ['Lunch Combo', 1, 34_900],
      ['Dal Makhani', 1, 0],
      ['Butter Naan', 2, 0],
      ['Virgin Mojito', 1, 0],
    ]);
    const s = snap();
    expect(s.items).toHaveLength(1);
    expect(s.items[0]!.comboItems!.map((d) => `${d.qty} ${d.name}`)).toEqual(['1 Dal Makhani', '2 Butter Naan', '1 Virgin Mojito']);
    expect(s.totals.subtotalPaise).toBe(34_900);
  });

  it('sending it: each dish goes to its own kitchen; the combo line goes on no ticket; the bill shows the combo with its dishes', () => {
    addCombo([OPT.pt], 2);
    o.run('FireKOT', orderId, { all: true });
    const l = lines();
    expect(l[0]).toMatchObject({ name: 'Lunch Combo', status: 'fired', station: null, kot_id: null });
    expect(l.slice(1).map((x) => [x.name, x.qty, x.station])).toEqual([
      ['Dal Makhani', 2, S.kitchen],
      ['Butter Naan', 4, S.tandoor],
      ['Paneer Tikka', 2, S.tandoor],
    ]);
    expect(h.count('kot', `order_id = '${orderId}'`)).toBe(2); // Kitchen, Tandoor
    const billable = billableItems(h.db, orderId).items;
    expect(billable.map((b) => [b.name, b.qty, b.unitPricePaise, b.includes])).toEqual([['Lunch Combo', 2, 29_900, ['2 x Dal Makhani', '4 x Butter Naan', '2 x Paneer Tikka']]]);
    const r = o.run('PrintBill', orderId, {}).result as { totalPaise: number; billId: string };
    expect(r.totalPaise).toBe(62_800); // 598 + 5% = 627.90 → 628
    const preview = h.db.prepare("SELECT preview_text FROM print_job WHERE doc_kind = 'bill' ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
    expect(preview).toContain('Lunch Combo');
    expect(preview).toContain('  - 4 x Butter Naan');
  });

  it('in the cart: its quantity carries to its dishes; removing it removes them; a dish alone cannot be changed', () => {
    const id = addCombo();
    o.run('UpdateHeldItem', orderId, { orderItemId: id, qty: 3 });
    expect(lines().map((l) => l.qty)).toEqual([3, 3, 6, 3]);
    const naan = lines()[2]!.id;
    h.fail('UpdateHeldItem', { orderItemId: naan, qty: 1 }, 'INVALID_STATE', { orderId, expectedVersion: snap().version });
    h.fail('RemoveHeldItem', { orderItemId: naan }, 'INVALID_STATE', { orderId, expectedVersion: snap().version });
    o.run('RemoveHeldItem', orderId, { orderItemId: id });
    expect(lines()).toEqual([]);
    expect(h.count('order_item_combo')).toBe(0);
  });

  it('sending one dish of it sends the whole combo', () => {
    addCombo();
    const naan = lines()[2]!.id;
    o.run('FireKOT', orderId, { itemIds: [naan] });
    expect(lines().every((l) => l.status === 'fired')).toBe(true);
  });

  it('after sending: cancelling the combo cancels every dish with a slip at its kitchen; reducing it reduces them', () => {
    const id = addCombo([OPT.pt], 2);
    o.run('FireKOT', orderId, { all: true });
    o.run('ModifyFiredItem', orderId, { orderItemId: id, newQty: 1, reason: 'Guest left' });
    expect(lines().filter((l) => l.status === 'fired').map((l) => [l.name, l.qty])).toEqual([
      ['Lunch Combo', 1],
      ['Dal Makhani', 1],
      ['Butter Naan', 2],
      ['Paneer Tikka', 1],
    ]);
    expect(snap().items.filter((i) => i.status !== 'cancelled')[0]!.comboItems!.filter((d) => d.status === 'fired').map((d) => d.qty)).toEqual([1, 2, 1]);
    const dish = lines()[1]!.id;
    h.fail('CancelFiredItem', { orderItemId: dish, reason: 'x' }, 'INVALID_STATE', { orderId, expectedVersion: snap().version });
    const slipsBefore = h.count('kot', `order_id = '${orderId}' AND kind = 'cancel'`);
    o.run('CancelFiredItem', orderId, { orderItemId: id, reason: 'Wrong order' });
    expect(lines().filter((l) => l.status === 'fired')).toEqual([]);
    expect(h.count('kot', `order_id = '${orderId}' AND kind = 'cancel'`) - slipsBefore).toBe(3); // Kitchen, Tandoor ×2
  });

  it('moving a dish of it to another table moves the whole combo', () => {
    addCombo();
    o.run('FireKOT', orderId, { all: true });
    const other = o.open(S.t2, 2).order!.id;
    const naan = lines()[2]!.id;
    o.run('TransferItems', orderId, { toOrderId: other, itemIds: [naan] });
    expect(lines()).toEqual([]);
    expect(h.count('order_item', `order_id = '${other}'`)).toBe(4);
  });

  it('a sold-out dish stops its combo from being added', () => {
    h.run('SetItemAvailability', { itemId: S.dalMakhani, available: false });
    h.fail('AddItems', { items: [line(COMBO, { combo: [OPT.pt] })] }, 'INVALID_STATE', { orderId, expectedVersion: snap().version });
  });

  it('online: the choice groups are published as option groups; an order comes back as the combo with its dishes', () => {
    const settings = { ...DEFAULT_ONLINE_SETTINGS, enabled: true, feeTaxBp: 1800, fulfilment: { pickup: true, delivery: true } };
    h.run('SetConfig', { values: { 'online.settings': settings } });
    const menu = publishedMenu(h.db, settings, getConfig(h.db)).body;
    const item = menu.items.find((i) => i.id === COMBO)!;
    expect(item.modifierGroupIds).toEqual([`cmbg:${CHOICE}`]);
    expect(menu.modifierGroups.find((g) => g.id === `cmbg:${CHOICE}`)).toEqual({
      id: `cmbg:${CHOICE}`,
      name: 'Starter or drink',
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { id: `cmb:${OPT.pt}`, name: 'Paneer Tikka', price: 0 },
        { id: `cmb:${OPT.vm}`, name: 'Virgin Mojito', price: 5_000 },
      ],
    });
    const order = {
      id: `ord_${newId()}`, number: 'W-9', storeId: 'st_1', channel: 'website', state: 'SENT_TO_STORE', fulfilment: 'PICKUP', payment: 'ONLINE', paid: true,
      customer: { name: 'Priya', mobile: '9830012345', verified: true }, address: null,
      lines: [{ itemId: COMBO, name: 'Lunch Combo', qtyMilli: 1000, unitPrice: 29_900, modifiers: [{ id: `cmb:${OPT.vm}`, name: 'Virgin Mojito', price: 5_000 }], note: null, lineTotal: 34_900 }],
      note: null, itemsTotal: 34_900, deliveryFee: 0, packagingFee: 0, total: 0, distanceKm: null, location: null, prepMinutes: null, etaAt: null, menuVersion: 1,
      placedAt: TEST_NOW().getTime(), acceptBy: null, rider: null, posBillNo: null, rejectReason: null, reasonText: null,
    } as HubOrder;
    const priced = priceOnlineOrder(h.db, order, settings, getConfig(h.db));
    expect(priced.lines[0]).toMatchObject({ unitPricePaise: 34_900, combo: [OPT.vm], addons: [] });
    order.total = priced.totalPaise;
    h.run('ApplyHubEvent', { event: { seq: 1, type: 'order.created', at: TEST_NOW().getTime(), order } });
    const oo = h.db.prepare('SELECT id FROM online_order').pluck().get() as string;
    h.run('AcceptOnlineOrder', { onlineOrderId: oo });
    const local = h.db.prepare('SELECT local_order_id FROM online_order WHERE id = ?').pluck().get(oo) as string;
    const got = h.db.prepare('SELECT name_snapshot AS name, unit_price_paise AS price, status FROM order_item WHERE order_id = ? ORDER BY rowid').all(local);
    expect(got).toEqual([
      { name: 'Lunch Combo', price: 34_900, status: 'fired' },
      { name: 'Dal Makhani', price: 0, status: 'fired' },
      { name: 'Butter Naan', price: 0, status: 'fired' },
      { name: 'Virgin Mojito', price: 0, status: 'fired' },
    ]);
  });
});
