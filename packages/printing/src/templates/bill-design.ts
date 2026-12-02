// Uploaded bill designs (Settings › Bill design › Bill template), ported from quickPOS's receipt designs.
//
// A design file is JSON: { "format": "tiffin-receipt", "version": 1, "name": ..., "blocks": [...] }, the same files
// quickPOS reads (extension .tiffinreceipt), so a shop's quickPOS design works here. DinePOS adds fine-dine
// placeholders (table, area, covers, captain, order type) and a "service-charge" totals row.
//
// A design can only arrange figures the server already computed with calculateBill: it cannot run code, add, round
// or tax anything. It must keep what a GST bill needs (title, number, date, GSTIN, items, GST, total), and the
// renderer always adds the safety marks (SAMPLE, VOID, DUPLICATE, Part n of m) and the feed and cut.
// Reference and examples: docs/print-designs.md and docs/print-designs/.
import { EscPos, sanitize, wrapText, type PaperWidth } from '../escpos.js';
import { halfPercent, money as plainMoney, percent } from '../layout.js';
import { upiUri, type BillDocLine, type BillDocument, type BillLogoBits } from './bill.js';

export const BILL_DESIGN_EXT = '.tiffinreceipt';
export const MAX_BILL_DESIGN_BYTES = 64 * 1024;

type Align = 'left' | 'center' | 'right';
type Size = 'normal' | 'tall' | 'wide' | 'big';
interface Style {
  align?: Align;
  bold?: boolean;
  size?: Size;
  if?: string;
}
export type ItemField = 'sno' | 'name' | 'qty' | 'rate' | 'amount' | 'hsn' | 'gst';
export type TotalRow = 'subtotal' | 'discount' | 'service-charge' | 'taxable' | 'gst' | 'cess' | 'roundoff' | 'tax-total' | 'total-qty';
interface Column {
  field: ItemField;
  label?: string;
  width?: number | '*';
  align?: 'left' | 'right';
  decimals?: number;
}
interface InfoColumn {
  label: string;
  value: string;
}

export type BillBlock =
  | ({ type: 'text'; text: string } & Style)
  | ({ type: 'field'; label: string; value: string } & Style)
  | { type: 'rule'; char?: string }
  | { type: 'blank'; lines?: number }
  | ({ type: 'doc-title' } & Style)
  | { type: 'items'; columns: Column[]; header?: boolean; modifiers?: boolean; notes?: boolean }
  | { type: 'totals'; rows: Array<TotalRow | { row: TotalRow; label: string }> }
  | ({ type: 'grand-total'; label?: string; refundLabel?: string } & Style)
  | { type: 'tax-table' }
  | { type: 'payments'; change?: boolean }
  | ({ type: 'qr'; data: string; size?: number } & Pick<Style, 'align' | 'if'>)
  | ({ type: 'footer' } & Style)
  | { type: 'logo' }
  | { type: 'info-table'; columns: InfoColumn[]; rule?: boolean };

export interface BillDesign {
  format: 'tiffin-receipt';
  version: 1;
  name: string;
  description?: string;
  money?: { symbol?: string };
  blocks: BillBlock[];
}

export type DesignParseResult<T> = { ok: true; design: T } | { ok: false; errors: string[] };

/** Placeholders a bill design may use, with what each prints. The first group is quickPOS's; the rest are DinePOS's. */
export const BILL_PLACEHOLDERS: Record<string, string> = {
  'outlet.name': 'Restaurant name',
  'outlet.address': 'Address (its lines kept)',
  'outlet.phone': 'Phone',
  'outlet.gstin': 'GSTIN',
  'outlet.fssai': 'FSSAI licence number',
  'invoice.no': 'Bill number',
  'invoice.date': 'Date and time (02-11-26 20:14)',
  'invoice.date-only': 'Date (02-11-26)',
  'invoice.time': 'Time (20:14)',
  'invoice.token': 'Takeaway / delivery ticket number',
  'invoice.against': 'Original bill number (empty in DinePOS)',
  'invoice.buyer-gstin': "Guest's GSTIN",
  'invoice.total': 'Bill total',
  'invoice.items': 'Number of item lines',
  'cashier.name': 'Cashier name',
  'customer.name': 'Guest name',
  'customer.phone': 'Guest phone',
  'order.channel': 'Online, or empty for dine-in, takeaway and delivery',
  'outlet.header': 'Header lines from Settings › Bill design',
  'table.label': 'Table (T7)',
  'table.area': 'Area of the table (Main Hall)',
  'order.covers': 'Covers',
  'captain.name': 'Captain',
  'order.type': 'Dine-in, Takeaway, Delivery or Online',
  'order.ref': 'Online order number or takeaway ticket (W-1042 - DELIVERY)',
  'customer.address': 'Delivery address',
  'bill.part': 'Part 1 of 2 (split bills)',
};

