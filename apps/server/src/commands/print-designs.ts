// Uploaded bill and KOT designs (quickPOS formats) and the KOT switches: which layout a print uses, and the check
// SetConfig runs before a design is saved (docs/print-designs.md).
import {
  parseBillDesign,
  parseKotDesign,
  renderBill,
  renderBillDesign,
  renderKot,
  renderKotDesign,
  type BillDesign,
  type BillDocument,
  type KotDesign,
  type KotTicket,
  type PaperWidth,
  stripBom,
} from '@dinepos/printing';
import { isoInZone, type OutletConfig, type PrintDesign } from '@dinepos/shared';
import { PosError } from '../core/errors.js';
import { billLogoBits } from './bill-design.js';

// Parsing a design on every print is cheap, but a busy service prints a lot: keep the last one of each kind.
const cache = { bill: { text: '', design: null as BillDesign | null }, kot: { text: '', design: null as KotDesign | null } };

/**
 * The saved bill design, or null for the standard bill. A design that no longer reads (e.g. saved by an older
 * version) prints the standard bill instead: printing never fails because of a design.
 */
export function savedBillDesign(cfg: Pick<OutletConfig, 'bill.design'>): BillDesign | null {
  const text = cfg['bill.design']?.text;
  if (!text) return null;
  if (cache.bill.text !== text) {
    const r = parseBillDesign(text);
    cache.bill = { text, design: r.ok ? r.design : null };
  }
  return cache.bill.design;
}

export function savedKotDesign(cfg: Pick<OutletConfig, 'kot.design'>): KotDesign | null {
  const text = cfg['kot.design']?.text;
  if (!text) return null;
  if (cache.kot.text !== text) {
    const r = parseKotDesign(text);
    cache.kot = { text, design: r.ok ? r.design : null };
  }
  return cache.kot.design;
}

/** A bill as the outlet prints it: its uploaded design, or the standard bill with Settings › Bill design. */
export function renderOutletBill(cfg: OutletConfig, doc: BillDocument, paper: PaperWidth): { bytes: Uint8Array; preview: string } {
  const design = savedBillDesign(cfg);
  const logo = billLogoBits(cfg);
  return design ? renderBillDesign(design, doc, { paper, logo }) : renderBill(doc, { paper, logo });
}

/** A kitchen ticket as the outlet prints it: its uploaded design, or the standard KOT with its switches. */
export function renderOutletKot(cfg: OutletConfig, ticket: KotTicket, paper: PaperWidth): { bytes: Uint8Array; preview: string } {
  const design = savedKotDesign(cfg);
  const outletName = cfg['outlet.name'];
  return design ? renderKotDesign(design, ticket, { paper, outletName }) : renderKot(ticket, { paper, display: cfg['kot.display'], outletName });
}

/**
 * SetConfig and the previews: reads an uploaded design and refuses one that cannot be used, listing why. Returns the
 * value to store, with the name and description taken from the file and the upload time set here.
 */
export function checkedDesign(kind: 'bill' | 'kot', value: PrintDesign, nowIso: string): PrintDesign {
  const ext = kind === 'bill' ? '.tiffinreceipt' : '.tiffinkot';
  const what = kind === 'bill' ? 'bill design' : 'KOT design';
  if (!value.fileName.toLowerCase().endsWith(ext)) {
    throw new PosError('VALIDATION', `Choose a ${what} file (its name ends in ${ext}).`, { key: `${kind}.design`, errors: [`The file must end in ${ext}.`] });
  }
  const r = kind === 'bill' ? parseBillDesign(value.text) : parseKotDesign(value.text);
  if (!r.ok) throw new PosError('VALIDATION', `This ${what} cannot be used.`, { key: `${kind}.design`, errors: r.errors.slice(0, 20) });
  return {
    name: r.design.name.trim(),
    description: r.design.description ?? null,
    fileName: value.fileName.split(/[\\/]/).pop()!.slice(0, 120),
    text: stripBom(value.text),
    uploadedAt: nowIso,
  };
}

/** A made-up dine-in ticket for the KOT design preview (never stored, never numbered). */
export function sampleKotTicket(now: Date, timeZone: string): KotTicket {
  const local = isoInZone(now, timeZone);
  return {
    kotNo: 43,
    kind: 'new',
    orderType: 'dine_in',
    stationName: 'Tandoor',
    tableLabel: 'T7',
    areaName: 'Main Hall',
    covers: 4,
    captainName: 'Ravi',
    time: local.slice(11, 16),
    date: `${local.slice(8, 10)}-${local.slice(5, 7)}-${local.slice(2, 4)}`,
    lines: [
      { qty: 2, name: 'Paneer Tikka', course: 1, addons: [{ name: 'Medium spicy', qty: 1 }], note: 'Less oil' },
      { qty: 4, name: 'Butter Naan', course: 1, addons: [{ name: 'Extra butter', qty: 1 }] },
      { qty: 1, name: 'Dal Makhani', course: 2, addons: [] },
    ],
    orderNote: null,
  };
}
