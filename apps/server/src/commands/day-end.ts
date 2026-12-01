import { renderZReport, type ZReportData } from '@dinepos/printing';
import { dayEndSchema, lineAmount, printSalesReportSchema, printZReportSchema, startDaySchema } from '@dinepos/shared';
import { salesReportFor } from '../queries/day.js';
import { openNextBusinessDay } from '../core/business-day.js';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { getConfig } from '../core/outlet-config.js';
import type { Db } from '../db/connection.js';
import { billPrinter, printedDateTime } from './billing-support.js';
import { zReportDetail } from './zreport-support.js';

const KEEP_PROCESSED_DAYS = 7;
const KEEP_EVENTS = 10_000;
/** Finished print jobs keep their record (when, which printer, done or failed); their ticket bytes only this long. */
const KEEP_PRINT_BYTES_DAYS = 30;

/** The sales report (DSR) over business dates from..to (all settled, void and cancelled there). */
export function buildSalesReport(db: Db, from: string, to: string, cashCountedPaise: number, outletName: string, closedAt: string, timeZone = 'Asia/Kolkata', opts: { allItems?: boolean } = {}): ZReportData {
  const totals = db
    .prepare(
      `SELECT count(*) AS bills, COALESCE(sum(b.subtotal_paise), 0) AS gross, COALESCE(sum(b.discount_paise), 0) AS discount,
              COALESCE(sum(b.service_charge_paise), 0) AS sc, COALESCE(sum(b.cgst_paise), 0) AS cgst, COALESCE(sum(b.sgst_paise), 0) AS sgst,
              COALESCE(sum(b.igst_paise), 0) AS igst, COALESCE(sum(b.round_off_paise), 0) AS ro, COALESCE(sum(b.total_paise), 0) AS net
       FROM bill b JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled'`,
    )
    .get(from, to) as { bills: number; gross: number; discount: number; sc: number; cgst: number; sgst: number; igst: number; ro: number; net: number };

  const byMode = db
    .prepare(
      `SELECT p.mode, sum(p.amount_paise) AS amountPaise, count(DISTINCT b.id) AS count FROM payment p JOIN bill b ON b.id = p.bill_id JOIN "order" o ON o.id = b.order_id
       WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled' GROUP BY p.mode ORDER BY p.mode`,
    )
    .all(from, to) as ZReportData['byMode'];

  const byArea = db
    .prepare(
      `SELECT COALESCE(a.name, 'Takeaway') AS name, count(*) AS bills, sum(b.total_paise) AS amountPaise
       FROM bill b JOIN "order" o ON o.id = b.order_id LEFT JOIN dining_table t ON t.id = o.table_id LEFT JOIN area a ON a.id = t.area_id
       WHERE o.business_date BETWEEN ? AND ? AND b.state = 'settled' GROUP BY 1 ORDER BY 1`,
    )
    .all(from, to) as ZReportData['byArea'];

  const lines = db
    .prepare(
      `SELECT oi.id, oi.qty, oi.unit_price_paise, oi.tax_rate_bp, COALESCE(c.name, 'Other') AS category
       FROM order_item oi JOIN "order" o ON o.id = oi.order_id LEFT JOIN menu_item mi ON mi.id = oi.item_id LEFT JOIN category c ON c.id = mi.category_id
       WHERE o.business_date BETWEEN ? AND ? AND o.state = 'settled' AND oi.status = 'fired' AND oi.id NOT IN (SELECT order_item_id FROM order_item_combo)`,
    )
    .all(from, to) as Array<{ id: string; qty: number; unit_price_paise: number; tax_rate_bp: number; category: string }>;
  const addonsOf = db.prepare('SELECT qty, price_paise AS pricePaise FROM order_item_addon WHERE order_item_id = ?');
  const cats = new Map<string, { qty: number; amountPaise: number }>();
  for (const l of lines) {
    const amount = lineAmount({ id: l.id, qty: l.qty, unitPricePaise: l.unit_price_paise, taxRateBp: l.tax_rate_bp, addons: addonsOf.all(l.id) as Array<{ qty: number; pricePaise: number }> });
    const c = cats.get(l.category) ?? { qty: 0, amountPaise: 0 };
    cats.set(l.category, { qty: c.qty + l.qty, amountPaise: c.amountPaise + amount });
  }

  const one = (sql: string) => (db.prepare(sql).pluck().get(from, to) as number | null) ?? 0;
  const cashPayments = byMode.find((m) => m.mode === 'cash')?.amountPaise ?? 0;
  const payIn = one(`SELECT sum(amount_paise) FROM cash_movement WHERE business_date BETWEEN ? AND ? AND kind IN ('opening', 'pay_in')`);
  const payOut = one(`SELECT sum(amount_paise) FROM cash_movement WHERE business_date BETWEEN ? AND ? AND kind = 'pay_out'`);

  return {
    outletName,
    businessDate: from,
    ...(to !== from ? { toDate: to } : {}),
    ...(opts.allItems ? { allItems: true } : {}),
    closedAt,
    bills: totals.bills,
    covers: one(`SELECT sum(covers) FROM "order" WHERE business_date BETWEEN ? AND ? AND state = 'settled'`),
    kots: one(`SELECT count(*) FROM kot WHERE business_date BETWEEN ? AND ?`),
    grossSalesPaise: totals.gross,
    discountPaise: totals.discount,
    serviceChargePaise: totals.sc,
    cgstPaise: totals.cgst,
    sgstPaise: totals.sgst,
    igstPaise: totals.igst,
    roundOffPaise: totals.ro,
    netSalesPaise: totals.net,
    byMode,
    byArea,
    byCategory: [...cats.entries()].map(([name, c]) => ({ name, ...c })).sort((a, b) => b.amountPaise - a.amountPaise),
    cancelledAfterFire: one(`SELECT count(*) FROM order_item oi JOIN "order" o ON o.id = oi.order_id WHERE o.business_date BETWEEN ? AND ? AND oi.status = 'cancelled' AND oi.id NOT IN (SELECT order_item_id FROM order_item_combo)`),
    cashExpectedPaise: cashPayments + payIn - payOut,
    cashCountedPaise,
    voids: db
      .prepare(
        `SELECT (SELECT d.bill_no_text FROM bill_document d WHERE d.bill_id = b.id ORDER BY d.revision DESC LIMIT 1) AS billNo, b.total_paise AS amountPaise,
                (SELECT a.reason FROM audit_event a WHERE a.entity_id = b.id AND a.action = 'bill.void' ORDER BY a.seq DESC LIMIT 1) AS reason
         FROM bill b JOIN "order" o ON o.id = b.order_id WHERE o.business_date BETWEEN ? AND ? AND b.state = 'void' AND b.bill_no IS NOT NULL ORDER BY b.fy, b.bill_no`,
      )
      .all(from, to) as NonNullable<ZReportData['voids']>,
    payInPaise: one(`SELECT sum(amount_paise) FROM cash_movement WHERE business_date BETWEEN ? AND ? AND kind = 'pay_in'`),
    payOutPaise: payOut,
    ...zReportDetail(db, from, to, timeZone, opts),
  };
}