const PH = /\{\{\s*([a-z][a-z0-9.-]*)\s*\}\}/g;
const SIZES = ['normal', 'tall', 'wide', 'big'];
const ALIGNS = ['left', 'center', 'right'];
const FIELDS: ItemField[] = ['sno', 'name', 'qty', 'rate', 'amount', 'hsn', 'gst'];
const TOTALS: TotalRow[] = ['subtotal', 'discount', 'service-charge', 'taxable', 'gst', 'cess', 'roundoff', 'tax-total', 'total-qty'];
const RULE_CHARS = ['-', '=', '*', '_', '.', '~', '#'];
const SYMBOLS = ['', 'Rs', 'Rs.', 'INR', '₹']; // thermal printers have no ₹ in text mode: it prints as "Rs"
const STYLE_KEYS = ['align', 'bold', 'size', 'if'];
const KEYS: Record<string, string[]> = {
  text: ['text', ...STYLE_KEYS],
  field: ['label', 'value', ...STYLE_KEYS],
  rule: ['char'],
  blank: ['lines'],
  'doc-title': STYLE_KEYS,
  items: ['columns', 'header', 'modifiers', 'notes'],
  totals: ['rows'],
  'grand-total': ['label', 'refundLabel', ...STYLE_KEYS],
  'tax-table': [],
  payments: ['change'],
  qr: ['data', 'size', 'align', 'if'],
  footer: STYLE_KEYS,
  logo: [],
  'info-table': ['columns', 'rule'],
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A file saved by Notepad may start with a byte order mark; JSON does not allow one. */
export const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** Reads JSON and the file's header; the shared first steps of bill and KOT designs. */
export function readDesignJson(text: string, opts: { format: string; what: string; maxBytes: number; topKeys: string[] }): { raw: Record<string, unknown>; errors: string[] } | { fail: string[] } {
  if (byteLength(text) > opts.maxBytes) return { fail: [`The file is too large (more than ${opts.maxBytes / 1024} KB). Is this the right file?`] };
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(text));
  } catch (e) {
    return { fail: [`This is not a ${opts.what} file (it is not valid JSON: ${(e as Error).message}).`] };
  }
  if (!isObj(raw) || raw.format !== opts.format) return { fail: [`This is not a ${opts.what} file ("format" must be "${opts.format}").`] };
  if (raw.version !== 1) return { fail: [`This ${opts.what} is version ${String(raw.version)}; DinePOS reads version 1.`] };
  const errors: string[] = [];
  for (const k of Object.keys(raw)) if (!opts.topKeys.includes(k)) errors.push(`Unknown setting "${k}" at the top of the file.`);
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 60) errors.push('"name" must be text of 1 to 60 characters.');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 300)) errors.push('"description" must be text of at most 300 characters.');
  return { raw, errors };
}

/** Checks the settings every block type shares (align, size, bold, if) and returns its label for messages. */
export function checkStyle(b: Record<string, unknown>, w: string, known: Record<string, string>, errors: string[]): void {
  if (b.align !== undefined && !(typeof b.align === 'string' && ALIGNS.includes(b.align))) errors.push(`${w}: "align" must be left, center or right.`);
  if (b.size !== undefined && b.type !== 'qr' && !(typeof b.size === 'string' && SIZES.includes(b.size))) errors.push(`${w}: "size" must be normal, tall, wide or big.`);
  if (b.bold !== undefined && typeof b.bold !== 'boolean') errors.push(`${w}: "bold" must be true or false.`);
  if (b.if !== undefined && !(typeof b.if === 'string' && b.if in known)) errors.push(`${w}: "if" must name a placeholder, for example "table.label".`);
  if (b.type === 'rule' && b.char !== undefined && !(typeof b.char === 'string' && RULE_CHARS.includes(b.char))) errors.push(`${w}: "char" must be one of ${RULE_CHARS.join(' ')}.`);
  if (b.type === 'blank' && b.lines !== undefined && !(Number.isInteger(b.lines) && (b.lines as number) >= 1 && (b.lines as number) <= 5)) errors.push(`${w}: "lines" must be 1 to 5.`);
}

