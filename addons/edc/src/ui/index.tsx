// Payment machines add-on: screens in the DinePOS terminal (loaded after the terminal checked the signature, ADR-0004).
// Uses the terminal's React (window.__DINEPOS__), the terminal's .btn/.input classes and its own `edc:` utilities.
//  - Settings › Payment machines: add, change, test and remove machines; the daily match (and Reverse on machine)
//  - Settle: "Card on <machine>" / "UPI on <machine>" buttons (DinePOS 0.1.20+), which open the Pay screen
//  - an invisible overlay keeps the list of machines fresh for the Settle box
import { useEffect } from 'react';
import { activeMachines, loadMachines, type Host } from './api.js';
import { Pay } from './Pay.js';
import { Settings } from './Settings.js';
import './ui.css';

function Loader({ host }: { host: Host }) {
  useEffect(() => {
    if (!host.can('bill.settle')) return;
    void loadMachines(host);
    const t = setInterval(() => void loadMachines(host), 60_000);
    return () => clearInterval(t);
  }, [host]);
  return null;
}

/** One button per machine and way of paying it is set up for ("Card on Counter Paytm"). */
const options = () =>
  activeMachines().flatMap((m) =>
    m.modes.map((mode) => ({ id: `${m.id}:${mode}`, label: `${mode === 'UPI' ? 'UPI' : 'Card'} on ${m.name}`, right: 'bill.settle' })),
  );

window.__DINEPOS__?.register('edc', {
  settings: { label: 'Payment machines', hint: 'Paytm and Pine Labs card machines, wireless or wired', right: 'admin', Screen: Settings },
  overlay: Loader,
  tender: { options, Pay },
});

declare global {
  interface Window {
    __DINEPOS__?: { register(id: string, reg: unknown): void };
  }
}
