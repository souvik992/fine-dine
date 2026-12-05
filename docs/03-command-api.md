# 03 — Command API

All writes: `POST /v1/commands`. All reads: `GET /v1/...`. Base URL `http://<master>:7420`.

## Headers
| Header | Value |
| --- | --- |
| `Authorization` | `Device <deviceToken>` (P2-02; not needed from the master PC itself) |
| `X-User-Session` | session token from `POST /v1/sessions` (PIN login) |
| `X-Manager-Pin` | only when a command answered `PIN_REQUIRED` |

## Envelope
```json
{
  "commandId": "01JC9Z6K8Q4V7M2R0B3T5X1N9A",
  "type": "FireKOT",
  "orderId": "01JC9Y4D2...",
  "expectedVersion": 7,
  "payload": { "itemIds": ["01JC..."], "course": null },
  "createdAt": "2026-11-02T20:14:05+05:30"
}
```
- `commandId`: ULID made on the client; reused on retry.
- `orderId` + `expectedVersion`: required for commands on an existing order; omitted for `OpenTable`,
  `NewTakeaway`, menu/admin commands. Sending them to a command that does not take them is `VALIDATION`.
- Unknown envelope keys are rejected. `createdAt` must carry a UTC offset. Schema:
  `packages/shared/src/schemas/envelope.ts`.

## Success response
```json
{ "ok": true, "commandId": "...", "order": { "...snapshot..." }, "version": 8, "result": { } }
```

## Error response
```json
{ "ok": false, "error": { "code": "VERSION_CONFLICT", "message": "...", "details": { "currentVersion": 9 } }, "order": { } }
```

| Code | HTTP | When |
| --- | --- | --- |
| `VALIDATION` | 400 | zod failed |
| `UNAUTHENTICATED` | 401 | bad device token / session; `details.sessionLocked` = the sign-in is locked (lock screen, docs/07) |
| `PIN_REQUIRED` | 401 | right needs manager PIN; resend with `X-Manager-Pin` |
| `FORBIDDEN` | 403 | user lacks right; `details.right` |
| `NOT_FOUND` | 404 | order/table/item missing |
| `VERSION_CONFLICT` | 409 | expectedVersion behind; current snapshot returned |
| `INVALID_STATE` | 422 | e.g. firing on a settled order, moving to an occupied table |
| `DAY_CLOSED` | 423 | business date closed |
| `RATE_LIMITED` | 429 | too many requests from one address (P5-01: add-on guest API) |
| `LICENSE` | 402 | licence expired beyond grace / seat limit |
| `DUPLICATE` | 200 | replay of an already processed commandId; the original success body with `"duplicate": true` (the order snapshot is the one from the first run; refetch for current state). Replays work even after the day closed. Reusing a commandId for a different type/order/payload is `VALIDATION` |
| `INTERNAL` | 500 | unexpected server fault; message is generic, details only in the server log |

