// The open business date for the counter: started yet (cash in hand entered)? And the day-end report preview.
import { renderZReport, type ZReportData } from '@dinepos/printing';
import { currentBusinessDate } from '../core/business-day.js';
import { getConfig } from '../core/outlet-config.js';
import type { Db } from '../db/connection.js';
import { billPrinter, printedDateTime } from '../commands/billing-support.js';
import { buildSalesReport, buildZReport } from '../commands/day-end.js';

export interface DayStatus {
  businessDate: string | null;
  /** The Start day screen was done for this date (StartDay). */
  started: boolean;
  openingCashPaise: number | null;
  startedAt: string | null;
}

export function dayStatus(db: Db): DayStatus {
  const businessDate = currentBusinessDate(db);
  const row = businessDate
    ? (db.prepare("SELECT amount_paise, at FROM cash_movement WHERE business_date = ? AND kind = 'opening' ORDER BY at LIMIT 1").get(businessDate) as
        | { amount_paise: number; at: string }
        | undefined)
    : undefined;
  return { businessDate, started: !!row, openingCashPaise: row?.amount_paise ?? null, startedAt: row?.at ?? null };
}

/** The sales report as it would print if the day closed now with this counted cash (nothing is saved or printed). */
export function zReportPreview(db: Db, cashCountedPaise: number, timeZone: string, now: Date): string {
  const businessDate = currentBusinessDate(db) ?? '';
  const cfg = getConfig(db);
  const when = printedDateTime(now, timeZone);
  const z = buildZReport(db, businessDate, cashCountedPaise, cfg['outlet.name'], `${when.date} ${when.time} (open)`, timeZone);
  return renderZReport(z, { paper: billPrinter(db, cfg)?.paper ?? 80 }).preview;
}

/**
 * Reports › Daily sales report (DSR) over business dates: every section, every dish sold. The cash counted is the
 * closed days' (as counted at their day end); while a day in the dates is still open, its cash is not counted yet.
 */
export function salesReportFor(db: Db, from: string, to: string, timeZone: string, now: Date): ZReportData {
  const cfg = getConfig(db);
  const when = printedDateTime(now, timeZone);
  const days = db.prepare('SELECT closed_at, z_report_json FROM business_day WHERE date BETWEEN ? AND ?').all(from, to) as Array<{ closed_at: string | null; z_report_json: string | null }>;
  let counted = 0;
  for (const d of days) {
    try {
      counted += d.z_report_json ? ((JSON.parse(d.z_report_json) as ZReportData).cashCountedPaise ?? 0) : 0;
    } catch {
      // an unreadable stored report counts nothing
    }
  }
  const z = buildSalesReport(db, from, to, counted, cfg['outlet.name'], '', timeZone, { allItems: true });
  return { ...z, asOf: `${when.date} ${when.time}`, ...(days.some((d) => !d.closed_at) ? { cashNotCounted: true } : {}) };
}

/** The stored sales report of a closed business date as it prints; null when that date is not closed. */
export function closedZReportText(db: Db, businessDate: string): string | null {
  const json = db.prepare('SELECT z_report_json FROM business_day WHERE date = ? AND closed_at IS NOT NULL').pluck().get(businessDate) as string | null | undefined;
  if (!json) return null;
  return renderZReport(JSON.parse(json) as ZReportData, { paper: billPrinter(db, getConfig(db))?.paper ?? 80 }).preview;
}