/** The day-end sales report (Z report) of one business date. */
export function buildZReport(db: Db, businessDate: string, cashCountedPaise: number, outletName: string, closedAt: string, timeZone = 'Asia/Kolkata'): ZReportData {
  return buildSalesReport(db, businessDate, businessDate, cashCountedPaise, outletName, closedAt, timeZone);
}

/**
 * DayEnd (docs/08 "Day-end"): refused while any order is open or billed. Closes the business date with its
 * Z-report, records the counted cash, prints the report, opens the next date and prunes old idempotency
 * records and events (docs/04, docs/05).
 */
export const dayEnd = defineCommand({
  type: 'DayEnd',
  schema: dayEndSchema,
  right: 'dayend',
  needsOrder: false,
  apply(ctx, p) {
    const { db } = ctx;
    // the person closing confirms with a PIN (their own, or a manager's): closing cannot be undone
    if (ctx.actor.userId) ctx.approve({ right: 'dayend' }, 'Enter your PIN to close the day.');
    const open = db
      .prepare(`SELECT o.id, COALESCE(t.label, CASE o.type WHEN 'delivery' THEN 'Delivery' ELSE 'Takeaway' END || COALESCE(' #' || o.ticket_no, '')) AS label FROM "order" o LEFT JOIN dining_table t ON t.id = o.table_id WHERE o.state IN ('open', 'billed') ORDER BY 2`)
      .all() as Array<{ id: string; label: string }>;
    if (open.length > 0) {
      throw new PosError('INVALID_STATE', `${open.length} order${open.length > 1 ? 's are' : ' is'} still open (${open.map((o) => o.label).join(', ')}). Settle them first.`, {
        openOrders: open,
      });
    }

    const cfg = getConfig(db);
    const when = printedDateTime(ctx.now, ctx.timeZone);
    const z = buildZReport(db, ctx.businessDate, p.cashCountedPaise, cfg['outlet.name'], `${when.date} ${when.time}`, ctx.timeZone);
    db.prepare('UPDATE business_day SET closed_at = ?, closed_by = ?, z_report_json = ? WHERE date = ? AND closed_at IS NULL').run(
      ctx.nowIso,
      ctx.actor.userId,
      JSON.stringify(z),
      ctx.businessDate,
    );
    db.prepare(`INSERT INTO cash_movement (id, business_date, kind, amount_paise, reason, user_id, at) VALUES (?, ?, 'closing', ?, 'day end count', ?, ?)`).run(
      ctx.commandId,
      ctx.businessDate,
      p.cashCountedPaise,
      ctx.actor.userId,
      ctx.nowIso,
    );
    // P2-09: the next date opens only when the licence allows it (closing today is never blocked).
    const licence = ctx.licence.status(db, ctx.now);
    const next = licence.canOpenDay ? openNextBusinessDay(db, ctx.timeZone, ctx.now, `day end of ${ctx.businessDate}`) : null;

    const printer = billPrinter(db, cfg);
    if (printer && p.print !== false) {
      const { bytes, preview } = renderZReport(z, { paper: printer.paper });
      ctx.print({ printerId: printer.id, docKind: 'zreport', refId: ctx.businessDate, bytes, previewText: preview });
    }

    const cutoff = new Date(ctx.now.getTime() - KEEP_PROCESSED_DAYS * 86_400_000).toISOString();
    db.prepare('DELETE FROM processed_command WHERE at < ?').run(cutoff);
    db.prepare('DELETE FROM event_log WHERE seq <= (SELECT max(seq) FROM event_log) - ?').run(KEEP_EVENTS);
    // A busy outlet prints ~20 MB of tickets a day; the bills and KOTs themselves are kept elsewhere (bill_document,
    // kot_document), so old finished jobs drop their bytes. Waiting or retrying jobs are never touched.
    const printCutoff = new Date(ctx.now.getTime() - KEEP_PRINT_BYTES_DAYS * 86_400_000).toISOString();
    db.prepare("UPDATE print_job SET bytes = x'', preview_text = NULL WHERE state IN ('done', 'failed') AND created_at < ? AND length(bytes) > 0").run(printCutoff);

    ctx.audit({
      entity: 'business_day',
      entityId: ctx.businessDate,
      action: 'day.close',
      after: { netSalesPaise: z.netSalesPaise, bills: z.bills, cashExpectedPaise: z.cashExpectedPaise, cashCountedPaise: p.cashCountedPaise, nextDate: next },
      leakage: p.cashCountedPaise !== z.cashExpectedPaise,
    });
    ctx.emit('system', 'day.changed', { businessDate: next, closedDate: ctx.businessDate });
    ctx.outbox('day.closed', { businessDate: ctx.businessDate, zReport: z });
    return { result: { closedDate: ctx.businessDate, nextDate: next, zReport: z, printerId: p.print !== false ? (printer?.id ?? null) : null, ...(next ? {} : { licence: licence.message }) } };
  },
});

