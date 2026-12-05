// Wire types shared by the server and every client (docs/03-command-api.md).
import type { TableBadge } from './addons.js';
import type { MenuChannel } from './menu-channels.js';
import type { MenuTimes } from './menu-times.js';
import type { MenuComboGroup } from './combos.js';
import type { CounterOrderType } from './order-type-menu.js';
import type { Right } from './rights.js';
import type { TableState } from './table-state.js';
import type { PricingMode } from './tax.js';
import type { StockUnit } from './stock.js';

export const ERROR_CODES = [
  'VALIDATION',
  'UNAUTHENTICATED',
  'PIN_REQUIRED',
  'LICENSE',
  'FORBIDDEN',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'INVALID_STATE',
  'DAY_CLOSED',
  'RATE_LIMITED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type OrderState = 'open' | 'billed' | 'settled' | 'void' | 'merged';
export type OrderType = 'dine_in' | 'takeaway' | 'delivery' | 'online';
export type OrderItemStatus = 'held' | 'fired' | 'cancelled';

export interface OrderItemAddonSnapshot {
  addonId: string;
  name: string;
  qty: number;
  pricePaise: number;
}

export interface OrderItemSnapshot {
  id: string;
  itemId: string;
  variantId?: string;
  name: string;
  qty: number;
  unitPricePaise: number;
  taxRateBp: number;
  addons: OrderItemAddonSnapshot[];
  note?: string;
  course: number;
  stationId?: string;
  status: OrderItemStatus;
  kotId?: string;
  kotNo?: number;
  /** A combo line: the dishes it brought (their own lines go to the kitchens; they are not in `items`). */
  comboItems?: Array<{ name: string; qty: number; status: OrderItemStatus; kotNo?: number }>;
}

export interface KotSnapshot {
  id: string;
  kotNo: number;
  stationId: string;
  kind: 'new' | 'modify' | 'cancel' | 'move_notice';
  firedAt: string;
  readyAt?: string;
  servedAt?: string;
}

export interface BillSnapshot {
  id: string;
  billNo?: number;
  /** As printed, e.g. "B/26-27/000123". */
  billNoText?: string;
  fy: string;
  splitNo: number;
  totalPaise: number;
  state: 'printed' | 'superseded' | 'settled' | 'void';
  paidPaise: number;
}

/** P3-04: "Request bill" from a captain, until the bill is printed. */
export interface BillRequestInfo {
  at: string;
  byName?: string;
}

export interface CaptainSection {
  userId: string;
  areaIds: string[];
  tableIds: string[];
}

/** P3-04: `GET /v1/captain-sections`: every section, and the active people whose role can seat tables. */
export interface CaptainSections {
  sections: CaptainSection[];
  people: LoginUser[];
}

export interface OrderSnapshot {
  id: string;
  version: number;
  state: OrderState;
  type: OrderType;
  businessDate: string;
  table?: { id: string; label: string; areaId: string };
  /** Takeaway and delivery orders from the floor: the day's ticket number (shown as "Takeaway #12"). */
  ticketNo?: number;
  /** Who the order is for (takeaway / delivery), when given. */
  customer?: { name?: string; phone?: string; address?: string };
  covers: number;
  captainId?: string;
  openedAt: string;
  lastKotAt?: string;
  billPrintedAt?: string;
  /** P3-04 */
  billRequest?: BillRequestInfo;
  items: OrderItemSnapshot[];
  kots: KotSnapshot[];
  bills: BillSnapshot[];
  /** Running totals of non-cancelled items, before discount/service charge/round-off. */
  totals: { subtotalPaise: number; taxPaise: number; totalPaise: number };
}

export interface CommandSuccess<R = unknown> {
  ok: true;
  commandId: string;
  /** True when this is a replay of an already processed commandId (code DUPLICATE). */
  duplicate?: true;
  order?: OrderSnapshot;
  version?: number;
  result: R;
}

export interface CommandFailure {
  ok: false;
  error: { code: ErrorCode; message: string; details?: unknown };
  order?: OrderSnapshot;
}

export type CommandResponse<R = unknown> = CommandSuccess<R> | CommandFailure;

// ---------- floor (GET /v1/floor) ----------

export interface FloorArea {
  id: string;
  name: string;
  sort: number;
}

export interface FloorTable {
  id: string;
  areaId: string;
  label: string;
  seats?: number;
  layoutX?: number;
  layoutY?: number;
  /** Derived with deriveTableState, never stored. */
  state: TableState;
  orderId?: string;
  orderVersion?: number;
  covers?: number;
  captainId?: string;
  /** P3-04: the order's captain, for initials on the tile. */
  captainName?: string;
  /** P3-04: captains whose section holds this table (directly or through its area). */
  sectionCaptainIds?: string[];
  /** P3-04: a captain asked for the bill and it is not printed yet. */
  billRequest?: BillRequestInfo;
  /** P4-04: the table's next booking today (it holds the table, state RESERVED, from `holdMin` before). */
  booking?: TableBooking;
  /** A waitlist guest waiting for this table. */
  waitlist?: TableWaitlist;
  /** When the current order was opened. */
  since?: string;
  elapsedMin?: number;
  /** Running total of the open order. */
  amountPaise?: number;
  /** What the kitchen screens say about this table's food (stations with a screen only); absent when nothing is there. */
  kitchen?: TableKitchen;
  /** P5-01: marks put on the tile by add-ons (e.g. "QR order"); absent when none. */
  badges?: TableBadge[];
}

export interface TableKitchen {
  /** Tickets sent and not yet bumped ready. */
  cooking: number;
  /** Tickets bumped ready, not yet served: food waiting at the pass. */
  ready: number;
  /** When the oldest cooking ticket was sent (screens count the wait on from it); null when none is cooking. */
  cookingSince: string | null;
  /** Minutes it has waited, when the floor was read (null when none is cooking). */
  waitingMin: number | null;
  /** That wait against the kitchen screen's own limits (`kds.amberMin` / `kds.redMin`). */
  level: 'ok' | 'amber' | 'red';
  amberMin: number;
  redMin: number;
}

/** A kitchen wait against its limits (the floor's tile and the server use the same rule). */
export function kitchenLevel(waitingMin: number | null, limits: { amberMin: number; redMin: number }): TableKitchen['level'] {
  return waitingMin === null ? 'ok' : waitingMin >= limits.redMin ? 'red' : waitingMin >= limits.amberMin ? 'amber' : 'ok';
}

/** An open takeaway or delivery order, shown on the floor beside the tables. */
export interface CounterOrder {
  orderId: string;
  orderVersion: number;
  type: 'takeaway' | 'delivery';
  ticketNo?: number;
  customerName?: string;
  customerPhone?: string;
  address?: string;
  /**
   * new: nothing sent to the kitchen yet; kitchen: food sent; ready / served: the kitchen screens bumped every ticket
   * (as a table's FOOD_READY / SERVED); billed: bill printed, waiting for payment.
   */
  stage: 'new' | 'kitchen' | 'ready' | 'served' | 'billed';
  since: string;
  elapsedMin: number;
  amountPaise: number;
  itemCount: number;
}

export interface FloorSnapshot {
  serverTime: string;
  areas: FloorArea[];
  tables: FloorTable[];
  /** Open takeaway and delivery orders, oldest first (absent from older servers). */
  counterOrders?: CounterOrder[];
}

// ---------- menu (GET /v1/menu) ----------

export interface MenuStation {
  id: string;
  name: string;
  hasKds: boolean;
}

export interface MenuCategory {
  id: string;
  name: string;
  parentId?: string;
  stationId?: string;
  sort: number;
  /** Menu timings: sells only in these windows (outlet time). Absent: all day. */
  times?: MenuTimes;
}

export interface MenuAddon {
  id: string;
  name: string;
  pricePaise: number;
  /** Shown under the option's name (e.g. "Green chilli, medium heat"); absent when it has none. */
  description?: string;
}

export interface MenuAddonGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  addons: MenuAddon[];
}

