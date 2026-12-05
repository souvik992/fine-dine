# @dinepos/desktop — billing app (Electron)

The terminal UI for cashiers/managers: floor, billing, settle, split, reports, settings. It is **only a
client** of the outlet server — it never opens the database, even on the master PC.

Read first: `docs/09-ui-screens.md`, `docs/03-command-api.md`, `docs/04-realtime-events.md`,
`docs/05-sync-offline.md` (outbox + conflict UX).

## Stack
Electron 45 main process (no preload yet) · React 19 + Vite 8 + Tailwind 4 (renderer) · TanStack Query for
GETs · a small `api` client that builds command envelopes · types and helpers from `@dinepos/shared`. Zustand
and a preload bridge arrive when the offline outbox needs them (P2-07/P3-03).

## Security (P1-08)
The renderer is our own bundle served on `app://dinepos` with a strict CSP (`script-src 'self'`, connect only
to http/ws, outside images only from `tile.openstreetmap.org` for the delivery map on Online orders). `contextIsolation`, `sandbox`, no `nodeIntegration`, no webviews, no navigation away from the app,
no new windows (https links open in the browser), all permission requests denied, single instance. The
renderer calls the outlet server directly; the server allows the `app://dinepos` origin via CORS and on the
WebSocket upgrade. Verified on Electron 45 against both `127.0.0.1` and a LAN IP.

## Folder plan
```
electron/
  main.ts          windows, updater, server hosting and desktop bridge
  preload.ts       expose a minimal, typed bridge (no Node in renderer)
src/
  api/client.ts    sendCommand(type, payload, {orderId, expectedVersion}) with retry + commandId reuse
  api/stream.ts    WS with resumeFrom, heartbeat, reconnect backoff
  api/outbox.ts    offline queue (via preload → main process file)
  screens/Floor/, Order/, Settle/, SplitBill/, Reports/, Settings/, Leakage/
  components/      TableTile, ItemGrid, ModifierSheet, Cart, Keypad, ConflictBanner, HealthDots
  hooks/useKeyboardShortcuts.ts
  theme/tokens.css design tokens from docs/09
```

## Billing screen (P1-09)
`src/billing/`: `menu-model.ts` (quick entry, search, sheet options, checks; pure + tested),
`order-session.ts` (one command at a time on the latest version, silent rebase for safe commands, outside-change
detection; pure + tested), `BillingScreen.tsx`, `ModifierSheet.tsx`, `Cart.tsx`. Line amounts in the cart use
the shared `lineAmount`; totals always come from the server snapshot.

## Bill, settle, day end (P1-10)
F9 Print bill (discount % or ₹ with reason, service charge only if the guest agrees, guest details/GSTIN;
preview from the shared calculator, printed figures from the server). F10 Settle (type the amount received;
c/k/u/d/m/o switch cash/card/UPI/due/complimentary/other; + splits; change shown). Day end is on the floor
header: refuses while tables are open, then asks for counted cash and shows the Z-report summary.

## Sign-in and settings (P2-01)
`src/auth/`: first-run setup, name tiles + PIN pad, manager PIN dialog (the command is resent with the same
`commandId` and `X-Manager-Pin`). The session lives in localStorage `dinepos.session`, is checked against the
server at start, shared by all windows, and stays signed in (idle time and restarts included) until Sign out, the icon at the top right. Lock (next to it)
shows `src/auth/LockScreen.tsx` until the same person's PIN; the lock is kept by the server (docs/07).
`src/settings/`: one file per section (Outlet, Floor, Menu, Kitchen, Staff, Terminal) plus `common.tsx`;
`layout-model.ts` holds the layout editor geometry (pure + tested). Sections follow `docs/09-ui-screens.md` §7.

## Stock and menu upload (P2-10, P2-11)
`src/stock/`: `StockScreen.tsx` (tabs), `MaterialsTab`, `PurchasesTab`, `RecipesTab`, `UsageTab`, `StockButton`
(floor header badge) and `common.tsx` (queries, `useStockCommand`). `src/settings/MenuImport.tsx` is the Menu ›
Bulk upload tab (CSV parsed by the shared `parseMenuCsv`). Right-click an item tile in billing to mark it sold out.

## Bill design (P2-12)
`src/settings/BillDesignSettings.tsx` (options, live preview, sample print) and `logo.ts` (picture → 1-bit printer
dots, from TiffinPOS; pure + tested). `DINEPOS_USER_DATA_DIR` gives the app its own profile (the e2e suite uses a
temporary one so it never shares a session or the single-instance lock with another copy).

