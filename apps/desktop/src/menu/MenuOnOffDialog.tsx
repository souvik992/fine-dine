import { COUNTER_ORDER_TYPE_NAME, COUNTER_ORDER_TYPES, MENU_CHANNEL_NAME, type CounterOrderType, type MenuChannel, type MenuItem, type MenuSnapshot, type OutletConfig } from '@dinepos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { Modal } from '../components/Modal.js';
import { menuOnOffChannels, menuOnOffRows } from './menu-on-off-model.js';

/**
 * Menu on/off: switch a dish off (or back on) for one channel — the POS (dine-in, takeaway, captain), the website, the
 * app, Swiggy or Zomato — or everywhere at once ("All", the sold-out switch). Each switch is one SetItemAvailability
 * command (menu.stock); every terminal and the order hub hear of it within moments.
 */
export function MenuOnOffDialog({ onClose }: { onClose: () => void }) {
  const { api, can } = useApp();
  const qc = useQueryClient();
  const menu = useQuery({ queryKey: ['menu'], queryFn: () => api.get<MenuSnapshot>('/v1/menu') });
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config'), staleTime: 60_000 });
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string>('');
  const [onlyOff, setOnlyOff] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const allowed = can('menu.stock', true);

  const channels = menuOnOffChannels(config.data?.['online.settings']);
  const rows = useMemo(() => (menu.data ? menuOnOffRows(menu.data, { q, category: category || null, onlyOff }) : []), [menu.data, q, category, onlyOff]);

  const flip = (item: MenuItem, channel: MenuChannel | null, on: boolean, orderType: CounterOrderType | null = null) => {
    const key = `${item.id}:${orderType ?? channel ?? 'all'}`;
    setBusy(key);
    api
      .command('SetItemAvailability', { itemId: item.id, available: on, ...(orderType ? { orderType } : channel ? { channel } : {}) })
      .then(() => {
        const where = orderType ? `for ${COUNTER_ORDER_TYPE_NAME[orderType].toLowerCase()} at the POS` : channel ? `on ${MENU_CHANNEL_NAME[channel]}` : 'everywhere';
        setMessage({ text: `${item.name}: ${on ? 'on' : 'off'} ${where}.` });
        return qc.invalidateQueries({ queryKey: ['menu'] });
      })
      .catch((e: unknown) => setMessage({ text: e instanceof ApiError ? e.message : 'Could not change it. Try again.', error: true }))
      .finally(() => setBusy(null));
  };

  return (
    <Modal title="Menu on/off" onClose={onClose} wide>
      <p className="mb-3 text-sm text-muted-foreground">
        Switch a dish off where it has run out or should not sell; it stays on everywhere else. <b>All</b> turns it off on every channel (sold out). <b>Takeaway</b> and <b>Delivery</b> are those orders at the POS. Dishes marked <b>Out of stock</b> come back on by themselves when stock is added.
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input data-autofocus className="input pl-8" placeholder="Find a dish" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a dish" />
        </label>
        <select className="input w-auto" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {menu.data?.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={onlyOff} onChange={(e) => setOnlyOff(e.target.checked)} /> Only dishes switched off
        </label>
      </div>
      {!allowed ? <p className="mb-2 rounded-lg bg-secondary px-3 py-2 text-sm">You can look, but switching dishes on or off needs the “Mark items sold out or back on” right.</p> : null}
      {message ? (
        <p role={message.error ? 'alert' : 'status'} className={`mb-2 rounded-lg px-3 py-2 text-sm font-semibold ${message.error ? 'bg-danger/15 text-danger' : 'bg-secondary'}`}>
          {message.text}
        </p>
      ) : null}
      {menu.isPending ? <p className="py-8 text-center text-sm text-muted-foreground">Loading the menu…</p> : null}
      {menu.data && rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No dishes match.</p> : null}
      {rows.length > 0 ? (
        <div className="max-h-[60vh] overflow-auto rounded-xl border border-border">
          <table className="w-full table-fixed text-sm">
            <colgroup>
              <col />
              <col className="w-24" />
              {COUNTER_ORDER_TYPES.map((t) => (
                <col key={t} className="w-24" />
              ))}
              {channels.map((c) => (
                <col key={c} className="w-24" />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-card shadow-[0_1px_0_var(--border)]">
              <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5 font-semibold">Dish</th>
                <th className="border-x border-border bg-secondary/60 px-2 py-2.5 text-center font-semibold text-foreground">All</th>
                {COUNTER_ORDER_TYPES.map((t, i) => (
                  <th key={t} className={`truncate px-2 py-2.5 text-center font-semibold ${i === COUNTER_ORDER_TYPES.length - 1 ? 'border-r border-border' : ''}`} title={`${COUNTER_ORDER_TYPE_NAME[t]} orders at the POS`}>
                    {COUNTER_ORDER_TYPE_NAME[t]}
                  </th>
                ))}
                {channels.map((c) => (
                  <th key={c} className="truncate px-2 py-2.5 text-center font-semibold" title={MENU_CHANNEL_NAME[c]}>
                    {MENU_CHANNEL_NAME[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ item, category: cat }) => (
                <tr key={item.id} className="border-b border-border transition-colors last:border-0 hover:bg-secondary/40" data-item={item.name}>
                  <td className="px-3 py-2">
                    <span className={`block break-words font-medium leading-snug ${item.available ? '' : 'text-muted-foreground'}`}>
                      {item.name}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                      {item.available ? null : (
                        <span className="rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-semibold leading-tight text-danger" title={item.stockOut ? `${item.stockOut.join(', ')} ran out. It comes back on when stock is added.` : undefined}>
                          {item.stockOut ? `Out of stock: ${item.stockOut.join(', ')}` : 'Sold out'}
                        </span>
                      )}
                      {cat ? <span>{cat}</span> : null}
                    </span>
                  </td>
                  <td className="border-x border-border bg-secondary/60 px-2 py-2 text-center">
                    {/* out of stock: off everywhere and locked; it comes back on when stock is added */}
                    <OnOff
                      label={`${item.name} everywhere`}
                      on={item.available}
                      title={item.stockOut ? `Off everywhere: ${item.stockOut.join(', ')} ran out. Add stock to bring it back.` : undefined}
                      disabled={!allowed || busy !== null || item.stockOut !== undefined}
                      onChange={(on) => flip(item, null, on)}
                    />
                  </td>
                  {COUNTER_ORDER_TYPES.map((t, i) => (
                    <td key={t} className={`px-2 py-2 text-center ${i === COUNTER_ORDER_TYPES.length - 1 ? 'border-r border-border' : ''}`}>
                      <OnOff
                        label={`${item.name} for ${COUNTER_ORDER_TYPE_NAME[t].toLowerCase()}`}
                        on={!(item.offOrderTypes ?? []).includes(t)}
                        dimmed={!item.available}
                        title={item.stockOut ? 'Off everywhere (out of stock)' : undefined}
                        disabled={!allowed || busy !== null}
                        onChange={(on) => flip(item, null, on, t)}
                      />
                    </td>
                  ))}
                  {channels.map((c) => (
                    <td key={c} className="px-2 py-2 text-center">
                      <OnOff
                        label={`${item.name} on ${MENU_CHANNEL_NAME[c]}`}
                        on={!(item.offChannels ?? []).includes(c)}
                        dimmed={!item.available}
                        title={item.stockOut ? 'Off everywhere (out of stock)' : undefined}
                        disabled={!allowed || busy !== null}
                        onChange={(on) => flip(item, c, on)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Modal>
  );
}

/** A small on/off switch; `dimmed` when the master switch already has the dish off everywhere. */
function OnOff({ on, onChange, label, disabled, dimmed = false, title }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled: boolean; dimmed?: boolean; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={title ?? (dimmed ? 'Off everywhere (All is off)' : undefined)}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full align-middle transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ok/50 focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed ${on ? 'bg-ok' : 'bg-muted-foreground/25'} ${dimmed ? 'opacity-35' : ''}`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm ring-1 ring-black/5 transition-transform duration-200 ${on ? 'translate-x-[1.125rem]' : 'translate-x-0.5'}`} />
    </button>
  );
}
