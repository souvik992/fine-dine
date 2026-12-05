# 09 — UI screens (original design)

Design goals: fast for a biller with a keyboard, big touch targets for captains, readable at a glance in a
dim dining room. Our own visual identity — do not imitate another vendor's logo, names or icons. Brand colour: red on near-white
neutrals, chosen by the product owner (2026-11-25).

## Design tokens (starting point, change freely)
| Token | Value | Use |
| --- | --- | --- |
| Font | Manrope (UI) + Fraunces (headings, table labels), bundled woff2; Noto Sans for Devanagari/Bengali later | all text |
| Base size | 15 px desktop, 17 px captain | |
| Radius | 10 px | cards, tiles |
| State: Free | neutral outline | table tile |
| State: Seated | soft blue fill | |
| State: KOT running | warm amber fill | |
| State: Bill printed | teal fill | |
| State: Reserved / Blocked | violet outline / grey hatched | |
| Danger | red | void, cancel |
Every state also has a text label and icon — colour is never the only signal.

## Desktop app (Electron)
### 1. Floor (built in P1-08: area tabs, table search, health dots, clock, tiles, seat dialog, arrow keys)
- Top bar: area tabs, search table (type `T7` + Enter), **+ Takeaway** and **+ Delivery** (at the right end of the top bar, on the same line as the modules; start a counter order; the strip of open ones shows above the tables only while any is open), clock, sync/print health dots.
- Layout / Grid switch (icons, remembered per terminal; the List view was removed 2026-11-26): Layout shows tables where they were placed in Settings ›
  Floor & tables; areas without a saved layout fall back to the grid.
