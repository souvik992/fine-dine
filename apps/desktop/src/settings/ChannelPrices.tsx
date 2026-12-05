import { channelPrice, formatINR, MENU_CHANNEL_NAME, onlineItemKey, ownChannelPrices, SALES_CHANNELS, type MenuSync, type OnlineSettings, type SalesChannel } from '@dinepos/shared';
import { paiseToInput, rupeesToPaise } from '../billing/money-input.js';
import type { SizeRow } from './OrderTypePrices.js';

/** One channel in the dish editor: its default price, or the dish's own (rupees typed, per size or for the dish). */
export interface ChannelDraftRow {
  own: boolean;
  /** Keyed by size id, or '' for the dish. */
  prices: Record<string, string>;
}
export type ChannelDraft = Partial<Record<SalesChannel, ChannelDraftRow>>;

/** The channels switched on in Settings › Online orders (the others are left as they are). */
export const shownChannels = (settings: Pick<OnlineSettings, 'channels'> | undefined): SalesChannel[] => SALES_CHANNELS.filter((c) => settings?.channels[c]);

export function toChannelDraft(sync: MenuSync, itemId: string | null): ChannelDraft {
  return Object.fromEntries(
    SALES_CHANNELS.map((c) => {
      const own = itemId ? ownChannelPrices(sync[c], itemId) : [];
      return [c, { own: own.length > 0, prices: Object.fromEntries(own.map((p) => [p.variantId ?? '', paiseToInput(p.pricePaise)])) }];
    }),
  );
}

/** UpsertMenuItem `channelPrices` for the channels shown, or a problem to show. A blank size keeps the channel default. */
export function fromChannelDraft(draft: ChannelDraft, sizes: SizeRow[], channels: SalesChannel[]): Partial<Record<SalesChannel, Array<{ variantId: string | null; pricePaise: number }> | null>> | { problem: string } {
  const keys = sizes.length ? sizes.map((s) => s.id) : [''];
  const out: Partial<Record<SalesChannel, Array<{ variantId: string | null; pricePaise: number }> | null>> = {};
  for (const c of channels) {
    const d = draft[c];
    if (!d) continue;
    if (!d.own) {
      out[c] = null;
      continue;
    }
    const prices: Array<{ variantId: string | null; pricePaise: number }> = [];
    for (const k of keys) {
      const text = (d.prices[k] ?? '').trim();
      if (!text) continue;
      const paise = rupeesToPaise(text);
      if (paise === null || paise > 10_000_00) return { problem: `The ${MENU_CHANNEL_NAME[c]} price is in rupees, up to 10,000 (e.g. 280 or 249.50).` };
      prices.push({ variantId: k || null, pricePaise: paise });
    }
    if (!prices.length) return { problem: `Type the ${MENU_CHANNEL_NAME[c]} price, or choose its default price.` };
    out[c] = prices;
  }
  return out;
}

/**
 * Settings › Menu › dish: Prices by channel. Each online channel switched on shows its default for this dish (the POS
 * price, or the POS price with the channel's percentage from Menu sync) or the dish's own price there. Saved into Menu
 * sync, so both screens show the same prices.
 */
export function ChannelPrices({ value, onChange, sizes, dineInPrice, sync, channels, itemId }: { value: ChannelDraft; onChange: (v: ChannelDraft) => void; sizes: SizeRow[]; dineInPrice: number | null; sync: MenuSync; channels: SalesChannel[]; itemId: string }) {
  const set = (c: SalesChannel, patch: Partial<ChannelDraftRow>) => onChange({ ...value, [c]: { ...(value[c] ?? { own: false, prices: {} }), ...patch } });
  const rows = sizes.length ? sizes.map((s) => ({ key: s.id, label: s.name || 'Option', pos: rupeesToPaise(s.price) })) : [{ key: '', label: 'Price', pos: dineInPrice }];
  const defaultText = (c: SalesChannel) => {
    const s = sync[c];
    const one = (pos: number | null, key: string) => (pos === null ? '—' : formatINR(channelPrice(onlineItemKey(itemId, key || null), pos, { pricing: s.pricing, markupBp: s.markupBp, prices: {} })));
    const pct = s.pricing === 'custom' && s.markupBp ? ` (POS ${s.markupBp > 0 ? '+' : ''}${s.markupBp / 100}%)` : ' (as POS)';
    return `${rows.map((r) => (sizes.length ? `${r.label} ${one(r.pos, r.key)}` : one(r.pos, r.key))).join(' · ')}${pct}`;
  };
  return (
    <fieldset className="mt-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">Prices by channel (online)</legend>
      {channels.length === 0 ? (
        <p className="text-xs text-muted-foreground">No online channel is switched on (Settings › Online orders › Channels).</p>
      ) : (
        <div className="divide-y divide-border">
          {channels.map((c) => {
            const d = value[c] ?? { own: false, prices: {} };
            const name = MENU_CHANNEL_NAME[c];
            return (
              <div key={c} className="flex flex-wrap items-start gap-3 py-2" data-channel={c}>
                <span className="w-20 shrink-0 pt-1.5 font-semibold">{name}</span>
                <div className="flex shrink-0 gap-1.5" role="radiogroup" aria-label={`${name} price`}>
                  {[false, true].map((own) => (
                    <button key={String(own)} type="button" role="radio" aria-checked={d.own === own} onClick={() => set(c, { own })} className={`h-8 rounded-md px-3 text-sm font-semibold ${d.own === own ? 'bg-foreground text-background' : 'bg-secondary'}`}>
                      {own ? 'Own price' : 'Default'}
                    </button>
                  ))}
                </div>
                <div className="min-w-0 flex-1">
                  {d.own ? (
                    <div className="space-y-1.5">
                      {rows.map((r) => (
                        <label key={r.key} className="flex items-center gap-2 text-sm">
                          {sizes.length ? <span className="min-w-0 flex-1 truncate">{r.label}</span> : null}
                          <input
                            className="input h-8 w-28 text-right tabular-nums"
                            inputMode="decimal"
                            placeholder="₹"
                            aria-label={`${name} price${sizes.length ? ` (${r.label})` : ''}`}
                            value={d.prices[r.key] ?? ''}
                            onChange={(e) => set(c, { prices: { ...d.prices, [r.key]: e.target.value } })}
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="pt-1.5 text-sm tabular-nums text-muted-foreground">{defaultText(c)}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Saved in Menu sync (Settings › Online orders), where the channel’s percentage and listing are set. Online bills use these prices.</p>
    </fieldset>
  );
}
