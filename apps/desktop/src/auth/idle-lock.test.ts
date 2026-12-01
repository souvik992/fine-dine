import { describe, expect, it } from 'vitest';
import { IDLE_DEFAULT, parseIdleLock } from './idle-lock.js';

describe('screen timeout setting', () => {
  it('is off, 5 minutes, until set', () => {
    expect(parseIdleLock(null)).toEqual(IDLE_DEFAULT);
    expect(IDLE_DEFAULT).toEqual({ on: false, minutes: 5 });
  });

  it('reads what was saved, minutes kept between 1 and 120', () => {
    expect(parseIdleLock('{"on":true,"minutes":10}')).toEqual({ on: true, minutes: 10 });
    expect(parseIdleLock('{"on":true,"minutes":0}')).toEqual({ on: true, minutes: 1 });
    expect(parseIdleLock('{"on":true,"minutes":500}')).toEqual({ on: true, minutes: 120 });
    expect(parseIdleLock('{"on":"yes","minutes":2.5}')).toEqual({ on: false, minutes: 5 });
    expect(parseIdleLock('not json')).toEqual(IDLE_DEFAULT);
  });
});
