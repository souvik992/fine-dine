import type { PlatformLinkInput, PlatformLinkView, UrbanPiperPlatform } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Store, UtensilsCrossed } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { Modal } from '../components/Modal.js';
import { ErrorText, Field } from './common.js';

export const PLATFORM_NAME: Record<UrbanPiperPlatform, string> = { swiggy: 'Swiggy', zomato: 'Zomato' };
const ID_LABEL: Record<UrbanPiperPlatform, string> = { swiggy: 'Swiggy restaurant ID', zomato: 'Zomato Res ID' };
const ID_HINT: Record<UrbanPiperPlatform, string> = {
  swiggy: 'Swiggy Partner app › Outlet details.',
  zomato: 'Zomato Partner app › Outlet info.',
};
export const PLATFORM_QUERY = ['online-platforms'] as const;

/** Is this platform set up at the hub (its id saved)? For the Setup button's tick. */
export const platformSetUp = (v: PlatformLinkView | undefined, p: UrbanPiperPlatform): boolean =>
  Boolean(v?.set && v.platforms.includes(p) && (p === 'swiggy' ? v.swiggyId : v.zomatoId));

interface Draft {
  id: string;
  city: string;
  address: string;
  phone: string;
  packMode: PlatformLinkInput['packMode'];
  packValue: string;
}

/**
 * Settings › Online orders › Channels › Swiggy / Zomato › Setup: the owner links the outlet to the platform through the
 * order hub's UrbanPiper link — the restaurant's id there and the store details (shared by Swiggy and Zomato), then
 * store details and menu sent, with the hub's activity. Opened only while connected to the hub.
 */
