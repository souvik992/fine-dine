import {
  channelPrice,
  formatINR,
  FULFILMENTS,
  MENU_CHANNEL_NAME,
  onlineItemKey,
  ownChannelPrices,
  SALES_CHANNELS,
  type ChannelSync,
  type FulfilmentChannel,
  type FulfilmentMode,
  type MenuSync,
  type OnlineSettings,
  type SalesChannel,
} from '@dinepos/shared';
import { paiseToInput, rupeesToPaise } from '../billing/money-input.js';
import type { SizeRow } from './OrderTypePrices.js';

/** Default price or the dish's own (rupees typed, keyed by size id, or '' for the dish). */
export interface PriceDraft {
  own: boolean;
  prices: Record<string, string>;
}
/** Website / app, takeaway or delivery: sold or not (as loaded, so only a change is sent) and its price. */
export interface WayDraft extends PriceDraft {
  sold: boolean;
  soldStart: boolean;
}
/** One channel in the dish editor. Website and app: per takeaway / delivery (`ways`); the others: one price. */
export interface ChannelDraftRow extends PriceDraft {
  ways?: Record<FulfilmentMode, WayDraft>;
}
export type ChannelDraft = Partial<Record<SalesChannel, ChannelDraftRow>>;
type Prices = Array<{ variantId: string | null; pricePaise: number }>;

const WAY_CHANNELS: readonly SalesChannel[] = ['website', 'app'] satisfies FulfilmentChannel[];
const isWayChannel = (c: SalesChannel): c is FulfilmentChannel => WAY_CHANNELS.includes(c);
/** "Pickup" on the website and app; the POS word is takeaway. */
const WAY_NAME: Record<FulfilmentMode, string> = { PICKUP: 'Takeaway', DELIVERY: 'Delivery' };

/** The channels switched on in Settings › Online orders (the others are left as they are). */
export const shownChannels = (settings: Pick<OnlineSettings, 'channels'> | undefined): SalesChannel[] => SALES_CHANNELS.filter((c) => settings?.channels[c]);

const mine = (itemId: string) => (k: string) => k === itemId || k.startsWith(`${itemId}:`);
const toInputs = (ps: Prices) => Object.fromEntries(ps.map((p) => [p.variantId ?? '', paiseToInput(p.pricePaise)]));

function wayDraft(s: ChannelSync, itemId: string | null, mode: FulfilmentMode): WayDraft {
  const f = s.fulfilment;
  const off = itemId ? (mode === 'PICKUP' ? f?.pickupOff : f?.deliveryOff)?.some(mine(itemId)) ?? false : false;
  const own = itemId && f?.pricing === 'custom' ? ownChannelPrices({ pricing: 'custom', prices: mode === 'PICKUP' ? f.pickupPrices : f.deliveryPrices }, itemId) : [];
  return { sold: !off, soldStart: !off, own: own.length > 0, prices: toInputs(own) };
}

export function toChannelDraft(sync: MenuSync, itemId: string | null): ChannelDraft {
  return Object.fromEntries(
    SALES_CHANNELS.map((c) => {
      const own = itemId ? ownChannelPrices(sync[c], itemId) : [];
      const row: ChannelDraftRow = { own: own.length > 0, prices: toInputs(own) };
      if (isWayChannel(c)) row.ways = { PICKUP: wayDraft(sync[c], itemId, 'PICKUP'), DELIVERY: wayDraft(sync[c], itemId, 'DELIVERY') };
      return [c, row];
    }),
  );
}

/** Own prices typed, or a problem to show (`what` names the row). A blank size keeps the default. */
function readPrices(d: PriceDraft, keys: string[], what: string): Prices | null | { problem: string } {
  if (!d.own) return null;
  const prices: Prices = [];
  for (const k of keys) {
    const text = (d.prices[k] ?? '').trim();
    if (!text) continue;
    const paise = rupeesToPaise(text);
    if (paise === null || paise > 10_000_00) return { problem: `The ${what} price is in rupees, up to 10,000 (e.g. 280 or 249.50).` };
    prices.push({ variantId: k || null, pricePaise: paise });
  }
  if (!prices.length) return { problem: `Type the ${what} price, or choose its default price.` };
  return prices;
}

