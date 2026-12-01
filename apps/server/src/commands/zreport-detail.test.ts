import { renderZReport, type ZReportData } from '@dinepos/printing';
import { beforeEach, describe, expect, it } from 'vitest';
import { useHarness, TEST_NOW } from '../testing/command-harness.js';
import { salesReportFor } from '../queries/day.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';

// The day-end sales report's detail (DSR, 2026-12-01). TEST_NOW is Monday 2026-11-02 13:30 in Kolkata.
describe('daily sales report detail', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  beforeEach(() => {
    seedOutlet(h);
    h.run('StartDay', { openingCashPaise: 200_000 });
  });

  /** One table: two dal and a mojito, billed (optionally with a discount), settled in cash. */
  function sale(tableId: string, bill: Record<string, unknown> = {}, cancel = false) {
    const id = o.open(tableId, 2).order!.id;
    o.run('AddItems', id, { items: [line(S.dalMakhani, { qty: 2 }), line(S.virginMojito)] });
    o.run('FireKOT', id, { all: true });
    if (cancel) {
      const mojito = o.snapshot(o.run('AddItems', id, { items: [line(S.virginMojito)] })).items.at(-1)!.id;
      o.run('FireKOT', id, { all: true });
      o.run('CancelFiredItem', id, { orderItemId: mojito, reason: 'Guest changed mind' });
    }
    const { billId, totalPaise } = o.run('PrintBill', id, bill).result as { billId: string; totalPaise: number };
    o.run('Settle', id, { billId, tenders: [{ mode: 'cash', amountPaise: totalPaise }] });
    return { billId, totalPaise };
  }

  it('carries bill range, order types, GST by rate, hours, top dishes, discounts, cancellations, reprints and opening cash', () => {
    const a = sale(S.t1);
    const b = sale(S.t2, { discount: { kind: 'pct', value: 1000, reason: 'Regular guest' } }, true);
    h.run('ReprintBill', { billId: a.billId });
    const z = (h.run('DayEnd', { cashCountedPaise: 200_000 + a.totalPaise + b.totalPaise }).result as { zReport: ZReportData }).zReport;

    expect(z.billRange).toEqual({ first: 'B/26-27/000001', last: 'B/26-27/000002' });
    expect(z.byOrderType).toEqual([{ name: 'Dine-in', bills: 2, amountPaise: a.totalPaise + b.totalPaise }]);
    expect(z.byTaxRate!.map((t) => t.rateBp)).toEqual([500]);
    expect(z.byTaxRate![0]!.cgstPaise + z.byTaxRate![0]!.sgstPaise).toBe(z.cgstPaise + z.sgstPaise);
    expect(z.byHour).toEqual([{ hour: 13, bills: 2, amountPaise: a.totalPaise + b.totalPaise }]);
    expect(z.topItems!.map((t) => [t.name, t.qty])).toEqual([
      ['Dal Makhani', 4],
      ['Virgin Mojito', 2],
    ]);
    expect(z.discounts).toMatchObject({ bills: 1, byReason: [{ reason: 'Regular guest', bills: 1 }], coupons: [] });
    expect(z.cancelledItems).toEqual([{ name: 'Virgin Mojito', qty: 1, amountPaise: 22_000, reason: 'Guest changed mind' }]);
    expect(z.reprints).toBe(1);
    expect(z.openingCashPaise).toBe(200_000);
    expect(z.byMode).toEqual([{ mode: 'cash', amountPaise: a.totalPaise + b.totalPaise, count: 2 }]);

    const text = renderZReport(z, { paper: 80 }).preview;
    for (const s of ['DAILY SALES REPORT', 'B/26-27/000001 to B/26-27/000002', 'Average bill', 'GST by rate', 'Order types', 'Dine-in (2)', 'Cash (2)', 'Top dishes', 'Sales by hour', '13:00-14:00 (2)', 'Discounts (1 bill)', 'Regular guest (1)', 'Cancelled after KOT (1)', 'Guest changed mind', 'Bill reprints', 'Opening cash', 'Expected in drawer']) {
      expect(text).toContain(s);
    }
    // a 58 mm printer gets the same report, nothing cut off
    expect(renderZReport(z, { paper: 58 }).preview).toContain('Guest changed mind');
  });

  it('Reports: over dates, every dish, cash counted from the closed days; an open day is not counted yet; printable', () => {
    const a = sale(S.t1);
    let z = salesReportFor(h.db, '2026-11-01', '2026-11-02', 'Asia/Kolkata', TEST_NOW());
    expect(z).toMatchObject({ businessDate: '2026-11-01', toDate: '2026-11-02', allItems: true, cashNotCounted: true, netSalesPaise: a.totalPaise });
    let text = renderZReport(z, { paper: 80 }).preview;
    expect(text).toContain('Business dates');
    expect(text).toContain('Dishes sold');
    expect(text).toContain('at day end');
    expect(text).not.toContain('SHORT');
    h.run('DayEnd', { cashCountedPaise: 200_000 + a.totalPaise });
    z = salesReportFor(h.db, '2026-11-02', '2026-11-02', 'Asia/Kolkata', TEST_NOW());
    expect(z.cashNotCounted).toBeUndefined();
    expect(z.cashCountedPaise).toBe(200_000 + a.totalPaise);
    text = renderZReport(z, { paper: 80 }).preview;
    expect(text).toContain('Printed');
    expect(text.split('\n').find((l) => l.startsWith('Difference'))).toMatch(/ 0\.00$/);
    h.run('PrintSalesReport', { from: '2026-11-02', to: '2026-11-02' });
    expect(h.db.prepare("SELECT preview_text FROM print_job WHERE doc_kind = 'zreport' ORDER BY rowid DESC LIMIT 1").pluck().get()).toContain('Dishes sold');
    h.fail('PrintSalesReport', { from: '2026-11-03', to: '2026-11-02' }, 'VALIDATION');
  });

  it('a report stored before the detail existed still prints', () => {
    const old: ZReportData = {
      outletName: 'X', businessDate: '2026-10-01', closedAt: '01-10-26 23:00', bills: 1, covers: 2, kots: 1, grossSalesPaise: 10_000, discountPaise: 0, serviceChargePaise: 0,
      cgstPaise: 250, sgstPaise: 250, igstPaise: 0, roundOffPaise: 0, netSalesPaise: 10_500, byMode: [{ mode: 'cash', amountPaise: 10_500 }], byArea: [], byCategory: [],
      cancelledAfterFire: 0, cashExpectedPaise: 10_500, cashCountedPaise: 10_500,
    };
    const text = renderZReport(old, { paper: 80 }).preview;
    expect(text).toContain('NET SALES');
    expect(text).toContain('Cash');
    expect(text).not.toContain('Top dishes');
  });
});
