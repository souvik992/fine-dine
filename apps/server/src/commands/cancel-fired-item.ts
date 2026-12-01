import { cancelFiredItemSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { loadFiredLine, sendChangeSlip } from './fired-item-support.js';
import { emitTableState, reopenIfBilled, requireEditable } from './order-support.js';
import { useLinesOf } from './stock-support.js';
import { componentsOf, refuseComponent } from './combo-support.js';
import type { CommandContext } from '../core/context.js';
import type { OrderRow } from '../core/command-handler.js';
import type { FiredLine } from './fired-item-support.js';

/** Cancels one sent line: it stays on its KOT as cancelled, a slip goes to its station. */
function cancelLine(ctx: CommandContext, o: OrderRow, line: FiredLine & { kot_no?: number | null }, reason: string, returnToStock: boolean) {
  const stock = returnToStock ? (useLinesOf(ctx.db, [line.id])[0] ?? null) : null;
  ctx.db.prepare(`UPDATE order_item SET status = 'cancelled' WHERE id = ?`).run(line.id);
  const slip = sendChangeSlip(ctx, o, line, { kind: 'cancel', removedQty: line.qty, nowQty: null, reason, stock });
  ctx.audit({
    entity: 'order_item',
    entityId: line.id,
    action: 'item.cancel_fired',
    before: { qty: line.qty, status: 'fired', kotNo: line.kot_no },
    after: { status: 'cancelled', slipKotNo: slip?.kotNo ?? null, returnToStock },
    reason,
    leakage: true,
  });
  return slip;
}

/**
 * Cancel a line already sent to the kitchen (docs/03): it stays on its KOT as `cancelled` (never deleted, left off
 * the bill) and a `cancel` slip goes to the station. Leakage flag; a manager PIN when the role needs one.
 */
export const cancelFiredItem = defineCommand({
  type: 'CancelFiredItem',
  schema: cancelFiredItemSchema,
  right: 'kot.cancel',
  needsOrder: true,
  apply(ctx, p, order) {
    const o = order!;
    requireEditable(o);
    const line = loadFiredLine(ctx, o, p.orderItemId);
    refuseComponent(ctx.db, line.id, 'cancel');
    // a combo: every dish of it is cancelled at its own kitchen, then the combo line
    const slips = componentsOf(ctx.db, line.id)
      .filter((c) => c.status === 'fired')
      .map((c) => cancelLine(ctx, o, loadFiredLine(ctx, o, c.id), p.reason, p.returnToStock));
    const slip = cancelLine(ctx, o, line, p.reason, p.returnToStock) ?? slips.find((s) => s !== null) ?? null;
    reopenIfBilled(ctx, o);
    emitTableState(ctx, o.table_id);
    return { result: { orderItemId: line.id, kotId: slip?.id ?? null, kotNo: slip?.kotNo ?? null } };
  },
});
