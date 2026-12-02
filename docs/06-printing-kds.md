# 06 — Printing and KDS

Printing is a durable queue. Render bytes inside the command transaction (as `print_job` rows), send after
commit, retry until confirmed.

## Station routing
- Each `MenuItem` has a default `stationId`; a `Category` can set one for all its items; an `Area` can
  override per category (e.g. Bar area sends mocktails to the bar counter).
- Resolution order: area override → item → category → outlet default station. Area overrides and category
  stations are inherited from parent categories. The outlet default is `config` key `kot.default_station_id`;
  with no station at all `FireKOT` refuses with `INVALID_STATE` while kitchen screens are on (`kds.enabled`: no
  screen could show it). With kitchen screens off (the default) such an item is **placed without a KOT**: it is
  marked `fired` with no `kot_id` and no `station_id`, nothing prints, its recipe still uses stock (`sale`
  movements with no reference), and the result lists it under `placed`; dishes that do have a station get their
  KOT as usual. Reducing or cancelling such a line sends no change slip (leakage audit as usual). The cart shows these
  lines under **Ordered · No KOT**. The station is resolved when the item is fired
  (so a table move before firing routes by the new area) and stored on `order_item.station_id`.
- KOT numbers come from `counter` row `kot_no:<businessDate>`: one sequence per day across all stations, so
  one FireKOT on 3 stations prints KOT 41, 42, 43.
- `FireKOT` groups fired items by resolved station → one `kot` row per station → one `print_job` per printer
  linked to that station (a station may have 0..n printers and/or a KDS).

## Printers
| Field | Example |
| --- | --- |
| id, name | `p_tandoor`, Tandoor |
| transport | `tcp` (host, port 9100) \| `usb` (Windows printer name, RAW) \| `usbdirect` (USB, no driver; device `vendor:product[:serial]`) \| `serial` (Bluetooth / COM; device `COM5[:baud]`) \| `fake` (screen only) |
| width | 58 (32 cols) \| 80 (48 cols) |
| codepage / bitmapText | bitmapText=true for Hindi/Bengali lines |
| backupPrinterId | optional |
| copies | 1..3 |
| cutter | boolean |
| drawer | opens the cash drawer on it when a bill is settled with cash (bill printers; off by default) |
| profile | `generic` \| `slow_buffer` (smaller pieces, for cheap or Bluetooth printers) |
| active | off: nothing new is sent to it; its waiting jobs move to failed (print alarm) |

Settings › Printers (migration 0020, ported from quickPOS): USB printers plugged into the main PC are listed by
themselves (`GET /v1/printers/usb-devices`, with or without a Windows driver) with **Use for bills** / **Set up with
options**; **Add printer** in steps (connection → which printer, from `GET /v1/printers/windows`, `/serial-ports` or
`/network-scan` → name and paper → bills, cash drawer, KOT stations → copies, backup, cutter, slow speed, on).
`RemovePrinter` deletes a printer that never printed, else turns it off. A turned-off printer is skipped for KOTs,
bills and as a backup. Driverless USB and Bluetooth printing run through Windows PowerShell (no native module).

