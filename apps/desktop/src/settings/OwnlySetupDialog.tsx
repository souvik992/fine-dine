import type { OwnlyLinkInput, OwnlyLinkView } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, RefreshCw, UtensilsCrossed } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { Modal } from '../components/Modal.js';
import { ErrorText, Field, SwitchRow } from './common.js';

export const OWNLY_QUERY = ['online-ownly'] as const;

/** Is Ownly linked and switched on at the hub? For the Setup button's tick. */
export const ownlySetUp = (v: OwnlyLinkView | undefined): boolean => Boolean(v?.linked && v.enabled);

interface Draft {
  restaurantId: string;
  apiKey: string;
  inventoryAuth: string;
  webhookKey: string;
  enabled: boolean;
}

/**
 * Settings › Online orders › Channels › Ownly › Setup: the owner links the outlet to its Ownly restaurant — the
 * restaurant ID and the three keys Ownly gave them (kept only on the hub, never shown again), the addresses to give
 * Ownly, the menu's state and Republish. Opened only while connected to the hub.
 */
export function OwnlySetupDialog({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const view = useQuery({ queryKey: OWNLY_QUERY, queryFn: () => api.get<OwnlyLinkView>('/v1/online/ownly'), refetchInterval: 15_000, retry: false });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<'save' | 'menu' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const title = 'Ownly setup';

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
  if (!v.ready) {
    return (
      <Modal title={title} onClose={onClose}>
        <p className="text-sm">Ownly is not switched on for your order hub yet. Ask DinePOS support to turn it on, then come back here.</p>
      </Modal>
    );
  }

  const d: Draft = draft ?? { restaurantId: v.restaurantId, apiKey: '', inventoryAuth: '', webhookKey: '', enabled: v.linked ? v.enabled : true };
  const dirty = draft !== null;
  const set = (patch: Partial<Draft>) => {
    setNote(null);
    setDraft({ ...d, ...patch });
  };
  const keyHint = v.linked ? 'Saved. Leave empty to keep it.' : undefined;

  const run = async (what: 'save' | 'menu') => {
    setBusy(what);
    setError(null);
    setNote(null);
    try {
      if (what === 'save') {
        const input: OwnlyLinkInput = { ...d };
        await api.send<OwnlyLinkView>('POST', '/v1/online/ownly', input);
        setDraft(null);
        setNote(v.linked ? 'Saved.' : 'Saved. Now give Ownly the three addresses below, then switch Ownly on under Channels.');
      } else {
        await api.send<OwnlyLinkView>('POST', '/v1/online/ownly/menu');
        setNote('The menu goes to Ownly again within moments. Ownly confirms it in the background.');
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the outlet server.');
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: OWNLY_QUERY });
    }
  };

  const menuState = !v.linked ? null : v.menuPending ? 'Ownly is checking the menu.' : v.menuPublished ? 'Ownly confirmed the menu.' : 'Waiting for Ownly to confirm the menu.';

  return (
    <Modal title={title} onClose={onClose} wide>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Ownly restaurant ID" hint={v.linked ? 'Cannot be changed once linked. Ask DinePOS support to move it.' : undefined}>
          <input className="input" value={d.restaurantId} readOnly={v.linked} onChange={(e) => set({ restaurantId: e.target.value.trim() })} aria-label="Ownly restaurant ID" autoFocus={!v.linked} />
        </Field>
        <Field label="API key" hint={keyHint}>
          <input className="input" type="password" autoComplete="off" value={d.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder={v.linked ? '••••••••' : ''} aria-label="Ownly API key" />
        </Field>
        <Field label="Inventory authorization" hint={keyHint ?? 'Starts with “Basic ”, as Ownly gave it.'}>
          <input className="input" type="password" autoComplete="off" value={d.inventoryAuth} onChange={(e) => set({ inventoryAuth: e.target.value })} placeholder={v.linked ? '••••••••' : 'Basic …'} aria-label="Ownly inventory authorization" />
        </Field>
        <Field label="Inbound webhook key" hint={keyHint ?? 'Ownly sends it with every order.'}>
          <input className="input" type="password" autoComplete="off" value={d.webhookKey} onChange={(e) => set({ webhookKey: e.target.value })} placeholder={v.linked ? '••••••••' : ''} aria-label="Ownly inbound webhook key" />
        </Field>
      </div>
      <div className="mt-2 divide-y divide-border">
        <SwitchRow checked={d.enabled} onChange={(on) => set({ enabled: on })} label="Take Ownly orders" hint="Off: the menu is not sent and Ownly orders are refused." />
      </div>

      <ErrorText error={error} />
      {note ? (
        <p className="mt-3 rounded-lg border border-ok/40 bg-ok/10 p-3 text-sm font-semibold" role="status">
          {note}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy !== null || (!dirty && v.linked)} onClick={() => void run('save')}>
          {busy === 'save' ? 'Saving…' : v.linked && !dirty ? 'Saved' : 'Save'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || dirty || !v.linked || !v.enabled || v.menuPending} onClick={() => void run('menu')} title={v.menuPending ? 'Ownly is still checking the last menu' : undefined}>
          <UtensilsCrossed className="h-4 w-4" /> {busy === 'menu' ? 'Sending…' : 'Republish menu'}
        </button>
        {menuState ? <span className="text-xs text-muted-foreground">{menuState}</span> : null}
      </div>

      {v.linked ? (
        <div className="mt-4 space-y-1 text-sm">
          {v.ordering !== null ? <p>Ownly ordering: <b>{v.ordering ? 'on' : 'off'}</b></p> : null}
          {v.pendingUpdates || v.failedUpdates ? (
            <p className="text-muted-foreground">
              {v.pendingUpdates} update{v.pendingUpdates === 1 ? '' : 's'} waiting to send · {v.failedUpdates} failed
            </p>
          ) : null}
          {v.lastError ? <p className="text-danger">Last problem: {v.lastError}</p> : null}
        </div>
      ) : null}

      {v.linked && v.webhooks ? (
        <div className="mt-5">
          <h4 className="mb-1 text-sm font-semibold">Addresses to give Ownly</h4>
          <ul className="rounded-lg border border-border text-xs" aria-label="Ownly webhook addresses">
            {(
              [
                ['Orders', v.webhooks.order],
                ['Order status', v.webhooks.status],
                ['Rider updates', v.webhooks.rider],
              ] as const
            ).map(([label, url]) => (
              <li key={label} className="flex items-center gap-2 border-b border-border px-3 py-1.5 last:border-b-0">
                <span className="w-24 shrink-0 font-semibold">{label}</span>
                <span className="min-w-0 flex-1 truncate font-mono" title={url}>
                  {url}
                </span>
                <button type="button" className="btn h-7 px-2" onClick={() => void navigator.clipboard?.writeText(url)} aria-label={`Copy the ${label} address`}>
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Modal>
  );
}
