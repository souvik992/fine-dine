import { formatINR } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';

/** The figures of the daily sales report as the server sends them (mirror of the printing package's ZReportData). */
interface SalesReport {
  businessDate: string;
  toDate?: string;
  bills: number;
  covers: number;
  kots: number;
  grossSalesPaise: number;
  discountPaise: number;
  serviceChargePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  netSalesPaise: number;
  byMode: Array<{ mode: string; amountPaise: number; count?: number }>;
  byArea: Array<{ name: string; bills: number; amountPaise: number }>;
  byCategory: Array<{ name: string; qty: number; amountPaise: number }>;
  cancelledAfterFire: number;
  cashExpectedPaise: number;
  cashCountedPaise: number;
  voids?: Array<{ billNo: string; amountPaise: number; reason: string | null }>;
  payInPaise?: number;
  payOutPaise?: number;
  billRange?: { first: string; last: string } | null;
  byOrderType?: Array<{ name: string; bills: number; amountPaise: number }>;
  byTaxRate?: Array<{ rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>;
  charges?: Array<{ name: string; amountPaise: number }>;
  discounts?: { bills: number; byReason: Array<{ reason: string; bills: number; amountPaise: number }>; coupons: Array<{ code: string; uses: number; amountPaise: number }> };
  byHour?: Array<{ hour: number; bills: number; amountPaise: number }>;
  topItems?: Array<{ name: string; qty: number; amountPaise: number }>;
  byCaptain?: Array<{ name: string; bills: number; amountPaise: number }>;
  cancelledItems?: Array<{ name: string; qty: number; amountPaise: number; reason: string | null }>;
  openingCashPaise?: number;
  reprints?: number;
  cashNotCounted?: boolean;
}

const MODE: Record<string, string> = { cash: 'Cash', card: 'Card', upi: 'UPI', online: 'Paid online', due: 'Due (credit)', complimentary: 'Complimentary', other: 'Other' };
const avg = (total: number, n: number) => (n > 0 ? Math.round(total / n) : 0);
const hourText = (h: number) => `${String(h).padStart(2, '0')}:00 – ${String((h + 1) % 24).padStart(2, '0')}:00`;
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : '—');
const signed = (p: number) => `${p > 0 ? '+' : p < 0 ? '−' : ''}${formatINR(Math.abs(p))}`;

