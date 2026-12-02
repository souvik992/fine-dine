// The day-end sales report's detail (DSR, 2026-12-01): what a restaurant's daily sales report usually carries besides the
// totals — bill range, order types and channels, GST by rate, charges, discounts and coupons, hours, top dishes,
// captains, dishes cancelled after the KOT with reasons, opening cash and reprints. Read-only; one business date.
import { localWeekMinute, type BillBreakup } from '@dinepos/shared';
import type { ZReportData } from '@dinepos/printing';
import type { Db } from '../db/connection.js';

const ORDER_TYPE: Record<string, string> = {
  dine_in: 'Dine-in',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
  online: 'Online',
  website: 'Website',
  app: 'App',
  swiggy: 'Swiggy',
  zomato: 'Zomato',
  ownly: 'Ownly',
};

/** Settled bills of the date (the sales); split bills count one each. */
const SETTLED = `FROM bill b JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled'`;
/** Not a combo's ₹0 dish (the combo line carries the sale), not a delivery / packaging charge. */
const DISH = `oi.id NOT IN (SELECT order_item_id FROM order_item_combo) AND oi.item_id NOT LIKE 'fee:%'`;

export type ZReportDetail = Required<
  Pick<ZReportData, 'billRange' | 'byOrderType' | 'byTaxRate' | 'charges' | 'discounts' | 'byHour' | 'topItems' | 'byCaptain' | 'cancelledItems' | 'openingCashPaise' | 'reprints'>
>;