export function PlatformSetupDialog({ platform, onClose }: { platform: UrbanPiperPlatform; onClose: () => void }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const name = PLATFORM_NAME[platform];
  const view = useQuery({ queryKey: PLATFORM_QUERY, queryFn: () => api.get<PlatformLinkView>('/v1/online/platforms'), refetchInterval: 15_000, retry: false });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<'save' | 'store' | 'menu' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string; warnings: string[] } | null>(null);
  const title = `${name} setup`;

  const v = view.data;
  if (view.error) {
    return (
      <Modal title={title} onClose={onClose}>
        <ErrorText error={view.error instanceof ApiError ? view.error.message : 'Could not reach the outlet server.'} />
        <button type="button" className="btn mt-3 h-9" onClick={() => void view.refetch()}>
          <RefreshCw className="h-4 w-4" /> Try again
        </button>
      </Modal>
    );
  }
  if (!v) {
    return (
      <Modal title={title} onClose={onClose}>
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Modal>
    );
  }
  if (!v.available) {
    return (
      <Modal title={title} onClose={onClose}>
        <p className="text-sm">{name} is not switched on for your order hub yet. Ask DinePOS support to turn on Swiggy and Zomato, then come back here.</p>
      </Modal>
    );
  }

  const d: Draft = draft ?? { id: platform === 'swiggy' ? v.swiggyId : v.zomatoId, city: v.city, address: v.address, phone: v.phone, packMode: v.packMode, packValue: v.packValue };
  const dirty = draft !== null;
  const setUp = platformSetUp(v, platform);
  const set = (patch: Partial<Draft>) => {
    setResult(null);
    setDraft({ ...d, ...patch });
  };

  const save = async () => {
    // this platform is on when its id is given; the other platform keeps what was saved
    const others = (v.set ? v.platforms : []).filter((p) => p !== platform);
    const input: PlatformLinkInput = {
      city: d.city,
      address: d.address,
      phone: d.phone,
      platforms: d.id.trim() ? [...others, platform] : others,
      swiggyId: platform === 'swiggy' ? d.id.trim() : v.swiggyId,
      zomatoId: platform === 'zomato' ? d.id.trim() : v.zomatoId,
      enabled: v.set ? v.enabled : true,
      packMode: d.packMode,
      packValue: d.packValue,
    };
    if (!input.platforms.length) throw new ApiError('VALIDATION', `Enter your ${ID_LABEL[platform]}.`);
    await api.send<PlatformLinkView>('POST', '/v1/online/platforms', input);
    setDraft(null);
    return setUp ? 'Saved. Send the store details again so the changes reach Swiggy and Zomato.' : 'Saved. Next: 1. Send store details.';
  };

  const run = async (what: 'save' | 'store' | 'menu') => {
    setBusy(what);
    setError(null);
    setResult(null);
    try {
      if (what === 'save') setResult({ ok: true, text: await save(), warnings: [] });
      else {
        const r = await api.send<{ ok: boolean; message: string; warnings?: string[] }>('POST', `/v1/online/platforms/${what}`);
        setResult({ ok: r.ok, text: r.message, warnings: r.warnings ?? [] });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the outlet server.');
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: PLATFORM_QUERY });
    }
  };

  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="grid grid-cols-3 gap-3">
        <Field label={ID_LABEL[platform]} hint={ID_HINT[platform]}>
          <input
            className="input font-mono tabular-nums tracking-wide"
            inputMode="numeric"
            maxLength={20}
            value={d.id}
            onChange={(e) => set({ id: e.target.value.trim() })}
            placeholder={platform === 'swiggy' ? '123456' : '18765432'}
            aria-label={ID_LABEL[platform]}
            title={`Leave empty to stop ${name} orders through the POS.`}
            autoFocus
          />
        </Field>
      </div>

      <h4 className="mb-2 mt-5 text-sm font-semibold">
        Store details <span className="font-normal text-muted-foreground">(the same for Swiggy and Zomato)</span>
      </h4>
      <div className="grid grid-cols-3 gap-3">
        <Field label="City">
          <input className="input" value={d.city} onChange={(e) => set({ city: e.target.value })} placeholder="Kolkata" aria-label="City" />
        </Field>
        <Field label="Store phone">
          <input className="input" inputMode="tel" value={d.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="9830012345" aria-label="Store phone" />
        </Field>
        <Field label="Packaging charge" hint="Swiggy and Zomato take it per item only.">
          <div className="flex gap-2">
            <select className="input" value={d.packMode} onChange={(e) => set({ packMode: e.target.value as Draft['packMode'] })} aria-label="Packaging charge">
              <option value="none">None</option>
              <option value="per_item">₹ per item</option>
              <option value="percent">% of price</option>
            </select>
            {d.packMode !== 'none' ? (
              <input className="input w-20" inputMode="decimal" value={d.packValue} onChange={(e) => set({ packValue: e.target.value })} placeholder={d.packMode === 'percent' ? '5' : '10'} aria-label="Packaging amount" />
            ) : null}
          </div>
        </Field>
      </div>
      <div className="mt-3">
        <Field label="Address" hint="As customers see it on Swiggy and Zomato.">
          <input className="input" value={d.address} onChange={(e) => set({ address: e.target.value })} aria-label="Address" />
        </Field>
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
        <button type="button" className="btn btn-primary" disabled={busy !== null || (!dirty && setUp)} onClick={() => void run('save')}>
          {busy === 'save' ? 'Saving…' : setUp && !dirty ? 'Saved' : 'Save'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || dirty || !setUp} onClick={() => void run('store')} title={dirty ? 'Save the changes first' : undefined}>
          <Store className="h-4 w-4" /> {busy === 'store' ? 'Sending…' : '1. Send store details'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || dirty || !setUp} onClick={() => void run('menu')} title={dirty ? 'Save the changes first' : undefined}>
          <UtensilsCrossed className="h-4 w-4" /> {busy === 'menu' ? 'Sending…' : '2. Send menu'}
        </button>
        {setUp && v.menuSent ? <span className="text-xs text-muted-foreground">Menu changes now go to {name} by themselves.</span> : null}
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
          <ul className="max-h-48 overflow-auto rounded-lg border border-border text-xs" aria-label="Swiggy and Zomato activity">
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
    </Modal>
  );
}
