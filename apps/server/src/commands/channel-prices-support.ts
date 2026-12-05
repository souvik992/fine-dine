// A dish's own prices per online channel, saved from the dish editor (UpsertMenuItem `channelPrices`) into the same
// place menu sync keeps them (`online.menuSync`, prices by online item id). One store, two screens.
import { onlineItemKey, SALES_CHANNELS, type ChannelSync, type MenuSync, type SalesChannel } from '@dinepos/shared';
import type { CommandContext } from '../core/context.js';
import { PosError } from '../core/errors.js';
import { getConfig, setConfigValue } from '../core/outlet-config.js';

type Prices = Array<{ variantId: string | null; pricePaise: number }> | null;

/**
 * Replaces the dish's own prices on each channel sent (null: none, the channel's default price). A channel priced "same
 * as the POS" becomes "different prices" with no percentage, so every other dish keeps its POS price. A price must be
 * for one of the dish's sizes, or for the dish when it has none. Audited as a config change; no-op when unchanged.
 */
export function saveChannelPrices(ctx: CommandContext, itemId: string, channelPrices: Partial<Record<SalesChannel, Prices>>): void {
  const { db } = ctx;
  const sizes = new Set(db.prepare('SELECT id FROM variant WHERE item_id = ?').pluck().all(itemId) as string[]);
  const before = getConfig(db)['online.menuSync'];
  const after: MenuSync = { ...before };
  const changed: Partial<Record<SalesChannel, { before: Record<string, number>; after: Record<string, number> }>> = {};

  for (const channel of SALES_CHANNELS) {
    const prices = channelPrices[channel];
    if (prices === undefined) continue;
    for (const p of prices ?? []) {
      const fits = p.variantId === null ? sizes.size === 0 : sizes.has(p.variantId);
      if (!fits) throw new PosError('VALIDATION', p.variantId === null ? 'This dish has options: give each option its own price.' : 'That option is not one of this dish’s.', { field: `channelPrices.${channel}`, variantId: p.variantId });
    }
    const s: ChannelSync = before[channel];
    const mine = (k: string) => k === itemId || k.startsWith(`${itemId}:`);
    const old = Object.fromEntries(Object.entries(s.pricing === 'custom' ? s.prices : {}).filter(([k]) => mine(k)));
    const own = Object.fromEntries((prices ?? []).map((p) => [onlineItemKey(itemId, p.variantId), p.pricePaise]));
    if (JSON.stringify(Object.entries(old).sort()) === JSON.stringify(Object.entries(own).sort())) continue;
    const others = Object.fromEntries(Object.entries(s.prices).filter(([k]) => !mine(k)));
    after[channel] = s.pricing === 'custom' ? { ...s, prices: { ...others, ...own } } : Object.keys(own).length ? { ...s, pricing: 'custom', markupBp: 0, prices: own } : s;
    changed[channel] = { before: old, after: own };
  }
  if (Object.keys(changed).length === 0) return;
  setConfigValue(db, 'online.menuSync', after);
  ctx.audit({ entity: 'config', entityId: 'online.menuSync', action: 'config.set', before: { itemId, channels: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.before])) }, after: { itemId, channels: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.after])) } });
  ctx.emit('system', 'config.changed', { keys: ['online.menuSync'] });
}