export interface MenuVariant {
  id: string;
  name: string;
  pricePaise: number;
  sort: number;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  shortCode?: string;
  veg: boolean;
  /** Egg dish (veg is false); absent: not egg. */
  egg?: boolean;
  /** For guests: under the name in the item options box, and on Swiggy, Zomato and the website. Absent: none. */
  description?: string;
  pricePaise: number;
  taxRateBp: number;
  hsnSac?: string;
  stationId?: string;
  /** Sells at all: not sold out by hand and not out of stock (`stockOut`). */
  available: boolean;
  /**
   * Out of stock (setting `stock.autoSoldOut`): the materials in its recipe that are at zero or below. The dish is off
   * everywhere (`available` false) until stock is added. Absent: not out of stock, or sold out by hand (that wins).
   */
  stockOut?: string[];
  /** Counter order types the dish is switched off for (takeaway / delivery at the POS). Absent: none. */
  offOrderTypes?: CounterOrderType[];
  /** Channels the dish is switched off on (menu on/off), as `available` but for one channel each. Absent: none. */
  offChannels?: MenuChannel[];
  /** Menu timings: its own windows; its categories' windows apply too (itemOnTime). Absent: all day. */
  times?: MenuTimes;
  /** A combo: the dishes it brings (fixed groups) and what is chosen (choice groups). Absent: an ordinary dish. */
  combo?: MenuComboGroup[];
  sort: number;
  variants: MenuVariant[];
  addonGroupIds: string[];
  /** The dish's photo, "<sha256>.webp" (GET /v1/menu/images/<name>); absent when it has none. */
  image?: string;
}

