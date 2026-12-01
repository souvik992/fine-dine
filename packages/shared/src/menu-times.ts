// Menu timings: a category or a dish sells only in its time windows (breakfast 07:00–11:00, bar 18:00–01:00 …).
// No windows (null) means all day. Pure: the server refuses orders with it, the screens grey dishes out with it.
import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time like 07:30');

/** One window: on these weekdays (0 = Sunday … 6 = Saturday), from `from` until `to` (outlet time). `to` before `from`
 * runs past midnight and belongs to the day it starts on (Fri 22:00–02:00 covers Saturday 01:00). */
export const menuTimeWindowSchema = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    from: hhmm,
    to: hhmm,
  })
  .strict()
  .refine((w) => w.from !== w.to, { message: 'from and to cannot be the same time', path: ['to'] })
  .transform((w) => ({ ...w, days: [...new Set(w.days)].sort((a, b) => a - b) }));

/** Up to 6 windows; null = all day. */
export const menuTimesSchema = z.array(menuTimeWindowSchema).min(1).max(6).nullable();

export type MenuTimeWindow = z.infer<typeof menuTimeWindowSchema>;
export type MenuTimes = MenuTimeWindow[] | null;

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const fmt = new Map<string, Intl.DateTimeFormat>();

/** Weekday (0 = Sunday) and minutes since midnight at `at` in `timeZone`. */
export function localWeekMinute(at: Date, timeZone: string): { day: number; minute: number } {
  let f = fmt.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    fmt.set(timeZone, f);
  }
  const parts = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
  return { day: WEEKDAY[parts.weekday!]!, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** True when `times` allow selling at `at` (null: always). */
export function withinMenuTimes(times: MenuTimes | undefined, at: Date, timeZone: string): boolean {
  if (!times || times.length === 0) return true;
  const { day, minute } = localWeekMinute(at, timeZone);
  const yesterday = (day + 6) % 7;
  return times.some((w) => {
    const from = toMin(w.from);
    const to = toMin(w.to);
    if (from < to) return w.days.includes(day) && minute >= from && minute < to;
    // past midnight: the evening part today, or the early part of the window that started yesterday
    return (w.days.includes(day) && minute >= from) || (w.days.includes(yesterday) && minute < to);
  });
}

/** The times that apply to a dish: its own and every category above it. All must allow it. */
export function itemTimes(
  item: { categoryId: string; times?: MenuTimes },
  categories: ReadonlyArray<{ id: string; parentId?: string | null; times?: MenuTimes }>,
): MenuTimes[] {
  const out: MenuTimes[] = [];
  if (item.times) out.push(item.times);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const seen = new Set<string>();
  for (let c = byId.get(item.categoryId); c && !seen.has(c.id); c = c.parentId ? byId.get(c.parentId) : undefined) {
    seen.add(c.id);
    if (c.times) out.push(c.times);
  }
  return out;
}

/** True when the dish and its categories all allow selling at `at`. */
export function itemOnTime(
  item: { categoryId: string; times?: MenuTimes },
  categories: ReadonlyArray<{ id: string; parentId?: string | null; times?: MenuTimes }>,
  at: Date,
  timeZone: string,
): boolean {
  return itemTimes(item, categories).every((t) => withinMenuTimes(t, at, timeZone));
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Mon–Fri", "Sat, Sun", "Every day". */
export function daysLabel(days: readonly number[]): string {
  const d = [...new Set(days)].sort((a, b) => a - b);
  if (d.length === 7) return 'Every day';
  // a run of three or more days in a row (Mon–Fri); Sunday counts after Saturday for "Sat–Sun" style runs
  const runStart = d.length >= 3 && d.every((v, i) => i === 0 || v === d[i - 1]! + 1);
  if (runStart) return `${DAY_SHORT[d[0]!]}–${DAY_SHORT[d[d.length - 1]!]}`;
  return d.map((v) => DAY_SHORT[v]).join(', ');
}

/** "07:00–11:00", "Mon–Fri 07:00–11:00; Sat, Sun 08:00–12:00". Empty for all day. */
export function menuTimesLabel(times: MenuTimes | undefined): string {
  if (!times || times.length === 0) return '';
  return times.map((w) => `${w.days.length === 7 ? '' : `${daysLabel(w.days)} `}${w.from}–${w.to}`).join('; ');
}

/**
 * Null when the dish sells at `at`; else when it is served, for a greyed-out tile ("07:00–11:00"): the closed windows
 * of the dish and its categories, the dish's own first. Empty text never happens (a closed dish has windows).
 */
export function offTimeText(
  item: { categoryId: string; times?: MenuTimes },
  categories: ReadonlyArray<{ id: string; parentId?: string | null; times?: MenuTimes }>,
  at: Date,
  timeZone: string,
): string | null {
  const closed = itemTimes(item, categories).filter((t) => !withinMenuTimes(t, at, timeZone));
  return closed.length ? closed.map(menuTimesLabel).join(' · ') : null;
}
