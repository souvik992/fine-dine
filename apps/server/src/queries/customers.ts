import { customerKey, phoneDigits, type CustomerList, type CustomerView } from '@dinepos/shared';
import type { Db } from '../db/connection.js';
import { loyaltyBalances } from '../commands/loyalty-support.js';

interface Row {
  type: CustomerView['lastType'];
  customer_name: string | null;
  customer_phone: string | null;
  delivery_address: string | null;
  opened_at: string;
  spent: number;
  gstin: string | null;
}

const blank = (s: string | null) => (s && s.trim() ? s.trim() : null);

/**
 * Settings › Customers: everybody who gave a name or mobile on an order, grouped by mobile (else by name),
 * latest visit first. `q` matches a part of the name (any case) or of the mobile's digits.
 */
export function listCustomers(db: Db, opts: { q?: string; limit?: number } = {}): CustomerList {
  const rows = db
    .prepare(
      `SELECT o.type, o.customer_name, o.customer_phone, o.delivery_address, o.opened_at,
              (SELECT COALESCE(SUM(b.total_paise), 0) FROM bill b WHERE b.order_id = o.id AND b.state IN ('printed', 'settled')) AS spent,
              (SELECT b.customer_gstin FROM bill b WHERE b.order_id = o.id AND b.customer_gstin IS NOT NULL ORDER BY b.printed_at DESC LIMIT 1) AS gstin
       FROM "order" o
       WHERE o.state NOT IN ('void', 'merged')
         AND (TRIM(COALESCE(o.customer_name, '')) <> '' OR TRIM(COALESCE(o.customer_phone, '')) <> '')
       ORDER BY o.opened_at, o.id`,
    )
    .all() as Row[];

  // oldest first, so each later order overwrites the name, mobile, address and GSTIN with the newest given
  const byKey = new Map<string, CustomerView>();
  for (const r of rows) {
    const name = blank(r.customer_name);
    const phone = blank(r.customer_phone);
    const key = customerKey(name, phone);
    if (!key) continue;
    const c = byKey.get(key);
    if (!c) {
      byKey.set(key, { key, name, phone, address: blank(r.delivery_address), gstin: r.gstin, orders: 1, spentPaise: r.spent, firstVisit: r.opened_at, lastVisit: r.opened_at, points: 0, lastType: r.type });
      continue;
    }
    c.name = name ?? c.name;
    c.phone = phone ?? c.phone;
    c.address = blank(r.delivery_address) ?? c.address;
    c.gstin = r.gstin ?? c.gstin;
    c.orders += 1;
    c.spentPaise += r.spent;
    c.lastVisit = r.opened_at;
    c.lastType = r.type;
  }

  const points = loyaltyBalances(db);
  for (const c of byKey.values()) if (c.key.startsWith('m:')) c.points = points.get(c.key.slice(2)) ?? 0;

  const q = (opts.q ?? '').trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const matches = (c: CustomerView) =>
    !q || (c.name ?? '').toLowerCase().includes(q) || (!!qDigits && (phoneDigits(c.phone) ?? '').includes(qDigits));
  const found = [...byKey.values()].filter(matches).sort((a, b) => (a.lastVisit < b.lastVisit ? 1 : a.lastVisit > b.lastVisit ? -1 : 0));
  return { customers: found.slice(0, opts.limit ?? 200), total: found.length };
}
