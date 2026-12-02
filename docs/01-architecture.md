# 01 — Architecture

## Topology
```
            LAN / Wi-Fi                         (optional, Phase 4)
 ┌──────────────┐   HTTP+WS   ┌──────────────────────────┐   HTTPS   ┌─────────┐
 │ Desktop app  │────────────▶│  Outlet server (master)  │──────────▶│  Cloud  │
 │ (Electron)   │◀────────────│  apps/server             │◀──────────│ relay + │
 └──────────────┘             │  • SQLite (single writer)│           │ reports │
 ┌──────────────┐             │  • HTTP + WS API         │           └─────────┘
 │ Captain PWA  │────────────▶│  • Print service         │──▶ ESC/POS printers
 └──────────────┘             │  • Sync agent, backups   │    (TCP 9100 / USB)
 ┌──────────────┐             └──────────────────────────┘
 │ KDS PWA      │────────────▶
 └──────────────┘
```

## The single-writer rule (ADR-0001)
Only the server process opens the SQLite file. SQLite WAL mode requires all processes to be on one host and
serialises writers; putting the file on a shared folder for terminals risks corruption. Every other device
is a client of the server's API. The desktop app on the master PC is also just a client (it calls
`http://127.0.0.1:7420`).

## Tech stack
| Concern | Choice |
| --- | --- |
| Language | TypeScript (strict), Node 22 LTS, ESM |
| HTTP | Fastify 5 |
| WebSocket | `ws` (via `@fastify/websocket`) |
| DB | SQLite via `better-sqlite3`, WAL, `synchronous=FULL` |
| Validation | `zod` (shared schemas) |
| IDs | `ulid` |
| Desktop UI | Electron + React + Vite (renderer), no DB access in renderer |
| Captain / KDS | React PWA built with Vite, served as static files by the server |
| Printing | `packages/printing` (own ESC/POS builder; may wrap `node-thermal-printer`) |
| Tests | vitest |
| Windows service | `node-windows` or NSSM wrapper (P1-11) |
| Packaging | electron-builder (NSIS installer) |

## Server modules (`apps/server/src`)
| Folder | Responsibility |
| --- | --- |
| `db/` | connection, pragmas, migration runner, `migrations/NNNN_name.sql` |
| `commands/` | one handler per command + `registry.ts` |
| `core/` | `executeCommand()` pipeline: idempotency, version, rights, tx, audit, post-commit hooks |
| `queries/` | read models: floor, order, menu, reports |
| `routes/` | Fastify routes only (thin) |
| `realtime/` | WS hub, topics, `event_log` replay |
| `print/` | print queue worker(s), printer registry |
| `auth/` | device pairing, user sessions, PIN checks, rights |
| `license/` | licence verification, seat counting |
| `backup/` | scheduled online backups |
| `sync/` | cloud outbox drain (Phase 4) |

## Command pipeline
```
POST /v1/commands
  → zod-validate envelope + payload (shared schema for that type)
  → auth: device token + user session
  → db.transaction(IMMEDIATE):
       if processed_command has commandId → return stored result (DUPLICATE)
       load aggregate (order) → check expectedVersion
       check rights (+ manager PIN when required)
       handler.apply(ctx)  → writes rows, returns { result, events[], printJobs[], auditEntries[] }
       bump order.version; insert audit_event, event_log, print_job, outbox rows
       insert processed_command
  → after commit: realtime.publish(events); printQueue.wake(printerIds)
  → 200 { ok: true, order: snapshot, version }
```

## Add-ons (P5-01, ADR-0004)
Separately installed, signed modules in `<dataDir>/addons/<id>/` (first: Table QR). The server checks each one at start
(signature, folder, version, every file) and runs it inside itself: own `<id>_` tables, own commands through the same
pipeline, staff routes under `/v1/addons/<id>`, public guest pages and API under `/a/<id>`, marks on floor tiles. A
failing add-on is switched off with a reason; DinePOS always starts. Terminals load an add-on's screens only after
checking the same signature themselves. Code: `apps/server/src/addons/`, `apps/desktop/electron/addons.ts`,
`apps/desktop/src/addons/runtime.tsx`, `addons/<id>/`.