/** Reads and checks a bill design file. Errors are plain sentences the shop (or whoever made the file) can act on. */
export function parseBillDesign(text: string): DesignParseResult<BillDesign> {
  const head = readDesignJson(text, { format: 'tiffin-receipt', what: 'bill design', maxBytes: MAX_BILL_DESIGN_BYTES, topKeys: ['format', 'version', 'name', 'description', 'money', 'blocks'] });
  if ('fail' in head) return { ok: false, errors: head.fail };
  const { raw, errors } = head;
  if (raw.money !== undefined) {
    if (!isObj(raw.money) || Object.keys(raw.money).some((k) => k !== 'symbol') || (raw.money.symbol !== undefined && !(typeof raw.money.symbol === 'string' && SYMBOLS.includes(raw.money.symbol)))) {
      errors.push(`"money" may only have "symbol", one of: ${SYMBOLS.map((s) => `"${s}"`).join(', ')}.`);
    }
  }
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0 || raw.blocks.length > 150) {
    errors.push('"blocks" must be a list of 1 to 150 blocks.');
    return { ok: false, errors };
  }

  const used = new Set<string>();
  const types = new Set<string>();
  let hasGst = false;
  const placeholders = (s: string, where: string) => {
    for (const m of s.matchAll(PH)) {
      if (!(m[1]! in BILL_PLACEHOLDERS)) errors.push(`${where}: unknown placeholder {{${m[1]}}}. Known ones: ${Object.keys(BILL_PLACEHOLDERS).join(', ')}.`);
      else used.add(m[1]!);
    }
  };
  const textOk = (v: unknown, max: number, where: string, what: string, allowEmpty = false): v is string => {
    if (typeof v !== 'string' || (!allowEmpty && v.trim() === '') || v.length > max) {
      errors.push(`${where}: "${what}" must be text of ${allowEmpty ? 0 : 1} to ${max} characters.`);
      return false;
    }
    return true;
  };

  (raw.blocks as unknown[]).forEach((b, i) => {
    const where = `Block ${i + 1}`;
    if (!isObj(b) || typeof b.type !== 'string' || !(b.type in KEYS)) {
      errors.push(`${where}: unknown block type ${isObj(b) ? JSON.stringify(b.type) : ''}. Known types: ${Object.keys(KEYS).join(', ')}.`);
      return;
    }
    const w = `${where} (${b.type})`;
    types.add(b.type);
    for (const k of Object.keys(b)) if (k !== 'type' && !KEYS[b.type]!.includes(k)) errors.push(`${w}: unknown setting "${k}".`);
    checkStyle(b, w, BILL_PLACEHOLDERS, errors);
    switch (b.type) {
      case 'text':
        if (textOk(b.text, 300, w, 'text')) placeholders(b.text, w);
        break;
      case 'field':
        if (textOk(b.label, 40, w, 'label', true)) placeholders(b.label, w);
        if (textOk(b.value, 200, w, 'value')) placeholders(b.value, w);
        break;
      case 'grand-total':
        if (b.label !== undefined) textOk(b.label, 30, w, 'label');
        if (b.refundLabel !== undefined) textOk(b.refundLabel, 30, w, 'refundLabel');
        break;
      case 'payments':
        if (b.change !== undefined && typeof b.change !== 'boolean') errors.push(`${w}: "change" must be true or false.`);
        break;
      case 'qr':
        if (textOk(b.data, 300, w, 'data') && b.data !== 'upi' && b.data !== 'whatsapp') placeholders(b.data, w);
        if (b.size !== undefined && !(Number.isInteger(b.size) && (b.size as number) >= 3 && (b.size as number) <= 8)) errors.push(`${w}: "size" must be 3 to 8.`);
        break;
      case 'tax-table':
        hasGst = true;
        break;
      case 'info-table':
        checkInfoTable(b, w, errors, textOk, placeholders);
        break;
      case 'totals':
        if (checkTotals(b, w, errors)) hasGst = true;
        break;
      case 'items':
        checkItems(b, w, errors);
        break;
    }
  });

  // What a GST bill must show. The renderer cannot add these in the right place, so a design without them is refused.
  const missing: string[] = [];
  if (!types.has('doc-title')) missing.push('a "doc-title" block (prints TAX INVOICE, and SAMPLE / VOID / DUPLICATE when they apply)');
  if (!used.has('invoice.no')) missing.push('the bill number {{invoice.no}}');
  if (!used.has('invoice.date') && !used.has('invoice.date-only')) missing.push('the date {{invoice.date}} or {{invoice.date-only}}');
  if (!used.has('outlet.gstin')) missing.push("the restaurant's GSTIN {{outlet.gstin}} (left out automatically when there is none)");
  if (!types.has('items')) missing.push('an "items" block');
  if (!hasGst) missing.push('the GST amounts (a "tax-table" block, or "gst" in a "totals" block)');
  if (!types.has('grand-total')) missing.push('a "grand-total" block');
  if (missing.length) errors.push(`A GST bill must show: ${missing.join('; ')}.`);

  return errors.length ? { ok: false, errors } : { ok: true, design: raw as unknown as BillDesign };
}

