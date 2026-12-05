// Settings › Customers: people who gave a name or mobile on an order, built from the orders (no customer table).

/** One customer, grouped by mobile number (or by name when no mobile was given). Money in paise. */
export interface CustomerView {
  /** Stable key of the group: `m:<digits>` for a mobile, `n:<lower-case name>` for a name only. */
  key: string;
  /** The name given most recently (null if they only gave a mobile). */
  name: string | null;
  /** The mobile as typed most recently (null if they only gave a name). */
  phone: string | null;
  /** The last delivery address given, if any. */
  address: string | null;
  /** The last GSTIN typed on one of their bills, if any. */
  gstin: string | null;
  /** Orders that were not voided or merged into another. */
  orders: number;
  /** Total of their printed and settled bills (not voided or reprinted copies). */
  spentPaise: number;
  /** ISO time of their first and latest order. */
  firstVisit: string;
  lastVisit: string;
  /** Loyalty points they have now (0 without a mobile number). */
  points: number;
  /** Type of their latest order. */
  lastType: 'dine_in' | 'takeaway' | 'delivery' | 'online';
}

export interface CustomerList {
  customers: CustomerView[];
  /** How many customers matched (the list stops at the limit). */
  total: number;
}

/**
 * The digits that identify a mobile number, so "+91 98450-12345", "09845012345" and "9845012345" are one person.
 * An Indian number loses its 91 / 0 prefix; any other number keeps all its digits. Null when there are no digits.
 */
export function phoneDigits(phone: string | null | undefined): string | null {
  let d = (phone ?? '').replace(/\D/g, '');
  if (d.length > 10) {
    const prefix = ['0091', '091', '91', '0'].find((p) => d.startsWith(p) && d.length - p.length === 10);
    if (prefix) d = d.slice(prefix.length);
  }
  return d || null;
}

/** The group key for an order's customer, or null when it has neither a name nor a mobile. */
export function customerKey(name: string | null | undefined, phone: string | null | undefined): string | null {
  const digits = phoneDigits(phone);
  if (digits) return `m:${digits}`;
  const n = (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return n ? `n:${n}` : null;
}
