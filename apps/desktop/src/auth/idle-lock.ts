// Screen timeout (Settings › This terminal): after this many minutes with nobody touching the terminal it locks itself,
// like the Lock button (the sign-in stays; the same person's PIN opens it). Off by default. Kept on this terminal only.
import { useEffect, useState } from 'react';

export interface IdleLock {
  on: boolean;
  minutes: number;
}

const KEY = 'dinepos.idleLock';
const CHANGED = 'dinepos-idle-lock-changed';
export const IDLE_DEFAULT: IdleLock = { on: false, minutes: 5 };
export const IDLE_MIN = 1;
export const IDLE_MAX = 120;

/** A stored value read back safely: anything odd falls back to off, 5 minutes; minutes kept between 1 and 120. */
export function parseIdleLock(raw: string | null): IdleLock {
  if (!raw) return IDLE_DEFAULT;
  try {
    const v = JSON.parse(raw) as Partial<IdleLock>;
    const minutes = Number.isInteger(v.minutes) ? Math.min(IDLE_MAX, Math.max(IDLE_MIN, v.minutes!)) : IDLE_DEFAULT.minutes;
    return { on: v.on === true, minutes };
  } catch {
    return IDLE_DEFAULT;
  }
}

export function loadIdleLock(): IdleLock {
  try {
    return parseIdleLock(localStorage.getItem(KEY));
  } catch {
    return IDLE_DEFAULT;
  }
}

export function saveIdleLock(v: IdleLock): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // not kept (private profile): it still applies until the app closes
  }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: v }));
}

/** The setting, following changes made in Settings while the app runs. */
export function useIdleLockSetting(): IdleLock {
  const [v, setV] = useState(loadIdleLock);
  useEffect(() => {
    const on = (e: Event) => setV((e as CustomEvent<IdleLock>).detail);
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, []);
  return v;
}

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/** Calls `onIdle` once after `minutes` without a touch, key, click or scroll; any of them starts the wait again. */
export function useIdleTimer(active: boolean, minutes: number, onIdle: () => void): void {
  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(onIdle, minutes * 60_000);
    let last = 0;
    const reset = () => {
      const now = Date.now();
      if (now - last < 1_000) return; // a moving mouse sends many events; once a second is enough
      last = now;
      clearTimeout(timer);
      timer = setTimeout(onIdle, minutes * 60_000);
    };
    for (const e of ACTIVITY) window.addEventListener(e, reset, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of ACTIVITY) window.removeEventListener(e, reset);
    };
  }, [active, minutes, onIdle]);
}