## Ports and discovery
- Server listens on `0.0.0.0:7420` (configurable). A fixed address for the master is still recommended (a DHCP
  reservation in the router, and Windows' "Random hardware addresses" off for the shop Wi-Fi).
- **When the master's IP changes (P2-15, 2026-11-06).** Changed from the planned mDNS `_dinepos._tcp` advertisement
  (never built) to a plain UDP probe, which needs no extra library and gets through the Windows firewall as the reply
  to the client's own question:
  - Every server has a **server id** (ULID, `config` key `server.id`, made at first start, not a setting; it travels
    with the database, so a restore on a replacement PC keeps it). `GET /v1/health` returns it.
  - The server answers the datagram `DINEPOS-DISCOVER 1` on **UDP 7420** (same number as TCP; `DINEPOS_DISCOVERY=0`
    turns it off) with JSON `{service, v, serverId, name, host, port}`, sent to the asker only. Format and checks:
    `packages/shared/src/discovery.ts`. The installer opens UDP 7420 on private/domain networks.
  - **DinePOS Kitchen** saves the server id and a copy of the display's pairing and station. When its saved address
    stops answering (at start, or twice in a row while running) it broadcasts the probe, follows the server with the
    same id, and puts the pairing into the new address's browser storage, so the screen is not paired again. A
    different outlet's server never gets that pairing.
  - **DinePOS terminals (P2-17)** search with the same probe (`apps/desktop/electron/discovery.ts`, through the window's
    preload): "Find the main PC" in Settings › This terminal and on the cannot-reach screen lists each server's outlet
    name, computer name and address, and Connect saves it. The terminal saves the server id of its address (from
    `/v1/health`); when the server has been out of reach for 10 s it searches every 30 s and follows only that id to its
    new address, carrying over this terminal's pairing and the sign-in (same database, so both stay valid).
  - **Browsers (captain phones, KDS in a browser)** keep pairing per address (browser storage belongs to one origin),
    so they should open the master by computer name: the banner and Settings › Kitchen & printers show
    `http://<computer-name>.local:7420` (`GET /v1/network` → `nameUrl`). Windows answers `.local` names itself; Windows
    PCs and iPhones resolve them, many Android phones do not, so for Android phones the router reservation is the fix.
- Captain and KDS PWAs are served at `/captain` and `/kds`. Android phones can also use DinePOS Captain (`apps/captain-android`),
  an APK that opens the server's `/captain` page in a locked-down WebView (it never carries its own copy).

## Data directory (master)
`%ProgramData%\DinePOS\` → `dinepos.db`, `backups\`, `logs\`, `prints\`, `config.json`, `license.key`.

## Running the server on the master (P1-11)
Decided 2026-11-02 by the product owner: the server runs as a **standalone local process, like the Tiffin order
hub**, not as a Windows service. The installer's "Install as master" option adds a **DinePOS Server** shortcut
(Start menu + desktop) that opens the **DinePOS Server window** (`DinePOS.exe --server`,
`apps/desktop/electron/server-mode.ts`; 2026-11-07, replacing the console window). It runs the bundled server
(`resources\server\node.exe server.mjs`, Node 24.21.0) with production settings, data in `%ProgramData%\DinePOS`,
JSON logs in `%ProgramData%\DinePOS\logs\server-<date>.log`, and shows:
- whether the server is running, with Restart, Stop/Start, Open billing and Quit;
- the business day, licence, backups and the DinePOS Cloud connection;
- each LAN address with QR codes for captain phones (`/captain`) and kitchen screens (`/kds`), and devices waiting to
  be paired;
- the paired devices (online or not) and the printers;
- the live log, with a Problems filter.

The server is restarted by itself if it stops. Closing the window keeps the server running (tray icon); Quit asks, then
stops it. A server already running on the port (started elsewhere) is shown, not started twice. The window uses its own
profile, so a billing window runs beside it on the master PC. "Start with Windows" puts the shortcut (`--server
--minimized`: tray only) in the all-users Startup folder, so the server starts when someone signs in (not before
sign-in, which only a service could do). Firewall: inbound TCP 7420
on private/domain profiles only. Users get modify rights on the data folder. Uninstall stops the server and removes
shortcuts and the rule, never the data folder. Developers run it with `npm start` (bundle) or `npm run dev:server`.

**One app on the main computer (P2-17, 2026-12-02, product owner's request; replaces the separate DinePOS Server app
above).** There is one **DinePOS** shortcut. On the main computer (Windows: the installer's "Install as master",
registry `HKLM\Software\DinePOS` `Master`=1; Mac: Server › "This Mac is the main computer") the DinePOS app itself runs
the server under the same supervisor (`apps/desktop/electron/server-host.ts`): the server is still its **own Node
process** and the only one that opens the database, so the single-writer rule is unchanged; the Electron process never
touches the DB. DinePOS's window opens on `http://127.0.0.1:7420`. Closing every DinePOS window keeps the server running
by the clock (tray icon: Open DinePOS, Server status, Restart, Quit), so other terminals, captain phones and kitchen
screens carry on. Quit (tray, File menu, Cmd+Q) warns first with the number of devices connected in the last 3 minutes,
then stops the server. The status, addresses, QR codes, devices, printers, backups and log are in **Settings › This terminal**
(admin; main computer only) and in the **Server status** window from the tray (no sign-in, for when the server is down).
"Start with Windows" puts `DinePOS.exe --tray` (server by the clock, no window) in the all-users Startup folder; the
installer starts it as the signed-in user straight after install. Upgrades delete the old "DinePOS Server" shortcuts;
an old `--server` shortcut still works (same as `--tray`). Terminals (master unticked) never run a server: a copy started
with `DINEPOS_SERVER_URL` is a terminal too.
