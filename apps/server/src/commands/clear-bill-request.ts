import { clearBillRequestSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { emitTableState } from './order-support.js';

/**
 * The bill icon on a table tapped on the POS or the captain app: the request is served (the bill was brought, or the
 * guests changed their mind). Not an order change (no version check, so a busy table never refuses it); printing the
 * bill clears it too. Clearing one that is already gone does nothing.
 */
export const clearBillRequest = defineCommand({
  type: 'ClearBillRequest',
  schema: clearBillRequestSchema,
  right: 'order.edit',
  needsOrder: false,
  apply(ctx, p) {
    const { db } = ctx;
    const o = db.prepare('SELECT id, table_id FROM "order" WHERE id = ?').get(p.orderId) as { id: string; table_id: string | null } | undefined;
    const before = o ? (db.prepare('SELECT requested_at FROM bill_request WHERE order_id = ?').pluck().get(o.id) as string | undefined) : undefined;
    if (!o || !before) return { result: { cleared: false } };
    db.prepare('DELETE FROM bill_request WHERE order_id = ?').run(o.id);
    ctx.audit({ entity: 'order', entityId: o.id, action: 'order.bill_request_served', before: { requestedAt: before }, after: null });
    ctx.emit('floor', 'bill.requested', { orderId: o.id, tableId: o.table_id, cleared: true, at: ctx.nowIso });
    emitTableState(ctx, o.table_id);
    return { result: { cleared: true } };
  },
});
