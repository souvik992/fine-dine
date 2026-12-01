// Day-end Z-report (docs/06 "Z-report"). Lays out figures the server computed; adds nothing itself.
import { EscPos, type PaperWidth } from '../escpos.js';
import { money } from '../layout.js';

export interface ZReportData {
  outletName: string;
  businessDate: string;
  closedAt: string; // local "dd-mm-yy HH:MM"
  bills: number;
  covers: number;
  kots: number;
  grossSalesPaise: number;
  discountPaise: number;
  serviceChargePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  netSalesPaise: number;
  /** `count`: bills paid (partly) this way; absent in reports stored before 2026-12-01. */
  byMode: Array<{ mode: string; amountPaise: number; count?: number }>;
  byArea: Array<{ name: string; bills: number; amountPaise: number }>;
  byCategory: Array<{ name: string; qty: number; amountPaise: number }>;
  cancelledAfterFire: number;
  cashExpectedPaise: number;
  cashCountedPaise: number;
  /** P2-06: void bills keep their numbers and are listed here (not in sales). Optional in reports stored earlier. */
  voids?: Array<{ billNo: string; amountPaise: number; reason: string | null }>;
  payInPaise?: number;
  payOutPaise?: number;
  // ---- the daily sales report's detail (2026-12-01); absent in reports stored earlier
  billRange?: { first: string; last: string } | null;
  /** Dine-in, takeaway, delivery, and online orders by channel (Website, App, Swiggy, Zomato). */
  byOrderType?: Array<{ name: string; bills: number; amountPaise: number }>;
  /** GST by rate, as the bills printed it. */
  byTaxRate?: Array<{ rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>;
  /** Delivery and packaging charges (inside gross sales). */
  charges?: Array<{ name: string; amountPaise: number }>;
  discounts?: { bills: number; byReason: Array<{ reason: string; bills: number; amountPaise: number }>; coupons: Array<{ code: string; uses: number; amountPaise: number }> };
  /** Hour of the day (0–23, outlet time) the bills were printed. */
  byHour?: Array<{ hour: number; bills: number; amountPaise: number }>;
  /** The ten best-selling dishes by amount, before bill discounts. */
  topItems?: Array<{ name: string; qty: number; amountPaise: number }>;
  byCaptain?: Array<{ name: string; bills: number; amountPaise: number }>;
  /** Dishes cancelled after their KOT, with the reason given. */
  cancelledItems?: Array<{ name: string; qty: number; amountPaise: number; reason: string | null }>;
  openingCashPaise?: number;
  /** Bills printed again. */
  reprints?: number;
  // ---- Reports › Daily sales report (DSR) over dates
  /** Last business date of a range (businessDate is the first). */
  toDate?: string;
  /** `topItems` lists every dish sold, not the ten best. */
  allItems?: boolean;
  /** A day in the dates is still open: its cash is not counted yet. */
  cashNotCounted?: boolean;
  /** When it was made (Reports), instead of when the day closed. */
  asOf?: string;
}

const signed = (p: number) => `${p < 0 ? '-' : p > 0 ? '+' : ''}${money(Math.abs(p))}`;

const MODE: Record<string, string> = { cash: 'Cash', card: 'Card', upi: 'UPI', online: 'Paid online', due: 'Due (credit)', complimentary: 'Complimentary', other: 'Other' };
const hourText = (h: number) => `${String(h).padStart(2, '0')}:00-${String((h + 1) % 24).padStart(2, '0')}:00`;
const pct = (bp: number) => `${bp / 100}%`;
const avg = (total: number, n: number) => (n > 0 ? Math.round(total / n) : 0);

/**
 * The day-end sales report (DSR / Z report): bills and their range, sales and GST (by rate), order types and
 * channels, payments, areas, captains, categories, top dishes, hours, discounts and coupons, cancellations, voids,
 * reprints and the cash check. Sections with nothing in them are left out.
 */
export function renderZReport(z: ZReportData, opts: { paper: PaperWidth; feed?: number }): { bytes: Uint8Array; preview: string } {
  const p = new EscPos(opts.paper).init();
  const head = (title: string) => p.bold(true).line(title).bold(false);
  p.bold(true).size(1, 2).center('DAILY SALES REPORT').size(1, 1).bold(false);
  p.center('(Z report)');
  p.center(z.outletName);
  if (z.toDate) p.twoCol('Business dates', `${z.businessDate} to ${z.toDate}`);
  else p.twoCol('Business date', z.businessDate);
  p.twoCol(z.asOf ? 'Printed' : 'Closed', z.asOf ?? z.closedAt);
  if (z.billRange) p.twoCol('Bill nos', `${z.billRange.first} to ${z.billRange.last}`);
  p.rule();
  p.twoCol('Bills', String(z.bills));
  p.twoCol('Covers', String(z.covers));
  p.twoCol('KOTs', String(z.kots));
  p.twoCol('Average bill', money(avg(z.netSalesPaise, z.bills)));
  if (z.covers) p.twoCol('Per cover', money(avg(z.netSalesPaise, z.covers)));
  p.rule();

  head('Sales');
  p.twoCol('Gross sales', money(z.grossSalesPaise));
  for (const c of z.charges ?? []) p.twoCol(`  incl. ${c.name}`, money(c.amountPaise));
  p.twoCol('Discounts', z.discountPaise ? `-${money(z.discountPaise)}` : money(0));
  if (z.serviceChargePaise) p.twoCol('Service charge', money(z.serviceChargePaise));
  if (z.igstPaise) p.twoCol('IGST', money(z.igstPaise));
  p.twoCol('CGST', money(z.cgstPaise));
  p.twoCol('SGST', money(z.sgstPaise));
  p.twoCol('Round off', signed(z.roundOffPaise));
  p.bold(true).twoCol('NET SALES', money(z.netSalesPaise)).bold(false);

  if (z.byTaxRate?.length) {
    p.rule();
    head('GST by rate');
    for (const t of z.byTaxRate) {
      p.twoCol(`  ${pct(t.rateBp)} on ${money(t.taxablePaise)}`, money(t.cgstPaise + t.sgstPaise + t.igstPaise));
      if (t.rateBp > 0) p.twoCol(t.igstPaise ? `    IGST ${money(t.igstPaise)}` : `    CGST ${money(t.cgstPaise)} SGST ${money(t.sgstPaise)}`, '');
    }
  }

  p.rule();
  if (z.byOrderType?.length) {
    head('Order types');
    for (const t of z.byOrderType) p.twoCol(`  ${t.name} (${t.bills})`, money(t.amountPaise));
  }
  head('Payments');
  for (const m of z.byMode) p.twoCol(`  ${MODE[m.mode] ?? m.mode.toUpperCase()}${m.count !== undefined ? ` (${m.count})` : ''}`, money(m.amountPaise));
  if (z.byArea.length) {
    head('Areas');
    for (const a of z.byArea) p.twoCol(`  ${a.name} (${a.bills})`, money(a.amountPaise));
  }
  if (z.byCaptain?.length) {
    head('Captains');
    for (const c of z.byCaptain) p.twoCol(`  ${c.name} (${c.bills})`, money(c.amountPaise));
  }

  p.rule();
  if (z.byCategory.length) {
    head('Categories (before discount)');
    for (const c of z.byCategory) p.twoCol(`  ${c.name} x${c.qty}`, money(c.amountPaise));
  }
  if (z.topItems?.length) {
    head(z.allItems ? 'Dishes sold' : 'Top dishes');
    for (const t of z.topItems) p.twoCol(`  ${t.name} x${t.qty}`, money(t.amountPaise));
  }
  if (z.byHour?.length) {
    head('Sales by hour');
    for (const h of z.byHour) p.twoCol(`  ${hourText(h.hour)} (${h.bills})`, money(h.amountPaise));
  }

  p.rule();
  if (z.discounts?.bills) {
    head(`Discounts (${z.discounts.bills} ${z.discounts.bills === 1 ? 'bill' : 'bills'})`);
    for (const d of z.discounts.byReason) p.twoCol(`  ${d.reason} (${d.bills})`, `-${money(d.amountPaise)}`);
    if (z.discounts.coupons.length) {
      p.line('  Coupons');
      for (const c of z.discounts.coupons) p.twoCol(`    ${c.code} x${c.uses}`, `-${money(c.amountPaise)}`);
    }
  }
  if (z.cancelledItems?.length) {
    head(`Cancelled after KOT (${z.cancelledItems.length})`);
    for (const c of z.cancelledItems) {
      p.twoCol(`  ${c.name} x${c.qty}`, money(c.amountPaise));
      if (c.reason) p.twoCol(`    ${c.reason}`, '');
    }
  } else p.twoCol('Cancelled after KOT', String(z.cancelledAfterFire));
  if (z.voids?.length) {
    p.bold(true).twoCol(`VOID bills (${z.voids.length})`, money(z.voids.reduce((s, v) => s + v.amountPaise, 0))).bold(false);
    for (const v of z.voids) {
      p.twoCol(`  ${v.billNo} VOID`, money(v.amountPaise));
      if (v.reason) p.twoCol(`    ${v.reason}`, '');
    }
  }
  if (z.reprints) p.twoCol('Bill reprints', String(z.reprints));

  p.rule();
  head('Cash');
  if (z.openingCashPaise) p.twoCol('  Opening cash', money(z.openingCashPaise));
  const cashSales = z.byMode.find((m) => m.mode === 'cash')?.amountPaise ?? 0;
  p.twoCol('  Cash sales', money(cashSales));
  if (z.payInPaise) p.twoCol('  Paid in', money(z.payInPaise));
  if (z.payOutPaise) p.twoCol('  Paid out', `-${money(z.payOutPaise)}`);
  p.twoCol('  Expected in drawer', money(z.cashExpectedPaise));
  if (z.cashNotCounted) p.twoCol('  Counted', 'at day end');
  else {
    p.twoCol('  Counted', money(z.cashCountedPaise));
    const diff = z.cashCountedPaise - z.cashExpectedPaise;
    p.bold(true).twoCol(diff < 0 ? 'SHORT' : diff > 0 ? 'EXCESS' : 'Difference', signed(diff)).bold(false);
  }
  p.feed(opts.feed ?? 3).cut();
  return { bytes: p.bytes(), preview: p.preview() };
}
