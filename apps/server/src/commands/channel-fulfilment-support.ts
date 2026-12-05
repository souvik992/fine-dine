// Website and app: takeaway (pickup) and delivery per dish, saved from the dish editor (UpsertMenuItem
// `channelFulfilment`) into the same place Menu sync keeps them (`online.menuSync[channel].fulfilment`). One store, two screens.
import { FULFILMENTS, onlineItemKey, type FulfilmentChannel, type FulfilmentMode, type FulfilmentSync, type MenuSync } from '@dinepos/shared';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import { getConfig, setConfigValue } from '../core/outlet-config.js';

type Prices = Array<{ variantId: string | null; pricePaise: number }> | null;
type Way = { sold?: boolean; prices?: Prices };
type Input = Partial<Record<FulfilmentChannel, Partial<Record<FulfilmentMode, Way>>>>;

const NONE: FulfilmentSync = { pickupOff: [], deliveryOff: [], pricing: 'same', pickupPrices: {}, deliveryPrices: {} };
const OFF = { PICKUP: 'pickupOff', DELIVERY: 'deliveryOff' } as const;
const PRICES = { PICKUP: 'pickupPrices', DELIVERY: 'deliveryPrices' } as const;
const NAME = { PICKUP: 'takeaway', DELIVERY: 'delivery' } as const;

/**
 * Sold switches the dish on or off for takeaway / delivery on the channel (every size together). Prices replace the
 * dish's own takeaway / delivery prices (null: none, the channel price). A channel whose takeaway and delivery prices are
 * "the same" becomes "different" with only this dish's prices (prices kept there for other dishes were not in use and
 * are dropped, so no other dish changes price). Audited as a config change; no-op when unchanged.
 */
export function saveChannelFulfilment(ctx: CommandContext, itemId: string, input: Input): void {
  const { db } = ctx;
  const sizes = db.prepare('SELECT id FROM variant WHERE item_id = ?').pluck().all(itemId) as string[];
  const ids = sizes.length ? sizes.map((v) => onlineItemKey(itemId, v)) : [itemId];
  const mine = (k: string) => k === itemId || k.startsWith(`${itemId}:`);
  const before = getConfig(db)['online.menuSync'];
  const after: MenuSync = { ...before };
  const changed: Record<string, { before: unknown; after: unknown }> = {};

  for (const channel of ['website', 'app'] as const) {
    const ways = input[channel];
    if (!ways) continue;
    const start = before[channel].fulfilment ?? NONE;
    let f: FulfilmentSync = start;
    for (const mode of FULFILMENTS) {
      const w = ways[mode];
      if (!w) continue;
      if (w.sold !== undefined) {
        const rest = f[OFF[mode]].filter((k) => !mine(k));
        f = { ...f, [OFF[mode]]: w.sold ? rest : [...rest, ...ids] };
      }
      if (w.prices !== undefined) {
        for (const p of w.prices ?? []) {
          const fits = p.variantId === null ? sizes.length === 0 : sizes.includes(p.variantId);
          if (!fits) throw new PosError('VALIDATION', p.variantId === null ? 'This dish has options: give each option its own price.' : 'That option is not one of this dish’s.', { field: `channelFulfilment.${channel}.${mode}`, variantId: p.variantId });
        }
        const own = Object.fromEntries((w.prices ?? []).map((p) => [onlineItemKey(itemId, p.variantId), p.pricePaise]));
        const used = (x: FulfilmentSync) => (x.pricing === 'custom' ? x[PRICES[mode]] : {});
        const old = Object.fromEntries(Object.entries(used(f)).filter(([k]) => mine(k)));
        if (JSON.stringify(Object.entries(old).sort()) === JSON.stringify(Object.entries(own).sort())) continue;
        if (f.pricing === 'custom') {
          f = { ...f, [PRICES[mode]]: { ...Object.fromEntries(Object.entries(f[PRICES[mode]]).filter(([k]) => !mine(k))), ...own } };
        } else if (Object.keys(own).length) {
          // "the same" → "different": only this dish's prices (the other way keeps none, so it stays the channel price)
          f = { ...f, pricing: 'custom', pickupPrices: {}, deliveryPrices: {}, [PRICES[mode]]: own };
        }
      }
    }
    const offOf = (x: FulfilmentSync, m: FulfilmentMode) => x[OFF[m]].filter(mine).sort();
    const pricesOf = (x: FulfilmentSync, m: FulfilmentMode) => Object.entries(x.pricing === 'custom' ? x[PRICES[m]] : {}).filter(([k]) => mine(k)).sort();
    const view = (x: FulfilmentSync) => Object.fromEntries(FULFILMENTS.map((m) => [NAME[m], { off: offOf(x, m), prices: Object.fromEntries(pricesOf(x, m)) }]));
    if (JSON.stringify(view(start)) === JSON.stringify(view(f)) && f.pricing === start.pricing) continue;
    after[channel] = { ...before[channel], fulfilment: f };
    changed[channel] = { before: view(start), after: view(f) };
  }
  if (Object.keys(changed).length === 0) return;
  setConfigValue(db, 'online.menuSync', after);
  ctx.audit({
    entity: 'config',
    entityId: 'online.menuSync',
    action: 'config.set',
    before: { itemId, fulfilment: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.before])) },
    after: { itemId, fulfilment: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.after])) },
  });
  ctx.emit('system', 'config.changed', { keys: ['online.menuSync'] });
}
