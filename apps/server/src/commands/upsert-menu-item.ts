import { upsertMenuItemSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { auditUpsert, bool, menuChanged, requireRef, upsertById, type UpsertResult } from './admin-support.js';
import { refreshStockOut } from './stock-out-support.js';
import { saveOrderTypeSettings } from './order-type-menu-support.js';
import { saveChannelFulfilment } from './channel-fulfilment-support.js';
import { saveChannelPrices } from './channel-prices-support.js';
import { saveTimes } from './menu-times-support.js';
import { saveCombo } from './combo-support.js';

export const upsertMenuItem = defineCommand({
  type: 'UpsertMenuItem',
  schema: upsertMenuItemSchema,
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const { db } = ctx;
    requireRef(db, 'category', p.categoryId, 'categoryId');
    requireRef(db, 'station', p.stationId, 'stationId');
    const groupIds = [...new Set(p.addonGroupIds)];
    for (const id of groupIds) requireRef(db, 'addon_group', id, 'addonGroupIds');

    if (p.shortCode) {
      const other = db.prepare('SELECT name FROM menu_item WHERE short_code = ? AND id <> ?').pluck().get(p.shortCode, p.id) as
        | string
        | undefined;
      if (other) throw new PosError('INVALID_STATE', `Short code ${p.shortCode} is already used by ${other}.`, { shortCode: p.shortCode });
    }
    const variantOwner = db.prepare('SELECT item_id FROM variant WHERE id = ?').pluck();
    for (const v of p.variants) {
      const owner = variantOwner.get(v.id) as string | undefined;
      if (owner !== undefined && owner !== p.id) {
        throw new PosError('INVALID_STATE', `Variant ${v.name} belongs to another item.`, { variantId: v.id });
      }
    }

    const row = {
      id: p.id,
      category_id: p.categoryId,
      name: p.name,
      short_code: p.shortCode,
      veg: bool(p.veg),
      // left out: unchanged; a veg dish is never egg
      ...(p.veg ? { egg: 0 } : p.egg !== undefined ? { egg: bool(p.egg) } : {}),
      ...(p.description !== undefined ? { description: p.description } : {}),
      base_price_paise: p.basePricePaise,
      tax_rate_bp: p.taxRateBp,
      hsn_sac: p.hsnSac,
      station_id: p.stationId,
      available: bool(p.available),
      active: bool(p.active),
      sort: p.sort,
    };
    const before = upsertById(db, 'menu_item', row);
    for (const v of p.variants) upsertById(db, 'variant', { id: v.id, item_id: p.id, name: v.name, price_paise: v.pricePaise, sort: v.sort });
    // Link rows are configuration, replaced as a set. Variants and addons are never deleted.
    db.prepare('DELETE FROM item_addon_group WHERE item_id = ?').run(p.id);
    const link = db.prepare('INSERT INTO item_addon_group (item_id, group_id) VALUES (?, ?)');
    for (const id of groupIds) link.run(p.id, id);

    auditUpsert(ctx, 'menu_item', p.id, before, { ...row, variants: p.variants, addonGroupIds: groupIds });
    saveTimes(ctx, 'item', p.id, p.times);
    const hasVariants = db.prepare('SELECT 1 FROM variant WHERE item_id = ? LIMIT 1').get(p.id) !== undefined;
    saveCombo(ctx, p.id, p.combo, { variants: hasVariants, addonGroups: groupIds.length > 0 });
    // an ordinary dish saved with sizes or add-ons while it is a combo: refused the same way
    if (p.combo === undefined && (hasVariants || groupIds.length) && db.prepare('SELECT 1 FROM combo_group WHERE combo_item_id = ? LIMIT 1').get(p.id)) {
      throw new PosError('VALIDATION', hasVariants ? 'A combo has one price: it cannot have options (sizes).' : 'A combo cannot have add-on groups.', { itemId: p.id });
    }
    if (p.orderTypes) saveOrderTypeSettings(ctx, p.id, p.orderTypes);
    if (p.channelPrices) saveChannelPrices(ctx, p.id, p.channelPrices);
    if (p.channelFulfilment) saveChannelFulfilment(ctx, p.id, p.channelFulfilment);
    menuChanged(ctx, [p.id]);
    refreshStockOut(ctx); // sizes or switched off/on: whether it is out of stock may change
    return { result: { id: p.id, created: !before } satisfies UpsertResult };
  },
});