## Installer (P1-11)
`npm run dist -w @dinepos/desktop` → `release/DinePOS-Setup-<version>.exe` (+ `release/win-unpacked/`). Steps:
server bundle (`apps/server/scripts/bundle.mjs`: one `server.mjs` + migrations + better-sqlite3 Node-API
prebuild) → desktop build → `scripts/fetch-runtime.mjs` downloads node.exe 24.21.0 into `build-cache/` and checks
its pinned SHA-256 → staged app (bundled main + renderer, no node_modules) → electron-builder NSIS
(`electron-builder.config.cjs`, `build/installer.nsh`) → `scripts/inspect-release.mjs` fails the build if the
archive holds node_modules or `resources/server` misses anything the server needs.

- Per-machine install (admin). Page "Install as master" + "Start with Windows" (both ticked by default; upgrades
  keep the previous choices in `HKLM\Software\DinePOS`). Unattended: `DinePOS-Setup.exe /S /MASTER=1 /AUTOSTART=1`.
- Master (P2-17: one app): creates `%ProgramData%\DinePOS` (Users: modify), opens 7420 (TCP and UDP) on private/domain
  networks, puts `DinePOS.exe --tray` in Startup when chosen, and starts it as the signed-in user (not elevated). There
  is one **DinePOS** shortcut: on the main computer DinePOS runs the outlet server itself (`electron/server-host.ts`,
  its own Node process) and uses it at `http://127.0.0.1:7420`. Closing DinePOS keeps the server by the clock (tray: Open
  DinePOS, Server status, Restart, Quit); Quit warns with the number of connected devices. Status, addresses and QR
  codes: Settings › This terminal (admin) or the tray's Server status. Upgrades remove the old "DinePOS Server" shortcuts.
- Terminals: untick master. DinePOS there searches the network ("Find the main PC": Settings › This terminal, and the
  cannot-reach screen) and connects with one press; typing the address still works. If the main PC gets a new address,
  the terminal follows the same server id by itself after about 10 s (pairing and sign-in kept).
- `electron/main-computer.ts` decides: the registry's Master (Windows), the Mac menu's marker, or
  `DINEPOS_MAIN_COMPUTER=1`/`0` (development: off unless set, or unless `DINEPOS_SERVER_NODE` is set).
- Add-ons: the server reads `%ProgramData%\DinePOS\addons` only when it starts. When an add-on is installed, updated or
  removed while it runs, the tray asks **Restart the server now / Later** (`electron/addon-watch.ts`; it checks every
  5 s, only once the change has held on two checks in a row, and asks once per change; an installer that restarts the
  server itself is not asked about).
- Uninstall/upgrade: `resources\server\stop-server.ps1` stops only the server running from this folder (a forced
  stop is safe: WAL + synchronous=FULL, stale lock taken over); shortcuts and the firewall rule are removed; data kept.
- Verified without installing: the bundled server on the shipped node.exe (production defaults with no env vars,
  banner, log file), `stop-server.ps1` (stops only its own server, leaves other Node processes, server restarts
  cleanly), full e2e suite against `win-unpacked\DinePOS.exe` + packaged server
  (`DINEPOS_E2E_PACKAGED=1 npm run test:e2e -w @dinepos/desktop`).
- Known gaps: Windows SmartScreen may warn about unsigned installers, and there is no
  mDNS discovery for terminals yet, starts at sign-in rather than at boot.

### Desktop updates

Installed Windows terminals check PosiNext Cloud in the background (every 15 minutes) and offer a newer release in DinePOS's own pop-up (src/update/DesktopUpdates.tsx) at two moments: **day start** (the first time a terminal opens a business date after sign-in) and **day end** (the day-closed summary). **Later** only closes the pop-up, so the update comes back at the next day start or day end. **Update now** shows a progress bar through Download, Check (size and SHA-256 of the signed release) and Install; the download can be cancelled. The main computer briefly stops its outlet server during installation, then DinePOS closes and the installer opens it again. The new version opens with its release notes (**Got it**). **Settings › Outlet & bills** shows the installed desktop version on Windows and Mac.

