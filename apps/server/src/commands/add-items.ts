import { addItemsSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { emitTableState, orderItemContext, priceAddons, priceItem, reopenIfBilled, requireEditable, writeAddons } from './order-support.js';
import { insertComponents, resolveCombo } from './combo-support.js';

export const addItems = defineCommand({
  type: 'AddItems',
  schema: addItemsSchema,
  right: 'order.edit',
  needsOrder: true,
  apply(ctx, p, order) {
    const o = order!;
    requireEditable(o);
    const { db } = ctx;
    // dishes outside their menu timings cannot be added (menu-times-support)
    const ictx = { ...orderItemContext(db, o), at: { now: ctx.now, timeZone: ctx.timeZone } };
    const exists = db.prepare('SELECT 1 FROM order_item WHERE id = ?');
    const insert = db.prepare(
      `INSERT INTO order_item (id, order_id, item_id, variant_id, name_snapshot, qty, unit_price_paise, tax_rate_bp,
                               note, course, status, added_by, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?)`,
    );

    const added = p.items.map((line) => {
      if (exists.get(line.id)) throw new PosError('VALIDATION', 'That order line id is already in use.', { orderItemId: line.id });
      const priced = priceItem(db, ictx, line.itemId, line.variantId);
      const addons = priceAddons(db, line.itemId, line.addons);
      // a combo: its price plus the extra for premium choices, at its own GST rate; its dishes follow as ₹0 lines
      const combo = resolveCombo(db, line.itemId, line.combo);
      const unitPricePaise = priced.unitPricePaise + (combo?.extraPaise ?? 0);
      insert.run(line.id, o.id, priced.itemId, priced.variantId, priced.nameSnapshot, line.qty, unitPricePaise, priced.taxRateBp, line.note, line.course, ctx.actor.userId, ctx.nowIso);
      writeAddons(db, line.id, addons);
      const comboLineIds = combo ? insertComponents(ctx, ictx, o.id, { id: line.id, qty: line.qty, taxRateBp: priced.taxRateBp, course: line.course, note: line.note }, combo.components) : [];
      return { id: line.id, name: priced.nameSnapshot, qty: line.qty, unitPricePaise, taxRateBp: priced.taxRateBp, addons, ...(combo ? { combo: line.combo, comboLineIds } : {}) };
    });

    reopenIfBilled(ctx, o);
    ctx.audit({ entity: 'order', entityId: o.id, action: 'order.items.add', after: { items: added } });
    emitTableState(ctx, o.table_id);
    return { result: { orderItemIds: added.map((a) => a.id) } };
  },
});