DinePOS for Android (apps/android): printers are those of the phone, tablet or POS machine, through the app's printer
bridge (`packages/printing/src/transports/android.ts`, `PrinterBridge.java`): USB as `usbdirect` ("vid:pid"), paired
Bluetooth (incl. a POS machine's built-in "InnerPrinter") as `serial` with the Bluetooth address. A USB printer on a
Type-C / OTG cable starts DinePOS (manifest USB_DEVICE_ATTACHED filter, USB class 7); Android's OK lets DinePOS use
it. While DinePOS is open, plugging one in asks Android at once (not at the first bill) and the app sends the
`dinepos-usb-printer` page event (connected · needs-allow · not-allowed · unplugged): any screen then offers **Use for
bills** for a printer not set up yet, or says it is connected / unplugged. `GET /v1/printers/usb-devices` gives
`allowed: false` for one Android does not let DinePOS use yet (Settings › Printers shows **Allow**).

## Templates (`packages/printing/src/templates`)
### KOT (no prices)
```
KOT 0042            DINE-IN
Table T7 (Main hall)   Covers 4
Captain: Ravi     20:14  02-11-26
Course 2
--------------------------------
2  Paneer Tikka
     + extra mint chutney
     ! less spicy
1  Dal Makhani (Half)
--------------------------------
```
Change slips: header `MODIFIED KOT 0042` / `CANCELLED`, lines `+1 Paneer Tikka`, `-1 Dal Makhani`, reason.
Move notice: `MOVED T4 → T9`. Reprints: `** DUPLICATE **`.
Online orders (P4-06): the KOT and the bill print the order's reference under the header, e.g.
`W-1042 · DELIVERY · CASH ON DELIVERY` (stored with the document; reprints match). Charge lines never go on a KOT.
Built in P2-04: every ticket (new, modify, cancel) is stored as printed in `kot_document` (append-only) and a
reprint renders that copy. Change slips print `-1 Butter Naan`, `now 2`, `Changes KOT 0041` and `Reason: …`. A long
title wraps instead of being cut on 58 mm double-width (`CANCELLED KOT` / `0043`).

### Bill
Outlet name, address, GSTIN, FSSAI no.; bill no., date/time, table, covers, captain, cashier; lines with
qty × rate = amount; subtotal; discount (with reason code); service charge (only if guest accepted); CGST
and SGST with rates; round-off; grand total; payment QR (UPI intent `upi://pay?pa=...&am=...&tn=Bill 1234`);
footer text. Split parts print "Part 2 of 3". Reprints print DUPLICATE.

Built in P1-07 (`packages/printing/src/templates/bill.ts`): the template only lays out figures from
`calculateBill`. 80 mm uses Item/Qty/Rate/Amount columns; 58 mm puts `qty x rate  amount` under the name. A
line that does not fit is wrapped, never cut (bill numbers, GSTINs). Text mode has no ₹ glyph, so amounts
print as `Rs 1,680.00`; Hindi/Bengali bitmap lines are still to do (`bitmap-text.ts`). Not yet verified on a
physical printer.

Bill design (P2-12, from TiffinPOS; `BillDocument.display`, stored with each bill so a reprint looks the same):
optional logo, printed first as a 1-bit raster (`GS v 0`, at most 384 × 240 dots, centred; the preview shows
`[logo]`); name in large or normal size; up to 2 lines under the name; show or hide phone, table/area, covers,
captain, cashier, guest name/phone, the Rate column (`qty x rate` on 58 mm), free add-ons, "on <taxable>" after
GST lines, and an "Items n / Qty m" line. Never optional: outlet name, address, GSTIN, FSSAI, TAX INVOICE, bill
number, date/time, every tax line, round-off, total, a guest GSTIN, priced add-ons. Defaults print the standard
bill byte for byte.

Bill and KOT templates (added 2026-12-02, as quickPOS): an outlet may upload a `.tiffinreceipt` bill template and a
`.tiffinkot` KOT template (`bill.design`, `kot.design`); without a KOT template the standard KOT has its own
choices (`kot.display`: dish size, a top line, which details show). Every bill and KOT print path renders through
`renderOutletBill` / `renderOutletKot`. Rules, blocks and placeholders: `docs/print-designs.md`.

Bills on WhatsApp (through PosiNext Cloud, `apps/server/src/cloud/whatsapp-bill.ts`; off by default):
- "WhatsApp bill QR" (`display.whatsappQr`): while the outlet is linked with the cloud (Settings › Online orders),
  PrintBill puts `whatsappQr.url` = `<cloud>/wa/bill/<code>` on the document and the bill prints "Get this bill on
  WhatsApp" and that QR under the UPI QR (never on a VOID bill). The code is 12 characters made from the bill id and
  the sync stream id, so a reprint prints the same one. The bill goes up with `bill.printed` (`share.code`,
  `share.receipt`: the printed figures, nothing recalculated). The guest scans, sends the message WhatsApp opens, and
  the cloud answers with the bill as a PDF (free: the guest wrote first).
- Today's bills › "Send on WhatsApp" (bill.settle right; shown when the cloud can send bills): the server posts the
  printed bill with its payments to `<cloud>/v1/pos/bills/<code>/whatsapp`, which sends it with an approved template
  (Meta charges per message). Nothing is stored on the POS. Not yet tried against a real WhatsApp account.

### Z-report (day-end)
Sales by mode, by area, by category; discounts; voids; cancelled-after-fire count; cash expected vs counted.

## Worker
1. One worker per printer (`apps/server/src/print/print-queue.ts`), woken after each command commits; it takes
   the oldest `queued`/`retry` job. Order is strict: a job waiting out a backoff holds back the next one.
2. Send bytes (× `copies`). TCP: connect, write, end; the job counts as printed once every byte is flushed and
   the printer did not reset the connection within 1.5 s (many printers never close their side, so waiting for
   `close` alone would reprint every ticket). Connect + flush must finish within 5 s. USB: Windows RAW spool via
   winspool.drv from a constant PowerShell 5.1 script (printer name in an env var, bytes on stdin).
3. Success → `state='done'`. Failure → attempts++, backoff 2 s / 5 s / 15 s (so 1 try + 3 retries), then
   `state='failed'`. `print.status` `{ printerId, status: retrying|offline|ok, queued, error }` is emitted on the
   first failure (`retrying`), on giving up (`offline`) and on the first success after trouble (`ok`). If
   `backupPrinterId`, a copy is queued there with header `** REROUTED FROM <name> **` (audited as
   `print.reroute`); a rerouted job is never rerouted again.
4. On server start: resume `queued`/`retry` jobs. On stop: cancel backoff timers, finish the ticket being sent.
   `GET /v1/printers` shows each printer's status, queued count and last error.
5. Printer status between tickets (`PrintQueue.startMonitor`, every 30 s): a printer with no jobs waiting is checked
   without printing (`Transport.probe`). Network: a TCP connection opened and closed (nothing sent). USB: Windows'
   view of the queue (`PROBE_SCRIPT`: queue missing, device unplugged, offline, out of paper, cover open, jammed).
   A change (down with the reason, or back) is a `print.status` event like a job's, so the top bar turns red
   without waiting for a failed print. When the check itself cannot run, nothing is reported (no false alarm).
   Optional later: ESC/POS status poll (DLE EOT 4) for paper-end on network printers.

## Print alarm (terminals)
`GET /v1/print-jobs/failed`: jobs in state `failed` from the last 30 minutes, oldest first, with the printer and a label
("KOT 0012 · Table T4", "KOT 0013 · W-1042", "Bill B/26-27/000031"); a job already sent again (`print.retry`) or
copied to the backup printer (`print.reroute`) is left out: its copy rings itself if it fails too. The desktop shows a
red card on every screen and sounds an alarm every 4 s until **Retry** (`RetryPrintJobs`: same bytes on the same
printer, not a DUPLICATE) or dismiss. Refreshed by the `printers` topic and every 10 s. Before, a failed KOT only
showed as "N printers down" in the top bar.

## Fake printer (dev)
`transport: fake` writes a rendered text preview to `data/prints/<printerId>/<jobId>.txt` and logs it. Tests
assert on the text preview, not raw bytes.

## KDS
- Settings › Kitchen › **Kitchen display (KDS)** switch at the top (`kds.enabled`, off by default). Off: the order
  screen's F8 button says **Order** (the KOT prints at the stations' printers), then **Bill** and **Settle** as usual;
  the kitchen-screen setup (a station's "Has a kitchen screen", where to open the screens, amber/red times, paper
  option) is hidden. On: the F8 button says **Kitchen** and that setup shows. **Also print paper KOTs at stations with a screen**
  (`kds.printPaper`, on by default): off, a new ticket at a station with a screen is not printed (Reprint KOT still
  prints it); stations without a screen always print.
