import { addToWaitlistSchema, newId } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { bookingsChanged } from './reservation-support.js';

/**
 * A walk-in waiting for a table (P4-04), with the wait they were told. A guest who phoned ahead has the time they
 * will be here; a table they wait for is marked on the floor (migration 0025).
 */
export const addToWaitlist = defineCommand({
  type: 'AddToWaitlist',
  schema: addToWaitlistSchema,
  right: 'reservation.manage',
  needsOrder: false,
  apply(ctx, p) {
    const id = p.id ?? newId();
    if (ctx.db.prepare('SELECT 1 FROM waitlist_entry WHERE id = ?').get(id)) throw new PosError('INVALID_STATE', 'That waitlist id is already in use.', { id });
    let tableLabel: string | null = null;
    if (p.tableId) {
      const t = ctx.db.prepare('SELECT label, status FROM dining_table WHERE id = ?').get(p.tableId) as { label: string; status: string } | undefined;
      if (!t) throw new PosError('NOT_FOUND', 'That table does not exist.', { tableId: p.tableId });
      if (t.status === 'blocked') throw new PosError('INVALID_STATE', `Table ${t.label} is blocked.`, { tableId: p.tableId });
      tableLabel = t.label;
    }
    const expectedAt = p.expectedAt ? new Date(p.expectedAt).toISOString() : null;
    ctx.db
      .prepare(
        `INSERT INTO waitlist_entry (id, guest_name, phone, party_size, quoted_min, note, status, joined_at, created_by, expected_at, wanted_table_id)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
      )
      .run(id, p.guestName, p.phone, p.partySize, p.quotedMin, p.note, ctx.nowIso, ctx.actor.userId, expectedAt, p.tableId);
    ctx.audit({
      entity: 'waitlist_entry',
      entityId: id,
      action: 'waitlist.add',
      after: { guestName: p.guestName, partySize: p.partySize, quotedMin: p.quotedMin, ...(expectedAt ? { expectedAt } : {}), ...(tableLabel ? { table: tableLabel } : {}) },
    });
    bookingsChanged(ctx, { waitlistEntryId: id });
    return { result: { entryId: id } };
  },
});