type Cell = string | number;
/** One section: a heading and a table (text columns left, figures right). Left out when it has no rows. */
function Section({ title, head, rows, foot, wide = false }: { title: string; head: string[]; rows: Cell[][]; foot?: Cell[]; wide?: boolean }) {
  if (rows.length === 0) return null;
  const right = (i: number) => i > 0;
  return (
    <section className={`rounded-xl border border-border bg-card ${wide ? 'lg:col-span-2' : ''}`} aria-label={title}>
      <h3 className="border-b border-border px-4 py-2 text-sm font-bold">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-muted-foreground">
              {head.map((h, i) => (
                <th key={h} className={`whitespace-nowrap px-4 py-1.5 font-semibold ${right(i) ? 'text-right' : 'text-left'}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri} className="border-t border-border">
                {r.map((c, i) => (
                  <td key={i} className={`px-4 py-1.5 ${right(i) ? 'whitespace-nowrap text-right tabular-nums' : ''}`}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {foot ? (
            <tfoot>
              <tr className="border-t-2 border-border font-semibold">
                {foot.map((c, i) => (
                  <td key={i} className={`px-4 py-1.5 ${right(i) ? 'whitespace-nowrap text-right tabular-nums' : ''}`}>
                    {c}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}

function Card({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-bold tabular-nums">{value}</p>
      {note ? <p className="truncate text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/**
 * Reports › Daily sales report (DSR): the full day-end report over the chosen dates as tables — headline figures,
 * sales and GST (by rate), order types and channels, payments, areas, captains, categories, every dish sold, hours,
 * discounts and coupons, cancellations, voids, reprints and cash. Print sends it to the bill printer.
 */
export function SalesReportView({ from, to }: { from: string; to: string }) {
  const { api } = useApp();
  const report = useQuery({
    queryKey: ['report', 'dsr', from, to],
    queryFn: () => api.get<{ report: SalesReport }>(`/v1/reports/dsr?from=${from}&to=${to}`),
    enabled: !!from && from <= to,
  });
  const [note, setNote] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const print = () => {
    setPrinting(true);
    setNote(null);
    api
      .command('PrintSalesReport', { from, to })
      .then(() => setNote('Sent to the bill printer.'))
      .catch((e: unknown) => setNote(e instanceof ApiError ? e.message : 'Could not print. Try again.'))
      .finally(() => setPrinting(false));
  };
  const z = report.data?.report;

  return (
    <section aria-label="Daily sales report">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-semibold">Daily sales report (DSR)</h2>
          <p className="text-sm text-muted-foreground">
            {z?.billRange ? `Bill nos ${z.billRange.first} to ${z.billRange.last}. ` : ''}Everything the day-end report carries, for these dates.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={print} disabled={printing || !z}>
          <Printer className="h-4 w-4" /> {printing ? 'Printing…' : 'Print'}
        </button>
      </div>
      {note ? (
        <p className="mb-3 text-sm font-semibold" role="status">
          {note}
        </p>
      ) : null}
      {report.error ? <p className="text-sm text-danger">{report.error instanceof ApiError ? report.error.message : 'Could not load the report.'}</p> : null}
      {!z ? (
        report.error ? null : <p className="text-muted-foreground">Loading…</p>
      ) : z.bills === 0 && !(z.voids ?? []).length && !(z.cancelledItems ?? []).length ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">No sales in these dates.</p>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Headline figures">
            <Card label="Net sales" value={formatINR(z.netSalesPaise)} />
            <Card label="Bills" value={z.bills.toLocaleString('en-IN')} note={`Average ${formatINR(avg(z.netSalesPaise, z.bills))}`} />
            <Card label="Covers" value={z.covers.toLocaleString('en-IN')} note={z.covers ? `Per cover ${formatINR(avg(z.netSalesPaise, z.covers))}` : undefined} />
            <Card label="KOTs" value={z.kots.toLocaleString('en-IN')} note={z.reprints ? `${z.reprints} bill reprint${z.reprints === 1 ? '' : 's'}` : undefined} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2" data-testid="dsr-tables">
            <Section
              title="Sales"
              head={['', 'Amount']}
              rows={[
                ['Gross sales', formatINR(z.grossSalesPaise)],
                ...(z.charges ?? []).map((c): Cell[] => [`  incl. ${c.name}`, formatINR(c.amountPaise)]),
                ['Discounts', z.discountPaise ? `−${formatINR(z.discountPaise)}` : formatINR(0)],
                ...(z.serviceChargePaise ? [['Service charge', formatINR(z.serviceChargePaise)] as Cell[]] : []),
                ...(z.igstPaise ? [['IGST', formatINR(z.igstPaise)] as Cell[]] : []),
                ['CGST', formatINR(z.cgstPaise)],
                ['SGST', formatINR(z.sgstPaise)],
                ['Round off', signed(z.roundOffPaise)],
              ]}
              foot={['Net sales', formatINR(z.netSalesPaise)]}
            />
            <Section
              title="GST by rate"
              head={['Rate', 'Taxable', 'CGST', 'SGST', ...(z.byTaxRate?.some((t) => t.igstPaise) ? ['IGST'] : []), 'Tax']}
              rows={(z.byTaxRate ?? []).map((t) => [
                `${t.rateBp / 100}%`,
                formatINR(t.taxablePaise),
                formatINR(t.cgstPaise),
                formatINR(t.sgstPaise),
                ...(z.byTaxRate?.some((x) => x.igstPaise) ? [formatINR(t.igstPaise)] : []),
                formatINR(t.cgstPaise + t.sgstPaise + t.igstPaise),
              ])}
            />
            <Section title="Order types" head={['Type', 'Bills', 'Amount', 'Share']} rows={(z.byOrderType ?? []).map((t) => [t.name, t.bills, formatINR(t.amountPaise), share(t.amountPaise, z.netSalesPaise)])} />
            <Section title="Payments" head={['Mode', 'Bills', 'Amount', 'Share']} rows={z.byMode.map((m) => [MODE[m.mode] ?? m.mode, m.count ?? '—', formatINR(m.amountPaise), share(m.amountPaise, z.netSalesPaise)])} />
            <Section title="Areas" head={['Area', 'Bills', 'Amount']} rows={z.byArea.map((a) => [a.name, a.bills, formatINR(a.amountPaise)])} />
            <Section title="Captains" head={['Captain', 'Bills', 'Amount']} rows={(z.byCaptain ?? []).map((c) => [c.name, c.bills, formatINR(c.amountPaise)])} />
            <Section title="Categories (before discount)" head={['Category', 'Qty', 'Amount']} rows={z.byCategory.map((c) => [c.name, c.qty, formatINR(c.amountPaise)])} />
            <Section title="Sales by hour" head={['Hour', 'Bills', 'Amount']} rows={(z.byHour ?? []).map((h) => [hourText(h.hour), h.bills, formatINR(h.amountPaise)])} />
            <Section
              title="Dishes sold (before discount)"
              head={['Dish', 'Qty', 'Amount']}
              rows={(z.topItems ?? []).map((t) => [t.name, t.qty, formatINR(t.amountPaise)])}
              foot={['All dishes', (z.topItems ?? []).reduce((s, t) => s + t.qty, 0), formatINR((z.topItems ?? []).reduce((s, t) => s + t.amountPaise, 0))]}
              wide
            />
            <Section
              title={`Discounts (${z.discounts?.bills ?? 0} ${z.discounts?.bills === 1 ? 'bill' : 'bills'})`}
              head={['Reason', 'Bills', 'Amount']}
              rows={(z.discounts?.byReason ?? []).map((d) => [d.reason, d.bills, `−${formatINR(d.amountPaise)}`])}
            />
            <Section title="Coupons" head={['Code', 'Used', 'Discount']} rows={(z.discounts?.coupons ?? []).map((c) => [c.code, c.uses, `−${formatINR(c.amountPaise)}`])} />
            <Section
              title="Cancelled after KOT"
              head={['Dish', 'Qty', 'Amount', 'Reason']}
              rows={(z.cancelledItems ?? []).map((c) => [c.name, c.qty, formatINR(c.amountPaise), c.reason ?? '—'])}
              wide
            />
            <Section title="Cancelled (void) bills" head={['Bill', 'Amount', 'Reason']} rows={(z.voids ?? []).map((v) => [v.billNo, formatINR(v.amountPaise), v.reason ?? '—'])} wide />
            <Section
              title="Cash"
              head={['', 'Amount']}
              rows={[
                ...(z.openingCashPaise ? [['Opening cash', formatINR(z.openingCashPaise)] as Cell[]] : []),
                ['Cash sales', formatINR(z.byMode.find((m) => m.mode === 'cash')?.amountPaise ?? 0)],
                ...(z.payInPaise ? [['Paid in', formatINR(z.payInPaise)] as Cell[]] : []),
                ...(z.payOutPaise ? [['Paid out', `−${formatINR(z.payOutPaise)}`] as Cell[]] : []),
                ['Expected in drawer', formatINR(z.cashExpectedPaise)],
                ['Counted', z.cashNotCounted ? 'at day end' : formatINR(z.cashCountedPaise)],
              ]}
              foot={
                z.cashNotCounted
                  ? undefined
                  : [z.cashCountedPaise < z.cashExpectedPaise ? 'Short' : z.cashCountedPaise > z.cashExpectedPaise ? 'Excess' : 'Difference', signed(z.cashCountedPaise - z.cashExpectedPaise)]
              }
            />
          </div>
        </>
      )}
    </section>
  );
}
