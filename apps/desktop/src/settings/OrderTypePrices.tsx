import { COUNTER_ORDER_TYPE_NAME, COUNTER_ORDER_TYPES, formatINR, type CounterOrderType, type OrderTypeSetting } from '@dinepos/shared';
import { paiseToInput, rupeesToPaise } from '../billing/money-input.js';

/** One order type in the dish editor: sold or not; same price as dine-in, or its own (rupees typed, per size or for the dish). */
export interface OrderTypeDraftRow {
  sold: boolean;
  different: boolean;
  /** Keyed by size id, or '' for the dish. */
  prices: Record<string, string>;
}
export type OrderTypeDraft = Record<CounterOrderType, OrderTypeDraftRow>;
/** A size as the editor has it now (saved or not), with its dine-in price in rupees. */
export interface SizeRow {
  id: string;
  name: string;
  price: string;
}

const DEFAULT: OrderTypeSetting = { sold: true, prices: null };

export function toOrderTypeDraft(saved: Partial<Record<CounterOrderType, OrderTypeSetting>> | undefined): OrderTypeDraft {
  const one = (s: OrderTypeSetting): OrderTypeDraftRow => ({
    sold: s.sold,
    different: s.prices !== null,
    prices: Object.fromEntries((s.prices ?? []).map((p) => [p.variantId ?? '', paiseToInput(p.pricePaise)])),
  });
  return { takeaway: one(saved?.takeaway ?? DEFAULT), delivery: one(saved?.delivery ?? DEFAULT) };
}

/**
 * The UpsertMenuItem `orderTypes` for the draft, or a problem to show. With sizes, each size may have its own price
 * (a blank one keeps the dine-in price); without, the dish has one.
 */
export function fromOrderTypeDraft(draft: OrderTypeDraft, sizes: SizeRow[]): Record<CounterOrderType, OrderTypeSetting> | { problem: string } {
  const keys = sizes.length ? sizes.map((s) => s.id) : [''];
  const out = {} as Record<CounterOrderType, OrderTypeSetting>;
  for (const t of COUNTER_ORDER_TYPES) {
    const d = draft[t];
    if (!d.different) {
      out[t] = { sold: d.sold, prices: null };
      continue;
    }
    const prices: Array<{ variantId: string | null; pricePaise: number }> = [];
    for (const k of keys) {
      const text = (d.prices[k] ?? '').trim();
      if (!text) continue;
      const paise = rupeesToPaise(text);
      if (paise === null) return { problem: `The ${COUNTER_ORDER_TYPE_NAME[t].toLowerCase()} price is in rupees, e.g. 280 or 249.50.` };
      prices.push({ variantId: k || null, pricePaise: paise });
    }
    if (!prices.length) return { problem: `Type the ${COUNTER_ORDER_TYPE_NAME[t].toLowerCase()} price, or choose “Same as dine-in”.` };
    out[t] = { sold: d.sold, prices };
  }
  return out;
}

/** Settings › Menu › dish: Takeaway and Delivery at the POS (sold or not; same price as dine-in or its own). */
export function OrderTypePrices({ value, onChange, sizes, dineInPrice }: { value: OrderTypeDraft; onChange: (v: OrderTypeDraft) => void; sizes: SizeRow[]; dineInPrice: number | null }) {
  const set = (t: CounterOrderType, patch: Partial<OrderTypeDraftRow>) => onChange({ ...value, [t]: { ...value[t], ...patch } });
  const rows = sizes.length ? sizes.map((s) => ({ key: s.id, label: s.name || 'Option', dineIn: rupeesToPaise(s.price) })) : [{ key: '', label: 'Price', dineIn: dineInPrice }];
  return (
    <fieldset className="mt-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">Takeaway &amp; delivery (POS)</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {COUNTER_ORDER_TYPES.map((t) => {
          const d = value[t];
          const name = COUNTER_ORDER_TYPE_NAME[t];
          return (
            <div key={t} className={`rounded-lg border border-border p-3 ${d.sold ? '' : 'bg-secondary/40'}`} data-order-type={t}>
              <label className="flex items-center justify-between gap-2">
                <span className="font-semibold">{name}</span>
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  {d.sold ? 'Sold' : 'Not sold'}
                  <input type="checkbox" role="switch" className="h-4 w-4" aria-label={`Sold for ${name.toLowerCase()}`} checked={d.sold} onChange={(e) => set(t, { sold: e.target.checked })} />
                </span>
              </label>
              <div className={`mt-2 ${d.sold ? '' : 'opacity-50'}`}>
                <div className="flex gap-1.5" role="radiogroup" aria-label={`${name} price`}>
                  {[false, true].map((diff) => (
                    <button
                      key={String(diff)}
                      type="button"
                      role="radio"
                      aria-checked={d.different === diff}
                      onClick={() => set(t, { different: diff })}
                      className={`h-8 flex-1 rounded-md px-2 text-sm font-semibold ${d.different === diff ? 'bg-foreground text-background' : 'bg-secondary'}`}
                    >
                      {diff ? 'Different price' : 'Same as dine-in'}
                    </button>
                  ))}
                </div>
                {d.different ? (
                  <div className="mt-2 space-y-1.5">
                    {rows.map((r) => (
                      <label key={r.key} className="flex items-center gap-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">{r.label}</span>
                        <span className="text-xs text-muted-foreground">{r.dineIn !== null ? `dine-in ${formatINR(r.dineIn)}` : ''}</span>
                        <input
                          className="input h-8 w-28 text-right tabular-nums"
                          inputMode="decimal"
                          placeholder="₹"
                          aria-label={`${name} price${sizes.length ? ` (${r.label})` : ''}`}
                          value={d.prices[r.key] ?? ''}
                          onChange={(e) => set(t, { prices: { ...d.prices, [r.key]: e.target.value } })}
                        />
                      </label>
                    ))}
                    {sizes.length ? <p className="text-xs text-muted-foreground">A blank option keeps its dine-in price.</p> : null}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Dine-in and the captain app are not affected. Switch these off for a day in Menu on/off too.</p>
    </fieldset>
  );
}
