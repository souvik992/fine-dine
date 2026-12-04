import type { PlatformLinkInput, PlatformLinkView, UrbanPiperPlatform } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, RefreshCw, Send, Store, UtensilsCrossed } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { ChannelLogo } from '../online/ChannelBadge.js';
import { ErrorText, Field, SwitchRow } from './common.js';

const NAME: Record<UrbanPiperPlatform, string> = { swiggy: 'Swiggy', zomato: 'Zomato' };
const ID_HINT: Record<UrbanPiperPlatform, string> = {
  swiggy: 'Swiggy Partner app › Outlet details (a number, e.g. 123456).',
  zomato: 'Zomato Restaurant Partner app › Outlet info: the Res ID (e.g. 18765432).',
};
const toInput = (v: PlatformLinkView): PlatformLinkInput => ({
  city: v.city,
  address: v.address,
  phone: v.phone,
  platforms: [...v.platforms],
  swiggyId: v.swiggyId,
  zomatoId: v.zomatoId,
  enabled: v.enabled,
  packMode: v.packMode,
  packValue: v.packValue,
});

/**
 * Settings › Online orders › Swiggy & Zomato: the owner links the outlet to Swiggy and Zomato from the POS (through the
 * order hub's UrbanPiper link) — their restaurant ids and store details, then store details and menu sent, with the
 * hub's activity below. Shown once the outlet is connected to the hub.
 */
