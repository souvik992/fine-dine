import { setItemAvailabilitySchema, type MenuChannel } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { menuChanged } from './admin-support.js';

/**
 * Sold out / back on (docs/03). Without `channel`: everywhere (`menu_item.available`). With `channel`: off / on for that
 * channel only (menu on/off: POS, website, app, Swiggy, Zomato), a `menu_item_channel_off` row. Orders already taken
 * keep their items; new ones cannot add it. The online menu goes to the hub with the change (menu.changed).
 */
export const setItemAvailability = defineCommand({
  type: 'SetItemAvailability',
  schema: setItemAvailabilitySchema,
  right: 'menu.stock',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const done = (channel: MenuChannel | null) => ({ result: { itemId: p.itemId, available: p.available, channel } });
    const item = ctx.db.prepare('SELECT name, available FROM menu_item WHERE id = ?').get(p.itemId) as { name: string; available: number } | undefined;
    if (!item) throw new PosError('NOT_FOUND', 'That menu item does not exist.', { itemId: p.itemId });
    if (p.channel) {
      const wasOn = ctx.db.prepare('SELECT 1 FROM menu_item_channel_off WHERE item_id = ? AND channel = ?').get(p.itemId, p.channel) === undefined;
      if (wasOn !== p.available) {
        if (p.available) ctx.db.prepare('DELETE FROM menu_item_channel_off WHERE item_id = ? AND channel = ?').run(p.itemId, p.channel);
        else ctx.db.prepare('INSERT INTO menu_item_channel_off (item_id, channel, off_at, off_by) VALUES (?, ?, ?, ?)').run(p.itemId, p.channel, ctx.nowIso, ctx.actor.userId);
        ctx.audit({ entity: 'menu_item', entityId: p.itemId, action: p.available ? 'menu_item.channel_on' : 'menu_item.channel_off', before: { channel: p.channel, on: wasOn }, after: { channel: p.channel, on: p.available } });
        menuChanged(ctx, [p.itemId]);
      }
      return done(p.channel);
    }
    const available = p.available ? 1 : 0;
    if (item.available !== available) {
      ctx.db.prepare('UPDATE menu_item SET available = ? WHERE id = ?').run(available, p.itemId);
      ctx.audit({ entity: 'menu_item', entityId: p.itemId, action: p.available ? 'menu_item.available' : 'menu_item.sold_out', before: { available: item.available === 1 }, after: { available: p.available } });
      menuChanged(ctx, [p.itemId]);
    }
    return done(null);
  },
});