type ChannelPricesInput = Partial<Record<SalesChannel, Prices | null>>;
type WayInput = { sold?: boolean; prices: Prices | null };
type ChannelFulfilmentInput = Partial<Record<FulfilmentChannel, Record<FulfilmentMode, WayInput>>>;

/**
 * UpsertMenuItem `channelPrices` (Swiggy, Zomato, …) and `channelFulfilment` (website and app: takeaway and delivery)
 * for the channels shown, or a problem to show. The website and app channel price itself is left as it is (Menu sync).
 */
export function fromChannelDraft(draft: ChannelDraft, sizes: SizeRow[], channels: SalesChannel[]): { channelPrices: ChannelPricesInput; channelFulfilment: ChannelFulfilmentInput } | { problem: string } {
  const keys = sizes.length ? sizes.map((s) => s.id) : [''];
  const channelPrices: ChannelPricesInput = {};
  const channelFulfilment: ChannelFulfilmentInput = {};
  for (const c of channels) {
    const d = draft[c];
    if (!d) continue;
    if (isWayChannel(c) && d.ways) {
      const out = {} as Record<FulfilmentMode, WayInput>;
      for (const mode of FULFILMENTS) {
        const w = d.ways[mode];
        const prices = readPrices(w, keys, `${MENU_CHANNEL_NAME[c]} ${WAY_NAME[mode].toLowerCase()}`);
        if (prices && 'problem' in prices) return prices;
        out[mode] = { ...(w.sold !== w.soldStart ? { sold: w.sold } : {}), prices };
      }
      channelFulfilment[c] = out;
      continue;
    }
    const prices = readPrices(d, keys, MENU_CHANNEL_NAME[c]);
    if (prices && 'problem' in prices) return prices;
    channelPrices[c] = prices;
  }
  return { channelPrices, channelFulfilment };
}

interface SizePrice {
  key: string;
  label: string;
  pos: number | null;
}

