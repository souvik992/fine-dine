import { readFileSync } from 'node:fs';
import { calculateBill } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { money } from '../layout.js';
import type { BillDocument } from './bill.js';
import { parseBillDesign, renderBillDesign, type BillDesign } from './bill-design.js';

const designFile = (name: string) => readFileSync(new URL(`../../../../docs/print-designs/${name}`, import.meta.url), 'utf8');

const breakup = calculateBill(
  [
    { id: 'a', qty: 2, unitPricePaise: 32_000, taxRateBp: 500 },
    { id: 'b', qty: 1, unitPricePaise: 18_000, taxRateBp: 1800 },
  ],
  { discount: { kind: 'pct', valueBp: 1000 }, serviceChargeBp: 1000 },
);

const doc: BillDocument = {
  outlet: { name: 'Spice Garden', addressLines: ['12 Park Street', 'Kolkata 700016'], gstin: '19ABCDE1234F1Z5', fssai: null, phone: '033 4000 1234', footerLines: ['Thank you!'] },
  billNo: 'T1/26-27/000123',
  date: '02-11-26',
  time: '21:05',
  orderType: 'dine_in',
  tableLabel: 'T7',
  areaName: 'Main Hall',
  covers: 4,
  captainName: 'Ravi',
  cashierName: 'Meena',
  lines: [
    { name: 'Paneer Tikka', qty: 2, unitPricePaise: 32_000, amountPaise: 64_000, taxRateBp: 500, addons: [{ name: 'Extra cheese', qty: 1, amountPaise: 0 }] },
    { name: 'Fresh Lime Soda', qty: 1, unitPricePaise: 18_000, amountPaise: 18_000, taxRateBp: 1800 },
  ],
  breakup,
  discountReason: 'Regular guest',
  serviceChargeBp: 1000,
  upi: { vpa: 'spicegarden@okbank', payeeName: 'Spice Garden' },
};

const parsed = (text: string): BillDesign => {
  const r = parseBillDesign(text);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.design;
};

/** The smallest design a GST bill allows. */
const minimal = {
  format: 'tiffin-receipt',
  version: 1,
  name: 'Minimal',
  blocks: [
    { type: 'text', text: 'GSTIN {{outlet.gstin}}' },
    { type: 'doc-title' },
    { type: 'field', label: 'Bill', value: '{{invoice.no}}' },
    { type: 'field', label: 'Date', value: '{{invoice.date}}' },
    { type: 'items', columns: [{ field: 'name' }, { field: 'amount' }] },
    { type: 'totals', rows: ['gst'] },
    { type: 'grand-total' },
  ],
};

describe('parseBillDesign', () => {
  it('reads quickPOS design files as they are, and the DinePOS examples', () => {
    for (const f of ['quickpos-restaurant-gst-table.tiffinreceipt', 'fine-dine.tiffinreceipt']) expect(parseBillDesign(designFile(f)).ok, f).toBe(true);
    // saved by Notepad with a byte order mark
    expect(parseBillDesign(String.fromCharCode(0xfeff) + designFile('fine-dine.tiffinreceipt')).ok).toBe(true);
  });

  it('refuses a design without what a GST bill must show, saying what is missing', () => {
    const r = parseBillDesign(JSON.stringify({ ...minimal, blocks: minimal.blocks.filter((b) => b.type !== 'grand-total' && b.type !== 'totals') }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/GST amounts.*grand-total/);
  });

  it('names unknown placeholders, block types and settings', () => {
    const r = parseBillDesign(JSON.stringify({ ...minimal, blocks: [...minimal.blocks, { type: 'text', text: '{{guest.mood}}' }, { type: 'sparkle' }, { type: 'rule', colour: 'red' }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.includes('{{guest.mood}}'))).toBe(true);
      expect(r.errors.some((e) => e.includes('"sparkle"'))).toBe(true);
      expect(r.errors.some((e) => e.includes('"colour"'))).toBe(true);
    }
  });

  it('refuses files that are not designs', () => {
    expect(parseBillDesign('not json').ok).toBe(false);
    expect(parseBillDesign(JSON.stringify({ ...minimal, format: 'tiffin-kot' })).ok).toBe(false);
    expect(parseBillDesign(JSON.stringify({ ...minimal, version: 2 })).ok).toBe(false);
    expect(parseBillDesign('x'.repeat(70 * 1024)).ok).toBe(false);
  });
});

describe('renderBillDesign', () => {
  it('prints the fine-dine example: table, covers, captain, service charge and the server’s totals', () => {
    const { preview } = renderBillDesign(parsed(designFile('fine-dine.tiffinreceipt')), doc, { paper: 80 });
    expect(preview).toContain('TAX INVOICE');
    expect(preview).toContain('TABLE T7');
    expect(preview).toMatch(/Covers\s+4/);
    expect(preview).toMatch(/Captain\s+Ravi/);
    expect(preview).toMatch(/Service charge @10%\s+Rs /);
    expect(preview).toContain(`Rs ${money(breakup.total)}`);
    expect(preview).toContain('[UPI QR]');
    expect(preview).toContain('Thank you!');
    // no FSSAI number: its line is left out instead of printing "FSSAI "
    expect(preview).not.toMatch(/FSSAI\s*$/m);
  });

  it('always prints the safety marks: sample, void (no UPI QR) and duplicate', () => {
    const d = parsed(JSON.stringify({ ...minimal, blocks: [...minimal.blocks, { type: 'qr', data: 'upi' }] }));
    expect(renderBillDesign(d, { ...doc, sample: true }, { paper: 80 }).preview).toContain('SAMPLE - NOT A BILL');
    const voided = renderBillDesign(d, { ...doc, voided: { reason: 'Wrong table', at: '02-11-26 21:30' } }, { paper: 80 }).preview;
    expect(voided).toContain('*** VOID ***');
    expect(voided).toContain('Reason: Wrong table');
    expect(voided).not.toContain('[UPI QR]');
    expect(renderBillDesign(d, { ...doc, duplicate: true }, { paper: 58 }).preview).toContain('*** DUPLICATE ***');
  });

  it('IGST for an inter-state bill, and the GST rate of each line', () => {
    const d = parsed(JSON.stringify({ ...minimal, blocks: minimal.blocks.map((b) => (b.type === 'items' ? { type: 'items', columns: [{ field: 'name' }, { field: 'gst' }, { field: 'amount' }] } : b)) }));
    const { preview } = renderBillDesign(d, { ...doc, interState: true }, { paper: 80 });
    expect(preview).toMatch(/Paneer Tikka\s+5%/);
    expect(preview).toContain('IGST @18%');
    expect(preview).not.toContain('CGST');
  });

  it('fits 58 mm paper: long item names wrap, nothing is cut', () => {
    const { preview } = renderBillDesign(parsed(designFile('quickpos-restaurant-gst-table.tiffinreceipt')), doc, { paper: 58 });
    for (const line of preview.split('\n')) expect(line.length).toBeLessThanOrEqual(32);
    expect(preview).toContain('T1/26-27/000123');
  });
});