export interface MenuSnapshot {
  menuVersion: number;
  /** Area whose price list was applied, if any. */
  areaId?: string;
  /** That area's tax pricing (P3-03: the phone totals waiting lines like the server does). */
  pricingMode?: PricingMode;
  stations: MenuStation[];
  categories: MenuCategory[];
  addonGroups: MenuAddonGroup[];
  items: MenuItem[];
}

/** `GET /v1/menu?since=<menuVersion>` when nothing changed. */
export interface MenuUnchanged {
  menuVersion: number;
  unchanged: true;
}

// ---------- staff and sessions (docs/07) ----------

/** One person on the sign-in screen (no PINs, no hashes). */
export interface LoginUser {
  id: string;
  name: string;
  roleName: string;
}

/** `GET /v1/setup-state`: what the terminal shows before anyone signs in. */
export interface SetupState {
  setupNeeded: boolean;
  outletName: string;
  users: LoginUser[];
}

export interface RoleRight {
  right: Right;
  needsPin: boolean;
}

/** `GET /v1/session` and the answer to a sign-in. */
export interface SessionInfo {
  user: { id: string; name: string; roleId: string; roleName: string };
  rights: RoleRight[];
  discountLimitBp: number;
  expiresAt: string;
}

export interface LoginResult extends SessionInfo {
  token: string;
}

export interface StaffMember {
  id: string;
  name: string;
  roleId: string;
  roleName: string;
  active: boolean;
  locked: boolean;
}

export interface RoleInfo {
  id: string;
  name: string;
  discountLimitBp: number;
  rights: RoleRight[];
  members: number;
}

// ---------- stock (docs/02 "Stock") ----------

export type StockMovementKind = 'opening' | 'purchase' | 'purchase_void' | 'sale' | 'wastage' | 'count' | 'adjust';