export function PlatformLinkCard() {
  const { api } = useApp();
  const qc = useQueryClient();
  const view = useQuery({ queryKey: ['online-platforms'], queryFn: () => api.get<PlatformLinkView>('/v1/online/platforms'), refetchInterval: 15_000, retry: false });
  const [draft, setDraft] = useState<PlatformLinkInput | null>(null);
  const [busy, setBusy] = useState<'save' | 'store' | 'menu' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string; warnings: string[] } | null>(null);

  const v = view.data;
  if (view.error) {
    return (
      <PlatformShell>
        <ErrorText error={view.error instanceof ApiError ? view.error.message : 'Could not reach the outlet server.'} />
        <button type="button" className="btn mt-2 h-9" onClick={() => void view.refetch()}>
          <RefreshCw className="h-4 w-4" /> Try again
        </button>
      </PlatformShell>
    );
  }
  if (!v) return <PlatformShell><p className="text-sm text-muted-foreground">Loading…</p></PlatformShell>;
  if (!v.available) {
    return (
      <PlatformShell>
        <p className="text-sm">Swiggy and Zomato are not switched on for your order hub yet. Ask DinePOS support to turn them on, then come back here.</p>
      </PlatformShell>
    );
  }

  const d = draft ?? toInput(v);
  const dirty = draft !== null;
  const set = (patch: Partial<PlatformLinkInput>) => {
    setResult(null);
    setDraft({ ...d, ...patch });
  };
  const toggle = (p: UrbanPiperPlatform, on: boolean) => set({ platforms: on ? [...new Set([...d.platforms, p])] : d.platforms.filter((x) => x !== p) });

  const run = async (what: 'save' | 'store' | 'menu') => {
    setBusy(what);
    setError(null);
    setResult(null);
    try {
      if (what === 'save') {
        await api.send<PlatformLinkView>('POST', '/v1/online/platforms', d);
        setDraft(null);
        setResult({ ok: true, text: v.set ? 'Saved. Send the store details again so Swiggy and Zomato get the changes.' : 'Saved. Next: step 1, Send store details.', warnings: [] });
      } else {
        const r = await api.send<{ ok: boolean; message: string; warnings?: string[] }>('POST', `/v1/online/platforms/${what}`);
        setResult({ ok: r.ok, text: r.message, warnings: r.warnings ?? [] });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the outlet server.');
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: ['online-platforms'] });
    }
  };

  return (
    <PlatformShell status={v.set ? (v.menuSent ? 'Menu sent' : 'Details saved') : 'Not set up'} ok={v.set && v.menuSent}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Ask Swiggy and Zomato (their partner apps › Help) to take your orders through a POS, with <b>UrbanPiper</b> as the integration partner.</li>
        <li>Enter your restaurant IDs and store details below and press Save.</li>
        <li>Press <b>Send store details</b>. When the activity shows them accepted (a few minutes), press <b>Send menu</b>.</li>
      </ol>

      <div className="divide-y divide-border">
        {(['swiggy', 'zomato'] as const).map((p) => (
          <SwitchRow key={p} checked={d.platforms.includes(p)} onChange={(on) => toggle(p, on)} label={NAME[p]} icon={<ChannelLogo channel={p} px={32} />}>
            {d.platforms.includes(p) ? (
              <input
                className="input h-9 w-44"
                inputMode="numeric"
                value={p === 'swiggy' ? d.swiggyId : d.zomatoId}
                onChange={(e) => set(p === 'swiggy' ? { swiggyId: e.target.value.trim() } : { zomatoId: e.target.value.trim() })}
                placeholder={`${NAME[p]} restaurant ID`}
                aria-label={`${NAME[p]} restaurant ID`}
                title={ID_HINT[p]}
              />
            ) : null}
          </SwitchRow>
        ))}
      </div>
      {d.platforms.length ? <p className="mt-1 text-xs text-muted-foreground">{d.platforms.map((p) => ID_HINT[p]).join(' ')}</p> : null}

      <div className="mt-4 grid grid-cols-3 gap-3">
        <Field label="City">
          <input className="input" value={d.city} onChange={(e) => set({ city: e.target.value })} placeholder="Kolkata" aria-label="City" />
        </Field>
        <Field label="Store phone">
          <input className="input" inputMode="tel" value={d.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="9830012345" aria-label="Store phone" />
        </Field>
        <Field label="Packaging charge" hint="Swiggy and Zomato take it per item only.">
          <div className="flex gap-2">
            <select className="input" value={d.packMode} onChange={(e) => set({ packMode: e.target.value as PlatformLinkInput['packMode'] })} aria-label="Packaging charge">
              <option value="none">None</option>
              <option value="per_item">₹ per item</option>
              <option value="percent">% of price</option>
            </select>
            {d.packMode !== 'none' ? <input className="input w-20" inputMode="decimal" value={d.packValue} onChange={(e) => set({ packValue: e.target.value })} placeholder={d.packMode === 'percent' ? '5' : '10'} aria-label="Packaging amount" /> : null}
          </div>
        </Field>
      </div>
      <div className="mt-3">
        <Field label="Address" hint="As customers see it on Swiggy and Zomato.">
          <input className="input" value={d.address} onChange={(e) => set({ address: e.target.value })} aria-label="Address" />
        </Field>
      </div>
      <div className="mt-2 divide-y divide-border">
        <SwitchRow checked={d.enabled} onChange={(on) => set({ enabled: on })} label="Take Swiggy and Zomato orders" hint="Off: the outlet is switched off on both, and their orders are refused." />
      </div>

      <ErrorText error={error} />
      {result ? (
        <div className={`mt-3 rounded-lg border p-3 text-sm ${result.ok ? 'border-ok/40 bg-ok/10' : 'border-danger/40 bg-danger/10'}`} role="status">
          <p className="font-semibold">{result.text}</p>
          {result.warnings.length ? (
            <ul className="mt-2 list-disc pl-5 text-muted-foreground">
              {result.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy !== null || (!dirty && v.set)} onClick={() => void run('save')}>
          {busy === 'save' ? 'Saving…' : v.set && !dirty ? 'Saved' : 'Save'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || dirty || !v.set} onClick={() => void run('store')} title={dirty ? 'Save the changes first' : undefined}>
          <Store className="h-4 w-4" /> {busy === 'store' ? 'Sending…' : '1. Send store details'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || dirty || !v.set} onClick={() => void run('menu')} title={dirty ? 'Save the changes first' : undefined}>
          <UtensilsCrossed className="h-4 w-4" /> {busy === 'menu' ? 'Sending…' : '2. Send menu'}
        </button>
        {v.menuSent ? <span className="text-xs text-muted-foreground">Menu changes now go to Swiggy and Zomato by themselves.</span> : null}
      </div>

      {v.log.length ? (
        <div className="mt-5">
          <div className="mb-1 flex items-center gap-2">
            <h4 className="text-sm font-semibold">Activity</h4>
            {v.pending ? <span className="text-xs text-muted-foreground">· {v.pending} waiting to send</span> : null}
            <button type="button" className="btn ml-auto h-7 px-2 text-xs" onClick={() => void view.refetch()} aria-label="Refresh activity">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
          <ul className="max-h-56 overflow-auto rounded-lg border border-border text-xs" aria-label="Swiggy and Zomato activity">
            {v.log.map((l, i) => (
              <li key={`${l.at}-${i}`} className="flex gap-2 border-b border-border px-3 py-1.5 last:border-b-0">
                <span className="shrink-0 tabular-nums text-muted-foreground">{new Date(l.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                <span className={`shrink-0 font-semibold ${l.ok ? '' : 'text-danger'}`}>{l.kind}</span>
                <span className={l.ok ? '' : 'text-danger'}>{l.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </PlatformShell>
  );
}

function PlatformShell({ children, status, ok }: { children: ReactNode; status?: string; ok?: boolean }) {
  return (
    <section className="mb-8 rounded-xl border border-border bg-card p-4" aria-label="Swiggy and Zomato" data-testid="platform-link">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="text-lg font-semibold">Swiggy &amp; Zomato</h3>
        {status ? (
          <span className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${ok ? 'bg-ok/15 text-ok' : 'bg-secondary text-muted-foreground'}`}>
            {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />} {status}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}