- Switching kitchen screens **on** (`SetConfig` `kds.enabled` false → true) gives the outlet a default kitchen when it has
  no usable `kot.default_station_id`: the station called Kitchen (created when missing) gets a kitchen screen and
  becomes the default, so every dish without a station of its own routes there. A default chosen before is kept;
  switching off and on again creates nothing new.
- PWA at `/kds?station=<id>`; subscribes to `station:<id>`.
- Columns: New → Ready. Ticket shows KOT no., table, age timer (amber ≥ 10 min, red ≥ 20 min; configurable),
  items with notes, course.
- Bump → `MarkKotReady`. Second bump (or captain) → `MarkKotServed`.
- Side panel: all-day counts per item across open tickets.

Built in P4-02 (`apps/kds`, served at `/kds`; shell shared with the captain app in `packages/web-shell`):
- Pair the screen (kind `kds`) and choose the station (`?station=<id>` in the address wins, else the saved choice;
  stations marked for a screen first). No sign-in after pairing: a paired kitchen screen (and the master PC itself)
  has the `kds.bump` right on its own and nothing else (`DEVICE_RIGHTS`); its bumps are audited with the device.
- `GET /v1/kds/tickets?stationId=` (`apps/server/src/queries/kds.ts`): the station's KOTs of the business day not
  yet served, oldest first, exactly as printed (`kot_document`) plus `firedAt`/`readyAt`; tickets of settled or
  void orders drop off. Change slips (CHANGED / CANCELLED, with the KOT they change and the reason) and move
  notices show too; a change slip sits on its original ticket while that is on the screen, and one bump acts on
  both. The screen listens to the `kds` topic and refetches (the whole board after a reconnect); a short chime on a
  new ticket.
