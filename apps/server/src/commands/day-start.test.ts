import { newId, OWNER_ROLE_ID } from '@dinepos/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashPin } from '../auth/pin.js';
import { dayStatus, zReportPreview } from '../queries/day.js';
import { useHarness } from '../testing/command-harness.js';
import { seedOutlet } from '../testing/order-fixture.js';

// Start of day (cash in hand) and the day-end choices: print the sales report or not, preview it, print it again.
describe('StartDay, day status, Z-report preview and PrintZReport', () => {
  const h = useHarness();
  beforeEach(() => seedOutlet(h));
  const opening = () => h.db.prepare("SELECT business_date, amount_paise FROM cash_movement WHERE kind = 'opening'").all();

  it('a new business date is not started until the cash in hand is entered', () => {
    expect(dayStatus(h.db)).toMatchObject({ businessDate: '2026-11-02', started: false, openingCashPaise: null });
    h.run('StartDay', { openingCashPaise: 250_000 });
    expect(dayStatus(h.db)).toMatchObject({ businessDate: '2026-11-02', started: true, openingCashPaise: 250_000 });
    expect(opening()).toEqual([{ business_date: '2026-11-02', amount_paise: 250_000 }]);
  });

  it('a day is started once; the next date after day end must be started again', () => {
    h.run('StartDay', { openingCashPaise: 0 });
    expect(h.fail('StartDay', { openingCashPaise: 100 }, 'INVALID_STATE').message).toMatch(/already started/);
    h.run('DayEnd', { cashCountedPaise: 0 });
    expect(dayStatus(h.db)).toMatchObject({ businessDate: '2026-11-03', started: false });
  });

  it('the cash in hand counts toward the cash expected at day end', () => {
    h.run('StartDay', { openingCashPaise: 150_000 });
    const z = (h.run('DayEnd', { cashCountedPaise: 150_000 }).result as { zReport: { cashExpectedPaise: number } }).zReport;
    expect(z.cashExpectedPaise).toBe(150_000);
  });

  it('day end prints the sales report unless asked not to', () => {
    h.run('DayEnd', { cashCountedPaise: 0, print: false });
    expect(h.db.prepare("SELECT count(*) FROM print_job WHERE doc_kind = 'zreport'").pluck().get()).toBe(0);
    // printed afterwards from the closed day's stored report
    h.run('PrintZReport', { businessDate: '2026-11-02' });
    const p = h.db.prepare("SELECT preview_text FROM print_job WHERE doc_kind = 'zreport'").pluck().get() as string;
    expect(p).toContain('2026-11-02');
    expect(h.fail('PrintZReport', { businessDate: '2026-11-03' }, 'NOT_FOUND').message).toMatch(/not closed/);
    // before closing: the open day's report so far, with the cash counted
    h.run('PrintZReport', { cashCountedPaise: 12_345 });
    const open = h.db.prepare("SELECT preview_text FROM print_job WHERE doc_kind = 'zreport' ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
    expect(open).toContain('2026-11-03');
    expect(open).toContain('(open)');
    expect(open).toContain('123.45');
    h.fail('PrintZReport', {}, 'VALIDATION');
  });

  it('a signed-in person closing the day must enter a PIN of someone allowed to close it', () => {
    const owner = newId();
    h.db.prepare('INSERT INTO app_user (id, name, role_id, pin_hash) VALUES (?, ?, ?, ?)').run(owner, 'Asha', OWNER_ROLE_ID, hashPin('1234', 2));
    const actor = (pin?: string) => ({ actor: { deviceId: null, userId: owner, sessionKey: 's1', ...(pin ? { managerPin: pin } : {}) } });
    expect(h.fail('DayEnd', { cashCountedPaise: 0 }, 'PIN_REQUIRED', actor()).message).toMatch(/PIN to close the day/);
    h.fail('DayEnd', { cashCountedPaise: 0 }, 'PIN_REQUIRED', actor('9999'));
    expect(dayStatus(h.db).businessDate).toBe('2026-11-02');
    h.run('DayEnd', { cashCountedPaise: 0 }, actor('1234'));
    expect(dayStatus(h.db).businessDate).toBe('2026-11-03');
  });

  it('the preview shows the report as it would print, without closing the day', () => {
    const text = zReportPreview(h.db, 50_000, TEST_TZ, new Date('2026-11-02T15:00:00Z'));
    expect(text).toContain('2026-11-02');
    expect(text).toContain('(open)');
    expect(dayStatus(h.db).businessDate).toBe('2026-11-02');
  });
});

const TEST_TZ = 'Asia/Kolkata';
