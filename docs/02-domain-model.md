# 02 — Domain model

## Entities
| Entity | Key fields | Notes |
| --- | --- | --- |
| Area | id, name, priceListId, taxProfileId | Per-area pricing and tax |
| DiningTable | id, areaId, label, seats, layoutX, layoutY, status(active/reserved/blocked), openOrderId | One open order max |
| Order | id, businessDate, tableId?, type, covers, captainId, state, version, mergedInto, timestamps | Aggregate root |
| CaptainSection | userId, areaId \| tableId | P3-04: who looks after which area/table (`captain_section`) |
| BillRequest | orderId, requestedAt, requestedBy | P3-04: open "Request bill", cleared by PrintBill (`bill_request`) |
| Reservation | id, guestName, phone?, partySize, startsAt (UTC), durationMin, tableIds[], note?, status(booked/seated/cancelled/no_show), orderId? | P4-04 (`reservation`, `reservation_table`); never deleted |
| OnlineOrder | hub order id, number ("W-1042"), state (contract OrderState), the hub's order as sent, localOrderId, billId, posTotal, prepMinutes, alert | P4-06 (`online_order`); the DinePOS order is type `online`, no table |
| WaitlistEntry | id, guestName, phone?, partySize, quotedMin?, status(waiting/seated/left/cancelled), joinedAt, expectedAt? (phoned ahead: when they come; the wait counts from then), wantedTableId? (the table they wait for: "Next" on its floor tile, offered first in its seat dialog), tableId? (seated at), orderId? | P4-04 (`waitlist_entry`), 0025 |
| OrderItem | id, orderId, itemId, variantId, nameSnapshot, qty, unitPricePaise, taxRateBp, note, course, stationId, kotId, status | Snapshots at add time |
| OrderItemAddon | orderItemId, addonId, nameSnapshot, qty, pricePaise | |
| Kot | id, orderId, stationId, businessDate, kotNo, kind, firedAt, readyAt, servedAt, reprintCount | kind: new/modify/cancel/move_notice |
| Bill | id, orderId, fy, billNo, splitNo, amounts…, state | One per split part |
| Payment | id, billId, mode, amountPaise, ref | |
| AuditEvent | seq, ts, deviceId, userId, commandId, entity, entityId, action, before, after, reason, leakageFlag | Append-only |

Menu: Category, MenuItem (vegFlag, shortCode, stationId, taxRateBp, available), Variant, AddonGroup (min/max),
Addon, PriceList + PriceListEntry (areaId-specific price overrides).
People: User, Role, RolePermission, Device.
Stock: StockItem, StockMovement, Purchase + PurchaseLine, RecipeLine (see "Stock" below).

## Order state machine
```
            OpenTable / NewTakeaway
                     │
                     ▼
   ┌──────────────► open ──────── PrintBill ───────► billed
   │                 │  ▲                              │
   │   AddItems,     │  └──── AddItems/FireKOT ────────┤   (adding a round after print
   │   FireKOT ...   │                                 │    returns order to open; bill
   │                 │                                 │    is superseded, reprint later)
   │          MergeTables(source)                 Settle (all parts paid)
   │                 ▼                                 ▼
   │              merged                            settled
   │                                                   │
   └───────── (never reopened)            VoidBill ─────► void (reversal entries)
```
- `open → void` by **ReleaseTable**: the table is freed when the order has nothing to bill — no line still `fired`
  (cancel those first) and no bill row (a bill number was given: void that bill instead, numbers stay gap-free).
  Held lines are dropped with it; the audit row (`order.release`, optional reason) keeps them. Not for online orders.

## Derived table state (`deriveTableState`)
| Order of checks | Condition | State |
| --- | --- | --- |
| 1 | table.status = blocked | `BLOCKED` |
| 2 | table.status = reserved, or a booking holds it (P4-04: from `reservation.holdMin` before its time until `reservation.graceMin` after), and no open order | `RESERVED` |
| 3 | no open order | `FREE` |
| 4 | order has no fired KOT | `SEATED` |
| 5 | billPrintedAt set and not older than lastKotAt | `BILL_PRINTED` |
| 6 | the kitchen screens know all the food (no ticket at a station without a screen), none cooking, some ready | `FOOD_READY` |
| 7 | the same, none cooking or ready (all served) | `SERVED` ("Served · print bill") |
| 8 | otherwise | `KOT_RUNNING` |

Kitchen counts (6–7): the order's tickets with food still on it, at stations using a screen (marked for one, or with a
ticket bumped there in the last 7 days, by the time of the bump), `apps/server/src/queries/kitchen-status.ts`. Without screens the
states are as before (KOT_RUNNING until the bill).

## Order item states
`held` → (FireKOT) → `fired` → (CancelFiredItem) → `cancelled`.
`held` items can be edited/removed freely (audited but not flagged). Fired items change only through
`ModifyFiredItem` / `CancelFiredItem`, which create `modify`/`cancel` KOTs and set leakage flags.