/** Start of the business date (the counter's Start day screen): records the cash in hand, once per date. */
export const startDay = defineCommand({
  type: 'StartDay',
  schema: startDaySchema,
  right: 'bill.settle',
  needsOrder: false,
  apply(ctx, p) {
    const done = ctx.db.prepare("SELECT 1 FROM cash_movement WHERE business_date = ? AND kind = 'opening'").get(ctx.businessDate);
    if (done) throw new PosError('INVALID_STATE', `The day ${ctx.businessDate} is already started.`);
    ctx.db
      .prepare("INSERT INTO cash_movement (id, business_date, kind, amount_paise, reason, user_id, at) VALUES (?, ?, 'opening', ?, 'start of day', ?, ?)")
      .run(ctx.commandId, ctx.businessDate, p.openingCashPaise, ctx.actor.userId, ctx.nowIso);
    ctx.audit({ entity: 'business_day', entityId: ctx.businessDate, action: 'day.start', after: { openingCashPaise: p.openingCashPaise } });
    ctx.emit('system', 'day.changed', { businessDate: ctx.businessDate, started: true });
    ctx.emit('cash', 'cash.changed', { kind: 'opening', amountPaise: p.openingCashPaise });
    return { result: { businessDate: ctx.businessDate, openingCashPaise: p.openingCashPaise } };
  },
});

