import { formatINR, type FloorSnapshot } from '@dinepos/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, LogOut, Printer } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { rupeesToPaise } from '../billing/money-input.js';
import { Modal } from '../components/Modal.js';

interface ZSummary {
  businessDate: string;
  bills: number;
  netSalesPaise: number;
  discountPaise: number;
  byMode: Array<{ mode: string; amountPaise: number }>;
  cashExpectedPaise: number;
  cashCountedPaise: number;
}

/** The sales report as text, as it prints (monospace, like the paper). */
function ReportPreview({ text }: { text: string }) {
  return (
    <pre className="mt-3 max-h-72 overflow-auto rounded-lg border border-border bg-secondary p-3 font-mono text-[11px] leading-snug" data-testid="z-preview">
      {text}
    </pre>
  );
}

/**
 * Day end (docs/08): refused while tables are open. Asks for the counted cash and the PIN of the person closing
 * (closing cannot be undone), with "Preview sales report" (as it will print) and "Print sales report". When the day
 * is closed it shows the summary, can print or preview the report again, and signs out.
 */
export function DayEndDialog({ floor, onClose }: { floor: FloorSnapshot; onClose: () => void }) {
  const { api, signOut } = useApp();
  const qc = useQueryClient();
  const [cash, setCash] = useState('');
  const [pin, setPin] = useState('');
  const [print, setPrint] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [done, setDone] = useState<{ z: ZSummary; nextDate: string | null; printed: boolean; licence?: string } | null>(null);
  const openTables = floor.tables.filter((t) => t.orderId);
  const counted = rupeesToPaise(cash);
  const ready = counted !== null && cash.trim() !== '';

  const loadPreview = async (path: string) => {
    setError(null);
    setNote(null);
    try {
      setPreview((await api.get<{ text: string }>(path)).text);
    } catch (e) {
      const text = e instanceof ApiError ? e.message : 'Could not show the preview.';
      if (done) setNote(text);
      else setError(text);
    }
  };

  const submit = async () => {
    if (!ready || busy) return;
    if (!pin.trim()) return setError('Enter your PIN to close the day.');
    setBusy(true);
    setError(null);
    try {
      const res = await api.command<{ zReport: ZSummary; nextDate: string | null; printerId: string | null; licence?: string }>(
        'DayEnd',
        { cashCountedPaise: counted, print },
        { managerPin: pin.trim() },
      );
      setPreview(null);
      setDone({ z: res.result.zReport, nextDate: res.result.nextDate, printed: !!res.result.printerId, ...(res.result.licence ? { licence: res.result.licence } : {}) });
      await qc.invalidateQueries();
    } catch (e) {
      setPin('');
      setError(e instanceof ApiError ? e.message : 'Could not close the day.');
    } finally {
      setBusy(false);
    }
  };

  const printAgain = async (date: string) => {
    setNote(null);
    try {
      await api.command('PrintZReport', { businessDate: date });
      setNote('The sales report was sent to the bill printer.');
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : 'Could not print the sales report.');
    }
  };

  // closing the summary signs out: the next person signs in and starts the new day with the cash in hand
  const finish = () => {
    onClose();
    signOut();
  };

  if (done) {
    const diff = done.z.cashCountedPaise - done.z.cashExpectedPaise;
    const row = (k: string, v: string, strong = false) => (
      <div key={k} className={`flex justify-between ${strong ? 'font-bold' : ''}`}>
        <dt className={strong ? '' : 'text-muted-foreground'}>{k}</dt>
        <dd className="tabular-nums">{v}</dd>
      </div>
    );
    return (
      <Modal title={`Day closed: ${done.z.businessDate}`} onClose={finish}>
        <dl className="space-y-1 text-sm" data-testid="z-summary">
          {row('Bills', String(done.z.bills))}
          {row('Net sales', formatINR(done.z.netSalesPaise), true)}
          {row('Discounts', formatINR(done.z.discountPaise))}
          {done.z.byMode.map((m) => row(m.mode.toUpperCase(), formatINR(m.amountPaise)))}
          {row('Cash expected', formatINR(done.z.cashExpectedPaise))}
          {row('Cash counted', formatINR(done.z.cashCountedPaise))}
          {row(diff === 0 ? 'Cash matches' : diff > 0 ? 'Cash over' : 'Cash short', formatINR(Math.abs(diff)), diff !== 0)}
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">
          {done.printed ? 'The sales report was sent to the bill printer. ' : 'The sales report was not printed. '}
          {done.nextDate ? `New business date: ${done.nextDate}.` : <span className="font-semibold text-danger">No new business date was opened. {done.licence}</span>}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button className="btn h-11" onClick={() => void printAgain(done.z.businessDate)}>
            <Printer className="h-4 w-4" /> Print sales report
          </button>
          <button className="btn h-11" onClick={() => (preview ? setPreview(null) : void loadPreview(`/v1/day-end/report?date=${done.z.businessDate}`))}>
            <Eye className="h-4 w-4" /> {preview ? 'Hide preview' : 'Preview'}
          </button>
        </div>
        {note ? <p className="mt-2 text-sm">{note}</p> : null}
        {preview ? <ReportPreview text={preview} /> : null}
        <button data-autofocus className="btn btn-primary mt-4 h-12 w-full" onClick={finish}>
          <LogOut className="h-4 w-4" /> Done · sign out
        </button>
      </Modal>
    );
  }

  return (
    <Modal title="Day end" onClose={onClose}>
      {openTables.length > 0 ? (
        <>
          <p className="text-sm font-semibold text-danger" role="alert">
            Settle every table before closing the day: {openTables.map((t) => t.label).join(', ')}.
          </p>
          <button data-autofocus className="btn mt-4 w-full" onClick={onClose}>
            Back to floor
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label htmlFor="cash-counted" className="block text-sm font-semibold">
            Cash counted in the drawer (₹)
          </label>
          <input
            id="cash-counted"
            data-autofocus
            className="input mt-1 h-12 text-right text-xl font-bold tabular-nums"
            inputMode="decimal"
            value={cash}
            onChange={(e) => {
              setCash(e.target.value);
              setPreview(null);
            }}
          />
          {counted === null ? <p className="mt-1 text-sm font-semibold text-danger">Enter rupees, e.g. 12500 or 12500.50.</p> : null}

          <label htmlFor="day-end-pin" className="mt-4 block text-sm font-semibold">
            Your PIN
          </label>
          <input
            id="day-end-pin"
            type="password"
            autoComplete="off"
            inputMode="numeric"
            className="input mt-1 h-12 text-center text-xl tracking-[.4em]"
            maxLength={8}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          />

          <label className="mt-4 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} />
            <span className="font-semibold">Print sales report</span>
            <span className="text-muted-foreground">(on the bill printer)</span>
          </label>

          <button
            type="button"
            className="btn mt-3 w-full"
            onClick={() => (preview ? setPreview(null) : ready ? void loadPreview(`/v1/day-end/preview?cashCountedPaise=${counted}`) : setError('Enter the cash counted first, then preview.'))}
          >
            <Eye className="h-4 w-4" /> {preview ? 'Hide preview' : 'Preview sales report'}
          </button>
          {preview ? <ReportPreview text={preview} /> : null}

          <p className="mt-3 text-xs text-muted-foreground">Closing starts the next business date and signs you out. It cannot be undone.</p>
          {error ? (
            <p role="alert" className="mt-2 text-sm font-semibold text-danger">
              {error}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !ready || !pin.trim()}>
              {busy ? 'Closing…' : 'Close the day'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
