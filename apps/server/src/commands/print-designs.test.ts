// Uploaded bill and KOT designs (quickPOS formats) and the KOT switches: SetConfig checks them, prints use them.
import { readFileSync } from 'node:fs';
import { describe, expect, it, beforeEach } from 'vitest';
import { denyAll, useHarness } from '../testing/command-harness.js';
import { line, orderHelpers, S, seedOutlet } from '../testing/order-fixture.js';
import { getConfig } from '../core/outlet-config.js';

const file = (name: string) => readFileSync(new URL(`../../../../docs/print-designs/${name}`, import.meta.url), 'utf8');
const upload = (fileName: string, text = file(fileName)) => ({ name: 'x', description: null, fileName, text, uploadedAt: '' });

describe('print designs', () => {
  const h = useHarness();
  const o = orderHelpers(h);
  let orderId: string;

  beforeEach(() => {
    seedOutlet(h);
    orderId = o.open(S.t1, 4).order!.id;
    o.run('AddItems', orderId, { items: [line(S.paneerTikka, { qty: 2, addons: [{ addonId: S.mild }] }), line(S.dalMakhani)] });
  });

  const jobs = (kind: 'bill' | 'kot') => h.db.prepare('SELECT preview_text FROM print_job WHERE doc_kind = ? ORDER BY rowid').pluck().all(kind) as string[];

  it('SetConfig stores a bill design with its name from the file and prints bills with it', () => {
    h.run('SetConfig', { values: { 'bill.design': upload('fine-dine.tiffinreceipt') } });
    const saved = getConfig(h.db)['bill.design']!;
    expect(saved.name).toBe('Fine dine with table and captain');
    expect(saved.fileName).toBe('fine-dine.tiffinreceipt');
    expect(saved.uploadedAt).not.toBe('');
    o.run('FireKOT', orderId, { all: true });
    o.run('PrintBill', orderId, {});
    const bill = jobs('bill')[0]!;
    expect(bill).toContain('TABLE T1');
    expect(bill).toContain('AMOUNT PAYABLE');
    expect(bill).toMatch(/Paneer Tikka\s+2\s+Rs 320\.00\s+5%/);
  });

  it('SetConfig refuses a design that cannot be used, listing why; nothing is stored', () => {
    const notGst = JSON.stringify({ format: 'tiffin-receipt', version: 1, name: 'No GST', blocks: [{ type: 'items', columns: [{ field: 'name' }, { field: 'amount' }] }] });
    const err = h.fail('SetConfig', { values: { 'bill.design': upload('no-gst.tiffinreceipt', notGst) } }, 'VALIDATION');
    expect(JSON.stringify(err.details)).toContain('A GST bill must show');
    h.fail('SetConfig', { values: { 'bill.design': upload('fine-dine.txt', file('fine-dine.tiffinreceipt')) } }, 'VALIDATION');
    h.fail('SetConfig', { values: { 'kot.design': upload('fine-dine.tiffinkot', file('fine-dine.tiffinreceipt')) } }, 'VALIDATION');
    expect(getConfig(h.db)['bill.design']).toBeNull();
  });

  it('sending the same file again is not a change; null goes back to the standard layout', () => {
    h.run('SetConfig', { values: { 'kot.design': upload('quickpos-station.tiffinkot') } });
    const again = h.run('SetConfig', { values: { 'kot.design': upload('quickpos-station.tiffinkot') } }).result as { changed: string[] };
    expect(again.changed).toEqual([]);
    h.run('SetConfig', { values: { 'kot.design': null } });
    expect(getConfig(h.db)['kot.design']).toBeNull();
  });

  it('KOTs print with an uploaded design, and with the switches when there is none', () => {
    h.run('SetConfig', { values: { 'kot.display': { headerLine: 'Kitchen copy', showCaptain: false, itemSize: 'tall' } } });
    o.run('FireKOT', orderId, { all: true });
    expect(jobs('kot')[0]).toContain('Kitchen copy');
    h.run('SetConfig', { values: { 'kot.design': upload('fine-dine-station.tiffinkot') } });
    o.run('AddItems', orderId, { items: [line(S.butterNaan)] });
    o.run('FireKOT', orderId, { all: true });
    const last = jobs('kot').at(-1)!;
    expect(last).toContain('TABLE T1');
    expect(last).not.toContain('Kitchen copy');
  });

  it('only admins change designs', () => {
    h.fail('SetConfig', { values: { 'kot.display': { itemSize: 'big' } } }, 'FORBIDDEN', { rights: denyAll });
  });
});
