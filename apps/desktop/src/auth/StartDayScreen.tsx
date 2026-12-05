import { useQueryClient } from '@tanstack/react-query';
import { LogOut, Sunrise } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { rupeesToPaise } from '../billing/money-input.js';

/** GET /v1/day: the open business date, and whether its Start day (cash in hand) was done. */
export interface DayStatus {
  businessDate: string | null;
  started: boolean;
  openingCashPaise: number | null;
  startedAt: string | null;
}

/** "2026-12-01" → "Tue, 1 Dec 2026". */
function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Start of the business date (docs/08 "Day start"): before the first order, the cashier enters the cash in hand. It
 * counts toward the cash expected at day end. Shown after sign-in until the day is started.
 */
export function StartDayScreen({ day }: { day: DayStatus }) {
  const { api, session, can, signOut } = useApp();
  const qc = useQueryClient();
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paise = rupeesToPaise(cash);
  const allowed = can('bill.settle');

  const start = async () => {
    if (paise === null || cash.trim() === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.command('StartDay', { openingCashPaise: paise });
      await qc.invalidateQueries({ queryKey: ['day'] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the day. Try again.');
      // started from another terminal meanwhile: just go on
      await qc.invalidateQueries({ queryKey: ['day'] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center overflow-auto bg-background px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-lg" data-testid="start-day" data-touch-anchor>
        <div className="mb-4 flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent text-primary">
            <Sunrise className="h-6 w-6" />
          </span>
          <div>
            <h1 className="font-display text-2xl font-semibold">Start the day</h1>
            <p className="text-sm text-muted-foreground">{day.businessDate ? dayLabel(day.businessDate) : ''}</p>
          </div>
        </div>
        {allowed ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <label htmlFor="cash-in-hand" className="block text-sm font-semibold">
              Cash in hand (₹)
            </label>
            <input
              id="cash-in-hand"
              data-autofocus
              autoFocus
              className="input mt-1 h-14 text-right text-2xl font-bold tabular-nums"
              inputMode="decimal"
              placeholder="0"
              value={cash}
              onChange={(e) => setCash(e.target.value)}
            />
            {paise === null ? <p className="mt-1 text-sm font-semibold text-danger">Enter rupees, e.g. 2000 or 2000.50.</p> : null}
            <p className="mt-2 text-xs text-muted-foreground">The cash in the drawer now (the float). It is counted toward the cash expected at day end. Enter 0 if the drawer is empty.</p>
            {error ? (
              <p role="alert" className="mt-2 text-sm font-semibold text-danger">
                {error}
              </p>
            ) : null}
            <button type="submit" className="action-btn action-order mt-5 w-full" disabled={busy || paise === null || cash.trim() === ''}>
              {busy ? 'Starting…' : 'Start day'}
            </button>
          </form>
        ) : (
          <p className="text-sm">
            The day has not been started yet. Ask a cashier or manager to sign in here and start it with the cash in hand.
          </p>
        )}
        <button className="btn mt-3 w-full" onClick={signOut}>
          <LogOut className="h-4 w-4" /> Sign out{session ? ` (${session.user.name})` : ''}
        </button>
      </div>
    </div>
  );
}