function checkInfoTable(
  b: Record<string, unknown>,
  w: string,
  errors: string[],
  textOk: (v: unknown, max: number, where: string, what: string) => v is string,
  placeholders: (s: string, where: string) => void,
): void {
  if (!Array.isArray(b.columns) || b.columns.length < 2 || b.columns.length > 6) {
    errors.push(`${w}: "columns" must be a list of 2 to 6 columns like {"label": "Bill No", "value": "{{invoice.no}}"}.`);
    return;
  }
  for (const c of b.columns as unknown[]) {
    if (!isObj(c) || Object.keys(c).some((k) => k !== 'label' && k !== 'value')) {
      errors.push(`${w}: each column has only "label" and "value".`);
      continue;
    }
    if (textOk(c.label, 20, w, 'label')) placeholders(c.label, w);
    if (textOk(c.value, 60, w, 'value')) placeholders(c.value, w);
  }
  if (b.rule !== undefined && typeof b.rule !== 'boolean') errors.push(`${w}: "rule" must be true or false.`);
}

/** True when the rows include the GST amounts. */
function checkTotals(b: Record<string, unknown>, w: string, errors: string[]): boolean {
  if (!Array.isArray(b.rows) || b.rows.length === 0 || b.rows.length > 10) {
    errors.push(`${w}: "rows" must be a list of 1 to 10 of: ${TOTALS.join(', ')}.`);
    return false;
  }
  let gst = false;
  for (const r of b.rows as unknown[]) {
    const row = isObj(r) ? r.row : r;
    if (!TOTALS.includes(row as TotalRow)) errors.push(`${w}: unknown total row ${JSON.stringify(row)}. Known: ${TOTALS.join(', ')}.`);
    if (isObj(r) && (Object.keys(r).some((k) => k !== 'row' && k !== 'label') || typeof r.label !== 'string' || !r.label.trim() || r.label.length > 30)) {
      errors.push(`${w}: a total row with a label looks like {"row": "subtotal", "label": "Sub Total"} (label up to 30 characters).`);
    }
    if (row === 'gst' || row === 'tax-total') gst = true;
  }
  return gst;
}

function checkItems(b: Record<string, unknown>, w: string, errors: string[]): void {
  if (!Array.isArray(b.columns) || b.columns.length === 0 || b.columns.length > 7) {
    errors.push(`${w}: "columns" must be a list of 1 to 7 columns.`);
    return;
  }
  let flex = 0;
  let hasName = false;
  let hasAmount = false;
  for (const c of b.columns as unknown[]) {
    if (!isObj(c) || !FIELDS.includes(c.field as ItemField)) {
      errors.push(`${w}: each column needs "field", one of: ${FIELDS.join(', ')}.`);
      continue;
    }
    for (const k of Object.keys(c)) if (!['field', 'label', 'width', 'align', 'decimals'].includes(k)) errors.push(`${w}: unknown column setting "${k}".`);
    if (c.label !== undefined && (typeof c.label !== 'string' || c.label.length > 20)) errors.push(`${w}: column "label" must be text of at most 20 characters.`);
    if (c.width === '*') flex++;
    else if (c.width !== undefined && !(Number.isInteger(c.width) && (c.width as number) >= 2 && (c.width as number) <= 30)) errors.push(`${w}: column "width" must be 2 to 30 characters, or "*" for the column that takes the rest.`);
    if (c.align !== undefined && c.align !== 'left' && c.align !== 'right') errors.push(`${w}: column "align" must be left or right.`);
    if (c.decimals !== undefined && (c.field !== 'qty' || !(Number.isInteger(c.decimals) && (c.decimals as number) >= 0 && (c.decimals as number) <= 3))) errors.push(`${w}: "decimals" (0 to 3) is only for the "qty" column.`);
    if (c.field === 'name') hasName = true;
    if (c.field === 'amount') hasAmount = true;
  }
  if (flex > 1) errors.push(`${w}: only one column can have width "*".`);
  if (!hasName || !hasAmount) errors.push(`${w}: the item table must show the item "name" and its "amount".`);
  for (const k of ['header', 'modifiers', 'notes']) if (b[k] !== undefined && typeof b[k] !== 'boolean') errors.push(`${w}: "${k}" must be true or false.`);
}