## Commands (v1)
| Type | Payload | Right | PIN | Effects | Leakage |
| --- | --- | --- | --- | --- | --- |
| `OpenTable` | tableId, covers, captainId? | order.create | | new order, table → SEATED | |
| `OpenCounterOrder` | type (takeaway \| delivery), orderId?, customerName?, customerPhone?, address? (delivery: phone + address required) | order.create | | new order without a table, ticket no. for the day ("Takeaway #12"); cancelled with `ReleaseTable` | |
| `AddItems` | items[{id, itemId, variantId?, qty, addons[], note?, course}] | order.edit | | items `held` | |
| `UpdateHeldItem` | orderItemId, qty?, note?, course?, addons? | order.edit | | | |
| `RemoveHeldItem` | orderItemId | order.edit | | | |
| `FireKOT` | itemIds[] \| course \| all:true | kot.fire | | KOT per station, print jobs | |
| `ModifyFiredItem` | orderItemId, newQty, reason | kot.modify | cfg | `modify` KOT | yes |
| `CancelFiredItem` | orderItemId, reason | kot.cancel | yes | `cancel` KOT | yes |
| `MoveTable` | toTableId | table.move | | order.tableId changes; `move_notice` KOT if any fired | if fired |
| `MergeTables` | sourceOrderId | table.merge | | source → merged, items re-parented | if fired |
| `TransferItems` | itemIds[], toOrderId | item.transfer | | items re-parented (KOT link kept) | yes |
| `SetCovers` / `AssignCaptain` | covers / captainId (null clears) | order.edit | | | |
| `ReleaseTable` | reason? | order.create | | order → void, table free; refused while a line is fired or a bill row exists | |
| `RequestBill` | — | order.edit | | bill_request row, `bill.requested` on `floor` | |
| `SetCaptainSection` | userId, areaIds[], tableIds[] | staff.sections | | replaces the captain's section, `floor.changed` | |
| `AcceptOnlineOrder` | onlineOrderId, prepMinutes?, acceptPriceChange? | online.orders | | order (type online, no table), KOT, bill, Online payment when paid online; outbox `accept` | |
| `PrintOnlineOrder` | onlineOrderId, what: bill \| kot | online.orders | | prints an accepted order's bill or KOTs that never printed (When an order is accepted, print: off), as originals; printed ones are reprinted with ReprintBill / ReprintKOT | |
| `RejectOnlineOrder` | onlineOrderId, reason (contract REJECT_REASONS), reasonText? | online.orders | | state REJECTED; outbox `reject` | |
| `AdvanceOnlineOrder` | onlineOrderId, to: PREPARING \| READY \| OUT_FOR_DELIVERY (rider) \| DELIVERED \| PICKED_UP, tenders? (COD only, with DELIVERED / PICKED_UP: cash, card, UPI, other; split; as Settle checks them) | online.orders | | state; a COD bill is settled on delivered/picked up with the tenders given (none: all cash), `changePaise` in the result; due / complimentary refused; outbox `state` | |
| `CancelOnlineOrder` | onlineOrderId, reason | bill.void | per role | voids the bill; outbox `state` CANCELLED | |
| `UnlinkOnlineHub` | — | admin | | forgets the hub link (refused while orders are open) | |
| `InstallLicence` | key | admin | | licence row; opens a business day when none is open (P2-09) | |
| `ResetSyncStream` | — | admin | | new `sync_state.stream_id` after the hub reports a conflict (P4-05); nothing deleted | |
| `CreateReservation` / `UpdateReservation` | guestName, phone?, partySize, startsAt, durationMin, tableIds[], note? | reservation.manage | | booking rows, `reservations.changed` | |
| `CloseReservation` | reservationId, outcome: cancelled \| no_show | reservation.manage | | status | |
| `SeatReservation` | reservationId, tableId?, covers? | order.create | | new order (as OpenTable), booking seated | |
| `AddToWaitlist` / `LeaveWaitlist` | guestName, phone?, partySize, quotedMin? / entryId, outcome: left \| cancelled | reservation.manage | | waitlist row | |
| `SeatFromWaitlist` | entryId, tableId, covers?, ignoreReservation? | order.create | | new order, entry seated | |
| `PrintBill` | discount?{kind: pct\|amount, value, reason} or coupon? or loyaltyPoints?, serviceCharge?{enabled, rateBp}, customer?{name, phone, gstin} | bill.print | if discount > role limit | bill row(s), billNo assigned, table → BILL_PRINTED | |
| `SplitBill` | mode: equal\|items\|proportion, parts | bill.split | | replaces unsettled bill rows | |
| `Settle` | billId, tenders[{mode, amountPaise, ref?}] | bill.settle | | payment rows; when all parts paid → settled, table FREE | |
| `VoidBill` | billId, reason | bill.void | yes | reversal, order → void | yes |
| `ReprintKOT` / `ReprintBill` | kotId / billId | reprint | cfg | print job with DUPLICATE | yes |
| `RetryPrintJobs` | jobIds (1-50, each `failed`, not yet sent again) | kot.fire | - | a new print job per id with the same bytes (no DUPLICATE: it never printed); audit `print.retry` | no |
| `MarkKotReady` / `MarkKotServed` / `RecallKot` | kotId | kds.bump | | KOT timestamps only (no order version), `kot.status` | |
| `SetItemAvailability` | itemId, available, channel? | menu.stock | | menu.changed | |
| `OpenDrawer` | reason | drawer.open | cfg | ESC/POS drawer kick | yes |
| `PayIn` / `PayOut` | amountPaise, reason | cash.move | yes | cash register lines | |
| `DayEnd` | cashCountedPaise | dayend | yes | close business date, Z-report print | |

`cfg` = configurable per role in settings.

### Order command notes (P1-06; schemas in `packages/shared/src/schemas/commands/orders.ts`)
- `OpenTable` `{ tableId, covers, captainId?, orderId? }`: `orderId` is the client-made id for offline opens.
  Blocked or occupied table → `INVALID_STATE`. Result `{ orderId }` and the new snapshot at version 1.
- `AddItems` lines: `{ id, itemId, variantId?, qty, addons: [{ addonId, qty }], note?, course }`. Name
  ("Item (Variant)"), unit price (area price list first) and tax rate are snapshotted. An item with variants
  needs `variantId`; every linked addon group's min/max must hold (`VALIDATION`); unavailable item →
  `INVALID_STATE`. Addon qty is the addon's own count on the line.
- `UpdateHeldItem` / `RemoveHeldItem` work only on `held` items (`INVALID_STATE` once fired). Removing a held
  item deletes its row; the audit row keeps the full line.
- `FireKOT` takes exactly one of `{ itemIds }`, `{ course }`, `{ all: true }`. Result `{ kots: [{ id, kotNo,
  stationId, orderItemIds }] }`, KOTs ordered by station name.
