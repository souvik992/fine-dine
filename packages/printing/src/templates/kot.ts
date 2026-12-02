// Kitchen order ticket (docs/06-printing-kds.md "KOT"). No prices on a KOT.
import { DEFAULT_KOT_DISPLAY, type KotDisplay } from '@dinepos/shared';
import { EscPos, type PaperWidth } from '../escpos.js';

export type KotKind = 'new' | 'modify' | 'cancel' | 'move_notice';

export interface KotTicketLine {
  /** On a change slip, the quantity removed as a negative number (prints "-1"). */
  qty: number;
  /** Change slip: the quantity left after a reduction ("now 2"). */
  nowQty?: number | null;
  name: string;
  course: number;
  addons: Array<{ name: string; qty: number }>;
  note?: string | null;
}

export interface KotTicket {
  kotNo: number;
  kind: KotKind;
  orderType: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  stationName: string;
  tableLabel?: string | null;
  /** P4-06: an online order's number and how it goes out, e.g. "W-1042 · DELIVERY · PAID ONLINE". */
  orderRef?: string | null;
  /** The customer's note for the whole order (online orders), e.g. "Allergic to peanuts"; prints after the dishes. */
  orderNote?: string | null;
  areaName?: string | null;
  covers?: number | null;
  captainName?: string | null;
  /** Local time and date as printed, e.g. "20:14" and "02-11-26". */
  time: string;
  date: string;
  lines: KotTicketLine[];
  duplicate?: boolean;
  /** Change slips: the KOT being changed, and why. */
  forKotNo?: number | null;
  reason?: string | null;
  /** Move notices: what moved where, e.g. "MOVED T4 -> T9" (P2-03). */
  notice?: string | null;
}

export interface RenderOptions {
  paper: PaperWidth;
  /** Blank lines before the cut. */
  feed?: number;
  /** Settings › Kitchen › KOT design switches; missing = the standard ticket. */
  display?: KotDisplay | null;
  /** The restaurant name, for `showOutletName` (and uploaded designs). */
  outletName?: string;
}

export const KOT_ORDER_TYPE: Record<KotTicket['orderType'], string> = {
  dine_in: 'DINE-IN',
  takeaway: 'TAKEAWAY',
  delivery: 'DELIVERY',
  online: 'ONLINE',
};

export const KOT_TITLE: Record<KotKind, string> = { new: 'KOT', modify: 'MODIFIED KOT', cancel: 'CANCELLED KOT', move_notice: 'MOVED KOT' };

export const kotNumber = (n: number): string => String(n).padStart(4, '0');

/** The dishes, grouped by course: what the standard ticket and uploaded designs both print. */
export function kotItems(
  p: EscPos,
  t: KotTicket,
  o: { itemSize: KotDisplay['itemSize']; bold: boolean; showCourses: boolean; showAddons: boolean; showNotes: boolean },
): void {
  const [w, h] = o.itemSize === 'big' ? [2, 2] : o.itemSize === 'tall' ? [1, 2] : [1, 1];
  const courses = [...new Set(t.lines.map((l) => l.course))].sort((a, b) => a - b);
  const showCourse = o.showCourses && (courses.length > 1 || (courses[0] ?? 1) > 1);
  for (const course of courses) {
    if (showCourse) p.bold(true).line(`Course ${course}`).bold(false);
    for (const l of t.lines.filter((x) => x.course === course)) {
      if (w !== 1 || h !== 1) p.size(w as 1 | 2, h as 1 | 2);
      p.bold(o.bold).wrapped(l.name, 3, String(l.qty)).bold(false);
      if (w !== 1 || h !== 1) p.size(1, 1);
      if (l.nowQty) p.wrapped(`now ${l.nowQty}`, 5);
      if (o.showAddons) for (const a of l.addons) p.wrapped(`+ ${a.qty > 1 ? `${a.qty} x ` : ''}${a.name}`, 5);
      if (o.showNotes && l.note) p.wrapped(`! ${l.note}`, 5);
    }
  }
}

export function renderKot(t: KotTicket, opts: RenderOptions): { bytes: Uint8Array; preview: string } {
  const d = { ...DEFAULT_KOT_DISPLAY, ...opts.display };
  const p = new EscPos(opts.paper).init();

  if (d.headerLine) p.bold(true).center(d.headerLine).bold(false);
  if (d.showOutletName && opts.outletName) p.bold(true).center(opts.outletName).bold(false);
  if (t.duplicate) p.center('** DUPLICATE **');
  // Double width leaves 16 columns on 58 mm: a long title wraps ("CANCELLED KOT" / "0043") instead of being cut.
  p.bold(true).size(2, 2).wrapped(`${KOT_TITLE[t.kind]} ${kotNumber(t.kotNo)}`).size(1, 1).bold(false);
  p.twoCol(`Station: ${t.stationName}`, d.showOrderType ? KOT_ORDER_TYPE[t.orderType] : '');
  const covers = t.covers && d.showCovers ? `Covers ${t.covers}` : '';
  if (t.tableLabel && d.showTable) p.twoCol(`Table ${t.tableLabel}${t.areaName ? ` (${t.areaName})` : ''}`, covers);
  else if (covers) p.line(covers);
  if (t.orderRef) p.bold(true).wrapped(t.orderRef).bold(false);
  const captain = t.captainName && d.showCaptain ? `Captain: ${t.captainName}` : '';
  const when = d.showTime ? `${t.time}  ${t.date}` : '';
  if (captain || when) p.twoCol(captain, when);
  if (t.forKotNo) p.bold(true).line(`Changes KOT ${kotNumber(t.forKotNo)}`).bold(false);
  if (t.notice) p.bold(true).size(1, 2).wrapped(t.notice).size(1, 1).bold(false);
  p.rule();

  kotItems(p, t, { itemSize: d.itemSize, bold: true, showCourses: d.showCourses, showAddons: d.showAddons, showNotes: d.showNotes });
  if (t.orderNote && d.showNotes) p.bold(true).wrapped(`NOTE: ${t.orderNote}`).bold(false);
  p.rule();
  if (d.showItemCount) p.twoCol(`Items ${t.lines.length}`, `Qty ${t.lines.reduce((s, l) => s + Math.abs(l.qty), 0)}`);
  if (t.reason) p.wrapped(`Reason: ${t.reason}`);
  p.feed(opts.feed ?? 3).cut();
  return { bytes: p.bytes(), preview: p.preview() };
}