## Invariants (enforce in code + tests)
1. A table has at most one order in state `open` or `billed` (`dining_table.open_order_id` UNIQUE).
2. `order.version` increases by exactly 1 per accepted command touching the order.
3. Sum of bill parts' totals = order total (split must allocate every paisa; remainder goes to the last part).
4. Settled bills are immutable; changes after settle are `VoidBill` + new order.
5. Bill numbers are gap-free and unique per FY; KOT numbers unique per business date.
6. `audit_event` rows are never updated or deleted (DB triggers enforce).
7. Fired items keep their KOT link forever; moving items to another order keeps the original KOT history.
8. No floats for money anywhere.

## Leakage flags (set on audit_event.leakage_flag = 1)
- Cancel of a fired item
- Modify of a fired item (qty down / replace)
- KOT reprint, bill reprint
- Transfer of items / move table after a KOT exists
- Void bill
- Discount above the role's threshold
- At day-end: any fired KOT with no billed item (computed report, not an event)

## Stock (P2-10, migration 0005; decision in `adr/0003-stock-deducted-at-kot-fire.md`)
| Entity | Key fields | Notes |
| --- | --- | --- |
| StockItem | id, name, unit (kg/g/l/ml/pcs, fixed), onHandMilli, reorderLevelMilli, lastUnitCostPaise, active | Raw material; balance is a cache of the ledger |
| StockMovement | seq, id, stockItemId, deltaMilli, kind, refType (kot/purchase), refId, reason, unitCostPaise, businessDate, userId, commandId, at | Append-only ledger (triggers) |
| Purchase | id, supplierName, supplierGstin, invoiceNo, invoiceDate, note, totalPaise, status (posted/void), businessDate | Immutable; void reverses it |
| PurchaseLine | purchaseId, lineNo, stockItemId, qtyMilli, unitCostPaise, amountPaise | amount = qty × cost / 1000, half up |
| RecipeLine | ownerKind (item/variant/addon), ownerId, stockItemId, qtyMilli | Per one unit sold; a variant's recipe replaces its item's. Bulk upload: `ImportRecipes` (CSV in `packages/shared/src/recipe-csv.ts`) |