// ---------------------------------------------------------------- rendering

const ORDER_TYPE: Record<BillDocument['orderType'], string> = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', online: 'Online' };

/** Text helpers bound to one ticket: fill placeholders, skip lines whose placeholders are all empty, apply a style. */
export function designWriter(p: EscPos, values: Record<string, string>) {
  const fill = (s: string) => s.replace(PH, (_, k: string) => values[k] ?? '');
  // "FSSAI: {{outlet.fssai}}" is left out when there is no FSSAI number
  const empty = (s: string) => {
    const names = [...s.matchAll(PH)].map((m) => m[1]!);
    return names.length > 0 && names.every((k) => !values[k]);
  };
  const aligned = (s: string, align: Align = 'left') => {
    for (const part of s.split('\n')) {
      if (align === 'center') p.center(part);
      else if (align === 'right') p.right(part);
      else p.wrapped(part);
    }
  };
  const styled = (s: Style, body: () => void) => {
    if (s.if && !values[s.if]) return;
    const [w, h] = s.size === 'big' ? [2, 2] : s.size === 'tall' ? [1, 2] : s.size === 'wide' ? [2, 1] : [1, 1];
    if (w !== 1 || h !== 1) p.size(w as 1 | 2, h as 1 | 2);
    if (s.bold) p.bold(true);
    body();
    if (s.bold) p.bold(false);
    if (w !== 1 || h !== 1) p.size(1, 1);
  };
  const field = (b: { label: string; value: string } & Style) => {
    if (empty(b.value)) return;
    styled(b, () => {
      const label = empty(b.label) ? '' : fill(b.label);
      const value = fill(b.value).replace(/\n/g, ', ');
      if (!label) aligned(value, b.align ?? 'left');
      else if (sanitize(label).length + sanitize(value).length + 1 > p.width()) {
        p.wrapped(label);
        p.right(value);
      } else p.twoCol(label, value);
    });
  };
  return { fill, empty, aligned, styled, field };
}

