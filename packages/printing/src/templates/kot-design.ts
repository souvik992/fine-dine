// Uploaded KOT designs (Settings › Kitchen › KOT design), ported from quickPOS's kitchen ticket designs.
//
// A design file is JSON: { "format": "tiffin-kot", "version": 1, "name": ..., "blocks": [...] }, the same files quickPOS
// reads (extension .tiffinkot). DinePOS adds fine-dine placeholders (table, area, covers, captain, ticket kind). A design
// can only arrange what the ticket already says; the renderer always prints the safety marks (MODIFIED / CANCELLED /
// MOVED KOT and its number, DUPLICATE, "Changes KOT n", the move notice and the reason) and the feed and cut.
// Reference and examples: docs/print-designs.md and docs/print-designs/.
import { EscPos, type PaperWidth } from '../escpos.js';
import { checkStyle, designWriter, readDesignJson, type DesignParseResult } from './bill-design.js';
import { KOT_ORDER_TYPE, KOT_TITLE, kotNumber, kotItems, type KotTicket } from './kot.js';

export const KOT_DESIGN_EXT = '.tiffinkot';
const MAX_BYTES = 32 * 1024;

type Align = 'left' | 'center' | 'right';
type Size = 'normal' | 'tall' | 'wide' | 'big';
interface Style {
  align?: Align;
  bold?: boolean;
  size?: Size;
  if?: string;
}

export type KotBlock =
  | ({ type: 'text'; text: string } & Style)
  | ({ type: 'field'; label: string; value: string } & Style)
  | { type: 'rule'; char?: string }
  | { type: 'blank'; lines?: number }
  | ({ type: 'kot-title' } & Style)
  | { type: 'items'; size?: Size; bold?: boolean; modifiers?: boolean; notes?: boolean };

export interface KotDesign {
  format: 'tiffin-kot';
  version: 1;
  name: string;
  description?: string;
  blocks: KotBlock[];
}

/** Placeholders a KOT design may use. The first group is quickPOS's; the rest are DinePOS's. */
export const KOT_PLACEHOLDERS: Record<string, string> = {
  'outlet.name': 'Restaurant name',
  'kot.token': 'Takeaway / delivery ticket number',
  'kot.station': 'Kitchen station',
  'kot.token-station': 'Ticket number and station ("12 | TANDOOR")',
  'kot.no': 'KOT number (0043)',
  'kot.date': 'Date and time (02-11-26 20:14)',
  'kot.date-only': 'Date (02-11-26)',
  'kot.time': 'Time (20:14)',
  'kot.items': 'Number of dish lines',
  'kot.qty': 'Total quantity',
  'order.no': 'Table, or the online / takeaway order number',
  'order.type': 'DINE-IN, TAKEAWAY, DELIVERY or ONLINE',
  'order.channel': 'Online, or empty',
  'order.note': 'Note for the whole order',
  'online.no': 'Online order number (W-1042 - DELIVERY)',
  'customer.name': 'Guest name (empty on DinePOS tickets)',
  'customer.phone': 'Guest phone (empty on DinePOS tickets)',
  'cashier.name': 'Captain who sent the ticket',
  'kot.kind': 'KOT, MODIFIED KOT, CANCELLED KOT or MOVED KOT',
  'table.label': 'Table (T7)',
  'table.area': 'Area of the table',
  'order.covers': 'Covers',
  'captain.name': 'Captain',
};

const STYLE = ['align', 'bold', 'size', 'if'];
const KEYS: Record<string, string[]> = {
  text: ['text', ...STYLE],
  field: ['label', 'value', ...STYLE],
  rule: ['char'],
  blank: ['lines'],
  'kot-title': STYLE,
  items: ['size', 'bold', 'modifiers', 'notes'],
};
const PH = /\{\{\s*([a-z][a-z0-9.-]*)\s*\}\}/g;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads and checks a KOT design file. Errors are plain sentences. */
export function parseKotDesign(text: string): DesignParseResult<KotDesign> {
  const head = readDesignJson(text, { format: 'tiffin-kot', what: 'KOT design', maxBytes: MAX_BYTES, topKeys: ['format', 'version', 'name', 'description', 'blocks'] });
  if ('fail' in head) return { ok: false, errors: head.fail };
  const { raw, errors } = head;
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0 || raw.blocks.length > 80) return { ok: false, errors: [...errors, '"blocks" must be a list of 1 to 80 blocks.'] };
  const placeholders = (s: string, where: string) => {
    for (const m of s.matchAll(PH)) if (!(m[1]! in KOT_PLACEHOLDERS)) errors.push(`${where}: unknown placeholder {{${m[1]}}}. Known ones: ${Object.keys(KOT_PLACEHOLDERS).join(', ')}.`);
  };
  const textOk = (v: unknown, max: number, where: string, what: string, allowEmpty = false): v is string => {
    if (typeof v !== 'string' || (!allowEmpty && !v.trim()) || v.length > max) {
      errors.push(`${where}: "${what}" must be text of ${allowEmpty ? 0 : 1} to ${max} characters.`);
      return false;
    }
    return true;
  };
  let items = 0;
  (raw.blocks as unknown[]).forEach((b, i) => {
    const where = `Block ${i + 1}`;
    if (!isObj(b) || typeof b.type !== 'string' || !(b.type in KEYS)) {
      errors.push(`${where}: unknown block type ${isObj(b) ? JSON.stringify(b.type) : ''}. Known types: ${Object.keys(KEYS).join(', ')}.`);
      return;
    }
    const w = `${where} (${b.type})`;
    for (const k of Object.keys(b)) if (k !== 'type' && !KEYS[b.type]!.includes(k)) errors.push(`${w}: unknown setting "${k}".`);
    checkStyle(b, w, KOT_PLACEHOLDERS, errors);
    if (b.type === 'text' && textOk(b.text, 200, w, 'text')) placeholders(b.text, w);
    if (b.type === 'field') {
      if (textOk(b.label, 60, w, 'label', true)) placeholders(b.label, w);
      if (textOk(b.value, 100, w, 'value')) placeholders(b.value, w);
    }
    if (b.type === 'items') {
      items++;
      for (const k of ['modifiers', 'notes']) if (b[k] !== undefined && typeof b[k] !== 'boolean') errors.push(`${w}: "${k}" must be true or false.`);
    }
  });
  if (items !== 1) errors.push('A KOT design needs exactly one "items" block (the kitchen must see what to make).');
  return errors.length ? { ok: false, errors } : { ok: true, design: raw as unknown as KotDesign };
}

