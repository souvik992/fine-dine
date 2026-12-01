import { deriveTableState, isoInZone, type CounterOrder, type FloorSnapshot, type FloorTable, type TableBadge } from '@dinepos/shared';
import type { Db } from '../db/connection.js';
import { getConfig } from '../core/outlet-config.js';
import { sectionCaptains } from '../commands/captain-support.js';
import { billRequestOf, getOrderSnapshot } from './order-snapshot.js';
import { kitchenCounts, screenStations, tableKitchen } from './kitchen-status.js';
import { nextBookings, waitlistByTable } from './reservations.js';

interface FloorRow {
  id: string;
  area_id: string;
  label: string;
  seats: number | null;
  layout_x: number | null;
  layout_y: number | null;
  status: 'active' | 'reserved' | 'blocked';
  order_id: string | null;
  order_version: number | null;
  covers: number | null;
  captain_id: string | null;
  captain_name: string | null;
  opened_at: string | null;
  last_kot_at: string | null;
  bill_printed_at: string | null;
  has_kot: number;
}

const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Areas and tables with derived state (docs/02 deriveTableState), elapsed time and running amount. */
export function getFloor(db: Db, now: Date, timeZone: string, badges?: () => Map<string, TableBadge[]>): FloorSnapshot {
  const areas = db.prepare('SELECT id, name, sort FROM area ORDER BY sort, name COLLATE NOCASE').all() as FloorSnapshot['areas'];
  const areaOrder = new Map(areas.map((a, i) => [a.id, i]));

  const rows = db
    .prepare(
      `SELECT t.id, t.area_id, t.label, t.seats, t.layout_x, t.layout_y, t.status,
              o.id AS order_id, o.version AS order_version, o.covers, o.captain_id, cu.name AS captain_name, o.opened_at,
              o.last_kot_at, o.bill_printed_at,
              (EXISTS (SELECT 1 FROM kot k WHERE k.order_id = o.id) OR EXISTS (SELECT 1 FROM order_item i WHERE i.order_id = o.id AND (i.kot_id IS NOT NULL OR i.status = 'fired'))) AS has_kot
       FROM dining_table t
       LEFT JOIN "order" o ON o.id = t.open_order_id AND o.state IN ('open', 'billed')
       LEFT JOIN app_user cu ON cu.id = o.captain_id`,
    )
    .all() as FloorRow[];

  const bookings = nextBookings(db, now, timeZone);
  const waitlist = waitlistByTable(db);
  const cfg = getConfig(db);
  const limits = { amberMin: cfg['kds.amberMin'], redMin: cfg['kds.redMin'] };
  const stations = screenStations(db, now);
  const tables: FloorTable[] = rows.map((r) => {
    // the kitchen screens' view of the food: chips on the tile, and FOOD_READY / SERVED once nothing is cooking
    const counts = r.order_id && r.has_kot === 1 ? kitchenCounts(db, r.order_id, stations) : null;
    const order = r.order_id
      ? { hasFiredKot: r.has_kot === 1, lastKotAt: r.last_kot_at, billPrintedAt: r.bill_printed_at, kitchen: counts }
      : null;
    const table: FloorTable = {
      id: r.id,
      areaId: r.area_id,
      label: r.label,
      seats: opt(r.seats),
      layoutX: opt(r.layout_x),
      layoutY: opt(r.layout_y),
      // A booking holding a free table shows it RESERVED (P4-04).
      state: deriveTableState({ status: r.status === 'active' && !order && bookings.get(r.id)?.holding ? 'reserved' : r.status }, order),
    };
    const booking = bookings.get(r.id);
    if (booking) table.booking = booking;
    const waiting = waitlist.get(r.id);
    if (waiting) table.waitlist = waiting;
    const section = sectionCaptains(db, r.id);
    if (section.length) table.sectionCaptainIds = section;
    if (r.order_id) {
      table.orderId = r.order_id;
      table.orderVersion = r.order_version ?? undefined;
      table.covers = r.covers ?? 0;
      table.captainId = opt(r.captain_id);
      table.captainName = opt(r.captain_name);
      Object.assign(table, billRequestOf(db, r.order_id));
      table.since = opt(r.opened_at);
      if (r.opened_at) table.elapsedMin = Math.max(0, Math.floor((now.getTime() - Date.parse(r.opened_at)) / 60_000));
      table.amountPaise = getOrderSnapshot(db, r.order_id)?.totals.totalPaise ?? 0;
      const kitchen = tableKitchen(counts, now, limits);
      if (kitchen) table.kitchen = kitchen;
    }
    return table;
  });

  // P5-01: add-ons' marks (e.g. "QR order")
  const marks = badges?.();
  if (marks?.size) for (const t of tables) {
    const b = marks.get(t.id);
    if (b?.length) t.badges = b;
  }
  tables.sort(
    (a, b) => (areaOrder.get(a.areaId) ?? 0) - (areaOrder.get(b.areaId) ?? 0) || collator.compare(a.label, b.label),
  );
  return { serverTime: isoInZone(now, timeZone), areas, tables, counterOrders: counterOrders(db, now, stations) };
}

interface CounterRow {
  id: string;
  version: number;
  type: 'takeaway' | 'delivery';
  ticket_no: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  delivery_address: string | null;
  state: 'open' | 'billed';
  opened_at: string;
  sent: number;
  item_count: number;
}

/** Where a sent counter order's food is: ready / served once the kitchen screens bumped all of it (as a table). */
function kitchenStage(db: Db, orderId: string, stations: Set<string>): CounterOrder['stage'] {
  const k = kitchenCounts(db, orderId, stations);
  if (k && k.unknown === 0 && k.cooking === 0 && k.ready + k.served > 0) return k.ready > 0 ? 'ready' : 'served';
  return 'kitchen';
}

/** Open takeaway and delivery orders (no table), oldest first, for the strip above the tables. */
export function counterOrders(db: Db, now: Date, stations: Set<string> = screenStations(db, now)): CounterOrder[] {
  const rows = db
    .prepare(
      `SELECT o.id, o.version, o.type, o.ticket_no, o.customer_name, o.customer_phone, o.delivery_address, o.state, o.opened_at,
              EXISTS (SELECT 1 FROM order_item i WHERE i.order_id = o.id AND i.status = 'fired') AS sent,
              (SELECT coalesce(sum(i.qty), 0) FROM order_item i WHERE i.order_id = o.id AND i.status <> 'cancelled') AS item_count
       FROM "order" o
       WHERE o.table_id IS NULL AND o.type IN ('takeaway', 'delivery') AND o.state IN ('open', 'billed')
       ORDER BY o.opened_at, o.ticket_no`,
    )
    .all() as CounterRow[];
  return rows.map((r) => {
    const c: CounterOrder = {
      orderId: r.id,
      orderVersion: r.version,
      type: r.type,
      stage: r.state === 'billed' ? 'billed' : r.sent ? kitchenStage(db, r.id, stations) : 'new',
      since: r.opened_at,
      elapsedMin: Math.max(0, Math.floor((now.getTime() - Date.parse(r.opened_at)) / 60_000)),
      amountPaise: getOrderSnapshot(db, r.id)?.totals.totalPaise ?? 0,
      itemCount: r.item_count,
    };
    if (r.ticket_no) c.ticketNo = r.ticket_no;
    if (r.customer_name) c.customerName = r.customer_name;
    if (r.customer_phone) c.customerPhone = r.customer_phone;
    if (r.delivery_address) c.address = r.delivery_address;
    return c;
  });
}
