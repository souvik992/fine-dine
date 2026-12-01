import { menuTimesLabel, type MenuTimes, type MenuTimeWindow } from '@dinepos/shared';
import { Clock, Plus, Trash2 } from 'lucide-react';

const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** Problems with typed windows, or null. The server checks the same (shared menuTimesSchema). */
export function menuTimesProblem(times: MenuTimes): string | null {
  if (!times) return null;
  for (const w of times) {
    if (w.days.length === 0) return 'Pick at least one day for each time.';
    if (!w.from || !w.to) return 'Enter both times (from and until).';
    if (w.from === w.to) return 'From and until cannot be the same time.';
  }
  return null;
}

/**
 * Menu timings for a dish or a category: "All day", or up to 6 windows (days + from–until). A window that ends before
 * it starts runs past midnight (bar 18:00–01:00). Outside its times the dish is greyed out on the billing screen.
 */
export function MenuTimesEditor({ value, onChange, what }: { value: MenuTimes; onChange: (t: MenuTimes) => void; what: 'item' | 'category' }) {
  const windows = value ?? [];
  const put = (i: number, patch: Partial<MenuTimeWindow>) => onChange(windows.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const flipDay = (i: number, d: number) => {
    const days = windows[i]!.days.includes(d) ? windows[i]!.days.filter((x) => x !== d) : [...windows[i]!.days, d].sort((a, b) => a - b);
    put(i, { days });
  };
  return (
    <fieldset className="mt-3 rounded-lg border border-border p-3" aria-label="Menu timings">
      <legend className="flex items-center gap-1 px-1 text-sm font-semibold">
        <Clock className="h-4 w-4" aria-hidden /> Available times
      </legend>
      <div className="mb-2 flex gap-2" role="radiogroup" aria-label="When it is sold">
        <button type="button" role="radio" aria-checked={value === null} className={`btn h-9 ${value === null ? 'btn-primary' : ''}`} onClick={() => onChange(null)}>
          All day
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={value !== null}
          className={`btn h-9 ${value !== null ? 'btn-primary' : ''}`}
          onClick={() => value === null && onChange([{ days: ALL_DAYS, from: '07:00', to: '11:00' }])}
        >
          Set times
        </button>
      </div>
      {value === null ? (
        <p className="text-xs text-muted-foreground">Sold whenever the restaurant is open.</p>
      ) : (
        <>
          <div className="space-y-2">
            {windows.map((w, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-secondary/50 p-2">
                <div className="flex gap-1" role="group" aria-label={`Days for time ${i + 1}`}>
                  {DAYS.map(([d, label]) => (
                    <button
                      key={d}
                      type="button"
                      role="checkbox"
                      aria-checked={w.days.includes(d)}
                      onClick={() => flipDay(i, d)}
                      className={`h-8 w-10 rounded-md text-xs font-semibold ${w.days.includes(d) ? 'bg-foreground text-background' : 'border border-border bg-card'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1 text-sm">
                  from
                  <input type="time" className="input h-9 w-28" value={w.from} onChange={(e) => put(i, { from: e.target.value })} aria-label={`From, time ${i + 1}`} />
                </label>
                <label className="flex items-center gap-1 text-sm">
                  until
                  <input type="time" className="input h-9 w-28" value={w.to} onChange={(e) => put(i, { to: e.target.value })} aria-label={`Until, time ${i + 1}`} />
                </label>
                {w.to && w.from && w.to < w.from ? <span className="text-xs text-muted-foreground">(past midnight)</span> : null}
                <button
                  type="button"
                  className="btn ml-auto h-9 w-9 px-0"
                  aria-label={`Remove time ${i + 1}`}
                  onClick={() => onChange(windows.length === 1 ? null : windows.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          {windows.length < 6 ? (
            <button type="button" className="btn mt-2 h-8" onClick={() => onChange([...windows, { days: ALL_DAYS, from: '19:00', to: '23:00' }])}>
              <Plus className="h-4 w-4" /> Add another time
            </button>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">
            {what === 'category' ? 'Every item in this category' : 'This item'} shows greyed out on the billing screen outside these times and comes back by itself.
            {what === 'item' ? ' The category’s times apply too.' : ''}
          </p>
        </>
      )}
    </fieldset>
  );
}

/** "07:00–11:00" for lists; empty for all day. */
export const timesText = (t: MenuTimes | undefined) => menuTimesLabel(t ?? null);