function billValues(d: BillDocument, money: (v: number) => string): Record<string, string> {
  return {
    'outlet.name': d.outlet.name,
    'outlet.address': d.outlet.addressLines.join('\n'),
    'outlet.phone': d.outlet.phone ?? '',
    'outlet.gstin': d.outlet.gstin ?? '',
    'outlet.fssai': d.outlet.fssai ?? '',
    'outlet.header': (d.display?.headerLines ?? []).join('\n'),
    'invoice.no': d.billNo,
    'invoice.date': `${d.date} ${d.time}`,
    'invoice.date-only': d.date,
    'invoice.time': d.time,
    'invoice.token': d.orderType === 'takeaway' || d.orderType === 'delivery' ? (d.orderRef?.match(/#(\d+)/)?.[1] ?? '') : '',
    'invoice.against': '',
    'invoice.buyer-gstin': d.customer?.gstin ?? '',
    'invoice.total': money(d.breakup.total),
    'invoice.items': String(d.lines.length),
    'cashier.name': d.cashierName ?? '',
    'customer.name': d.customer?.name ?? '',
    'customer.phone': d.customer?.phone ?? '',
    'customer.address': d.customer?.address ?? '',
    'order.channel': d.orderType === 'online' ? 'Online' : '',
    'table.label': d.tableLabel ?? '',
    'table.area': d.tableLabel ? (d.areaName ?? '') : '',
    'order.covers': d.covers ? String(d.covers) : '',
    'captain.name': d.captainName ?? '',
    'order.type': ORDER_TYPE[d.orderType],
    'order.ref': d.orderRef ?? '',
    'bill.part': d.part && d.part.of > 1 ? `Part ${d.part.no} of ${d.part.of}` : '',
  };
}

/**
 * Prints a bill with an uploaded design. The figures all come from the document (calculateBill on the server);
 * the safety marks print at the doc-title block and again at the bottom where the standard bill has them.
 */
export function renderBillDesign(t: BillDesign, d: BillDocument, opts: { paper: PaperWidth; feed?: number; logo?: BillLogoBits | null }): { bytes: Uint8Array; preview: string } {
  const p = new EscPos(opts.paper).init();
  const sym = t.money?.symbol ?? '';
  const money = (v: number) => (sym ? `${sym} ` : '') + plainMoney(v);
  const signed = (v: number) => (v < 0 ? '-' : '+') + money(Math.abs(v));
  const values = billValues(d, money);
  const out = designWriter(p, values);
  const b = d.breakup;
  const qr = (data: string, label: string, size?: number) => {
    if (sanitize(data).length <= 400) p.qr(data, label, size ?? 6);
  };
  const whatsapp = (size?: number) => {
    if (!d.whatsappQr || d.voided) return;
    p.center('Get this bill on WhatsApp');
    qr(d.whatsappQr.url, 'WhatsApp QR', size);
  };

  for (const blk of t.blocks) {
    switch (blk.type) {
      case 'text':
        if (!out.empty(blk.text)) out.styled(blk, () => out.aligned(out.fill(blk.text), blk.align));
        break;
      case 'field':
        out.field(blk);
        break;
      case 'rule':
        p.rule(blk.char ?? '-');
        break;
      case 'blank':
        for (let i = 0; i < (blk.lines ?? 1); i++) p.line('');
        break;
      case 'doc-title':
        out.styled({ align: 'center', bold: true, ...blk }, () => {
          const a = blk.align ?? 'center';
          out.aligned(d.sample ? 'SAMPLE - NOT A BILL' : 'TAX INVOICE', a);
          if (d.voided) out.aligned('*** VOID ***', a);
          if (d.duplicate) out.aligned('*** DUPLICATE ***', a);
          if (d.part && d.part.of > 1) out.aligned(`Part ${d.part.no} of ${d.part.of}`, a);
        });
        break;
      case 'items':
        itemsTable(p, blk, d.lines, money);
        break;
      case 'logo':
        if (opts.logo && opts.logo.width <= p.cols * 12) p.logo(opts.logo.width, opts.logo.height, opts.logo.data);
        break;
      case 'info-table':
        infoTable(p, blk, out.fill);
        break;
      case 'totals':
        for (const r of blk.rows) totalRow(p, d, typeof r === 'string' ? r : r.row, typeof r === 'string' ? null : r.label, money, signed);
        break;
      case 'grand-total':
        out.styled({ size: 'tall', bold: true, ...blk }, () => p.twoCol(blk.label ?? 'TOTAL', money(b.total)));
        break;
      case 'tax-table':
        taxTable(p, d, money);
        break;
      case 'payments':
        break; // a bill prints before it is paid: there are no payments to show
      case 'qr':
        if (blk.if && !values[blk.if]) break;
        if (blk.data === 'whatsapp') whatsapp(blk.size);
        else if (blk.data === 'upi') {
          // never ask for money on a void or a sample
          if (d.upi && b.total > 0 && !d.voided) {
            p.center('Scan to pay with any UPI app');
            qr(upiUri(d.upi.vpa, d.upi.payeeName, b.total, `Bill ${d.billNo}`), 'UPI QR', blk.size);
          }
        } else if (!out.empty(blk.data)) qr(out.fill(blk.data), 'QR code', blk.size);
        break;
      case 'footer':
        for (const f of d.outlet.footerLines ?? []) out.styled(blk, () => out.aligned(f, blk.align ?? 'center'));
        break;
    }
  }
  // a design without its own WhatsApp QR block gets it at the bottom (when Settings › Bill design has it on)
  if (!t.blocks.some((x) => x.type === 'qr' && x.data === 'whatsapp')) whatsapp();
  if (d.sample) p.bold(true).center('*** SAMPLE - NOT A BILL ***').bold(false);
  if (d.voided) {
    p.bold(true).center('*** VOID ***').bold(false);
    p.center(`Voided ${d.voided.at}`);
    p.wrapped(`Reason: ${d.voided.reason}`);
  }
  p.feed(opts.feed ?? 3).cut();
  return { bytes: p.bytes(), preview: p.preview() };
}

function totalRow(p: EscPos, d: BillDocument, row: TotalRow, label: string | null, money: (v: number) => string, signed: (v: number) => string): void {
  const b = d.breakup;
  switch (row) {
    case 'subtotal':
      p.twoCol(label ?? 'Subtotal', money(b.subtotal));
      break;
    case 'discount':
      if (b.discount > 0) p.twoCol(label ?? `Discount${d.discountReason ? ` (${d.discountReason})` : ''}`, `-${money(b.discount)}`);
      break;
    case 'service-charge':
      if (b.serviceCharge > 0) p.twoCol(label ?? `Service charge${d.serviceChargeBp ? ` @${percent(d.serviceChargeBp)}%` : ''}`, money(b.serviceCharge));
      break;
    case 'taxable':
      p.twoCol(label ?? 'Taxable value', money(b.taxable));
      break;
    case 'gst':
      for (const g of b.taxGroups) {
        if (g.tax === 0) continue;
        if (d.interState) p.twoCol(`IGST @${percent(g.rateBp)}%`, money(g.igst));
        else {
          p.twoCol(`CGST @${halfPercent(g.rateBp)}%`, money(g.cgst));
          p.twoCol(`SGST @${halfPercent(g.rateBp)}%`, money(g.sgst));
        }
      }
      if (b.pricingMode === 'inclusive') p.line('(Prices include GST)');
      break;
    case 'cess':
      break; // DinePOS bills carry no cess
    case 'roundoff':
      if (b.roundOff !== 0) p.twoCol(label ?? 'Round off', signed(b.roundOff));
      break;
    case 'tax-total':
      p.twoCol(label ?? 'Total GST', money(b.totalTax));
      break;
    case 'total-qty':
      p.twoCol(label ?? 'Total quantity', String(d.lines.reduce((s, l) => s + l.qty, 0)));
      break;
  }
}

/** Labels on one line, values under them ("Bill No  Table  Date  Time"). When it does not fit, one "label  value" line each. */
function infoTable(p: EscPos, b: Extract<BillBlock, { type: 'info-table' }>, fill: (s: string) => string): void {
  const cols = b.columns.map((c) => ({ label: sanitize(fill(c.label)), value: sanitize(fill(c.value).replace(/\n/g, ' ')) }));
  const widths = cols.map((c) => Math.max(c.label.length, c.value.length));
  const room = p.width() - widths.reduce((s, w) => s + w, 0);
  if (room < cols.length - 1) {
    for (const c of cols) if (c.value) p.twoCol(c.label, c.value);
    return;
  }
  const gap = Math.floor(room / (cols.length - 1));
  const extra = room - gap * (cols.length - 1);
  const row = (vals: string[]) => p.line(vals.map((v, i) => (i === vals.length - 1 ? v.padStart(widths[i]! + extra) : v.padEnd(widths[i]! + gap))).join(''));
  row(cols.map((c) => c.label));
  if (b.rule ?? true) p.rule('-');
  row(cols.map((c) => c.value));
}

const pad = (s: string, w: number, right: boolean) => (right ? s.padStart(w) : s.padEnd(w));

/**
 * A table that always fits: fixed columns grow to their widest value; the "*" column (the name) takes the rest.
 * When the name would get fewer than 12 characters, each item prints on two lines: name, then the numbers.
 */
function itemsTable(p: EscPos, b: Extract<BillBlock, { type: 'items' }>, lines: BillDocLine[], money: (v: number) => string): void {
  const qtyDecimals = b.columns.find((c) => c.field === 'qty')?.decimals;
  const cell = (f: ItemField, l: BillDocLine, i: number): string => {
    switch (f) {
      case 'sno':
        return String(i + 1);
      case 'name':
        return l.name;
      case 'qty':
        return l.qtyText ?? (qtyDecimals ? `${l.qty}.${'0'.repeat(qtyDecimals)}` : String(l.qty));
      case 'rate':
        return money(l.unitPricePaise);
      case 'amount':
        return money(l.amountPaise);
      case 'hsn':
        return '';
      case 'gst':
        return l.taxRateBp !== undefined ? `${percent(l.taxRateBp)}%` : '';
    }
  };
  const defaults: Record<ItemField, string> = { sno: '#', name: 'Item', qty: 'Qty', rate: 'Rate', amount: 'Amount', hsn: 'HSN', gst: 'GST' };
  const columns = b.columns.map((c) => ({ ...c, label: sanitize(c.label ?? defaults[c.field]), right: c.align ? c.align === 'right' : c.field !== 'name' && c.field !== 'hsn' }));
  const starred = columns.findIndex((c) => c.width === '*');
  const flexIdx = Math.max(0, starred >= 0 ? starred : columns.findIndex((c) => c.field === 'name'));
  const widths = columns.map((c, i) =>
    i === flexIdx ? 0 : Math.max(typeof c.width === 'number' ? c.width : 0, b.header === false ? 0 : c.label.length, ...lines.map((l, j) => sanitize(cell(c.field, l, j)).length)),
  );
  const flex = p.width() - widths.reduce((s, w, i) => (i === flexIdx ? s : s + w + 1), 0);
  const stacked = flex < 12; // a name column narrower than 12 characters is hard to read
  const others = (vals: string[]) =>
    vals
      .map((v, i) => [v, i] as const)
      .filter(([, i]) => i !== flexIdx)
      .map(([v, i]) => pad(sanitize(v), widths[i]!, columns[i]!.right))
      .join(' ');
  const row = (vals: string[]) => {
    if (stacked) {
      if (vals[flexIdx]) p.wrapped(vals[flexIdx]);
      p.right(others(vals));
      return;
    }
    const parts = wrapText(vals[flexIdx] ?? '', flex);
    p.line(vals.map((v, i) => (i === flexIdx ? (parts[0] ?? '').padEnd(flex) : pad(sanitize(v), widths[i]!, columns[i]!.right))).join(' ').trimEnd());
    const indent = widths.slice(0, flexIdx).reduce((s, w) => s + w + 1, 0);
    for (const part of parts.slice(1)) p.line(' '.repeat(indent) + part);
  };
  if (b.header !== false) {
    p.bold(true);
    row(columns.map((c) => c.label));
    p.bold(false).rule('-');
  }
  lines.forEach((l, i) => {
    row(columns.map((c) => cell(c.field, l, i)));
    for (const dish of l.includes ?? []) p.wrapped(`- ${dish}`, 2);
    if (b.modifiers !== false) for (const a of l.addons ?? []) p.twoCol(`  + ${a.qty > 1 ? `${a.qty} x ` : ''}${a.name}`, a.amountPaise ? money(a.amountPaise) : '');
  });
}

function taxTable(p: EscPos, d: BillDocument, money: (v: number) => string): void {
  const rows = d.breakup.taxGroups.filter((g) => g.tax > 0);
  if (!rows.length) return;
  const igst = Boolean(d.interState);
  const head = igst ? ['GST', 'Taxable', 'IGST'] : ['GST', 'Taxable', 'CGST', 'SGST'];
  const body = rows.map((r) => (igst ? [`${percent(r.rateBp)}%`, money(r.taxable), money(r.igst)] : [`${percent(r.rateBp)}%`, money(r.taxable), money(r.cgst), money(r.sgst)]).map(sanitize));
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((x) => x[i]!.length)));
  const total = widths.reduce((s, w) => s + w, 0) + widths.length - 1;
  if (total > p.width()) {
    // too narrow for a table: one block per rate
    for (const r of rows) {
      p.line(`GST ${percent(r.rateBp)}% on ${money(r.taxable)}`);
      if (igst) p.twoCol('  IGST', money(r.igst));
      else {
        p.twoCol('  CGST', money(r.cgst));
        p.twoCol('  SGST', money(r.sgst));
      }
    }
  } else {
    const gap = ' '.repeat(Math.max(1, Math.min(4, Math.floor((p.width() - total + widths.length - 1) / (widths.length - 1)))));
    const line = (v: string[]) => p.line(v.map((x, i) => (i === 0 ? x.padEnd(widths[i]!) : x.padStart(widths[i]!))).join(gap));
    line(head);
    for (const x of body) line(x);
  }
  if (d.breakup.pricingMode === 'inclusive') p.line('(Prices include GST)');
}
