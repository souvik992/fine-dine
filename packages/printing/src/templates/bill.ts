// Customer bill (docs/06-printing-kds.md "Bill"). The template only arranges figures the server computed with
// calculateBill; it never adds, rounds or taxes anything itself.
import { DEFAULT_BILL_DISPLAY, type BillBreakup, type BillDisplay } from '@dinepos/shared';
import { EscPos, wrapText, type PaperWidth } from '../escpos.js';
import { halfPercent, money, padLeft, percent, plainRupees } from '../layout.js';

export interface BillOutlet {
  name: string;
  addressLines: string[];
  gstin?: string | null;
  fssai?: string | null;
  phone?: string | null;
  footerLines?: string[];
}

export interface BillDocLine {
  name: string;
  qty: number;
  unitPricePaise: number;
  /** unit price × qty (addons are listed under the line with their own amounts). */
  amountPaise: number;
  /**
   * Split bills (P2-05): a share of a line, e.g. "1/3" or "2/3". Then `unitPricePaise` is the whole line's
   * amount and `amountPaise` this part's share; add-ons are inside the amount.
   */
  qtyText?: string | null;
  addons?: Array<{ name: string; qty: number; amountPaise: number }>;
  /** A combo: the dishes it brings, printed under it without amounts ("2 x Butter Naan"). */
  includes?: string[];
  /** The line's GST rate (basis points), for an uploaded design's "gst" column; older stored bills have none. */
  taxRateBp?: number;
}

export interface BillDocument {
  outlet: BillOutlet;
  /** Formatted bill number, e.g. "T1/26-27/000123". */
  billNo: string;
  date: string;
  time: string;
  orderType: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  tableLabel?: string | null;
  /** P4-06: an online order's number and how it goes out, e.g. "W-1042 · DELIVERY · PAID ONLINE". */
  orderRef?: string | null;
  areaName?: string | null;
  covers?: number | null;
  captainName?: string | null;
  cashierName?: string | null;
  /** `address`: where a delivery goes (prints under the guest). */
  customer?: { name?: string | null; phone?: string | null; gstin?: string | null; address?: string | null } | null;
  lines: BillDocLine[];
  breakup: BillBreakup;
  discountReason?: string | null;
  serviceChargeBp?: number | null;
  interState?: boolean;
  upi?: { vpa: string; payeeName: string } | null;
  part?: { no: number; of: number } | null;
  duplicate?: boolean;
  /** What to show (Settings › Bill design). Stored with the bill so a reprint looks the same; missing = standard. */
  display?: BillDisplay | null;
  /** Settings › Bill design "Print a sample": marked so it cannot pass as a bill. */
  sample?: boolean;
  /** VoidBill (P2-06): printed with VOID at the top and bottom, and why. */
  voided?: { reason: string; at: string } | null;
  /** Bills on WhatsApp: the PosiNext Cloud address the guest scans to get this bill on WhatsApp (bill display `whatsappQr`). */
  whatsappQr?: { url: string } | null;
}

export interface BillLogoBits {
  width: number;
  height: number;
  data: Uint8Array;
}

export function upiUri(vpa: string, payeeName: string, amountPaise: number, note: string): string {
  const q = (s: string) => encodeURIComponent(s);
  return `upi://pay?pa=${q(vpa)}&pn=${q(payeeName)}&am=${plainRupees(amountPaise)}&cu=INR&tn=${q(note)}`;
}

const SAMPLE = '*** SAMPLE - NOT A BILL ***';

