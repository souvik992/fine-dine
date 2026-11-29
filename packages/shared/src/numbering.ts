// Invoice numbering (docs/08-billing-gst.md "Numbering"). Decided 2026-11-02: the invoice date and financial
// year come from the calendar date of printing in the outlet time zone, not the business date.
import { localDate } from './time.js';

/** GST invoice numbers may have at most 16 characters (confirm with the outlet's CA). */
export const MAX_BILL_NO_LENGTH = 16;
export const DEFAULT_BILL_PREFIX = 'B';
export const BILL_PREFIX_RE = /^[A-Z0-9]{1,3}$/;

/**
 * How bill numbers are written (Settings › Outlet & bills; product owner 2026-11-30: presets, not free templates).
 * Every style keeps to GST rule 46(b): letters, digits, "-" and "/" only, at most 16 characters, one series per
 * financial year. The counter is the same whatever the style (gap-free per financial year), so changing the style
 * mid-year continues the count; bills already printed keep the number they were printed with.
 */
export const BILL_NUMBER_STYLES = ['slash', 'dash', 'compact', 'noyear'] as const;
export type BillNumberStyle = (typeof BILL_NUMBER_STYLES)[number];
export interface BillNumberFormat {
  style: BillNumberStyle;
  /** The counter is padded with zeros to at least this many digits (4 to 8). */
  digits: number;
}
export const DEFAULT_BILL_NUMBER_FORMAT: BillNumberFormat = { style: 'slash', digits: 6 };
export const BILL_NUMBER_STYLE_LABEL: Record<BillNumberStyle, string> = {
  slash: 'Prefix / year / number',
  dash: 'Prefix - year - number',
  compact: 'All joined up',
  noyear: 'Prefix / number (no year)',
};

/** The number in the chosen style, with `counter` as the counter part (digits, or e.g. "SAMPLE"). No checks. */
export function billNoPattern(prefix: string, fy: string, counter: string, style: BillNumberStyle): string {
  const fy4 = fy.replace('-', ''); // "26-27" → "2627"
  switch (style) {
    case 'dash':
      return `${prefix}-${fy4}-${counter}`;
    case 'compact':
      return `${prefix}${fy4}${counter}`;
    case 'noyear':
      return `${prefix}/${counter}`;
    case 'slash':
      return `${prefix}/${fy}/${counter}`;
  }
}

/** The longest number this prefix and format can give before the counter outgrows its digits (for checks). */
export function billNoLongest(prefix: string, fmt: BillNumberFormat): number {
  return billNoPattern(prefix, '26-27', '9'.repeat(fmt.digits), fmt.style).length;
}

/** Why this prefix and format cannot be used (over 16 characters at the full count), or null. */
export function billNumberProblem(prefix: string, fmt: BillNumberFormat): string | null {
  const n = billNoLongest(prefix, fmt);
  return n > MAX_BILL_NO_LENGTH ? `Bill numbers would be ${n} characters long; GST allows ${MAX_BILL_NO_LENGTH}. Use fewer digits or a shorter prefix.` : null;
}

/** Indian financial year (1 April – 31 March) of a `YYYY-MM-DD` date, e.g. "2027-03-31" → "26-27". */
export function financialYearOf(date: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  if (!m) throw new RangeError(`not a YYYY-MM-DD date: "${date}"`);
  const year = Number(m[1]);
  const start = Number(m[2]) >= 4 ? year : year - 1;
  const yy = (n: number) => String(n % 100).padStart(2, '0');
  return `${yy(start)}-${yy(start + 1)}`;
}

/** Financial year of an instant in the outlet's time zone. */
export function financialYearAt(at: Date, timeZone: string): string {
  return financialYearOf(localDate(at, timeZone));
}

/** "B/26-27/000123" (or the outlet's style). Throws if the prefix or number would break the 16-character limit. */
export function formatBillNo(prefix: string, fy: string, seq: number, fmt: BillNumberFormat = DEFAULT_BILL_NUMBER_FORMAT): string {
  if (!BILL_PREFIX_RE.test(prefix)) throw new RangeError(`bill prefix must be 1 to 3 capital letters or digits, got "${prefix}"`);
  if (!/^\d{2}-\d{2}$/.test(fy)) throw new RangeError(`not a financial year: "${fy}"`);
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > 99_999_999) throw new RangeError('bill number out of range (1..99999999)');
  // a counter past its digits just grows (never cut short, so numbers stay unique); the length check below still holds
  const no = billNoPattern(prefix, fy, String(seq).padStart(fmt.digits, '0'), fmt.style);
  if (no.length > MAX_BILL_NO_LENGTH) throw new RangeError(`bill number "${no}" exceeds ${MAX_BILL_NO_LENGTH} characters`);
  return no;
}