/** One raw material in `GET /v1/stock`. Quantities in thousandths of `unit`; costs in paise per whole unit. */
export interface StockItemView {
  id: string;
  name: string;
  unit: StockUnit;
  onHandMilli: number;
  reorderLevelMilli: number;
  lastUnitCostPaise: number | null;
  /** On hand at the last cost (display only, not an accounting valuation). */
  valuePaise: number;
  /** Below the reorder level. */
  low: boolean;
  /** More was used than recorded: needs a physical count. */
  negative: boolean;
  active: boolean;
  /** Recipes (items, variants, add-ons) that use it. */
  usedIn: number;
}

export interface StockMovementView {
  id: string;
  kind: StockMovementKind;
  deltaMilli: number;
  /** KOT number or supplier invoice the movement came from. */
  refText: string | null;
  reason: string | null;
  unitCostPaise: number | null;
  businessDate: string;
  at: string;
  userName: string | null;
}

export interface PurchaseLineView {
  stockItemId: string;
  name: string;
  unit: StockUnit;
  qtyMilli: number;
  unitCostPaise: number;
  amountPaise: number;
}

export interface PurchaseView {
  id: string;
  supplierName: string;
  supplierGstin: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  note: string | null;
  totalPaise: number;
  status: 'posted' | 'void';
  businessDate: string;
  createdAt: string;
  createdByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  lines: PurchaseLineView[];
}

export interface RecipeLineView {
  ownerKind: 'item' | 'variant' | 'addon';
  ownerId: string;
  stockItemId: string;
  qtyMilli: number;
}

/** `GET /v1/stock/usage?from&to`: one row per material over business dates from..to. */
export interface StockUsageRow {
  stockItemId: string;
  name: string;
  unit: StockUnit;
  openingMilli: number;
  purchasedMilli: number;
  usedMilli: number;
  wastedMilli: number;
  /** Counts and corrections (net). */
  adjustedMilli: number;
  closingMilli: number;
  /** Used quantity at the last cost. */
  usedValuePaise: number;
  wastedValuePaise: number;
}

// ---------- bills and cash of a day (P2-06) ----------

/** `GET /v1/bills?date=`: every numbered bill of a business date (printed, settled or void). */
export interface DayBill {
  billId: string;
  billNo: string;
  orderId: string;
  orderVersion: number;
  orderState: string;
  table: string;
  partNo: number;
  parts: number;
  totalPaise: number;
  state: 'printed' | 'superseded' | 'settled' | 'void';
  /** Net paid per mode (after any void reversal). */
  payments: Array<{ mode: string; amountPaise: number }>;
  printedAt: string | null;
}

export interface CashMovementView {
  id: string;
  kind: 'pay_in' | 'pay_out' | 'opening' | 'closing';
  amountPaise: number;
  reason: string | null;
  userName: string | null;
  at: string;
}

// ---------- kitchen display (P4-02, docs/06 "KDS") ----------

export interface KdsTicketLine {
  /** On a change slip, the quantity taken off as a negative number. */
  qty: number;
  nowQty?: number | null;
  name: string;
  course: number;
  addons: Array<{ name: string; qty: number }>;
  note?: string | null;
}

/** A KOT as the kitchen screen shows it: the ticket as printed, plus its timings. */
export interface KdsTicket {
  id: string;
  kotNo: number;
  kind: 'new' | 'modify' | 'cancel' | 'move_notice';
  orderId: string;
  orderType: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  tableLabel?: string | null;
  areaName?: string | null;
  covers?: number | null;
  captainName?: string | null;
  firedAt: string;
  readyAt?: string;
  lines: KdsTicketLine[];
  forKotNo?: number | null;
  reason?: string | null;
  notice?: string | null;
}

/** `GET /v1/kds/tickets?stationId=`: today's tickets of one station not yet served, oldest first. */
export interface KdsBoard {
  serverTime: string;
  station: { id: string; name: string };
  amberMin: number;
  redMin: number;
  tickets: KdsTicket[];
  /** The station's business day so far (tickets, not change slips): served, bumped ready, average KOT → ready, late. */
  today: KdsToday;
}