- Tile: label, covers, elapsed min, amount, captain initials, state label.
- Kitchen status on the tile (and on the captain's tables): **Cooking n · m min** (plain, then amber / red at the
  kitchen screen's `kds.amberMin` / `kds.redMin`) and **Ready n** in green (food waiting at the pass). From the kitchen
  screens' bumps, at stations marked for a screen or with a ticket bumped there in the last 7 days (by the time of the bump, not the business date); live on
  every bump (`kot.status` also goes to the `floor` topic). `FloorTable.kitchen` in `GET /v1/floor`. When nothing
  is cooking the table's state follows: **Food ready** (green) while food waits at the pass, then **Served · print
  bill** (rose) once all is served; KOT running stays while any food is at a station without a screen.
  Takeaway and delivery tiles follow the same rule (`CounterOrder.stage`): Taking order → In the kitchen → **Food
  ready** → **Served · print bill** → Billed · to pay.
- Click: open order (or seat dialog if free). Right-click / long-press: Move, Merge, Split, Print bill, Reprint, Block.
- Keyboard: arrows move focus, Enter opens, `M` move, `G` merge, `P` print bill.

- Floor header (P2-06): **Bills** (today's numbered bills: number, table, part, payments, total, Paid / Unpaid / VOID;
  Reprint; Void with a reason, then "give back ₹… to the guest") and **Cash** (Pay in / Pay out with amount and reason,
  Open drawer with a reason; today's movements). Shown by right.

### 2. Order / billing (built in P1-09: `apps/desktop/src/billing/`)
Keyboard map: type a code + Enter (`pt2`, `pt 2`, `2*pt`; an exact code wins, so `C65` works), Shift+Enter
opens options for an item that has optional ones; in the sheet 1–9/0 toggle options, + / − quantity,
[ / ] course, Enter adds, Esc cancels; Alt+↑/↓ pick a held line, + / − its quantity, Delete removes it;
F8 sends all held items to the kitchen (the Order button, or Kitchen when Settings › Kitchen › Kitchen display (KDS) is on); Esc clears the search, then returns to the floor. Seating a table opens its order.
Addon options follow the order they were entered in (menu admin), so hotkeys stay stable.
Adding an item already waiting in the cart with the same size, add-ons, note and course raises that line's
quantity instead of adding a second line (lines already sent to the kitchen are never changed). Cart changes and
+ / − are decided on the latest order when their turn in the queue comes, so quick repeated taps add up.
- Left rail: categories. Middle: item grid (name, price, veg/non-veg dot, out-of-stock greyed) + search box
  with short codes (`pt2` = Paneer Tikka ×2). Right: cart.
- Menu view switch next to the search box: **List** (the compact tiles, default) or **Photos** (each tile with the
  dish's photo, or its initial). Remembered per terminal. Photos are set in Settings › Menu (in each item, or Bulk
  photos: many at once, matched by file name or short code); recipes in bulk in Stock › Recipes › Bulk upload.
- Cart sections: Held (editable) and Fired (grouped by KOT, read-only; actions via context menu).
- Item tap → modifier sheet: the dish description under its name, required variation, add-on groups with min/max
  (each option's description under its name, its price when it has one), quick-note chips, free note, course selector.
- Footer buttons: Order / Kitchen (F8), Bill (F9; prints or reprints the bill), Settle (F10), More (discount, covers, captain,
  customer, transfer items). Order / Kitchen, Bill and Settle are big coloured tiles (brand red, dark, green), never greyed
  out: pressed when they cannot act, they say what to do first (place the order, print the bill). Order shows a count of
  new items.
- Conflict banner when the order changed elsewhere. Built in P2-07: a refused decision (print, settle, split, move,
  merge, move items, change a sent item) shows what was not done and who changed the table, how and when.
- Table actions (P2-03) in the order header, by right: **Move** (pick a free table), **Merge** (pick an occupied
  table: its order joins this one), **Move items** (tick lines, pick an occupied table). Whole lines only.
- After the KOT (P2-04): each sent line has a pencil button: "Keep" stepper (0 = cancel the line), reason chips or
  typed reason, "Not prepared yet" (ingredients back to stock); a manager PIN is asked when the role needs it.
  Cancelled lines stay in their KOT, struck through. Each KOT group is numbered within the order (KOT 1, KOT 2…) on a button that prints it again, with the time it was sent on the left ("Sent · 13:05") (the slip keeps its outlet-wide number). When the bill is printed the
  Bill button (F9) prints it again, a DUPLICATE with the same number.
- Bill dialog (F9): **Discount** (% or ₹ with a reason) or **Coupon code** (as quickPOS: type the code, Apply or Enter;
  it shows what it takes off, or why it cannot be used, and the preview names it "Coupon CODE").
- Settings › Coupons / Offers (admin): the coupons with what they take off, minimum bill, dates, uses and status
  (Active, Off, Not started, Ended, Used up); Add coupon / Edit.
- Settings › Coupons has two tabs: Coupons (above) and **Loyalty points**: on/off, points per ₹100, value of a point,
  fewest points to redeem, most of a bill (%), with a ₹1,000 example. Bill dialog: a third tab **Points** (only while
  loyalty is on): the guest's mobile, their balance and worth, "up to N on this bill", points to redeem and "Use N".
- Settings › Customers (admin): one search box (name or mobile, any format) above a table of customers: name, mobile,
  address, GSTIN, orders, spent, points, first visit and last visit (with that order's type), latest first. Read only: customers
  come from the name and mobile typed on orders.
- Sold out (P2-11): right-click an item tile to mark it sold out or back on (`menu.stock`). Sold-out tiles stay
  visible, greyed, with a "Sold out" label; choosing one explains why.
- Menu on/off (floor header and Online orders, `menu.stock`): a table of dishes (find, category, "only dishes switched
  off") with a switch for **All** (sold out everywhere) and one per channel: POS, then the online channels switched on
  (Website, App, Swiggy, Zomato). A dish off at the POS shows "Off at POS" on its tile and on the captain app.
  **Takeaway** and **Delivery** columns switch a dish off for those POS orders only; on such an order its tile is
  greyed out with "Not for takeaway" / "Not for delivery" and the order screen shows that order type's prices.
- Settings › Menu › dish editor › **Takeaway & delivery (POS)**: per order type a Sold switch and Same as dine-in /
  Different price (one box, or one per option; a blank option keeps its dine-in price).
- Settings › Menu › dish editor › **Prices by channel (online)**: each online channel switched on, Default (shows the
  POS price or the POS price with the channel's Menu sync percentage) or Own price (per option). Same store as Menu
  sync, so both screens agree.

### 3. Settle
- Bill parts as tabs if split. Tender rows: Cash (with change calc), Card, UPI (shows QR), Due (customer
  required), Complimentary (reason + PIN). Keypad. Settle disabled until paid = total.

### 4. Split bill dialog
- Built in P2-05 (`SplitDialog.tsx`, "Split bill" in the order header once the bill is printed): tabs Equally (parts
  stepper), By item (a part column per part; + / − move one portion between parts), By share (a weight per part).
  F10 then settles part by part ("Settle B/26-27/000002 (part 2 of 3)", "Settle next part").
- Mode tabs: Equal (n stepper), By item (drag items into part columns, qty splitting), By proportion (weights).
- Live totals per part; "Unassigned" column must be empty to confirm.

### 5. Leakage dashboard (owner/manager)
- Cards: cancelled after fire, modified after fire, reprints, moves/transfers, voids, unbilled KOTs — counts
  for today, click to list with who/when/why.
- Built in P4-01 (`apps/desktop/src/reports/LeakageViews.tsx`, Reports › Owner's view): cards for cancelled after KOT,
  reduced after KOT, void bills, discounts above limit, reprints, moves and transfers, complimentary, cash out and
  drawer, day-end cash difference, plus "food made, never paid" (fired items on void orders); count and amount each;
  a card opens its events (when, what, detail, amount, why, by and device, approved by). **Audit log**: everything,
  newest first, "Flagged only", "Show older". Same dates as the reports.

### 6. Reports (built in P4-03: `apps/desktop/src/reports/`; Floor header "Reports" for `reports.view`)
Reports grouped Sales / Tax & money / Controls / Staff (Captain performance, P3-05) on the left; Today, Yesterday, Last 7 days, This month or dates
(business dates); headline figures, the table with a Total row, Download CSV (amounts as plain rupees for Excel,
formula-safe text, from the shared `reportToCsv`). Only settled bills count as sales; void bills keep their numbers
and appear in Daily sales (count, amount) and in Voids and cancellations. GST by rate comes from the bills as printed.

### 7. Settings (built with P2-01: `apps/desktop/src/settings/`)
Sections are shown by right; every save is a command, so it is audited and other terminals update live.
- **Outlet & bills** (admin): outlet name, phone, address, GSTIN, FSSAI, bill prefix, service charge, round-off and tie rule,
  UPI id/payee for the QR, bill printer, default kitchen station.
  Only changed keys are sent in one `SetConfig`.
- **Bill design** (admin, P2-12): logo (choose a picture; size Small/Medium/Large, darkness, photo dithering;
  converted to printer dots on the terminal), name size, lines under the name, "Show on the bill" switches,
  "Back to the standard choices", footer lines; a live preview at 80/58 mm that follows unsaved changes
  (`POST /v1/bill-preview`, debounced) and **Print a sample** (`PrintSampleBill`) on any bill printer.
  **Bill template** card at the top: the template in use (name, file, upload time) or "Standard layout",
  **Upload bill template** (`.tiffinreceipt`, as quickPOS) and **Use standard layout**; the preview shows the
  template, or the list of problems when the file cannot be used (docs/print-designs.md).
- **KOT design** (admin, added 2026-12-02): **KOT template** card (`.tiffinkot`), dish size (Normal / Tall / Big),
  a line at the top, "Show on the KOT" switches (greyed while a template is on), "Back to the standard choices",
  Save; a live preview of a sample ticket at 80/58 mm (`POST /v1/kot-preview`).
- **Floor & tables** (admin): areas (name, price list), tables (label, seats, active), "Add several" (prefix +
  range, skips labels that exist, at most 100). Layout editor: drag tiles on a 20-unit grid, unplaced tables wait
  in a tray, "Save layout (n moved)" sends one `UpsertTable` per moved table. A table with an open order cannot
  be deactivated.
- **Menu** (admin): items (code, name, category, price, GST rate, food type veg / egg / non-veg, description,
  station override, variants, add-on groups, active), categories (station, sort), add-on groups (min/max, options with
  price and description), **Bulk upload**: dishes and add-on groups templates (CSV); CSV or Excel (.xlsx, both lists as
  two sheets) also from another POS (column names such as "Item Name", "Variation", "Veg/Non-Veg" are understood and
  shown as read / not used); sizes in one cell (`Half:300|Full:520`) or one line per size; the preview marks each dish
  New or Update, lists problems (nothing imported until none) and "Before Swiggy and Zomato" warnings (thalis without a
  description, meat not named, offer words, more than 4 groups, Zomato number clashes, egg, the 400-dish limit), then
  `ImportMenu`, all or nothing. Saved variants and options can
  be deactivated but not removed, so old orders keep their meaning. An item with variants (Half / Full) always
  bills at the variant chosen, so its own price box is locked and set to the lowest variant price.
- **Kitchen** (admin): a **Kitchen display (KDS)** switch at the top (off by default), stations with their printers;
  only when KDS is on: each station's kitchen screen, **Also print paper KOTs**, where to open the kitchen screens and
  their amber / red times.
- **Printers** (admin, quickPOS printer setup): USB printers plugged into the main PC (Use for bills / Set up with
  options); every printer with its connection, paper, what it prints and live status, **Test print**, **Retry failed**,
  **Turn off / on**, **Edit**, **Remove**; **Add printer** in steps (USB, Wi-Fi with Find printers, Bluetooth COM port,
  Screen only → name and paper → bills and cash drawer, KOT stations → copies, backup printer, cutter, slow speed, on);
  print agents.
  On Android the panel is "USB printers plugged into this device" (USB or Type-C, with **Allow** until Android lets
  DinePOS use it), Bluetooth lists the printers paired with the device, and plugging a printer in shows a card on any
  screen: **USB printer connected: <name>** with **Use for bills** / **Printer settings** (or connected / unplugged).
- **Backups** (admin, P2-08): last backup and its health, "Back up now", the copy folder, the list of backups
  (time, kind, size) and, for staff managers, **Restore** (type RESTORE + Owner PIN; the app reconnects when the server
  is back). The top bar shows "Backup late" when there was no backup for an hour.
- **Devices** (admin, P2-02): waiting codes with Approve (manager PIN) or type a code; paired devices (kind, paired,
  last seen, signed-in count, "this terminal", "the server") with Revoke. An unpaired terminal shows **Pair this
  terminal**: a name, then a 6-digit code to approve; it opens the sign-in screen once approved.
- **Staff & roles** (users.manage): people (name, role, new PIN, active) and roles (discount limit, each right
  allowed / allowed with manager PIN / not allowed).
- **This terminal** (everyone) has the server address, connection test and screen timeout. On the main computer, admins also have server status, controls, QR codes and logs here.
- Later: devices (P2-02), tax, licence, backup.

### 8. Stock (built in P2-10: `apps/desktop/src/stock/`; Floor header "Stock" button for `stock.manage`)
The button shows how many materials are low or need a count. Tabs:
- **Materials**: the switch **Turn dishes off when stock runs out** (`stock.autoSoldOut`, admin only) at the top;
  balance, reorder level, status (OK / Low / Count needed / Off), last cost, value; search; "Needs
  attention" filter; add (unit, reorder level, opening stock and cost), edit, adjust (Wastage / Physical count /
  Correction with a reason), history (each movement with KOT or supplier, reason and person).
- **Purchases**: latest 100 invoices; record a purchase (supplier with suggestions and remembered GSTIN, invoice
  no./date, lines with live amounts from the shared `stockAmount`); open one to see it or void it with a reason.
- **Recipes**: every dish with its ingredient count, food cost at last prices and food-cost %; a dialog per dish
  with a tab per size (variant recipes replace the dish recipe); add-on recipes below.
- **Usage report**: business-date range; opening, received, used, wasted, adjusted, closing per material, used
  and wasted value; Download CSV.

## Online orders (built in P4-06: `apps/desktop/src/online/`, Floor header "Online")
- Laid out as quickPOS's ODS (product owner 2026-11-22): a hub status pill and the channels switched on, then four
  column cards New / Preparing / Ready / On the way (icon and count), and "Finished recently" below (4, or all).
  A card has a coloured left edge for its channel (Swiggy orange, Zomato red, website blue, app purple), a new order is
  highlighted. On it: channel logo and name, order number, Pickup or Delivery · km, "n min ago", "Accept within m:ss",
  the preparation clock, customer and mobile, address (Map), dishes with options, notes and line totals, Swiggy/Zomato
  details, delivery and packaging charges, how it is paid (Paid online / Collect on delivery / Pay at pickup) with the
  customer's total, the bill (red when it differs), rider and any alert. Actions: Accept (or "Accept at ₹… " after a
  price refusal), Reject (reason, a word for the customer), Preparing, Ready, Out for delivery (rider name and phone),
  Delivered / Collected, Cancel order (voids the bill); then Open bill, and KOT / Bill for what was not printed.
- On every other screen: "N new online orders". The chime repeats every 3 s on every screen (the Online orders screen
  too) until no order waits to be accepted, also for orders already waiting when the app starts; an order accepted
  automatically chimes once. The window plays it without a tap first (`autoplayPolicy`).
- Accepted online orders: the card counts down to the ready time promised on accepting ("Ready in 9:57", red in the
  last 2 minutes), then "Late by n min" with a red card; on every other screen a "Running late: W-1042" card with
  Silence, and a falling alarm when an order goes late and every minute after, until it is marked Ready.
- The customer's note for the whole order prints on the KOT ("NOTE: ..." after the dishes).
- Settings › Online orders: the hub link (paste the connection link / Disconnect, live status), take online orders,
  accepting by hand or automatically, the hub's reject-after minutes, kitchen time, website/app/Swiggy/Zomato (P6-06;
  Swiggy and Zomato also have **Setup**, P6-07: a popup with the restaurant ID, store details, Send store details, Send
  menu and the hub's activity; Ownly's **Setup**: restaurant ID, the keys from Ownly, Republish menu and the addresses
  to give Ownly),
  each with **Menu sync** (as quickPOS: all dishes / all except / only; prices same as the POS, or a percentage with
  prices per dish or size; Website and App also: Pickup / Delivery ticks per dish or size and same or different
  pickup and delivery prices; Save, and Save and sync now), pickup/delivery, pay online / cash, and **When an order is
  accepted, print** the bill and / or the KOT (what is not printed shows **Print bill** / **Print KOT** on the order
  card, `PrintOnlineOrder`). Laid out as quickPOS's settings (product owner 2026-11-29): white rounded section cards
  (Online orders, Channels, Order types, Payments, Accepting orders, When an order is accepted, print), each row a
  name and one-line explanation with an on/off switch on the right; Accepting orders is two radio cards, Manual (with
  "Time to accept" 2–15 minutes, tinted when chosen) and Automatic.
- Settings › Serviceability (as quickPOS): GST on charges, pickup minimum and time, packaging charge, the store's
  location (search as you type, Enter for a wider search, paste coordinates or a map link → Use this point, click the
  map or drag the pin; the address is filled in; the map zooms smoothly toward the mouse and has a full-screen
  button), then **Serviceability by** (radio, default *By distance (km)*): up to six delivery bands (km, charge,
  minimum, free above, time) and the road factor; *By map area*: up to 20 areas drawn on the map (Draw a new area →
  click each corner → Finish area; select a row to drag its corners; Redraw), each with a name and its own charge,
  minimum, free above and time; *By PIN code*: up to 20 lists of PIN codes with the same charges, each PIN code shown on the map
  at its centre in its list's colour (the outlet server looks it up on OpenStreetMap once and keeps it in
  `<data>\tiles\pincodes.json`). Draw / Add buttons and the store's coordinates sit under the map's search box. The lists not in
  use are kept. Then opening hours per day (up to two times; **Copy Monday to all days** fills the week). Map pictures come from the outlet server, which saves
  OpenStreetMap tiles in `<data>\tiles`, so the maps work offline once seen.

## Licence (built in P2-09: Settings › Licence; `apps/desktop/src/settings/LicenceSettings.tsx`)
- Status (Licensed / Ending soon / Ended: grace period / Ended / Not licensed / Key not valid here) with the message,
  seats in use of allowed, this PC's hardware id with Copy, and a box to paste and install a key.
- A warning card on every screen (the sign-in screen too) while the licence ends within 15 days, is in grace, has
  ended, is missing or not valid here: amber while billing works, red when no new day can start; "Licence" opens
  the settings for someone with the admin right. Day end says when no new business date was opened, and why.

## Bookings and waitlist (built in P4-04: `apps/desktop/src/bookings/`; Floor header "Bookings")
- Header: Today / Tomorrow / a date, **New booking**. Left: bookings to come in time order (time, guest, party, tables,
  phone, length, note, who booked; **Late** after the grace time) with **Seat** (today; free tables, the booked one
  marked), **Change**, **No-show** (when late) and **Cancel**; then the day's done bookings (seated → Open order).
- Right: the waitlist, first come first, with minutes waited / minutes told (amber in the last 5, red after), **Seat**
  (free tables; a table held for a booking asks "Seat anyway?") and **Left**; **Add** asks name, phone, guests, wait told.
- Floor: a table held by a booking is RESERVED and its tile reads "14:00 · Sharma (4)"; later bookings show the same
  line on a free tile. Seating a held table asks: "These are Sharma's guests" (seats the booking) or "A walk-in: seat
  anyway". The header button shows bookings still to come and a badge with how many are waiting.

## Phones, tablets and POS machines (DinePOS for Android, `apps/android`; product owner 2026-11-23)
The billing screens (the same `/pos` pages as the browser) fit every screen. `useScreen()` (`components/use-screen.ts`)
calls a screen **compact** when it is under 768 px wide or under 500 px tall (a phone, upright or sideways).
CSS has the same rule as the `compact:` variant, and `short:` (under 500 px tall: a phone held sideways), in `styles.css`.
Checked at 320 × 640, 360 × 760, 412 × 900, 600 × 960, 780 × 360 and 1280 × 800 with no sideways scrolling (2026-11-25).
- Look (product owner 2026-11-25): red brand colour (`--primary`; deep maroon `--primary-strong` for the chosen
  menu category; Android `@color/brand` and the launcher icon match), the DinePOS mark (the app icon's fork and knife, `components/Brand.tsx`) and
  wordmark; every screen opened from the floor has a top bar in the brand colour (Floor, Settings, the order screen,
  and Reports / Stock / Bookings / Online orders through `components/ScreenBar.tsx`: back, title, staff badge; their
  tabs or filters on a light row below), and so does the DinePOS Server window; chosen tabs, filters and views are
  filled in the brand colour, the chosen menu category in maroon. Windows/Mac app icon (`build/icon.png`,
  `build/icon.ico`, also DinePOS Kitchen's) = the mark in red.
- Phones: Reports picks the report from a list at the top (the side list from 768 px); Bookings puts the waitlist
  under the day's bookings.
- Before sign-in (setup, staff, PIN, lock): logo top left, terminal settings top right. Staff are cards with a role icon
  and the role; the PIN pad has big keys and sits beside the heading on a phone held sideways.
- Order screen: compact → **Menu / Order** tabs (the Order tab says how many lines and how many to send), category
  chips in a row, the back arrow, Move / Merge / Move items / Release and List / Photos as icons (names kept for
  screen readers), a shorter search hint, no status dots or staff badge; the captain list narrows so the actions stay
  on its line. 768–1023 px (a tablet upright) → category chips above the menu, the order beside it (340 px). 1024 px
  and wider (tablet sideways, POS machines such as 1024 × 600, PCs) → as before.
- Floor: top bar = logo, outlet name, Live (and printers or backup only when something is wrong on a phone); wider
  screens add printers, clock, staff badge and Settings. Below it one row when it fits (areas, search, Reservation,
  Online Orders, tools, + Takeaway, + Delivery), else two. Compact: search and Online Orders are icons, Reservation
  an icon with its count, and Bills / Cash / Stock / Reports / Day end / add-on screens / Settings are in **More**;
  the outlet name opens who is signed in with Lock and Sign out. Tiles are at least two a row. Views: Layout (the room
  plan, only where it fits at 90 % or more; not offered on a phone), Grid, and **List** (one table a line).
- Settings under 768 px: the list of sections (**This terminal** first, then the rest with a chevron), then the chosen
  one full screen; the top bar's arrow goes back to the list (**All settings**), then to the floor. Fields side by side
  on a PC stack in one column.
- The Android app runs the outlet server on the device (Node 24 for Android, `node:sqlite`, data in the app's own
  storage) and shows `http://127.0.0.1:7420/pos/`; captain phones and kitchen screens connect to the device on the
  Wi-Fi. USB and Bluetooth printers (and a POS machine's built-in one) print through the app.

## Captain PWA (phone/tablet)
- Same look as the terminal (2026-11-25): red brand colour, Manrope / Fraunces bundled, the DinePOS mark as the app
  icon (`public/icon.svg`, theme colour, DinePOS Captain for Android's colours). Pairing, staff, PIN and lock come from
  `packages/web-shell` (logo top left, staff cards with role icons, big PIN pad; the kitchen display shares them in
  its own colours). Tables and the order screen have the red top bar.
- Login with PIN → My tables (assigned areas first) → table → order screen.
- Order screen: category chips, item list with + buttons, held basket at bottom with course tags.
- Actions: Send all / Send course N, Request bill (notifies desk), Add note, Covers.
- Offline banner and pending-command counter.
- Built in P3-01 (`apps/captain`, served by the outlet server at `http://<master>:7420/captain`): **Pair this phone**
  (name + 6-digit code; not shown on the master PC itself) → **Who is taking orders?** (name tiles, big PIN pad) →
  **Tables** (area tabs, live states, covers, time at the table, amount; offline banner; Lock, Sign out). A free table opens
  a **Seat** sheet (guests stepper); an occupied one shows its order read-only until order taking (P3-02). Installable
  (web app manifest); a service worker keeps the app shell through Wi-Fi blips.
- Order taking (P3-02): seating a table, or tapping an occupied one, opens **Table T5**: guests button (SetCovers,
  locked once the bill is printed), running total, search, category chips and a **Course 1–5** picker for quick adds.
  Each dish row has a **+** (adds one to the chosen course; the same dish/options/note/course raises the waiting line,
  as on the terminal); tapping the row, or **+** on a dish with a required choice, opens the **options sheet** (size,
  add-ons within min/max, quick notes and a note, course, quantity). The bottom bar shows what is waiting and **Send
  all**; the **basket** groups waiting lines by course (−/+/remove, move to another course), shows what was sent by
  KOT, and offers **Send all** plus **Send course N** when more than one course waits. Changes from other devices
  arrive live; a refused change says who changed the table.
- Captains (P3-04): **My tables** (the captain's section and the orders they look after) is the first tab and opens by
  default when there are any; tiles show another captain's initials and "Bill asked". Tables seated on the phone are
  the captain's. The order screen's footer offers **Request bill** once something was sent and nothing waits ("Ask
  again" after); it needs the server. On the terminals: captain initials and "Bill asked" on tiles, a **Table T5 asks
  for the bill** card on every screen (oldest first; click opens the order) until the bill is printed, a **Captain**
  picker in the order header (AssignCaptain), and **Settings › Captain sections** (whole areas or single tables;
  right `staff.sections`, Owner and Manager by default).
- Offline (P3-03): an Offline banner, "N changes waiting to send" on Tables and on the order, a clock on tables and
  lines that are only on the phone, "Queued — not in the kitchen yet" in the basket, and a red **N need(s) attention**
  bar opening **Needs attention** (Try again / Discard / Seat at another table). Guests are locked while offline.

## KDS PWA
- Station selector on first run. Ticket columns, age colours, bump on tap, all-day counts sidebar.
- Large type, dark background by default (kitchen glare).
- Built in P4-02 (`apps/kds`, `http://<master>:7420/kds`): **Pair this kitchen screen** → **Which station is this
  screen for?** → the board (no sign-in after pairing): header (station, clock, to cook / ready, offline badge,
  Station), **New** tickets as cards (table, KOT no., guests, captain, age m:ss turning amber then red with
  "Waiting"/"Late" written too, lines by course with add-ons and notes, CHANGED/CANCELLED bands, a big **Ready**
  button), **Ready** (Served, and Back to New), **All day** counts; "Undo" after Served. Settings › Kitchen &
  printers on a terminal shows the address to open and the amber/red minutes.

## Add-ons (P5-01) and Table QR (P5-02 / P5-04)
- Settings › Add-ons: each installed add-on, On or Off with the reason (not signed, changed, too new, older version…).
- An add-on may add a floor top-bar button, a Settings section and an always-on overlay (`window.__DINEPOS__.register`);
  a crashing add-on screen shows a message in its own area only.
- Table QR (`addons/tableqr`): floor button **Table QR** (requests, newest waiting first, who handled each); corner
  alerts with a chime on every screen (Accept · send KOT / Reject with a reason / On my way · done / Money received ·
  settle UPI / Not received); tile marks **QR order**, **Waiter called** (red, pulsing), **Paid? ₹…** (amber), also on the
  captain app; Settings › Table QR (switch on, accepting, UPI, address in the codes, welcome line, codes per table, New
  code, Print codes on A4).
- Guest page (phone, `/a/tableqr/?t=`; the red DinePOS palette since 1.1.2): menu with photos, search and categories; dish sheet (size, extras, note,
  quantity); cart with the number of guests when the table is not seated; **My table**: requests and their state, the
  running bill with tax, Call waiter, Ask for bill, and once printed Pay with a UPI app / I have paid.
