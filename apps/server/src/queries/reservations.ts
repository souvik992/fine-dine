// Bookings and the waitlist as the terminals show them (P4-04).
import { isoInZone, localDate, type Reservation, type ReservationDay, type TableBooking, type TableWaitlist, type Waitlist } from '@dinepos/shared';
import { getConfig } from '../core/outlet-config.js';
import type { Db } from '../db/connection.js';
import { dayBounds } from '../reports/audit.js';

const MIN = 60_000;

interface Row {
  id: string;
  guest_name: string;
  phone: string | null;
  party_size: number;
  starts_at: string;
  duration_min: number;
  note: string | null;
  status: Reservation['status'];
  order_id: string | null;
  created_at: string;
  created_by_name: string | null;
}

/** Every booking of one local date (all statuses), in time order, with its tables. */
export function getReservationDay(db: Db, date: string, now: Date, timeZone: string): ReservationDay {
  const config = getConfig(db);
  const { start, end } = dayBounds(date, date, timeZone);
  const rows = db
    .prepare(
      `SELECT r.*, u.name AS created_by_name FROM reservation r LEFT JOIN app_user u ON u.id = r.created_by
       WHERE r.starts_at >= ? AND r.starts_at < ? ORDER BY r.starts_at, r.guest_name`,
    )
    .all(start, end) as Row[];
  const tables = db.prepare('SELECT t.id, t.label FROM reservation_table rt JOIN dining_table t ON t.id = rt.table_id WHERE rt.reservation_id = ? ORDER BY rt.rowid');
  const grace = config['reservation.graceMin'] * MIN;
  const reservations = rows.map(
    (r): Reservation => ({
      id: r.id,
      guestName: r.guest_name,
      ...(r.phone ? { phone: r.phone } : {}),
      partySize: r.party_size,
      startsAt: r.starts_at,
      durationMin: r.duration_min,
      ...(r.note ? { note: r.note } : {}),
      status: r.status,
      tables: tables.all(r.id) as Array<{ id: string; label: string }>,
      ...(r.order_id ? { orderId: r.order_id } : {}),
      createdAt: r.created_at,
      ...(r.created_by_name ? { createdByName: r.created_by_name } : {}),
      late: r.status === 'booked' && now.getTime() >= Date.parse(r.starts_at) + grace,
    }),
  );
  return { date, serverTime: isoInZone(now, timeZone), holdMin: config['reservation.holdMin'], graceMin: config['reservation.graceMin'], reservations };
}

interface WaitRow {
  id: string;
  guest_name: string;
  phone: string | null;
  party_size: number;
  quoted_min: number | null;
  note: string | null;
  joined_at: string;
  expected_at: string | null;
  table_id: string | null;
  table_label: string | null;
}

/** Still waiting, in the order they come: when they joined, or (phoned ahead) the time they said they would be here. */
function waitingRows(db: Db): WaitRow[] {
  return db
    .prepare(
      `SELECT w.id, w.guest_name, w.phone, w.party_size, w.quoted_min, w.note, w.joined_at, w.expected_at, t.id AS table_id, t.label AS table_label
       FROM waitlist_entry w LEFT JOIN dining_table t ON t.id = w.wanted_table_id
       WHERE w.status = 'waiting' ORDER BY max(w.joined_at, coalesce(w.expected_at, '')), w.rowid`,
    )
    .all() as WaitRow[];
}

/** When the guest is (or will be) here: the later of joining and the time they gave. */
const cameAt = (r: WaitRow) => Math.max(Date.parse(r.joined_at), r.expected_at ? Date.parse(r.expected_at) : 0);

/** Guests still waiting, first come first, with how long they have waited. */
export function getWaitlist(db: Db, now: Date, timeZone: string): Waitlist {
  return {
    serverTime: isoInZone(now, timeZone),
    entries: waitingRows(db).map((r) => ({
      id: r.id,
      guestName: r.guest_name,
      ...(r.phone ? { phone: r.phone } : {}),
      partySize: r.party_size,
      ...(r.quoted_min !== null ? { quotedMin: r.quoted_min } : {}),
      ...(r.note ? { note: r.note } : {}),
      joinedAt: r.joined_at,
      ...(r.expected_at ? { expectedAt: r.expected_at } : {}),
      ...(r.expected_at && Date.parse(r.expected_at) > now.getTime() ? { arriving: true } : {}),
      ...(r.table_id ? { table: { id: r.table_id, label: r.table_label! } } : {}),
      waitedMin: Math.max(0, Math.floor((now.getTime() - cameAt(r)) / MIN)),
    })),
  };
}

/** Each table's first waitlist guest waiting for it (floor tiles). */
export function waitlistByTable(db: Db): Map<string, TableWaitlist> {
  const out = new Map<string, TableWaitlist>();
  for (const r of waitingRows(db)) {
    if (!r.table_id || out.has(r.table_id)) continue;
    out.set(r.table_id, { entryId: r.id, guestName: r.guest_name, partySize: r.party_size, ...(r.expected_at ? { expectedAt: r.expected_at } : {}) });
  }
  return out;
}

/**
 * Each table's next booking still to come today (or late but within its grace). `holding` = it holds the table now,
 * from `holdMin` before its time until `graceMin` after it.
 */
export function nextBookings(db: Db, now: Date, timeZone: string): Map<string, TableBooking> {
  const config = getConfig(db);
  const { end } = dayBounds(localDate(now, timeZone), localDate(now, timeZone), timeZone);
  const graceMs = config['reservation.graceMin'] * MIN;
  const rows = db
    .prepare(
      `SELECT rt.table_id, r.id, r.guest_name, r.party_size, r.starts_at FROM reservation r JOIN reservation_table rt ON rt.reservation_id = r.id
       WHERE r.status = 'booked' AND r.starts_at < ? AND r.starts_at > ? ORDER BY r.starts_at`,
    )
    .all(end, new Date(now.getTime() - graceMs).toISOString()) as Array<{ table_id: string; id: string; guest_name: string; party_size: number; starts_at: string }>;
  const out = new Map<string, TableBooking>();
  for (const r of rows) {
    if (out.has(r.table_id)) continue;
    const start = Date.parse(r.starts_at);
    out.set(r.table_id, {
      reservationId: r.id,
      guestName: r.guest_name,
      partySize: r.party_size,
      startsAt: r.starts_at,
      holding: now.getTime() >= start - config['reservation.holdMin'] * MIN,
    });
  }
  return out;
}