- Quantities are integer thousandths of the unit (1.5 kg = 1500); costs are integer paise per whole unit.
- Movement kinds: `opening`, `purchase`, `purchase_void`, `sale` (FireKOT), `wastage`, `count`, `adjust`.
- Invariant: `stock_item.on_hand_milli` = Σ `stock_movement.delta_milli` for that item (tested).
- Stock never blocks service: balances may go negative ("Count needed").
- Sold out (`menu_item.available = 0`) is separate from stock and set by people (`SetItemAvailability`).
- Out of stock (migration 0030, config `stock.autoSoldOut`, off by default; product owner 2026-12-06): while on, a dish
  is off on every channel (POS, captain, website, app, Swiggy, Zomato) when a material in its recipe (active, qty > 0)
  is at zero or below, and back on by itself when stock goes above zero. A dish with sizes is off only when every size
  is (each size: its own recipe, else the dish's); add-on recipes do not count; dishes with no recipe never go out.
  Kept in `menu_item_stock_out (item_id, stock_item_ids, since)`, refreshed inside every command that moves stock or
  changes recipes (`stockChanged`), `UpsertMenuItem`, `ImportMenu` and `SetConfig`; a change bumps the menu version
  (`menu.changed`, so the hub republishes) and is audited as `menu_item.stock_out` / `menu_item.stock_back`.
  `GET /v1/menu` gives the dish `available: false` and `stockOut: [material names]` (only when not sold out by hand,
  which wins); AddItems, combos and AcceptOnlineOrder refuse it with INVALID_STATE as for sold out. Stock still never
  blocks a KOT already ordered.
- Menu details (migration 0029): `menu_item.description` (for guests and the delivery platforms), `menu_item.egg`
  (1 = egg dish; `veg` is then 0) and `addon.description` (shown under the option in the item options box).

## Menu on/off per channel (migration 0022)
- `menu_item_channel_off (item_id, channel, off_at, off_by)`, primary key (item_id, channel); channel is one of
  `pos`, `website`, `app`, `swiggy`, `zomato`. A row: the dish is off on that channel only; no row: it sells there.
  `menu_item.available = 0` (sold out) still turns it off everywhere. Rows are deleted when the dish goes back on
  (the history is in `audit_event`: `menu_item.channel_off` / `menu_item.channel_on`).
- `GET /v1/menu` gives each item `offChannels`. Off at `pos`: AddItems refuses it (INVALID_STATE); accepting an online
  order does not check it. Off on an online channel: published to the hub as `soldOutOn` (contract `MenuItem`), so
  the website / app hide it and Swiggy / Zomato show it out of stock there only (UrbanPiper item action per platform).

## Takeaway and delivery per dish (migration 0031)
- `menu_item_order_type_off (item_id, order_type, off_at, off_by)`, primary key (item_id, order_type); order type is
  `takeaway` or `delivery` (POS counter orders). A row: the dish is not sold for that order type; no row: it is.
  Dine-in, the captain app and online orders are not affected. Switched in Settings › Menu (dish editor, Takeaway &
  delivery) and Menu on/off (Takeaway / Delivery columns); audited `menu_item.order_type_off` / `_on`.
- Own prices: two built-in price lists, **Takeaway** and **Delivery** (fixed ids `ORDER_TYPE_PRICE_LIST_ID` in
  `packages/shared/src/order-type-menu.ts`). An entry (per size, or for the dish when it has none) is its price for
  that order type; no entry: the dine-in price. Takeaway and delivery orders price their lines from that list (as an
  area's price list prices a table's), snapshotted on `order_item` as always; audited `menu_item.order_type_prices`.
- AddItems on a takeaway / delivery order refuses a dish switched off for it (INVALID_STATE). `GET /v1/menu` gives
  `offOrderTypes`; `GET /v1/menu?orderType=takeaway|delivery` prices the menu for that order type.

## Combos (migration 0024)
- `combo_group (id, combo_item_id, name, fixed, min_select, max_select, sort)` and `combo_option (id, group_id, item_id,
  variant_id, qty, extra_paise, sort)`. A menu item with groups is a combo, sold at its own price and GST rate (product
  owner, 2026-12-01). A fixed group's dishes always come; a choice group offers options (choose min..max), a premium
  option may cost `extra_paise` more. A combo has no sizes or add-on groups and brings ordinary dishes only (no
  nesting). Saved with `UpsertMenuItem.combo` (null = ordinary dish, left out = unchanged), audited `menu_item.combo`.
- On an order a combo is its own line (price + extras for the chosen options, the combo's GST rate) plus one ₹0 line per
  dish (`order_item_combo (order_item_id, parent_id, option_id, qty_per)`), quantity = combo qty × dish qty, same
  course and kitchen note. `AddItems` line `combo` = the chosen option ids (shared `pickCombo` checks them).
- The dishes go to their own kitchens on their own KOTs, use their own recipes and show on the kitchen screens; the combo
  line is placed without a ticket. Sending, moving, changing, reducing or cancelling the combo does the same to its
  dishes; a dish of a combo cannot be changed on its own (INVALID_STATE, reason `combo_component`).
- The order snapshot lists the combo line with `comboItems` (its dishes are not separate `items`). The bill prints the
  combo with its dishes under it ("  - 2 x Butter Naan", no amounts). Item-wise and category reports and the Z report
  count the combo, not its dishes; kitchen reports count the dishes.
- Online: each choice group is published as a modifier group `cmbg:<groupId>` with options `cmb:<optionId>` at their
  extra price (no hub change: website, app, Swiggy and Zomato show option groups already). Fixed dishes are not
  published; DinePOS adds them when it accepts the order.

## Menu timings (migration 0023)
- `menu_times (kind, ref_id, windows_json)`, primary key (kind, ref_id); kind is `category` or `item`. A row: that
  category or dish sells only in its windows (shared `menuTimesSchema`: up to 6 of `{ days 0 = Sunday … 6, from, to }`
  in outlet time; `to` before `from` runs past midnight and belongs to the day it starts on). No row: all day.
- A dish sells when its own windows and those of every category above it allow it (`itemOnTime`).
- Set with `UpsertCategory.times` / `UpsertMenuItem.times` (null = all day, left out = unchanged); audited as
  `category.times` / `menu_item.times`. `GET /v1/menu` and the admin catalog send `times`.
- AddItems refuses a dish outside its times (INVALID_STATE, reason `menu_times`, "… is not served at this time
  (served 07:00–11:00)"). Lines already on an order stay. Accepting an online order does not check it.
- The billing screen greys such dishes out with their times and re-checks every 30 s, so they come back by themselves.
- Not yet: the captain app shows them as normal (the server still refuses them); the online menu sent to the hub does
  not carry the times.

## Coupons (migration 0021)
- `coupon` (code unique, kind pct|amount, value, max_discount_paise, min_bill_paise, valid_from/to, max_uses, active)
  and `coupon_use` (bill_id primary key, coupon_id, code and discount as printed). Rules in `docs/08-billing-gst.md`.
- `loyalty_points` (bill_id + kind earn|redeem primary key, phone digits, points, value_paise, at): a guest's balance
  is earned − redeemed over bills that are not void. Rules in `docs/08-billing-gst.md` "Loyalty points".

## Dish photos (migration 0014)
| Entity | Key fields | Notes |
| --- | --- | --- |
| MenuImage | name (`<sha256>.<webp/jpg/png>`), contentType, bytes, createdAt | Stored once by content, in the database (so backups carry it); at most 600 KB |
| MenuItemImage | itemId, imageName, setAt, setBy | One photo per dish; a photo no dish uses is removed |

- Photos are resized in the browser (at most 1024 px, WebP) before `SetItemImage`; the server only checks the bytes are
  a real JPG, PNG or WebP. `GET /v1/menu/images/<name>` serves them (cached for good: a name never changes content).
- `MenuItem.image` (menu snapshot) names the photo; the online connector uploads photos the hub lacks with each menu publish.
