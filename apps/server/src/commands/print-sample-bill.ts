import { ulidSchema } from '@dinepos/shared';
import { z } from 'zod';
import { defineCommand } from '../core/command-handler.js';
import { getConfig } from '../core/outlet-config.js';
import { requireRef } from './admin-support.js';
import { sampleBillDocument } from './bill-design.js';
import { renderOutletBill } from './print-designs.js';

export const printSampleBillSchema = z.object({ printerId: ulidSchema }).strict();

/**
 * Settings › Bill design › Print a sample: a made-up bill with the saved settings, marked "SAMPLE - NOT A BILL".
 * It takes no bill number and is not stored as a bill.
 */
export const printSampleBill = defineCommand({
  type: 'PrintSampleBill',
  schema: printSampleBillSchema,
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    requireRef(ctx.db, 'printer', p.printerId, 'printerId');
    const widthMm = ctx.db.prepare('SELECT width_mm FROM printer WHERE id = ?').pluck().get(p.printerId) as number;
    const cfg = getConfig(ctx.db);
    const { bytes, preview } = renderOutletBill(cfg, sampleBillDocument(cfg, ctx.now, ctx.timeZone), widthMm === 58 ? 58 : 80);
    ctx.print({ printerId: p.printerId, docKind: 'test', refId: null, bytes, previewText: preview });
    ctx.audit({ entity: 'printer', entityId: p.printerId, action: 'printer.sample_bill' });
    return { result: { printerId: p.printerId } };
  },
});