- Columns New → Ready, plus All day (still to cook; a change slip's `-1` takes one off). Age as m:ss on the
  server's clock, amber/red at `kds.amberMin` / `kds.redMin` (10 / 20 by default; Settings › Kitchen & printers).
- `MarkKotReady` (first bump), `MarkKotServed` (second bump; sets ready too if it was skipped), `RecallKot` (undo a
  bump: back to New; "Undo" after Served). Right `kds.bump`; they change only the KOT's timestamps, never the order's
  version, so the kitchen never conflicts with a captain or a terminal. Audited `kot.ready` / `kot.served` /
  `kot.recall`; `kot.status` on `station:<id>`, `order:<id>` and `kds`.
- Report **Kitchen speed** (Reports › Kitchen): per station, tickets bumped, average and slowest KOT → ready, how
  many took longer than the amber time, on-time share, tickets served, average wait at the pass (ready → served),
  tickets never bumped. Also in Reports › Kitchen: **Kitchen by hour** (tickets sent / bumped / served, average and
  slowest to ready, late, per hour the KOT was sent), **Dish prep times** (per dish and station: quantity, tickets,
  average and slowest to ready of the tickets it was on, late; slowest first) and **Kitchen ticket log** (every KOT:
  sent, station, table, dishes, to ready, at the pass, sent to served, status).
- The screen's header shows the station's day: **Served today n**, average KOT → ready, and how many were late
  (`KdsBoard.today`).

### DinePOS Kitchen (Windows app for a kitchen PC, `apps/kitchen`)
- An installer (`npm run dist -w @dinepos/kitchen` → `apps/kitchen/release/DinePOS-Kitchen-Setup-<version>.exe`) that
  opens the server's `/kds` in a maximised window with the title bar (minimise, maximise, close; F11 full screen). It copies nothing of the display: the server's page is always the one shown.
- Asks for the main PC's address once (checked with `GET /v1/health`), starts with Windows (can be switched off), keeps
  the screen awake, plays the chime without a tap, and retries every 10 s while the server is not reachable.
- The window shows only that server's pages and its own setup page; other sites and new windows are refused, all
  permission requests denied. Keys: Ctrl+Shift+S setup · F5 reload · Ctrl+Shift+M minimize (full screen again when restored) · Ctrl+Shift+Q close.
- Pairing and station choice are the display's own (as in a browser): approve the code in Settings › Devices.

### Print agents (P6-03, `apps/print-agent`)
- A program on a PC on the printers' network prints the tickets of the printers assigned to it, when the server cannot
  reach them: the server in DinePOS Cloud, or the printers on another network. It only connects out (LAN or the outlet's
  cloud address) and keeps no tickets.
- Settings › Kitchen & printers › Print agents › Add print agent: the terminal makes a random key, shows it once and
  sends only its hash (`CreatePrintAgent`; `print_agent`, migration 0016). Remove: `RevokePrintAgent` (key stops at
  once, its printers go back to the server). Each printer's **Printed by**: `SetPrinterAgent` (`printer_agent`).
- The print queue still owns every job. For an agent's printer the transport is the broker (`print/agent-broker.ts`):
  the job is handed to the agent on its next long poll (`GET /v1/print-agent/jobs?wait=`, `Authorization: Agent <key>`)
  and finished by its answer (`POST /v1/print-agent/jobs/:id`), so retries, the backup printer, `print.status` and the
  audit work as for any printer. An agent not heard from for 45 s is offline: the status check shows its printers
  "Not printing" with the reason before a ticket fails.