- `AddItems`/`FireKOT` on a `billed` order return it to `open` and mark its printed bill `superseded`.
- Captains (P3-04): `OpenTable` without `captainId` takes the captain whose section lists the table, else the only
  captain whose section holds its area (none when two share it). `RequestBill` needs an `open` order with something
  sent to the kitchen (`INVALID_STATE` otherwise, "The bill is already printed." once billed); asking again moves the
  time on; `PrintBill` clears it. `SetCaptainSection` replaces the person's whole section (active staff, known areas
  and tables). The floor carries `captainName`, `sectionCaptainIds` and `billRequest { at, byName }`; the order
  snapshot carries `billRequest`. `GET /v1/captain-sections` → `{ sections[], people[] }` (people = active staff whose
  role has `order.create`).
- Bookings (P4-04): a booking holds its tables from `reservation.holdMin` (30) minutes before its time until
  `reservation.graceMin` (15) after it; the floor shows such a free table `RESERVED` with `booking { guestName,
  partySize, startsAt, holding }` (later bookings of the day show on the tile without holding). `OpenTable` (and
  `SeatFromWaitlist`) on a held table → `INVALID_STATE` "Table T1 is held for Sharma (4) at 14:00." (`details.reason =
  'reserved'`) unless `ignoreReservation: true`; the `order.open` audit row then records `overBookingId` and the guest.
  Two `booked` bookings never share a table at overlapping times (`INVALID_STATE` naming the other booking). A start
  more than 10 minutes in the past → `VALIDATION`. `SeatReservation` ignores the booking's own hold and opens the order
  with the party size as covers. Closed and seated bookings stay (audit `reservation.*`, `waitlist.*`).
- `SetCovers { covers: 1–99 }` (P3-02) only while the order is `open`: the printed bill shows the guests, so a
  `billed` order refuses with `INVALID_STATE`. Audited as `order.covers` with before/after; same covers is a no-op.

### Billing command notes (P1-10; schemas in `packages/shared/src/schemas/commands/billing.ts`)
- `PrintBill` discount `{ kind: pct|amount, value, reason }`: pct in basis points, amount in paise, reason
  required when value > 0. `serviceCharge.rateBp` defaults to setting `bill.serviceChargeBp`. Result
  `{ billId, billNo, revision, totalPaise, printerId, warning? }` (warning when no bill printer exists).
- `PrintBill` `coupon` (a code, any case; not with a discount): checked against the bill total before it on the
  business date (switched on, dates, minimum bill, uses), else `INVALID_STATE { reason: "coupon", code }` with the
  reason (no bill number used). It becomes an amount discount with reason `Coupon <CODE>` and needs no manager PIN; the
  use is kept in `coupon_use` (printing the same bill again replaces it; a void bill gives it back).
- `PrintBill` `loyaltyPoints` (whole points; not with a coupon or a discount, else `VALIDATION`): the guest is
  `customer.phone` when given, else the order's. Refused with `INVALID_STATE { reason: "loyalty" }` when loyalty is
  off, there is no mobile, or the points are under the minimum, over the balance (this bill's own earlier redemption
  counts as available) or over the share of the subtotal. Points × value is the bill discount (reason
  "Loyalty points (N pts)"), no manager PIN; kept in `loyalty_points` (printing again replaces it; void gives it back).
- `Settle` with loyalty on and a mobile on the order (not online orders) earns points on the total less complimentary
  tenders; the result carries `pointsEarned`. Read: `GET /v1/loyalty/:phone` (bill.print) → `LoyaltyAccount
  { enabled, phone, balance, settings }`; `VALIDATION` for fewer than 6 digits. Settings › Customers rows carry `points`.
