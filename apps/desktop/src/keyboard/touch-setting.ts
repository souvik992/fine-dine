import type { OutletConfig } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApp } from '../app-context.js';

// Touch POS machines (no keyboard): the on-screen number pad and keyboard (TouchKeyboard.tsx). The outlet turns it on
// for every terminal (Settings › Outlet & bills, `pos.touchKeyboard`); each terminal may follow that or say on/off
// (Settings › This terminal), as POS systems keep it a per-device setting.

export type TouchChoice = 'outlet' | 'on' | 'off';

const KEY = 'dinepos.touchKeyboard';
/** the outlet's last known value, so the sign-in screen (before the config can be read) follows it too */
const OUTLET_KEY = 'dinepos.touchKeyboard.outlet';
const CHANGED = 'dinepos:touch-keyboard';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function loadTouchChoice(): TouchChoice {
  const v = read(KEY);
  return v === 'on' || v === 'off' ? v : 'outlet';
}

export function saveTouchChoice(v: TouchChoice): void {
  try {
    if (v === 'outlet') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    // not kept (private profile): it still applies until the app closes
  }
  window.dispatchEvent(new CustomEvent(CHANGED));
}

/** This terminal's choice, following changes made in Settings while the app runs. */
export function useTouchChoice(): TouchChoice {
  const [v, setV] = useState(loadTouchChoice);
  useEffect(() => {
    const on = () => setV(loadTouchChoice());
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, []);
  return v;
}

/** Is the on-screen keyboard on here? The terminal's own choice, else the outlet's setting. */
export function useTouchKeyboard(): boolean {
  const { api, session } = useApp();
  const choice = useTouchChoice();
  const signedIn = !!session && !session.locked;
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config'), staleTime: 60_000, enabled: signedIn });
  const outletValue = config.data?.['pos.touchKeyboard'];
  useEffect(() => {
    if (outletValue === undefined) return;
    try {
      localStorage.setItem(OUTLET_KEY, outletValue ? '1' : '0');
    } catch {
      /* not kept */
    }
  }, [outletValue]);
  if (choice !== 'outlet') return choice === 'on';
  return outletValue ?? read(OUTLET_KEY) === '1';
}
