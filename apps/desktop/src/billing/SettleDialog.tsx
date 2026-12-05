import { formatINR, type TenderMode } from '@dinepos/shared';
import { Banknote, CircleAlert, CircleEllipsis, CreditCard, Delete, Gift, HandCoins, NotebookPen, Plus, Smartphone, Trash2, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { ApiError } from '../api/client.js';
import { Modal } from '../components/Modal.js';
import { paiseToInput, rupeesToPaise } from './money-input.js';

interface Line {
  mode: TenderMode;
  amount: string;
  ref: string;
}

export interface Tender {
  mode: TenderMode;
  amountPaise: number;
  ref: string | null;
}

const MODES: Array<{ mode: TenderMode; label: string; key: string }> = [
  { mode: 'cash', label: 'Cash', key: 'c' },
  { mode: 'card', label: 'Card', key: 'k' },
  { mode: 'upi', label: 'UPI', key: 'u' },
  { mode: 'due', label: 'Due', key: 'd' },
  { mode: 'complimentary', label: 'Comp', key: 'm' },
  { mode: 'other', label: 'Other', key: 'o' },
];
const MODE_ICON: Record<TenderMode, LucideIcon> = { cash: Banknote, card: CreditCard, upi: Smartphone, due: NotebookPen, complimentary: Gift, other: CircleEllipsis };

/**
 * Settle (F10, docs/09 §3). Type the amount received; letter keys switch the focused line's mode
 * (c cash, k card, u UPI, d due, m complimentary, o other); + adds a line; Enter settles once covered.
 * Remaining and change are shown for the cashier; the server checks and records the payment. Also used for a
 * cash-on-delivery online order when it is delivered or collected (fewer modes, its own command).
 */
export function SettleDialog({
  billNo,
  totalPaise,
  settle,
  modes = MODES.map((m) => m.mode),
  title,
  onDone,
  onClose,
  others = [],
}: {
  billNo: string;
  totalPaise: number;
  /** Sends the payment; resolves with the change to return. */
  settle: (tenders: Tender[]) => Promise<number>;
  /** The modes offered (default: all). */
  modes?: readonly TenderMode[];
  title?: string;
  onDone: (changePaise: number) => void;
  onClose: () => void;
  /** Other ways to take the whole amount (add-ons, e.g. "Card on Counter Paytm"): a button each, above the lines. */
  others?: Array<{ key: string; label: string; onPick: () => void }>;
}) {
  const offered = MODES.filter((m) => modes.includes(m.mode));
  const [lines, setLines] = useState<Line[]>([{ mode: 'cash', amount: '', ref: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amountRefs = useRef<Array<HTMLInputElement | null>>([]);
  /** The amount box the on-screen keypad types into: the one last focused. */
  const [active, setActive] = useState(0);

  const amounts = lines.map((l) => (l.amount.trim() === '' && lines.length === 1 ? totalPaise : rupeesToPaise(l.amount)));
  const invalid = amounts.some((a) => a === null);
  const paid = amounts.reduce<number>((s, a) => s + (a ?? 0), 0);
  const nonCash = lines.reduce((s, l, i) => s + (l.mode === 'cash' ? 0 : (amounts[i] ?? 0)), 0);
  const remaining = Math.max(0, totalPaise - paid);
  const change = Math.max(0, paid - totalPaise);
  const missingRef = lines.some((l) => l.mode === 'complimentary' && !l.ref.trim());
  const ready = !invalid && remaining === 0 && nonCash <= totalPaise && !missingRef && !busy;

  const update = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const addLine = () => {
    setLines((ls) => [...ls, { mode: offered.find((m) => m.mode !== 'cash')?.mode ?? 'cash', amount: remaining ? paiseToInput(remaining) : '', ref: '' }]);
    setTimeout(() => amountRefs.current[lines.length]?.focus(), 0);
  };

  /** On-screen keypad: edits the active line's amount, at most two digits after the point. */
  const line = Math.min(active, lines.length - 1);
  const press = (key: string) => {
    const cur = lines[line]?.amount ?? '';
    let next: string;
    if (key === 'back') next = cur.slice(0, -1);
    else if (key === 'clear') next = '';
    else if (key === 'exact') next = paiseToInput(Math.max(0, totalPaise - (paid - (amounts[line] ?? 0))));
    else if (key === '.') next = cur.includes('.') ? cur : `${cur || '0'}.`;
    else {
      next = cur === '' || cur === '0' ? (key === '00' ? '0' : key) : cur + key;
      if (/\.\d{3,}$/.test(next) || next.replace('.', '').length > 9) return;
    }
    update(line, { amount: next });
  };

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const tenders = lines.map((l, i) => ({ mode: l.mode, amountPaise: amounts[i]!, ref: l.ref.trim() || null })).filter((t) => t.amountPaise > 0);
      onDone(await settle(tenders));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not settle the bill.');
      setBusy(false);
    }
  };

  return (
    <Modal title={title ?? `Pay ${billNo}`} onClose={onClose} wide>
      <form
        className="grid gap-6 md:grid-cols-[minmax(0,1fr)_20rem]"
        data-no-touch-keyboard // its own keypad (right) types the amounts; the on-screen keyboard stays away
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {/* left: what is due, how the guest pays, and what came in */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Amount due</p>
              <p className="text-4xl font-extrabold tabular-nums leading-none tracking-tight" data-testid="settle-total">
                {formatINR(totalPaise)}
              </p>
            </div>
            <button type="button" className="btn h-9 rounded-full px-3 text-xs" onClick={addLine}>
              <Plus className="h-3.5 w-3.5" /> Split payment
            </button>
          </div>
          {others.length ? (
            <div className="rounded-xl border border-border p-3" data-testid="settle-others">
              <p className="mb-2 text-xs font-semibold text-muted-foreground">Take the whole amount on a payment machine</p>
              <div className="flex flex-wrap gap-2">
                {others.map((o) => (
                  <button key={o.key} type="button" className="btn" disabled={busy} onClick={o.onPick}>
                    <CreditCard className="h-4 w-4" /> {o.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <ul className="space-y-3">
            {lines.map((l, i) => (
              <li key={i} className={lines.length > 1 ? `rounded-xl border p-2.5 ${i === line ? 'border-ring/60 bg-accent/40' : 'border-border'}` : ''}>
                {/* how the guest pays: equal tiles with an icon; the chosen one filled with the brand colour (keys c k u d m o still work) */}
                <div className="mb-2.5 grid grid-cols-3 gap-1.5 sm:grid-cols-6" role="radiogroup" aria-label={`Payment ${i + 1} mode`}>
                  {offered.map((m) => {
                    const on = l.mode === m.mode;
                    const Icon = MODE_ICON[m.mode];
                    return (
                      <button
                        key={m.mode}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => update(i, { mode: m.mode })}
                        className={`flex h-14 flex-col items-center justify-center gap-1 rounded-xl text-xs font-semibold ${
                          on ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-secondary text-foreground/75 hover:bg-muted hover:text-foreground'
                        }`}
                      >
                        <Icon className="h-[18px] w-[18px]" aria-hidden />
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-2">
                  <input
                    ref={(el) => {
                      amountRefs.current[i] = el;
                    }}
                    {...(i === 0 ? { 'data-autofocus': true } : {})}
                    className="input h-14 min-w-0 flex-1 rounded-xl text-2xl font-bold tabular-nums"
                    inputMode="decimal"
                    aria-label={`Amount ${i + 1}`}
                    placeholder={lines.length === 1 ? paiseToInput(totalPaise) : '0'}
                    value={l.amount}
                    onFocus={() => setActive(i)}
                    onChange={(e) => update(i, { amount: e.target.value })}
                    onKeyDown={(e) => {
                      const m = offered.find((x) => x.key === e.key.toLowerCase());
                      if (m && !e.ctrlKey && !e.altKey) {
                        e.preventDefault();
                        update(i, { mode: m.mode });
                      } else if (e.key === '+') {
                        e.preventDefault();
                        addLine();
                      }
                    }}
                  />
                  {l.mode !== 'cash' ? (
                    <input className="input h-14 w-36 rounded-xl" aria-label={`Reference ${i + 1}`} placeholder={l.mode === 'complimentary' ? 'Reason (required)' : 'Ref / slip no.'} value={l.ref} onChange={(e) => update(i, { ref: e.target.value })} />
                  ) : null}
                  {lines.length > 1 ? (
                    <button type="button" className="flex h-14 w-12 shrink-0 items-center justify-center rounded-xl text-danger hover:bg-danger/10" aria-label={`Remove payment ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>

          {/* what came in, and what happens next; sits at the bottom so both columns end together */}
          <div className="mt-auto space-y-2">
            {invalid ? <p className="text-sm font-semibold text-danger">Amounts are in rupees, e.g. 500 or 499.50.</p> : null}
            {nonCash > totalPaise ? <p className="text-sm font-semibold text-danger">Only cash can be more than the bill.</p> : null}
            {missingRef ? <p className="text-sm font-semibold text-danger">Give a reason for the complimentary bill.</p> : null}
            {error ? (
              <p role="alert" className="text-sm font-semibold text-danger">
                {error}
              </p>
            ) : null}
            <div className="overflow-hidden rounded-2xl border border-border">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm font-semibold text-muted-foreground">Received</span>
                <span className="text-2xl font-extrabold tabular-nums">{formatINR(paid)}</span>
              </div>
              {remaining > 0 ? (
                <div className="flex items-center justify-between border-t border-danger/20 bg-danger/10 px-4 py-3 text-danger">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <CircleAlert className="h-5 w-5" /> Still to pay
                  </span>
                  <span className="text-2xl font-extrabold tabular-nums">{formatINR(remaining)}</span>
                </div>
              ) : change > 0 ? (
                <div className="flex items-center justify-between border-t border-ok/20 bg-[var(--ready)] px-4 py-3 text-[var(--ready-ink)]" data-testid="settle-change">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <HandCoins className="h-5 w-5" /> Change to return
                  </span>
                  <span className="text-2xl font-extrabold tabular-nums">{formatINR(change)}</span>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* right: keypad on a tray (keys keep the focus in the amount box so typing still works), then Pay */}
        <div className="flex flex-col gap-3">
          <div className="grid auto-rows-[4rem] grid-cols-4 gap-2 rounded-2xl bg-secondary p-2" role="group" aria-label="Keypad" data-testid="settle-keypad">
            {['7', '8', '9', 'back', '4', '5', '6', 'clear', '1', '2', '3', 'exact', '.', '0', '00'].map((k) => (
              <button
                key={k}
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => press(k)}
                aria-label={k === 'back' ? 'Delete' : k === 'clear' ? 'Clear' : k === 'exact' ? 'Exact amount' : k}
                className={`flex h-full items-center justify-center rounded-xl font-bold tabular-nums active:brightness-95 ${
                  k === 'exact'
                    ? 'row-span-2 bg-accent text-sm text-accent-foreground ring-1 ring-primary/25 ring-inset'
                    : k === 'back' || k === 'clear'
                      ? 'text-sm text-foreground/70 hover:bg-card/60'
                      : 'bg-card text-2xl text-foreground shadow-[0_1px_0_oklch(0%_0_0/.08)] hover:bg-card/80'
                }`}
              >
                {k === 'back' ? <Delete className="h-5 w-5" aria-hidden /> : k === 'clear' ? 'Clear' : k === 'exact' ? 'Exact' : k}
              </button>
            ))}
          </div>
          <div className="mt-auto grid grid-cols-[auto_1fr] gap-2">
            <button type="button" className="btn h-14 rounded-xl" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary h-14 rounded-xl text-base" disabled={!ready}>
              {busy ? 'Saving…' : 'Pay'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