export function zReportDetail(db: Db, from: string, to: string, timeZone: string, opts: { allItems?: boolean } = {}): ZReportDetail {
  const all = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as T[];

  // first and last bill number of the day (cancelled bills keep their numbers, so they count)
  const numbers = all<{ no: string }>(
    `SELECT (SELECT d.bill_no_text FROM bill_document d WHERE d.bill_id = b.id ORDER BY d.revision DESC LIMIT 1) AS no
     FROM bill b JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND b.bill_no IS NOT NULL AND b.state IN ('settled', 'void')
     ORDER BY b.fy, b.bill_no`,
    from,
    to,
  ).filter((r) => r.no);
  const billRange = numbers.length ? { first: numbers[0]!.no, last: numbers[numbers.length - 1]!.no } : null;

  // dine-in, takeaway, delivery, and online orders by their channel (website, app, Swiggy, Zomato)
  const types = all<{ t: string; bills: number; amountPaise: number }>(
    `SELECT CASE WHEN o.type = 'online' THEN coalesce(json_extract(oo.order_json, '$.channel'), 'online') ELSE o.type END AS t,
            count(*) AS bills, sum(b.total_paise) AS amountPaise
     FROM bill b JOIN "order" o ON o.id = b.order_id LEFT JOIN online_order oo ON oo.local_order_id = o.id
     WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled' GROUP BY 1 ORDER BY 3 DESC`,
    from,
    to,
  );
  const byOrderType = types.map((r) => ({ name: ORDER_TYPE[r.t] ?? r.t, bills: r.bills, amountPaise: r.amountPaise }));

  // GST by rate, from each bill as printed (its latest revision)
  const rates = new Map<number, { rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>();
  for (const r of all<{ doc: string | null }>(`SELECT (SELECT d.doc_json FROM bill_document d WHERE d.bill_id = b.id ORDER BY d.revision DESC LIMIT 1) AS doc ${SETTLED}`, from, to)) {
    if (!r.doc) continue;
    let groups: BillBreakup['taxGroups'];
    try {
      groups = (JSON.parse(r.doc) as { breakup?: BillBreakup }).breakup?.taxGroups ?? [];
    } catch {
      continue;
    }
    for (const g of groups) {
      const t = rates.get(g.rateBp) ?? { rateBp: g.rateBp, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      rates.set(g.rateBp, { rateBp: g.rateBp, taxablePaise: t.taxablePaise + g.taxable, cgstPaise: t.cgstPaise + g.cgst, sgstPaise: t.sgstPaise + g.sgst, igstPaise: t.igstPaise + g.igst });
    }
  }
  const byTaxRate = [...rates.values()].sort((a, b) => a.rateBp - b.rateBp);

  // delivery and packaging charges (inside gross sales)
  const charges = all<{ name: string; amountPaise: number }>(
    `SELECT oi.name_snapshot AS name, sum(oi.qty * oi.unit_price_paise) AS amountPaise FROM order_item oi JOIN "order" o ON o.id = oi.order_id
     WHERE o.business_date BETWEEN ? AND ? AND o.state = 'settled' AND oi.status = 'fired' AND oi.item_id LIKE 'fee:%' GROUP BY 1 ORDER BY 1`,
    from,
    to,
  );

  // discounts: how many bills, by reason, and the coupons used
  const byReason = all<{ reason: string; bills: number; amountPaise: number }>(
    `SELECT coalesce(nullif(trim(b.discount_reason), ''), 'No reason given') AS reason, count(*) AS bills, sum(b.discount_paise) AS amountPaise
     ${SETTLED} AND b.discount_paise > 0 GROUP BY 1 ORDER BY 3 DESC`,
    from,
    to,
  );
  const coupons = all<{ code: string; uses: number; amountPaise: number }>(
    `SELECT cu.code, count(*) AS uses, sum(cu.discount_paise) AS amountPaise FROM coupon_use cu JOIN bill b ON b.id = cu.bill_id JOIN "order" o ON o.id = b.order_id
     WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled' GROUP BY 1 ORDER BY 3 DESC`,
    from,
    to,
  );
  const discounts = { bills: byReason.reduce((s, r) => s + r.bills, 0), byReason, coupons };

  // sales by hour of the bill (outlet time)
  const hours = new Map<number, { hour: number; bills: number; amountPaise: number }>();
  for (const r of all<{ at: string | null; amountPaise: number }>(`SELECT b.printed_at AS at, b.total_paise AS amountPaise ${SETTLED}`, from, to)) {
    if (!r.at) continue;
    const hour = Math.floor(localWeekMinute(new Date(r.at), timeZone).minute / 60);
    const h = hours.get(hour) ?? { hour, bills: 0, amountPaise: 0 };
    hours.set(hour, { hour, bills: h.bills + 1, amountPaise: h.amountPaise + r.amountPaise });
  }
  const byHour = [...hours.values()].sort((a, b) => a.hour - b.hour);

  // the ten best-selling dishes by amount (before bill discounts); every dish sold when asked (Reports)
  const topItems = all<{ name: string; qty: number; amountPaise: number }>(
    `SELECT oi.name_snapshot AS name, sum(oi.qty) AS qty,
            sum(oi.qty * oi.unit_price_paise + coalesce((SELECT sum(a.qty * a.price_paise) FROM order_item_addon a WHERE a.order_item_id = oi.id), 0)) AS amountPaise
     FROM order_item oi JOIN "order" o ON o.id = oi.order_id
     WHERE o.business_date BETWEEN ? AND ? AND o.state = 'settled' AND oi.status = 'fired' AND ${DISH}
     GROUP BY oi.item_id, oi.variant_id, oi.name_snapshot ORDER BY amountPaise DESC, qty DESC ${opts.allItems ? '' : 'LIMIT 10'}`,
    from,
    to,
  );

  // captains (orders with one; counter and online orders have none)
  const byCaptain = all<{ name: string; bills: number; amountPaise: number }>(
    `SELECT coalesce(u.name, 'No captain') AS name, count(*) AS bills, sum(b.total_paise) AS amountPaise
     FROM bill b JOIN "order" o ON o.id = b.order_id LEFT JOIN app_user u ON u.id = o.captain_id
     WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled' AND o.captain_id IS NOT NULL GROUP BY o.captain_id ORDER BY 3 DESC`,
    from,
    to,
  );

  // dishes cancelled after the KOT (whole or reduced), with the reason given
  const cancelledItems = all<{ name: string; qty: number; amountPaise: number; reason: string | null }>(
    `SELECT oi.name_snapshot AS name, oi.qty, oi.qty * oi.unit_price_paise AS amountPaise,
            coalesce(
              (SELECT a.reason FROM audit_event a WHERE a.entity_id = oi.id AND a.action = 'item.cancel_fired' ORDER BY a.seq DESC LIMIT 1),
              (SELECT a.reason FROM audit_event a WHERE a.action = 'item.modify_fired' AND json_extract(a.after_json, '$.cancelledLineId') = oi.id LIMIT 1)
            ) AS reason
     FROM order_item oi JOIN "order" o ON o.id = oi.order_id
     WHERE o.business_date BETWEEN ? AND ? AND oi.status = 'cancelled' AND oi.id NOT IN (SELECT order_item_id FROM order_item_combo)
     ORDER BY oi.rowid`,
    from,
    to,
  );

  const one = (sql: string) => (db.prepare(sql).pluck().get(from, to) as number | null) ?? 0;
  return {
    billRange,
    byOrderType,
    byTaxRate,
    charges,
    discounts,
    byHour,
    topItems,
    byCaptain,
    cancelledItems,
    openingCashPaise: one(`SELECT sum(amount_paise) FROM cash_movement WHERE business_date BETWEEN ? AND ? AND kind = 'opening'`),
    // bills printed again: before settling (print count) and after (ReprintBill, kept in the audit log)
    reprints:
      one(`SELECT sum(max(b.print_count - 1, 0)) FROM bill b JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND b.bill_no IS NOT NULL`) +
      one(`SELECT count(*) FROM audit_event a JOIN bill b ON b.id = a.entity_id JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND a.action = 'bill.reprint'`),
  };
}