export function renderBill(doc: BillDocument, opts: { paper: PaperWidth; feed?: number; logo?: BillLogoBits | null }): { bytes: Uint8Array; preview: string } {
  const p = new EscPos(opts.paper).init();
  const wide = opts.paper === 80;
  const b = doc.breakup;
  const d = { ...DEFAULT_BILL_DISPLAY, ...doc.display };

  // Header
  if (doc.sample) p.bold(true).center(SAMPLE).bold(false);
  if (doc.voided) p.bold(true).size(1, 2).center('*** VOID ***').size(1, 1).bold(false);
  if (doc.duplicate) p.center('** DUPLICATE **');
  if (opts.logo) p.logo(opts.logo.width, opts.logo.height, opts.logo.data);
  if (d.nameSize === 'large') p.bold(true).size(1, 2).center(doc.outlet.name).size(1, 1).bold(false);
  else p.bold(true).center(doc.outlet.name).bold(false);
  for (const h of d.headerLines) p.center(h);
  for (const a of doc.outlet.addressLines) p.center(a);
  if (doc.outlet.phone && d.showPhone) p.center(`Ph: ${doc.outlet.phone}`);
  if (doc.outlet.gstin) p.center(`GSTIN: ${doc.outlet.gstin}`);
  if (doc.outlet.fssai) p.center(`FSSAI: ${doc.outlet.fssai}`);
  p.bold(true).center('TAX INVOICE').bold(false);
  if (doc.part && doc.part.of > 1) p.center(`Part ${doc.part.no} of ${doc.part.of}`);
  p.rule();

  p.twoCol(`Bill: ${doc.billNo}`, `${doc.date} ${doc.time}`);
  const covers = doc.covers && d.showCovers ? `Covers ${doc.covers}` : '';
  if (doc.tableLabel && d.showTable) p.twoCol(`Table ${doc.tableLabel}${doc.areaName ? ` (${doc.areaName})` : ''}`, covers);
  else if (doc.tableLabel) {
    if (covers) p.line(covers);
  } else if (doc.orderRef) p.wrapped(`${doc.orderType === 'takeaway' ? 'Takeaway' : doc.orderType === 'delivery' ? 'Delivery' : 'Online order'} ${doc.orderRef}`);
  else p.line(doc.orderType === 'takeaway' ? 'Takeaway' : doc.orderType === 'delivery' ? 'Delivery' : 'Online order');
  const captain = doc.captainName && d.showCaptain ? `Captain: ${doc.captainName}` : '';
  const cashier = doc.cashierName && d.showCashier ? `Cashier: ${doc.cashierName}` : '';
  if (captain || cashier) p.twoCol(captain, cashier);
  if (d.showGuest && (doc.customer?.name || doc.customer?.phone)) p.line(`Guest: ${[doc.customer.name, doc.customer.phone].filter(Boolean).join(', ')}`);
  if (doc.customer?.address) p.wrapped(`Deliver to: ${doc.customer.address}`);
  if (doc.customer?.gstin) p.line(`Guest GSTIN: ${doc.customer.gstin}`);
  p.rule();

  // Lines. Free choices (spice level, no onion) print without an amount, or not at all.
  const addons = (l: BillDocLine) => {
    for (const dish of l.includes ?? []) p.twoCol(`  - ${dish}`, '');
    for (const a of l.addons ?? []) {
      if (a.amountPaise || d.showFreeChoices) p.twoCol(`  + ${a.qty > 1 ? `${a.qty} x ` : ''}${a.name}`, a.amountPaise ? money(a.amountPaise) : '');
    }
  };
  if (wide) {
    const nameW = d.showRate ? 22 : 32;
    p.bold(true).line(`${'Item'.padEnd(nameW)} ${padLeft('Qty', 4)}${d.showRate ? ` ${padLeft('Rate', 9)}` : ''} ${padLeft('Amount', 10)}`).bold(false);
    for (const l of doc.lines) {
      const parts = wrapText(l.name, nameW);
      if (l.qtyText) {
        // A share of a line: "1/3 of 640.00" under the name, the share on the right.
        for (const part of parts) p.line(part);
        p.twoCol(`  ${l.qtyText} of ${money(l.unitPricePaise)}`, money(l.amountPaise));
        continue;
      }
      p.line(`${parts[0]!.padEnd(nameW)} ${padLeft(String(l.qty), 4)}${d.showRate ? ` ${padLeft(money(l.unitPricePaise), 9)}` : ''} ${padLeft(money(l.amountPaise), 10)}`);
      for (const rest of parts.slice(1)) p.line(rest);
      addons(l);
    }
  } else {
    for (const l of doc.lines) {
      p.wrapped(l.name);
      if (l.qtyText) p.twoCol(`  ${l.qtyText} of ${money(l.unitPricePaise)}`, money(l.amountPaise));
      else p.twoCol(d.showRate ? `  ${l.qty} x ${money(l.unitPricePaise)}` : `  Qty ${l.qty}`, money(l.amountPaise));
      addons(l);
    }
  }
  p.rule();

  // Totals (all from calculateBill)
  if (d.showItemCount) p.twoCol(`Items ${doc.lines.length}`, `Qty ${doc.lines.reduce((s, l) => s + l.qty, 0)}`);
  p.twoCol('Subtotal', money(b.subtotal));
  if (b.discount > 0) p.twoCol(`Discount${doc.discountReason ? ` (${doc.discountReason})` : ''}`, `-${money(b.discount)}`);
  if (b.serviceCharge > 0) {
    p.twoCol(`Service charge${doc.serviceChargeBp ? ` @${percent(doc.serviceChargeBp)}%` : ''}`, money(b.serviceCharge));
  }
  for (const g of b.taxGroups) {
    if (g.tax === 0) continue;
    const on = wide && d.showTaxableAmount ? ` on ${money(g.taxable)}` : '';
    if (doc.interState) p.twoCol(`IGST @${percent(g.rateBp)}%${on}`, money(g.igst));
    else {
      p.twoCol(`CGST @${halfPercent(g.rateBp)}%${on}`, money(g.cgst));
      p.twoCol(`SGST @${halfPercent(g.rateBp)}%${on}`, money(g.sgst));
    }
  }
  if (b.pricingMode === 'inclusive') p.line('(Prices include GST)');
  if (b.roundOff !== 0) p.twoCol('Round off', `${b.roundOff > 0 ? '+' : '-'}${money(Math.abs(b.roundOff))}`);
  p.rule('=');
  p.bold(true).size(1, 2).twoCol('TOTAL', `Rs ${money(b.total)}`).size(1, 1).bold(false);
  p.rule('=');

  // Payment QR and footer
  if (doc.upi && b.total > 0) {
    p.center('Scan to pay with any UPI app');
    p.qr(upiUri(doc.upi.vpa, doc.upi.payeeName, b.total, `Bill ${doc.billNo}`), 'UPI QR');
  }
  if (doc.whatsappQr && !doc.voided) {
    p.center('Get this bill on WhatsApp');
    p.qr(doc.whatsappQr.url, 'WhatsApp QR');
  }
  for (const f of doc.outlet.footerLines ?? []) p.center(f);
  if (doc.sample) p.bold(true).center(SAMPLE).bold(false);
  if (doc.voided) {
    p.bold(true).center('*** VOID ***').bold(false);
    p.center(`Voided ${doc.voided.at}`);
    p.wrapped(`Reason: ${doc.voided.reason}`);
  }
  p.feed(opts.feed ?? 3).cut();
  return { bytes: p.bytes(), preview: p.preview() };
}