function kotValues(t: KotTicket, outletName: string): Record<string, string> {
  const token = t.orderType === 'takeaway' || t.orderType === 'delivery' ? (t.orderRef?.match(/#(\d+)/)?.[1] ?? '') : '';
  const qty = t.lines.reduce((s, l) => s + Math.abs(l.qty), 0);
  return {
    'outlet.name': outletName,
    'kot.token': token,
    'kot.station': t.stationName,
    'kot.token-station': [token, t.stationName].filter(Boolean).join(' | '),
    'kot.no': kotNumber(t.kotNo),
    'kot.date': `${t.date} ${t.time}`,
    'kot.date-only': t.date,
    'kot.time': t.time,
    'kot.items': String(t.lines.length),
    'kot.qty': String(qty),
    'order.no': t.orderRef ?? (t.tableLabel ? `Table ${t.tableLabel}` : ''),
    'order.type': KOT_ORDER_TYPE[t.orderType],
    'order.channel': t.orderType === 'online' ? 'Online' : '',
    'order.note': t.orderNote ?? '',
    'online.no': t.orderType === 'online' ? (t.orderRef ?? '') : '',
    'customer.name': '',
    'customer.phone': '',
    'cashier.name': t.captainName ?? '',
    'kot.kind': KOT_TITLE[t.kind],
    'table.label': t.tableLabel ?? '',
    'table.area': t.tableLabel ? (t.areaName ?? '') : '',
    'order.covers': t.covers ? String(t.covers) : '',
    'captain.name': t.captainName ?? '',
  };
}

/** Prints a ticket with an uploaded design. The safety marks print at the kot-title block, or at the top without one. */
export function renderKotDesign(d: KotDesign, t: KotTicket, opts: { paper: PaperWidth; outletName: string; feed?: number }): { bytes: Uint8Array; preview: string } {
  const p = new EscPos(opts.paper).init();
  const out = designWriter(p, kotValues(t, opts.outletName));
  const marks = (s: Style) => {
    const a = s.align ?? 'center';
    if (t.duplicate) out.aligned('** DUPLICATE **', a);
    out.styled({ bold: true, size: 'big', ...s }, () => out.aligned(`${KOT_TITLE[t.kind]} ${kotNumber(t.kotNo)}`, a));
    if (t.forKotNo) p.bold(true).line(`Changes KOT ${kotNumber(t.forKotNo)}`).bold(false);
    if (t.notice) p.bold(true).size(1, 2).wrapped(t.notice).size(1, 1).bold(false);
  };
  if (!d.blocks.some((b) => b.type === 'kot-title')) marks({});
  for (const b of d.blocks) {
    switch (b.type) {
      case 'text':
        if (!out.empty(b.text)) out.styled(b, () => out.aligned(out.fill(b.text), b.align));
        break;
      case 'field':
        out.field(b);
        break;
      case 'rule':
        p.rule(b.char ?? '-');
        break;
      case 'blank':
        for (let i = 0; i < (b.lines ?? 1); i++) p.line('');
        break;
      case 'kot-title':
        marks(b);
        break;
      case 'items': {
        const size = b.size === 'big' ? 'big' : b.size === 'tall' || b.size === 'wide' ? 'tall' : 'normal';
        kotItems(p, t, { itemSize: size, bold: b.bold ?? true, showCourses: true, showAddons: b.modifiers !== false, showNotes: b.notes !== false });
        break;
      }
    }
  }
  if (t.reason) p.wrapped(`Reason: ${t.reason}`);
  p.feed(opts.feed ?? 3).cut();
  return { bytes: p.bytes(), preview: p.preview() };
}
