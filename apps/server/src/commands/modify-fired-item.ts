import { modifyFiredItemSchema, newId } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { loadFiredLine, sendChangeSlip } from './fired-item-support.js';
import { emitTableState, reopenIfBilled, requireEditable } from './order-support.js';
import { componentsOf, refuseComponent } from './combo-support.js';
import type { CommandContext } from '../core/context.js';
import type { OrderRow } from '../core/command-handler.js';
import type { FiredLine } from './fired-item-support.js';

/** Reduces one sent line to newQty: the removed part stays on its KOT as cancelled, a modify slip goes to its station. */
function reduceLine(ctx: CommandContext, o: OrderRow, line: FiredLine & { kot_no?: number | null }, newQty: number, reason: string, returnToStock: boolean) {
  const removed = line.qty - newQty;
  const { db } = ctx;
  db.prepare('UPDATE order_item SET qty = ? WHERE id = ?').run(newQty, line.id);
  const cancelledId = newId();
  db.prepare(
    `INSERT INTO order_item (id, order_id, item_id, variant_id, name_snapshot, qty, unit_price_paise, tax_rate_bp, note, course, station_id, kot_id, status, added_by, added_at, original_order_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cancelled', ?, ?, ?)`,
  ).run(
    cancelledId,
    o.id,
    line.item_id,
    line.variant_id,
    line.name_snapshot,
    removed,
    line.unit_price_paise,
    line.tax_rate_bp,
    line.note,
    line.course,
    line.station_id,
    line.kot_id,
    line.added_by,
    line.added_at,
    line.original_order_id,
  );
  // the removed part of a combo's dish stays part of that combo
  db.prepare('INSERT INTO order_item_combo (order_item_id, parent_id, option_id, qty_per) SELECT ?, parent_id, option_id, qty_per FROM order_item_combo WHERE order_item_id = ?').run(cancelledId, line.id);

  const slip = sendChangeSlip(ctx, o, line, {
    kind: 'modify',
    removedQty: removed,
    nowQty: newQty,
    reason,
    stock: returnToStock ? { itemId: line.item_id, variantId: line.variant_id, qty: removed, addons: [] } : null,
  });
  ctx.audit({
    entity: 'order_item',
    entityId: line.id,
    action: 'item.modify_fired',
    before: { qty: line.qty, kotNo: line.kot_no },
    after: { qty: newQty, cancelledLineId: cancelledId, slipKotNo: slip?.kotNo ?? null, returnToStock },
    reason,
    leakage: true,
  });
  return slip;
}

/**
 * Reduce a line already sent to the kitchen (docs/03). The removed part becomes a `cancelled` line on the same
 * KOT (history kept, left off the bill); add-ons are charged per line, so they stay with the remaining part.
 * A `modify` slip goes to the station. Leakage flag; a manager PIN when the role needs one for kot.modify.
 */
export const modifyFiredItem = defineCommand({
  type: 'ModifyFiredItem',
  schema: modifyFiredItemSchema,
  right: 'kot.modify',
  needsOrder: true,
  apply(ctx, p, order) {
    const o = order!;
    requireEditable(o);
    const line = loadFiredLine(ctx, o, p.orderItemId);
    refuseComponent(ctx.db, line.id, 'change');
    if (p.newQty >= line.qty) {
      throw new PosError('INVALID_STATE', `Only a reduction is possible here (now ${line.qty}). To add more, add the item again and send it.`, { qty: line.qty });
    }
    // a combo: its dishes go down with it, each at its own kitchen
    for (const c of componentsOf(ctx.db, line.id).filter((x) => x.status === 'fired')) reduceLine(ctx, o, loadFiredLine(ctx, o, c.id), p.newQty * c.qtyPer, p.reason, p.returnToStock);
    const slip = reduceLine(ctx, o, line, p.newQty, p.reason, p.returnToStock);
    reopenIfBilled(ctx, o);
    emitTableState(ctx, o.table_id);
    return { result: { orderItemId: line.id, qty: p.newQty, kotId: slip?.id ?? null, kotNo: slip?.kotNo ?? null } };
  },
});
