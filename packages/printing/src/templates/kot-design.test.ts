import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseKotDesign, renderKotDesign, type KotDesign } from './kot-design.js';
import { renderKot, type KotTicket } from './kot.js';

const designFile = (name: string) => readFileSync(new URL(`../../../../docs/print-designs/${name}`, import.meta.url), 'utf8');

const ticket: KotTicket = {
  kotNo: 42,
  kind: 'new',
  orderType: 'dine_in',
  stationName: 'Tandoor',
  tableLabel: 'T7',
  areaName: 'Main Hall',
  covers: 4,
  captainName: 'Ravi',
  time: '20:14',
  date: '02-11-26',
  lines: [
    { qty: 2, name: 'Paneer Tikka', course: 1, addons: [{ name: 'Mild', qty: 1 }], note: 'less spicy' },
    { qty: 1, name: 'Dal Makhani', course: 2, addons: [] },
  ],
};

const parsed = (text: string): KotDesign => {
  const r = parseKotDesign(text);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.design;
};

describe('parseKotDesign', () => {
  it('reads quickPOS KOT designs as they are, and the DinePOS example', () => {
    for (const f of ['quickpos-station.tiffinkot', 'fine-dine-station.tiffinkot']) expect(parseKotDesign(designFile(f)).ok, f).toBe(true);
  });

  it('needs exactly one items block', () => {
    const r = parseKotDesign(JSON.stringify({ format: 'tiffin-kot', version: 1, name: 'No dishes', blocks: [{ type: 'kot-title' }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toContain('exactly one "items" block');
  });

  it('refuses a bill design and unknown placeholders', () => {
    expect(parseKotDesign(designFile('fine-dine.tiffinreceipt')).ok).toBe(false);
    const r = parseKotDesign(JSON.stringify({ format: 'tiffin-kot', version: 1, name: 'X', blocks: [{ type: 'items' }, { type: 'text', text: '{{chef.mood}}' }] }));
    expect(r.ok).toBe(false);
  });
});

describe('renderKotDesign', () => {
  it('prints the fine-dine example: station, KOT number, table, courses', () => {
    const { preview } = renderKotDesign(parsed(designFile('fine-dine-station.tiffinkot')), ticket, { paper: 80, outletName: 'Spice Garden' });
    expect(preview).toContain('KOT 0042');
    expect(preview).toContain('TABLE T7');
    expect(preview).toMatch(/DINE-IN\s+Covers 4/);
    expect(preview).toContain('Course 2');
    expect(preview).toContain('! less spicy');
    expect(preview).toMatch(/Items 2\s+Qty 3/);
  });

  it('a quickPOS design leaves out its empty token line, and change slips keep their marks and reason', () => {
    const d = parsed(designFile('quickpos-station.tiffinkot'));
    const normal = renderKotDesign(d, ticket, { paper: 80, outletName: 'Spice Garden' }).preview;
    expect(normal).toContain('Spice Garden');
    expect(normal).not.toContain('TOKEN');
    const slip = renderKotDesign(d, { ...ticket, kind: 'cancel', forKotNo: 41, reason: 'Guest left', duplicate: true }, { paper: 58, outletName: 'Spice Garden' }).preview;
    expect(slip).toContain('CANCELLED KOT');
    expect(slip).toContain('Changes KOT 0041');
    expect(slip).toContain('** DUPLICATE **');
    expect(slip).toContain('Reason: Guest left');
  });

  it('without a kot-title block the marks print at the top', () => {
    const d = parsed(JSON.stringify({ format: 'tiffin-kot', version: 1, name: 'Bare', blocks: [{ type: 'items' }] }));
    expect(renderKotDesign(d, ticket, { paper: 80, outletName: 'X' }).preview.split('\n')[0]!.trim()).toBe('KOT 0042');
  });
});

describe('renderKot switches (Settings › Kitchen › KOT design)', () => {
  it('the default switches print the standard ticket', () => {
    expect(renderKot(ticket, { paper: 80, display: null }).preview).toBe(renderKot(ticket, { paper: 80 }).preview);
  });

  it('header line, restaurant name, item count; captain, time, covers and notes hidden', () => {
    const { preview } = renderKot(ticket, {
      paper: 80,
      outletName: 'Spice Garden',
      display: { itemSize: 'normal', showOutletName: true, headerLine: 'Kitchen copy', showOrderType: false, showTable: true, showCovers: false, showCaptain: false, showTime: false, showCourses: false, showAddons: false, showNotes: false, showItemCount: true },
    });
    expect(preview.split('\n').slice(0, 2).map((l) => l.trim())).toEqual(['Kitchen copy', 'Spice Garden']);
    expect(preview).not.toContain('DINE-IN');
    expect(preview).not.toContain('Covers');
    expect(preview).not.toContain('Captain');
    expect(preview).not.toContain('20:14');
    expect(preview).not.toContain('Course 2');
    expect(preview).not.toContain('Mild');
    expect(preview).not.toContain('less spicy');
    expect(preview).toMatch(/Items 2\s+Qty 3/);
  });

  it('big dish lines use double width (fewer characters a line)', () => {
    const long: KotTicket = { ...ticket, lines: [{ qty: 1, name: 'Murgh Malai Tikka with Mint Chutney', course: 1, addons: [] }] };
    const big = renderKot(long, { paper: 58, display: { ...defaults(), itemSize: 'big' } }).preview;
    const dishLines = big.split('\n').filter((l) => /Murgh|Mint|Chutney|Tikka/.test(l));
    expect(dishLines.length).toBeGreaterThan(1);
    for (const l of dishLines) expect(l.length).toBeLessThanOrEqual(16);
  });
});

function defaults() {
  return { itemSize: 'normal' as const, showOutletName: false, headerLine: '', showOrderType: true, showTable: true, showCovers: true, showCaptain: true, showTime: true, showCourses: true, showAddons: true, showNotes: true, showItemCount: false };
}
