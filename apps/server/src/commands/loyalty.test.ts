import { calculateBill, DEFAULT_LOYALTY_SETTINGS, newId, type LoyaltySettings } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { denyAll, useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';
import { listCustomers } from '../queries/customers.js';
import { loyaltyBalance } from './loyalty-support.js';

type PrintResult = { billId: string; billNo: string; totalPaise: number };

// Loyalty points (Settings › Coupons › Loyalty points): earned when a bill is settled, redeemed in the bill dialog.
describe('loyalty points', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  const RAVI = '9845012345';
  const guest = { name: 'Ravi', phone: '+91 98450 12345', gstin: null };

  const setLoyalty = (s: Partial<LoyaltySettings> = {}) =>
    h.run('SetConfig', { values: { 'loyalty.settings': { ...DEFAULT_LOYALTY_SETTINGS, enabled: true, earnPointsPer100: 10, pointValuePaise: 100, minRedeemPoints: 50, maxRedeemBp: 5_000, ...s } } });
  /** A dine-in order with these dishes, sent to the kitchen. */
  const order = (items: string[], table = S.t1) => {
    const id = o.open(table, 2).order!.id;
    o.run('AddItems', id, { items: items.map((i) => line(i)) });
    o.run('FireKOT', id, { all: true });
    return id;
  };
  const print = (id: string, payload: Record<string, unknown> = {}) => o.run('PrintBill', id, { customer: guest, ...payload }).result as PrintResult;
  const pay = (id: string, r: PrintResult, tenders: Array<{ mode: string; amountPaise: number; ref: string | null }> = [{ mode: 'cash', amountPaise: r.totalPaise, ref: null }]) => o.run('Settle', id, { billId: r.billId, tenders }).result as { pointsEarned?: number };
  const bill = (id: string) => h.db.prepare('SELECT * FROM bill WHERE id = ?').get(id) as Record<string, number | string | null>;
  /** Gives Ravi points: settles a bill of this many Dal Makhani (₹280 at 5% each). */
  const earn = (dals: number, table = S.t2) => {
    const id = order(Array.from({ length: dals }, () => S.dalMakhani), table);
    return pay(id, print(id));
  };

  beforeEach(() => seedOutlet(h));

  it('earns points on the bill total paid, for the mobile however it was typed, when the bill is settled', () => {
    setLoyalty();
    const id = order([S.dalMakhani, S.dalMakhani, S.dalMakhani, S.dalMakhani]); // ₹1,120 + 5% = ₹1,176 → 11 × ₹100
    const r = print(id);
    expect(r.totalPaise).toBe(117_600);
    expect(loyaltyBalance(h.db, RAVI)).toBe(0); // nothing until paid
    expect(pay(id, r).pointsEarned).toBe(110);
    expect(loyaltyBalance(h.db, RAVI)).toBe(110);
    expect(h.db.prepare("SELECT phone, points, value_paise FROM loyalty_points WHERE kind = 'earn'").get()).toEqual({ phone: RAVI, points: 110, value_paise: 117_600 });
    expect(listCustomers(h.db).customers[0]).toMatchObject({ phone: guest.phone, points: 110 });
  });

  it('earns nothing while switched off, without a mobile, or on the complimentary part', () => {
    const off = order([S.dalMakhani]);
    pay(off, print(off));
    expect(h.count('loyalty_points')).toBe(0);

    setLoyalty();
    const noPhone = order([S.dalMakhani], S.t2);
    const r = o.run('PrintBill', noPhone, {}).result as PrintResult;
    expect(pay(noPhone, r).pointsEarned).toBeUndefined();
    expect(h.count('loyalty_points')).toBe(0);

    // ₹1,176 bill, ₹500 on the house: earns on ₹676 → 6 × ₹100
    const comp = order([S.dalMakhani, S.dalMakhani, S.dalMakhani, S.dalMakhani], S.r1);
    const c = print(comp);
    expect(pay(comp, c, [{ mode: 'complimentary', amountPaise: 50_000, ref: 'Birthday' }, { mode: 'cash', amountPaise: c.totalPaise - 50_000, ref: null }]).pointsEarned).toBe(60);
  });

  it('redeems points as the bill discount before GST, named on the bill, with no manager PIN', () => {
    setLoyalty();
    earn(10); // ₹2,940 → 290 points
    expect(loyaltyBalance(h.db, RAVI)).toBe(290);

    const id = order([S.dalMakhani, S.dalMakhani, S.dalMakhani]); // ₹840 subtotal: at most 50% = ₹420 = 420 points
    const r = print(id, { loyaltyPoints: 120 });
    const expected = calculateBill([{ id: 'a', qty: 3, unitPricePaise: 28_000, taxRateBp: 500 }], { discount: { kind: 'amount', valuePaise: 12_000 }, serviceChargeBp: 0, roundOffStep: 100, roundOffTie: 'up' });
    expect(r.totalPaise).toBe(expected.total);
    expect(bill(r.billId)).toMatchObject({ discount_paise: 12_000, discount_reason: 'Loyalty points (120 pts)', cgst_paise: expected.cgst });
    const doc = JSON.parse(h.db.prepare('SELECT doc_json FROM bill_document WHERE bill_id = ?').pluck().get(r.billId) as string) as { discountReason: string };
    expect(doc.discountReason).toBe('Loyalty points (120 pts)');
    expect(loyaltyBalance(h.db, RAVI)).toBe(170);
    // paying it earns on what was paid (₹756 → 7 × ₹100)
    expect(pay(id, r).pointsEarned).toBe(70);
    expect(loyaltyBalance(h.db, RAVI)).toBe(240);
  });

  it('printing the bill again replaces its redeemed points; voiding a bill gives them back and takes earned points away', () => {
    setLoyalty();
    earn(10); // 290
    const id = order([S.dalMakhani, S.dalMakhani, S.dalMakhani]);
    print(id, { loyaltyPoints: 200 });
    expect(loyaltyBalance(h.db, RAVI)).toBe(90);
    // more food: the bill is printed again, its own 200 points count as available
    o.run('AddItems', id, { items: [line(S.dalMakhani)] });
    o.run('FireKOT', id, { all: true });
    const again = print(id, { loyaltyPoints: 250 });
    expect(loyaltyBalance(h.db, RAVI)).toBe(40);
    expect(h.count('loyalty_points', "kind = 'redeem'")).toBe(1);

    o.run('VoidBill', id, { billId: again.billId, reason: 'Wrong guest' });
    expect(loyaltyBalance(h.db, RAVI)).toBe(290);

    const earnBill = h.db.prepare("SELECT bill_id FROM loyalty_points WHERE kind = 'earn'").pluck().get() as string;
    const earnOrder = bill(earnBill).order_id as string;
    o.run('VoidBill', earnOrder, { billId: earnBill, reason: 'Billed twice' });
    expect(loyaltyBalance(h.db, RAVI)).toBe(0);
  });

  it('refused (INVALID_STATE, no bill number used) when off, without a mobile, more than the balance, under the minimum or over the share of the bill', () => {
    const id = order([S.dalMakhani, S.dalMakhani, S.dalMakhani]); // ₹840 subtotal
    const v = 3;
    expect(h.fail('PrintBill', { customer: guest, loyaltyPoints: 50 }, 'INVALID_STATE', { orderId: id, expectedVersion: v }).message).toMatch(/switched off/);
    setLoyalty();
    earn(20, S.r1); // ₹5,880 → 580 points
    expect(h.fail('PrintBill', { loyaltyPoints: 50 }, 'INVALID_STATE', { orderId: id, expectedVersion: v }).message).toMatch(/mobile number/);
    expect(h.fail('PrintBill', { customer: guest, loyaltyPoints: 600 }, 'INVALID_STATE', { orderId: id, expectedVersion: v }).message).toMatch(/has 580 points/);
    expect(h.fail('PrintBill', { customer: guest, loyaltyPoints: 49 }, 'INVALID_STATE', { orderId: id, expectedVersion: v }).message).toMatch(/at least 50/);
    expect(h.fail('PrintBill', { customer: guest, loyaltyPoints: 421 }, 'INVALID_STATE', { orderId: id, expectedVersion: v }).message).toMatch(/At most 420 points/);
    expect(h.count('bill')).toBe(1); // only the bill that earned
  });

  it('VALIDATION with a coupon or a discount on the same bill; FORBIDDEN without bill.print; a replay redeems once', () => {
    setLoyalty();
    earn(10);
    const id = order([S.dalMakhani, S.dalMakhani, S.dalMakhani]);
    h.fail('PrintBill', { customer: guest, loyaltyPoints: 50, coupon: 'SAVE10' }, 'VALIDATION', { orderId: id, expectedVersion: 3 });
    h.fail('PrintBill', { customer: guest, loyaltyPoints: 50, discount: { kind: 'pct', value: 500, reason: 'Regular' } }, 'VALIDATION', { orderId: id, expectedVersion: 3 });
    h.fail('PrintBill', { customer: guest, loyaltyPoints: 50 }, 'FORBIDDEN', { orderId: id, expectedVersion: 3, rights: denyAll });
    h.fail('PrintBill', { customer: guest, loyaltyPoints: 50 }, 'VERSION_CONFLICT', { orderId: id, expectedVersion: 1 });

    const commandId = newId();
    const first = o.run('PrintBill', id, { customer: guest, loyaltyPoints: 50 }, { commandId });
    expect(o.run('PrintBill', id, { customer: guest, loyaltyPoints: 50 }, { commandId, expectedVersion: 3 })).toEqual({ ...first, duplicate: true });
    expect(loyaltyBalance(h.db, RAVI)).toBe(240);
  });
});