Deploy the [PosiNext Cloud hub](https://github.com/souvik992/posinext-cloud) and raise the desktop package version before publishing. Run `npm run release -- --only dinepos --update-notes release-notes.txt` with the usual release account and DinePOS signing key. The notes file contains up to 1,800 characters of plain text. The release command builds the Windows app with the configured HTTPS release host, uploads the installer, and publishes its signed version, size, checksum and notes to the update feed. Install the first updater-enabled release manually on existing terminals. Mac updates still use the regular disk images.

### Manual acceptance (P1-11) on a test PC or VM, not a live outlet PC
1. Run `DinePOS-Setup-0.1.0.exe`, keep "Install as master" and "Start with Windows" ticked, finish.
2. DinePOS opens (one shortcut, no "DinePOS Server" shortcut) and says "Live" with no setup; the icon by the clock
   shows Server status (Running, the addresses and QR codes for phones and kitchen screens), also in Settings › This terminal for admins.
3. Reboot and sign in. Only the tray icon appears (no window); `http://127.0.0.1:7420/v1/health` → `"ok":true`;
   DinePOS shows "Live".
4. From another PC on the LAN: `http://<master-ip>:7420/v1/health` answers (firewall rule).
5. In Server status press Stop → DinePOS shows "Offline"; press Start → "Live" again. Closing DinePOS keeps the server
   running (tray icon by the clock; a terminal stays "Live"); Quit warns with the connected devices, then stops it.
5a. P2-17: install on a second PC with master unticked → DinePOS shows "Find the main PC" with the main PC listed →
   Connect → "Live". Give the main PC a new IP (router reservation) → within about 40 s the terminal is "Live" again
   without typing anything, still paired and signed in.
6. Uninstall → shortcuts gone, `%ProgramData%\DinePOS\dinepos.db` still present.

## Mac app
`npm run dist:mac -w @dinepos/desktop` (on a Mac; GitHub Actions "Mac apps" runs it on every push to main) →
`release/DinePOS-<version>-mac-arm64.dmg` (Apple chip) and `-mac-x64.dmg` (Intel). Each carries the Node runtime for
its processor (`build-cache/node-darwin-<arch>`, pinned in `scripts/fetch-runtime.mjs`) and the Mac SQLite libraries
beside the outlet server; `scripts/inspect-mac.mjs` checks the built app and starts that server.
- No installer script on a Mac: **Server › This Mac is the main computer** stands in for "Install as master" and
  "Start with Windows". DinePOS then runs the outlet server itself (icon in the menu bar) whenever it opens, and opens
  when someone signs in to the Mac. Data: `/Users/Shared/DinePOS`.
- Printers: network (Wi-Fi / LAN) printers print from a Mac. USB, Bluetooth and Windows-installed printers print from
  Windows only (they say so), or through a print agent on a Windows PC.
- Ad-hoc signed (no Apple Developer ID yet): the first time, right-click DinePOS in Applications › Open.

## Conflict handling
`VERSION_CONFLICT` → if command is "safe" (see `docs/05-sync-offline.md`) resend with the returned
version; otherwise show `ConflictBanner` with what changed and who did it.

## Dev
- `npm run dev -w @dinepos/desktop`: Vite dev server with hot reload + Electron. The server must be running
  (`npm run dev:server`, then `npm run seed -w @dinepos/server` once).
- `npm run start -w @dinepos/desktop`: production build (`dist-renderer/`, `dist-electron/`) and launch.
- Server address: Settings (gear icon) → "Test connection" → "Save and connect". Default `http://127.0.0.1:7420`;
  `DINEPOS_SERVER_URL` preselects one for a session (installer, tests). File → New window (Ctrl+N) opens a
  second window on the same terminal.
- Tests: `npm run test` (unit, from the repo root). `npm run test:e2e -w @dinepos/desktop` builds the app and drives
  the real Electron window against a real server process (needs a desktop session; not run in CI).
- VS Code terminals set `ELECTRON_RUN_AS_NODE=1`; the scripts remove it.

## Keyboard layer (src/keyboard/)

- **Shortcuts:** a button takes a fixed key with `data-shortcut="F2"` (pressed by `Shortcuts.tsx`); the order screen handles
  F8–F10 itself. Only visible buttons answer, and with a dialog open only the dialog's. The list (`SHORTCUTS`, keep it in step)
  opens from Settings › Outlet & bills › Keyboard shortcuts and with **F1** anywhere.
- **On-screen keyboard (touch POS machines):** `pos.touchKeyboard` (Settings › Outlet & bills › Touch POS machine) for the
  outlet; Settings › This terminal can follow it or say On/Off for that machine (localStorage). Number boxes (inputMode
  numeric/decimal/tel, type number/tel) open a number pad beside the box (beside the dialog when in one); other boxes open a
  full keyboard docked to the bottom (top when the box is low). Windows' own touch keyboard is kept away (inputmode none while
  open). A part with its own keypad opts out with `data-no-touch-keyboard` (Settle).