/** Reports › Daily sales report: the full report over the dates (every dish), on the bill printer. reports.view. */
export const printSalesReport = defineCommand({
  type: 'PrintSalesReport',
  schema: printSalesReportSchema,
  right: 'reports.view',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const printer = billPrinter(ctx.db, getConfig(ctx.db));
    if (!printer) throw new PosError('INVALID_STATE', 'No bill printer is set up (Settings › Printers).');
    const z = salesReportFor(ctx.db, p.from, p.to, ctx.timeZone, ctx.now);
    const { bytes, preview } = renderZReport(z, { paper: printer.paper });
    ctx.print({ printerId: printer.id, docKind: 'zreport', refId: p.from === p.to ? p.from : `${p.from}..${p.to}`, bytes, previewText: preview });
    ctx.audit({ entity: 'business_day', entityId: p.from, action: 'report.dsr_print', after: { from: p.from, to: p.to } });
    return { result: { from: p.from, to: p.to, printerId: printer.id } };
  },
});

/** Day end's Print: the stored sales report of a closed date, or the open day's report so far, on the bill printer. */
export const printZReport = defineCommand({
  type: 'PrintZReport',
  schema: printZReportSchema,
  right: 'dayend',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const cfg = getConfig(ctx.db);
    let z: ZReportData;
    if (p.businessDate) {
      const json = ctx.db.prepare('SELECT z_report_json FROM business_day WHERE date = ? AND closed_at IS NOT NULL').pluck().get(p.businessDate) as string | null | undefined;
      if (!json) throw new PosError('NOT_FOUND', `The day ${p.businessDate} is not closed, so it has no sales report yet.`);
      z = JSON.parse(json) as ZReportData;
    } else {
      // the open day so far: the line "Closed" says it is not closed yet
      const when = printedDateTime(ctx.now, ctx.timeZone);
      z = buildZReport(ctx.db, ctx.businessDate, p.cashCountedPaise ?? 0, cfg['outlet.name'], `${when.date} ${when.time} (open)`, ctx.timeZone);
    }
    const printer = billPrinter(ctx.db, cfg);
    if (!printer) throw new PosError('INVALID_STATE', 'No bill printer is set up (Settings › Printers).');
    const { bytes, preview } = renderZReport(z, { paper: printer.paper });
    ctx.print({ printerId: printer.id, docKind: 'zreport', refId: z.businessDate, bytes, previewText: preview });
    ctx.audit({ entity: 'business_day', entityId: z.businessDate, action: 'day.zreport_print', after: { closed: !!p.businessDate } });
    return { result: { businessDate: z.businessDate, printerId: printer.id } };
  },
});