/** Default / Own price buttons, then the default price shown or a box per size. */
function PriceChoice({ d, onChange, rows, hasSizes, label, defaultText }: { d: PriceDraft; onChange: (p: Partial<PriceDraft>) => void; rows: SizePrice[]; hasSizes: boolean; label: string; defaultText: string }) {
  return (
    <>
      <div className="flex shrink-0 gap-1.5" role="radiogroup" aria-label={`${label} price`}>
        {[false, true].map((own) => (
          <button key={String(own)} type="button" role="radio" aria-checked={d.own === own} onClick={() => onChange({ own })} className={`h-8 rounded-md px-3 text-sm font-semibold ${d.own === own ? 'bg-foreground text-background' : 'bg-secondary'}`}>
            {own ? 'Own price' : 'Default'}
          </button>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        {d.own ? (
          <div className="space-y-1.5">
            {rows.map((r) => (
              <label key={r.key} className="flex items-center gap-2 text-sm">
                {hasSizes ? <span className="min-w-0 flex-1 truncate">{r.label}</span> : null}
                <input
                  className="input h-8 w-28 text-right tabular-nums"
                  inputMode="decimal"
                  placeholder="₹"
                  aria-label={`${label} price${hasSizes ? ` (${r.label})` : ''}`}
                  value={d.prices[r.key] ?? ''}
                  onChange={(e) => onChange({ prices: { ...d.prices, [r.key]: e.target.value } })}
                />
              </label>
            ))}
          </div>
        ) : (
          <p className="pt-1.5 text-sm tabular-nums text-muted-foreground">{defaultText}</p>
        )}
      </div>
    </>
  );
}

/**
 * Settings › Menu › dish: Prices by channel. Each online channel switched on shows its default for this dish (the POS
 * price, or the POS price with the channel's percentage from Menu sync) or the dish's own price there. The website and
 * app have a row each for takeaway (the guest collects; "Pickup" there) and delivery: sold or not, and the price.
 * Saved into Menu sync, so both screens show the same.
 */
export function ChannelPrices({ value, onChange, sizes, dineInPrice, sync, channels, itemId }: { value: ChannelDraft; onChange: (v: ChannelDraft) => void; sizes: SizeRow[]; dineInPrice: number | null; sync: MenuSync; channels: SalesChannel[]; itemId: string }) {
  const empty: ChannelDraftRow = { own: false, prices: {} };
  const set = (c: SalesChannel, patch: Partial<ChannelDraftRow>) => onChange({ ...value, [c]: { ...(value[c] ?? empty), ...patch } });
  const setWay = (c: SalesChannel, mode: FulfilmentMode, patch: Partial<WayDraft>) => {
    const ways = value[c]?.ways;
    if (ways) set(c, { ways: { ...ways, [mode]: { ...ways[mode], ...patch } } });
  };
  const hasSizes = sizes.length > 0;
  const rows: SizePrice[] = hasSizes ? sizes.map((s) => ({ key: s.id, label: s.name || 'Option', pos: rupeesToPaise(s.price) })) : [{ key: '', label: 'Price', pos: dineInPrice }];
  /** The channel's price for this dish: its own price in Menu sync (website, app), else the POS price ± the percentage. */
  const defaultText = (c: SalesChannel, withOwn: boolean) => {
    const s = sync[c];
    const priced = { pricing: s.pricing, markupBp: s.markupBp, prices: withOwn ? s.prices : {} };
    const one = (pos: number | null, key: string) => (pos === null ? '—' : formatINR(channelPrice(onlineItemKey(itemId, key || null), pos, priced)));
    const ownThere = withOwn && ownChannelPrices(s, itemId).length > 0;
    const note = ownThere ? ` (${MENU_CHANNEL_NAME[c]} price, Menu sync)` : s.pricing === 'custom' && s.markupBp ? ` (POS ${s.markupBp > 0 ? '+' : ''}${s.markupBp / 100}%)` : ' (as POS)';
    return `${rows.map((r) => (hasSizes ? `${r.label} ${one(r.pos, r.key)}` : one(r.pos, r.key))).join(' · ')}${note}`;
  };
  return (
    <fieldset className="mt-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">Prices by channel (online)</legend>
      {channels.length === 0 ? (
        <p className="text-xs text-muted-foreground">No online channel is switched on (Settings › Online orders › Channels).</p>
      ) : (
        <div className="divide-y divide-border">
          {channels.map((c) => {
            const d = value[c] ?? empty;
            const name = MENU_CHANNEL_NAME[c];
            if (d.ways) {
              const ways = d.ways;
              return (
                <div key={c} className="py-2" data-channel={c}>
                  <span className="font-semibold">{name}</span>
                  {FULFILMENTS.map((mode) => {
                    const w = ways[mode];
                    const label = `${name} ${WAY_NAME[mode].toLowerCase()}`;
                    return (
                      <div key={mode} className="mt-1.5 flex flex-wrap items-start gap-3 pl-3" data-way={mode}>
                        <label className="flex w-36 shrink-0 items-center gap-2 pt-1.5 text-sm">
                          <input type="checkbox" role="switch" className="h-4 w-4" aria-label={`Sold for ${label}`} checked={w.sold} onChange={(e) => setWay(c, mode, { sold: e.target.checked })} />
                          <span className={w.sold ? 'font-medium' : 'text-muted-foreground line-through'}>{WAY_NAME[mode]}</span>
                        </label>
                        {w.sold ? (
                          <PriceChoice d={w} onChange={(p) => setWay(c, mode, p)} rows={rows} hasSizes={hasSizes} label={label} defaultText={defaultText(c, true)} />
                        ) : (
                          <p className="pt-1.5 text-sm text-muted-foreground">Not sold for {WAY_NAME[mode].toLowerCase()} on the {name.toLowerCase()} (shown greyed out there).</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            }
            return (
              <div key={c} className="flex flex-wrap items-start gap-3 py-2" data-channel={c}>
                <span className="w-20 shrink-0 pt-1.5 font-semibold">{name}</span>
                <PriceChoice d={d} onChange={(p) => set(c, p)} rows={rows} hasSizes={hasSizes} label={name} defaultText={defaultText(c, false)} />
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Saved in Menu sync (Settings › Online orders), where each channel’s percentage and listing are set. Takeaway is called Pickup on the website and app. Online bills use these prices.
      </p>
    </fieldset>
  );
}