- `Settle` result `{ billId, paidPaise, changePaise }`. `DayEnd` result `{ closedDate, nextDate, zReport }`.
- `SetConfig` `{ values: { "<key>": value } }`, keys: `outlet.name`, `outlet.addressLines`, `outlet.gstin`,
  `outlet.fssai`, `outlet.phone`, `bill.prefix`, `bill.footerLines`, `bill.roundOffStep`, `bill.roundOffTie`,
  `bill.serviceChargeBp`, `bill.upiVpa`, `bill.upiPayeeName`, `bill.printerId`, `bill.display`, `bill.logo`,
  `bill.design`, `kot.display`, `kot.design`, `kot.default_station_id`, `stock.autoSoldOut` (see docs/02 "Out of
  stock"; changing it applies at once). Only changed keys are written and audited;
  result `{ changed }`; emits `config.changed` on `system`. `bill.display` and `bill.logo` are described in
  `packages/shared/src/bill-display.ts` (P2-12). `bill.design` / `kot.design` are uploaded templates (quickPOS
  `.tiffinreceipt` / `.tiffinkot` files), checked on the server before saving (VALIDATION with `details.errors`, a
  list of plain sentences); `kot.display` are the standard KOT's choices. See `docs/print-designs.md`.

### SplitBill payloads
```json
{ "mode": "equal", "parts": 3 }
{ "mode": "items", "parts": [ { "items": [{ "orderItemId": "a", "qty": 2 }] }, { "items": [{ "orderItemId": "a", "qty": 1 }, { "orderItemId": "c", "qty": 1 }] } ] }
{ "mode": "proportion", "parts": [ { "weight": 2 }, { "weight": 1 }, { "weight": 1 } ] }
```
Rules in `docs/08-billing-gst.md`. 2 to 20 parts; by item, every billed line's whole quantity must be assigned
(`VALIDATION`). Only on a printed bill with nothing paid (`INVALID_STATE`). Result `{ bills: [{ billId, billNo,
totalPaise }] }`; each part is printed ("Part 2 of 3"). `Settle` on a part settles that bill; the order and the
table close with the last part (result `unpaidParts`).

## Queries
| GET | Returns |
| --- | --- |
| `/v1/health` | ok, version, schemaVersion, businessDate, timeZone, serverTime, uptimeSec (licence status: P2-09). `ok` is false while no business date is open |
| `/v1/floor` | `FloorSnapshot`: serverTime, areas[], tables[] (state via `deriveTableState`, orderId, orderVersion, covers, captainId, since, elapsedMin, amountPaise) |
| `/v1/orders/:id` | `OrderSnapshot` (items with addons, KOTs, bills with paid amount, version, running totals); 404 unknown, 400 not a ULID |
| `/v1/orders?state=open` | open orders |
| `/v1/menu?areaId=&orderType=&since=<version>` | `MenuSnapshot` (active items; the area's price list overrides base/variant prices, or with `orderType` = `takeaway` / `delivery` that order type's built-in price list; with `areaId` also the area's tax `pricingMode`, P3-03) or `{ menuVersion, unchanged: true }` when `since` is current |
| `/v1/online`, `/v1/online/orders` | P4-06: `OnlineStatus` (paired, store, connection, accepting, pending actions, menu version) and open + last-24-h online orders (`OnlineOrderView`). `POST /v1/online/pair { link }` (admin session): the server asks the hub with the connection link, then stores the link by command; the device key never leaves the server |
| `/v1/licence` | P2-09: `LicenceInfo` — state, message, licensee, end date, seats and seats in use, this PC's hardware id, enforced |
| `/v1/reservations?date=` | P4-04: `ReservationDay` — one local date's bookings (default today), every status, with tables, `late` flags and the hold/grace minutes |
| `/v1/waitlist` | P4-04: guests still waiting, first come first, with `waitedMin` and `quotedMin` |
| `/v1/kds/tickets?stationId=` | P4-02: `KdsBoard` — station, `amberMin`/`redMin`, today's unserved tickets of the station as printed (docs/06 KDS) |
| `/v1/network` | P4-02: `{ urls }` — `http://<lan-ip>:<port>` addresses phones and kitchen screens can open |
| `/v1/addons` | P5-01: the add-ons found and whether each is on (`AddonInfo[]`). An add-on's staff routes are under `/v1/addons/<id>/…` (signed in, with the route's right); its guest pages and API under `/a/<id>/…` (public, rate limited); its signed screens at `/a/<id>/_pkg/…` (ADR-0004) |
| `/v1/reports/:name?from=&to=` | P4-03 (`apps/server/src/reports/catalog.ts`, right `reports.view`): a `ReportTable` (columns, rows, totals, summary; money in paise) over business dates, default today, at most a year. `GET /v1/reports` lists them: daily, items, categories, areas, tables, gst, payments, cash, discounts, voids, kot-changes, kitchen (P4-02: kitchen speed per station, with served and time at the pass), kitchen-hours, kitchen-dishes, kitchen-tickets (kitchen by hour, dish prep times, ticket log), captains (P3-05: per captain of the order — tables served, guests, net sales, per cover, average bill, dishes sent, average stay, changes after the KOT; settled orders only, orders without a captain last) |
| `/v1/audit?from=&to=&leakage=1&card=&before=&limit=` | P4-01 (`reports.view`): `{ entries: [{ seq, at, label, ref, amountPaise, reason, leakage, by, approvedBy, device }], next }`, newest first; `card` narrows to one leakage card; dates are the outlet's calendar days |
| `/v1/leakage?from=&to=` | P4-01 (`reports.view`): `{ cards: [{ key, label, hint, count, amountPaise, actions }], unbilled: { orders, items, amountPaise } }` |
| `/v1/config` | outlet and billing settings with defaults applied (nothing secret) |
| `/v1/printers` | `{ printers: [{ id, name, transport, role, widthMm, backupPrinterId?, status, queued, failedToday, lastError? }] }` |

## Staff commands (P2-01; schemas in `packages/shared/src/schemas/commands/users.ts`)
| Type | Payload | Right |
| --- | --- | --- |
| `SetupOutlet` | outletName, ownerId, ownerName, pin | none: only while no staff exist |
| `UpsertUser` | id, name, roleId, pin? (required when new), active | users.manage |
| `UpsertRole` | id, name, discountLimitBp, rights[{right, needsPin}] | users.manage |

Sessions: `POST /v1/sessions`, `GET /v1/session`, `DELETE /v1/session`, `GET /v1/setup-state` (public),
`GET /v1/staff`, `GET /v1/roles` (users.manage). Commands without a valid `X-User-Session` answer `UNAUTHENTICATED`.

`GET /v1/admin/catalog` (admin) returns everything the settings screens edit, inactive records included:
`{ areas, tables (with occupied), printers (all fields), stations (with printerIds), categories, addonGroups, items }`.

`PrintTestPage` { printerId } (right admin): queues a short test page (outlet name, printer name, width, time)
on that printer through the normal print queue; result `{ printerId }`.

`PrintSampleBill` { printerId } (right admin, P2-12): prints a made-up dine-in bill with the saved bill design,
marked `*** SAMPLE - NOT A BILL ***` at the top and bottom; it takes no bill number and stores no bill.
`POST /v1/bill-preview` { widthMm: 58|80, config?: partial config } (admin; a read, nothing is stored) returns
`{ preview }`: the same sample rendered with the saved settings overlaid by the unsaved ones (the live preview).

### After the KOT (P2-04; schemas in `packages/shared/src/schemas/commands/orders.ts`)
- `ModifyFiredItem` `{ orderItemId, newQty, reason, returnToStock? }`: only reduces (`newQty` below the current
  qty, else `INVALID_STATE`: add the item again to add more). The line keeps `newQty`; the removed part becomes a
  new `cancelled` line on the same KOT. Add-ons are charged per line and stay with the remaining part. Result
  `{ orderItemId, qty, kotId, kotNo }` (the slip).
- `CancelFiredItem` `{ orderItemId, reason, returnToStock? }`: the line becomes `cancelled` (kept, off the bill).
- Both send a change slip (`modify` / `cancel` KOT: `-qty name`, `now n`, "Changes KOT 0042", the reason) to the
  line's station, supersede a printed bill (like adding items), audit with the reason and set the leakage flag.
  `returnToStock: true` ("not prepared") posts `adjust` movements for the removed portions' recipe (ADR-0003).
  A held line → `INVALID_STATE` (change it in the cart); a cancelled line → `INVALID_STATE`.
- `ReprintKOT` `{ kotId }`: the stored ticket (`kot_document`, migration 0006) marked DUPLICATE on the station's
  printers; `kot.reprint_count` + 1. `ReprintBill` `{ billId }`: the latest `bill_document` revision marked DUPLICATE,
  same number; `INVALID_STATE` when superseded (print again with PrintBill) or void; works on settled bills; the
  count comes from the audit log (settled bill rows are frozen). Both: leakage flag, no order version change.
- PIN rules come from the role (`kot.modify`, `kot.cancel`, `reprint` with needs-PIN): by default Cashier needs a
  manager PIN for all three, Captain for modify and cancel; the approver is recorded on the audit rows.

### Tables (P2-03)
- `MoveTable` `{ toTableId }` (on the order being moved): the table must be free (not blocked; occupied →
  `INVALID_STATE`, use Merge). Prices and KOTs are unchanged (snapshots). Stations with sent items get a
  `move_notice` slip "MOVED T4 -> T9". Leakage flag once a KOT exists.
- `MergeTables` `{ sourceOrderId }` (on the order that stays): the source's lines move here
  (`original_order_id` = source; `kot_id` unchanged; the KOT rows stay with the source order), covers add up, the
  source becomes `merged` (`merged_into`, version + 1) and its table is freed; printed bills of both are superseded.
  Notice "MERGED T4 -> T9"; leakage flag if sent items moved.
- `TransferItems` `{ itemIds, toOrderId }` (on the order the lines leave): whole held or sent lines (cancelled →
  `INVALID_STATE`) go to another open order (version + 1, printed bill superseded). Sent lines keep their KOT link;
  their stations get "ITEMS T4 -> T9" listing them. Leakage flag when sent lines moved (held lines are not flagged,
  as docs/02 lists "transfer after a KOT exists").
- A superseded bill clears the order's `bill_printed_at` (the table no longer shows "bill printed"); table state
  counts sent items even when their KOT belongs to a merged order.

### Void and cash (P2-06; schemas in `packages/shared/src/schemas/commands/billing.ts`)
- `VoidBill` `{ billId, reason }` (on the bill's order; right `bill.void`, PIN per role): a `printed` or `settled` bill
  of the **current business date** (a closed day → `INVALID_STATE`). The bill keeps its number and becomes `void`;
  its payments are reversed with negative payment rows (append-only); a VOID copy prints with the reason. The order
  becomes `void` when none of its bills is live (a voided part of a split leaves the others payable) and its table
  is freed. Stock is not returned. Leakage flag. Result `{ billId, billNo, refundPaise, orderState }`.
- `PayIn` / `PayOut` `{ amountPaise, reason }` (right `cash.move`): a `cash_movement` row of the business date
  (counted in the day-end cash expected); a slip prints on the bill printer and the drawer opens. Pay-out is a
  leakage flag.
- `OpenDrawer` `{ reason }` (right `drawer.open`): drawer kick + slip on the bill printer (none → `INVALID_STATE`);
  leakage flag.
- Reads (session with `bill.settle`): `GET /v1/bills?date=` → `{ date, bills: DayBill[] }` (numbered bills of the
  business date, VOID included, net payments per mode); `GET /v1/cash?date=` → `{ date, movements }`.
- The Z-report lists VOID bills by number with their amount and reason (not in sales), and pay-ins / pay-outs.

### Backups (P2-08; routes, not commands: backups are files and a restore replaces the database)
`GET /v1/admin/backups` (admin) → `{ status, backups: [{ file, kind, at, bytes }] }`; `POST /v1/admin/backups` (admin)
→ `{ backup }` (made and checked); `POST /v1/admin/restore` `{ file }` (users.manage + Owner PIN) → `{ restoring,
safetyBackup, restarting: true }`, then the server restarts on the backup. Rules in `docs/07` "Backups".

## Stock commands (P2-10/P2-11; schemas in `packages/shared/src/schemas/commands/stock.ts` and `menu-csv.ts`)
Quantities are integer thousandths of the material's unit (`qtyMilli`), costs integer paise per whole unit.
| Type | Payload | Right | Effect |
| --- | --- | --- | --- |
| `UpsertStockItem` | id, name, unit (kg/g/l/ml/pcs), reorderLevelMilli, active, opening?{qtyMilli, unitCostPaise} | stock.manage | Opening only on create; unit fixed (`INVALID_STATE`); name unique among active; cannot switch off while in a recipe |
| `AdjustStock` | kind: wastage{qtyMilli, reason} \| count{qtyMilli, reason?} \| adjust{qtyMilli ±, reason} | stock.manage | One movement (none when a count matches); audited `stock.<kind>` |
| `RecordPurchase` | id, supplierName, supplierGstin?, invoiceNo?, invoiceDate?, note?, lines[{stockItemId, qtyMilli, unitCostPaise}] | stock.manage | Adds stock, sets last cost; result `{ purchaseId, totalPaise }`; same id twice → `INVALID_STATE` |
| `VoidPurchase` | purchaseId, reason | stock.manage | Reverses every line; last cost falls back to the latest posted purchase, else the opening cost |
| `SetRecipe` | ownerKind (item/variant/addon), ownerId, lines[{stockItemId, qtyMilli}] | stock.manage | Replaces the recipe; `[]` removes it |
| `ImportRecipes` | importId, recipes[{ownerKind, ownerId, lines[{stockItemId, qtyMilli}]}] (≤ 2000) | stock.manage | Recipe bulk upload: all or none; each recipe named is replaced (audited `recipe.set`, reason "bulk upload"), the others stay |
| `SetItemImage` | itemId, dataBase64 (JPG/PNG/WebP, ≤ 600 KB) | admin | Dish photo, stored once by its SHA-256; replaces the dish's photo |
| `RemoveItemImage` | itemId | admin | Removes the dish's photo |
| `SetItemAvailability` | itemId, available, channel? (`pos`, `website`, `app`, `swiggy`, `zomato`), orderType? (`takeaway`, `delivery`; not with channel) | menu.stock | Sold out / back on everywhere; with `channel`, off / on for that channel only (menu on/off, `menu_item_channel_off`); with `orderType`, off / on for POS takeaway or delivery orders (`menu_item_order_type_off`); `menu.changed`; no-op when unchanged |
| `SetChannelSelling` | channel (`website`, `app`, `swiggy`, `zomato`), on | menu.stock | Stop / start selling on one channel from the Online orders bar: changes only `online.settings.channels[channel]` (all four on by default), audited `online.channel`, `config.changed` (the connector sends it to the hub); no-op when unchanged |
| `ImportMenu` | importId, items[{name, category, pricePaise \| null, taxRateBp \| null, shortCode \| null, foodType (veg\|egg\|non-veg) \| null, hsnSac \| null, description \| null, sizes[{name, pricePaise}], addonGroups[name]}] (≤ 1000), addonGroups[{name, minSelect, maxSelect, addons[{name, pricePaise, description}]}] (≤ 100) | admin | All or nothing (2026-12-05: add or update). Add-on groups first: found by name (else added), options by name repriced or added. A dish with the same code, else the same name on the menu, is updated (null fields keep its value; no addonGroups keeps its links), others added; sizes by name repriced or added, never removed; a dish with sizes costs its lowest size. Repeated names or codes, a code of another or a removed dish, an unknown add-on group, sizes or groups on a combo → `VALIDATION` with `details.problems[{item, message}]`. Categories matched ignoring case and spaces, missing ones created. Result `{ imported, updated, addonGroupsSaved, categoriesCreated }`. Older desktops' `veg` instead of `foodType` is still taken |

`FireKOT` also posts `sale` movements for the fired lines' recipes (ADR-0003) and emits `stock.changed`.

Stock queries (need a session with `stock.manage`): `GET /v1/stock` → `{ items: StockItemView[] }`;
`GET /v1/stock/:id/movements?limit` → `{ movements }` (newest first, with KOT or supplier text);
`GET /v1/stock/usage?from&to` (business dates) → `{ rows: StockUsageRow[] }`;
`GET /v1/purchases?limit&offset` → `{ purchases, suppliers }`; `GET /v1/purchases/:id`; `GET /v1/recipes` → `{ lines }`.

## Admin endpoints (also commands, admin right)
`UpsertArea`, `UpsertTable`, `UpsertCategory`, `UpsertMenuItem`, `UpsertAddonGroup`, `UpsertStation`,
`UpsertPrinter`, `RemovePrinter`, `UpsertCoupon`, `UpsertUser`, `UpsertRole`, `PairDevice`, `RevokeDevice`, `SetConfig`.
`SetItemStations { itemIds (1–2000), stationId | null }` (Settings › Menu › Kitchen mapping) sends many dishes to one
kitchen station (null: back to their category's); unknown ids → `NOT_FOUND`, nothing changed; result `{ changed }`;
audited once as `menu_item.stations`; `menu.changed` only when something changed.
`UpsertPrinter` also takes `device`, `profile`, `active`, `drawer` and `stationIds` (the stations whose KOTs it prints,
set from the printer); `RemovePrinter { printerId }` deletes a printer that never printed, else turns it off.
`UpsertCoupon { couponId?, code, description, kind: pct|amount, value, maxDiscountPaise, minBillPaise, validFrom,
validTo, maxUses, active }` (schema `packages/shared/src/coupons.ts`): a code another coupon has, or changing a used
coupon's code, is `INVALID_STATE`; result `{ coupon: CouponView, created }`. Reads: `GET /v1/coupons` (admin) →
`{ coupons: CouponView[] }` with uses and today's status; `GET /v1/coupons/:code` (bill.print) → `{ coupon, today }`
for the bill dialog's preview, `NOT_FOUND` for an unknown code.

Customers (read only, no command and no table): `GET /v1/customers?q=&limit=` (admin) → `{ customers: CustomerView[],
total }` (type `packages/shared/src/customers.ts`). Built from orders that have a name or mobile and are not voided or
merged, grouped by mobile (Indian numbers lose a 0 / 91 / 0091 prefix), else by the name in lower case. Each row carries
the newest name, mobile, delivery address and bill GSTIN, the order count, `spentPaise` (printed and settled bills only),
first and last visit and the latest order's type. `q` (up to 60 characters) matches part of the name or of the mobile's
digits. Latest visit first; `limit` 1–500, default 200; `total` counts every match.

Built in P1-05 (payload schemas in `packages/shared/src/schemas/commands/admin.ts`): every `Upsert*` takes the
record `id` (ULID) and inserts or updates it; result `{ id, created }`. Right `admin`; allowed while the day is
closed; audited as `<entity>.create|update` with before/after. Rules:
- References must exist (`NOT_FOUND` with `details.field`). Table labels are unique per area and short codes
  unique per outlet (case-insensitive) → `INVALID_STATE`. A table with an open order cannot be blocked/reserved.
- Nothing is deleted: variants and addons left out of a payload are kept; deactivate an item with `active: false`.
  Link sets (`UpsertStation.printerIds`, `UpsertMenuItem.addonGroupIds`) are replaced as a whole.
- Menu changes bump the `counter` row `menu_version` and emit `menu.changed`; area/table changes emit
  `floor.changed`; printer changes emit `printer.changed`. (Known gap: an unchanged upsert still bumps the
  version and writes an audit row.)
- `UpsertAddonGroup` (not in the original list) is needed because addon groups are shared across items.
- Guest-facing details (2026-12-05): `UpsertMenuItem.description` (≤ 500) and `egg` (only with `veg: false`), and
  `UpsertAddonGroup.addons[].description` (≤ 200); blank clears, left out keeps. `GET /v1/menu` and the admin catalog
  send them; the published online menu sends the dish description with every size (the hub passes it to Swiggy,
  Zomato and Ownly), and egg dishes as non-veg (Swiggy has no egg type).
- Takeaway and delivery (2026-12-06, docs/02): `UpsertMenuItem.orderTypes` `{ takeaway, delivery }`, each
  `{ sold, prices: [{ variantId | null, pricePaise }] | null }` (null: same as dine-in; a price for the dish only when
  it has no options, else per option; left out: unchanged). VALIDATION for a price that does not fit the dish.
- Prices by channel (2026-12-06): `UpsertMenuItem.channelPrices` `{ app?, website?, swiggy?, zomato?, ownly? }`, each
  `[{ variantId | null, pricePaise ≤ ₹10,000 }] | null` (null: the channel's default; channels left out: unchanged).
  Saved into `online.menuSync[channel].prices` by online item id (`<itemId>` or `<itemId>:<variantId>`) in the same
  transaction; a channel priced "same" becomes `custom` with `markupBp` 0 so other dishes keep the POS price. Audited
  as `config.set` on `online.menuSync` (with the item id); emits `config.changed`.
- Takeaway and delivery on the website and app from the dish editor (2026-12-06): `UpsertMenuItem.channelFulfilment`
  `{ website?, app? }`, each `{ PICKUP?, DELIVERY? }` with `{ sold?: boolean, prices?: [{ variantId | null, pricePaise }]
  | null }` (sold: every size of the dish together; prices null: the channel price; left out: unchanged). Saved into
  `online.menuSync[channel].fulfilment` (below) in the same transaction; a channel whose pickup / delivery pricing is
  `same` becomes `custom` with only this dish's prices (unused prices kept there for other dishes are dropped). VALIDATION
  for a price that does not fit the dish or another channel; audited as `config.set` on `online.menuSync`. The dish
  editor shows Takeaway and Delivery rows for the website and app (takeaway is "Pickup" there) instead of one price.
- Pickup and delivery on the website and app (2026-12-06): `online.menuSync.website|app.fulfilment` (optional)
  `{ pickupOff, deliveryOff: onlineItemId[], pricing: same|custom, pickupPrices, deliveryPrices: { onlineItemId: paise } }`.
  Published per item as `notFor: { website?|app?: ('PICKUP'|'DELIVERY')[] }` and `fulfilmentPrices: { website?|app?:
  { PICKUP?, DELIVERY? } }` (contract additions; the hub must check `notFor` and price with `fulfilmentPrices` first).
  Accepting a website / app order prices each line with `fulfilmentPrice` for the order's fulfilment (own price there,
  else the channel price).

## Order snapshot shape (abridged)
```ts
type OrderSnapshot = {
  id: string; version: number; state: 'open'|'billed'|'settled'|'void'|'merged';
  type: 'dine_in'|'takeaway'|'delivery'|'online';
  table?: { id: string; label: string; areaId: string };
  covers: number; captainId?: string; openedAt: string;
  items: Array<{ id: string; name: string; qty: number; unitPricePaise: number; addons: {...}[];
                 note?: string; course: number; status: 'held'|'fired'|'cancelled'; kotNo?: number }>;
  kots: Array<{ id: string; kotNo: number; stationId: string; kind: string; firedAt: string; readyAt?: string }>;
  bills: Array<{ id: string; billNo?: number; splitNo: number; totalPaise: number; state: string; paidPaise: number }>;
  totals: { subtotalPaise: number; taxPaise: number; totalPaise: number };
};
```

### Cloud sync (P4-05; schemas in `packages/shared/src/sync.ts`)
- **Internal commands**: `RecordSyncAck {streamId, ackSeq, rewind?}` marks outbox rows up to `ackSeq` sent (with `rewind`,
  later rows unsent again; audited as `sync.rewind`; an ack for an old stream is ignored). `RenewLicence {key}`
  installs a key fetched from the hub like `InstallLicence` (audited `licence.renew`), only if it is for this PC and
  ends later than the installed key.

### Online orders (P4-06; schemas in `packages/shared/src/online.ts`)
- **Internal commands** (`internal: true`): `ApplyHubEvent`, `RecordHubAction`, `RecordOnlinePublish`, `SaveOnlineLink`,
  `NoteOnlineOrder`. Only the server's hub connector sends them (through the normal pipeline: one transaction, audit,
  events); `/v1/commands` answers them like an unknown type.
- `AcceptOnlineOrder` runs in one transaction: open an order of type `online` with no table → dishes at DinePOS
  prices (sizes published as "<itemId>:<variantId>") → `FireKOT` → delivery/packaging charge lines (`item_id
  fee:delivery|fee:packaging`, status fired, never on a KOT, GST = `online.settings.feeTaxBp`) → `PrintBill` (no service
  charge, no discount; customer name and mobile) → `settleBill` with mode `online` when it was paid online. If DinePOS's
  total is not the customer's (`details.reason = 'price'`, with both totals), it is refused unless `acceptPriceChange`
  (product owner, 2026-11-03); the alert keeps both totals. Accepting again returns the same bill.
- The KOT and the bill of an online order carry `orderRef`, e.g. "W-1042 · DELIVERY · CASH ON DELIVERY".
- Payment mode `online` exists only for this (not a cashier tender); reports show it as "Online (website / app)".
- Automatic accepting is done by the connector as device `system` (its only right: `online.orders`); a refusal (price,
  no business day, a dish off the menu) is noted on the order and left for staff.