export interface KdsToday {
  served: number;
  bumped: number;
  /** Average seconds from KOT to ready of the tickets bumped; null before the first bump. */
  avgReadySec: number | null;
  /** Bumped ready later than the amber time. */
  late: number;
}

// ---------- bookings and waitlist (P4-04) ----------

export interface TableBooking {
  reservationId: string;
  guestName: string;
  partySize: number;
  startsAt: string;
  /** True while it holds the table (from `holdMin` before until `graceMin` after its time). */
  holding: boolean;
}

export type ReservationStatus = 'booked' | 'seated' | 'cancelled' | 'no_show';

export interface Reservation {
  id: string;
  guestName: string;
  phone?: string;
  partySize: number;
  startsAt: string;
  durationMin: number;
  note?: string;
  status: ReservationStatus;
  tables: Array<{ id: string; label: string }>;
  orderId?: string;
  createdAt: string;
  createdByName?: string;
  /** Booked and past its time + grace: probably a no-show. */
  late: boolean;
}

/** `GET /v1/reservations?date=YYYY-MM-DD` (outlet's local date). */
export interface ReservationDay {
  date: string;
  serverTime: string;
  holdMin: number;
  graceMin: number;
  reservations: Reservation[];
}

export interface WaitlistEntry {
  id: string;
  guestName: string;
  phone?: string;
  partySize: number;
  quotedMin?: number;
  note?: string;
  joinedAt: string;
  /** A guest who phoned ahead: when they will be here. */
  expectedAt?: string;
  /** Still to come (`expectedAt` is later than now): nobody is waiting yet. */
  arriving?: boolean;
  /** The table they wait for. */
  table?: { id: string; label: string };
  /** Minutes waited so far (from when they came: joined, or the time they said they would be here). */
  waitedMin: number;
}

/** A guest on the waitlist waiting for this table (the first one, if several). Shown on the tile; the state is unchanged. */
export interface TableWaitlist {
  entryId: string;
  guestName: string;
  partySize: number;
  expectedAt?: string;
}

/** `GET /v1/waitlist`: guests still waiting, first come first. */
export interface Waitlist {
  serverTime: string;
  entries: WaitlistEntry[];
}

// ---------- licence (P2-09, docs/07) ----------

export type LicenceState = 'dev' | 'none' | 'invalid' | 'ok' | 'expiring' | 'grace' | 'expired';

/** `GET /v1/licence`. `/v1/health` carries `state`, `canOpenDay`, `message` and `daysLeft` only. */
export interface LicenceInfo {
  state: LicenceState;
  /** May a new business date open (a day already open is never stopped). */
  canOpenDay: boolean;
  message: string;
  /** False in development runs. */
  enforced: boolean;
  /** This PC's id, to send to the vendor for a key. */
  hardwareId: string;
  licensee?: string;
  expiresAt?: string;
  daysLeft?: number;
  graceEndsAt?: string;
  plan?: 'free' | 'full';
  trial?: boolean;
  seats?: { terminals: number; captains: number; kds: number };
  used: { terminals: number; captains: number; kds: number };
}

/** The outlet's saved DinePOS account, available to signed-in admins. */
export interface LicenceAccountInfo {
  email: string | null;
  canRefresh: boolean;
  freeRequest: { ticket: number | null } | null;
}


/** A ticket that did not print after the print queue's retries (the print alarm on the terminals). */
export interface FailedPrintJob {
  id: string;
  printerId: string;
  printerName: string;
  docKind: 'kot' | 'bill' | 'zreport' | 'drawer' | 'test';
  /** What it was, e.g. "KOT 0012 · Table T4", "KOT 0013 · W-1042", "Bill B/26-27/000031". */
  label: string;
  error: string | null;
  createdAt: string;
  failedAt: string | null;
}
