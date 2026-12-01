import { describe, expect, it } from 'vitest';
import { itemOnTime, menuTimesLabel, offTimeText, menuTimesSchema, withinMenuTimes, type MenuTimes } from './menu-times.js';

const IST = 'Asia/Kolkata';
// 2026-11-02 is a Monday. IST = UTC+05:30.
const at = (isoLocal: string) => new Date(`${isoLocal}+05:30`);
const ALL = [0, 1, 2, 3, 4, 5, 6];
const breakfast: MenuTimes = [{ days: ALL, from: '07:00', to: '11:00' }];

describe('menu timings', () => {
  it('no times: always on', () => {
    expect(withinMenuTimes(null, at('2026-11-02T03:00:00'), IST)).toBe(true);
    expect(withinMenuTimes(undefined, at('2026-11-02T03:00:00'), IST)).toBe(true);
  });

  it('a daytime window: from is inside, to is outside', () => {
    expect(withinMenuTimes(breakfast, at('2026-11-02T06:59:00'), IST)).toBe(false);
    expect(withinMenuTimes(breakfast, at('2026-11-02T07:00:00'), IST)).toBe(true);
    expect(withinMenuTimes(breakfast, at('2026-11-02T10:59:00'), IST)).toBe(true);
    expect(withinMenuTimes(breakfast, at('2026-11-02T11:00:00'), IST)).toBe(false);
  });

  it('weekdays only', () => {
    const weekdays: MenuTimes = [{ days: [1, 2, 3, 4, 5], from: '12:00', to: '15:00' }];
    expect(withinMenuTimes(weekdays, at('2026-11-02T13:00:00'), IST)).toBe(true); // Monday
    expect(withinMenuTimes(weekdays, at('2026-11-08T13:00:00'), IST)).toBe(false); // Sunday
  });

  it('past midnight belongs to the day it starts on', () => {
    const friNight: MenuTimes = [{ days: [5], from: '22:00', to: '02:00' }];
    expect(withinMenuTimes(friNight, at('2026-11-06T23:00:00'), IST)).toBe(true); // Friday 23:00
    expect(withinMenuTimes(friNight, at('2026-11-07T01:30:00'), IST)).toBe(true); // Saturday 01:30, Friday's window
    expect(withinMenuTimes(friNight, at('2026-11-07T02:00:00'), IST)).toBe(false);
    expect(withinMenuTimes(friNight, at('2026-11-07T23:00:00'), IST)).toBe(false); // Saturday night: not listed
    expect(withinMenuTimes(friNight, at('2026-11-06T01:00:00'), IST)).toBe(false); // Friday 01:00 is Thursday's night
  });

  it('several windows: any one is enough', () => {
    const meals: MenuTimes = [
      { days: ALL, from: '12:00', to: '15:00' },
      { days: ALL, from: '19:00', to: '23:00' },
    ];
    expect(withinMenuTimes(meals, at('2026-11-02T16:00:00'), IST)).toBe(false);
    expect(withinMenuTimes(meals, at('2026-11-02T20:00:00'), IST)).toBe(true);
  });

  it('a dish needs its own times and every category above it', () => {
    const cats = [
      { id: 'drinks', times: null },
      { id: 'bar', parentId: 'drinks', times: [{ days: ALL, from: '18:00', to: '01:00' }] as MenuTimes },
    ];
    const beer = { categoryId: 'bar' };
    expect(itemOnTime(beer, cats, at('2026-11-02T17:00:00'), IST)).toBe(false);
    expect(itemOnTime(beer, cats, at('2026-11-02T19:00:00'), IST)).toBe(true);
    const happyHour = { categoryId: 'bar', times: [{ days: ALL, from: '18:00', to: '20:00' }] as MenuTimes };
    expect(itemOnTime(happyHour, cats, at('2026-11-02T21:00:00'), IST)).toBe(false);
    // a category that is its own parent by mistake does not loop
    expect(itemOnTime({ categoryId: 'x' }, [{ id: 'x', parentId: 'x' }], at('2026-11-02T21:00:00'), IST)).toBe(true);
  });

  it('checks what is typed: real times, from and to differ, days sorted once', () => {
    expect(menuTimesSchema.safeParse([{ days: [1], from: '7:00', to: '11:00' }]).success).toBe(false);
    expect(menuTimesSchema.safeParse([{ days: [1], from: '11:00', to: '11:00' }]).success).toBe(false);
    expect(menuTimesSchema.safeParse([{ days: [], from: '07:00', to: '11:00' }]).success).toBe(false);
    expect(menuTimesSchema.safeParse([]).success).toBe(false);
    expect(menuTimesSchema.parse([{ days: [5, 1, 5], from: '07:00', to: '11:00' }])).toEqual([{ days: [1, 5], from: '07:00', to: '11:00' }]);
    expect(menuTimesSchema.parse(null)).toBeNull();
  });

  it('a closed dish says when it is served; an open one says nothing', () => {
    const cats = [{ id: 'bf', times: breakfast }];
    expect(offTimeText({ categoryId: 'bf' }, cats, at('2026-11-02T13:00:00'), IST)).toBe('07:00–11:00');
    expect(offTimeText({ categoryId: 'bf' }, cats, at('2026-11-02T08:00:00'), IST)).toBeNull();
    expect(offTimeText({ categoryId: 'none' }, cats, at('2026-11-02T13:00:00'), IST)).toBeNull();
  });

  it('reads as plain text', () => {
    expect(menuTimesLabel(breakfast)).toBe('07:00–11:00');
    expect(menuTimesLabel([{ days: [1, 2, 3, 4, 5], from: '12:00', to: '15:00' }, { days: [0, 6], from: '08:00', to: '12:00' }])).toBe('Mon–Fri 12:00–15:00; Sun, Sat 08:00–12:00');
    expect(menuTimesLabel(null)).toBe('');
  });
});
