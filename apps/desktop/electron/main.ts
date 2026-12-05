// Electron main process for DinePOS. The renderer is a plain web page: no Node, sandboxed, may not navigate away or
// open windows; its preload (pos-preload.ts) only finds servers on the network and, on the main computer, reaches the
// server controls. It talks to the outlet server over HTTP + WS; this process never opens the database (single-writer
// rule). P2-17: on the main computer this same app also runs the outlet server (server-host.ts, a separate Node process)
// and stays by the clock when its windows close, so other terminals keep working.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { CSP, isAppUrl, resolveAppFile, SCHEME, START_URL } from './protocol.js';
import { ADDON_FILES, loadAddonFile, parseAddonUrl } from './addons.js';
import { discoverServers } from './discovery.js';
import { isMainComputer, startMode } from './main-computer.js';
import { IS_MAC, macMenus, macServerMenu } from './mac.js';
import { startServerHost, type ServerHost } from './server-host.js';
import { DesktopUpdate, launchWindowsUpdate } from './desktop-update.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.join(here, '..', 'dist-renderer');
/** Dev only: load the Vite dev server instead of the bundled renderer. */
const DEV_URL = process.env.DINEPOS_DEV_URL;
/** Optional: preselect the outlet server (installers, e2e tests). The user can change it in Settings. */
const SERVER_URL = process.env.DINEPOS_SERVER_URL;
const START = startMode(process.argv);

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Tests run the app in their own profile, so another copy (a dev window, the installed app) shares neither the
// single-instance lock nor the stored session.
if (process.env.DINEPOS_USER_DATA_DIR) app.setPath('userData', process.env.DINEPOS_USER_DATA_DIR);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/**
 * Runs the outlet server here? The main computer does (installer's "Install as master", the Mac's Server menu), and an
 * older "DinePOS Server" shortcut (`--server`) asks for it. A copy started with DINEPOS_SERVER_URL is a terminal. A
 * development copy only with DINEPOS_MAIN_COMPUTER=1 or a server command of its own (it has no bundled server;
 * `npm run dev:server` is the usual one).
 */
function runsServer(): boolean {
  if (START.forceServer) return true;
  // told to use a server elsewhere (tests, support): this copy is a terminal
  if (SERVER_URL && process.env.DINEPOS_MAIN_COMPUTER !== '1') return false;
  if (!app.isPackaged && process.env.DINEPOS_MAIN_COMPUTER !== '1' && !process.env.DINEPOS_SERVER_NODE) return false;
  return isMainComputer({ userData: app.getPath('userData') });
}

let host: ServerHost | null = null;
let updater: DesktopUpdate | undefined;
let installingUpdate = false;

function startUrl(): string {
  const base = DEV_URL ?? START_URL;
  // on the main computer the server is this PC's own
  const server = SERVER_URL ?? (host ? `http://127.0.0.1:${Number(process.env.DINEPOS_PORT ?? 7420) || 7420}` : undefined);
  return server ? `${base}?server=${encodeURIComponent(server)}` : base;
}

/** DinePOS windows (not the Server status window). */
const posWindows = new Set<BrowserWindow>();

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    title: 'DinePOS',
    backgroundColor: '#f7f4ef',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
      preload: path.join(app.getAppPath(), 'dist-electron', 'pos-preload.cjs'),
      autoplayPolicy: 'no-user-gesture-required', // the online-order chime must sound without a tap first
    },
  });
  posWindows.add(win);
  updater?.addWindow(win);
  win.on('closed', () => posWindows.delete(win));
  win.once('ready-to-show', () => win.show());
  void win.loadURL(startUrl());
  return win;
}

/** Brings a DinePOS window forward, or opens one (tray icon, opening the shortcut again). */
function openPos(): void {
  const [win] = posWindows;
  if (!win) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** DinePOS's own pages (the app:// pages, or the dev server in development): nothing else may use the bridge. */
function trusted(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return isAppUrl(url) || (DEV_URL !== undefined && url.startsWith(DEV_URL));
}

async function serveApp(request: Request): Promise<Response> {
  // P5-01: an add-on's screens, fetched from the outlet server and run only once this terminal checked the signature
  const addon = isAppUrl(request.url) ? parseAddonUrl(request.url) : null;
  if (addon) {
    try {
      const bytes = await loadAddonFile(addon);
      return new Response(bytes, { headers: { 'content-type': ADDON_FILES[addon.file], 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' } });
    } catch (e) {
      console.warn(`add-on ${addon.id} screens refused: ${e instanceof Error ? e.message : String(e)}`);
      return new Response('Refused', { status: 403 });
    }
  }
  const hit = resolveAppFile(request.url, RENDERER_DIR);
  if (!hit) return new Response('Not found', { status: 404 });
  try {
    const body = await readFile(hit.file);
    return new Response(body, {
      headers: { 'content-type': hit.type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        { id: 'new-window', label: 'New window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        ...(host ? [{ label: 'Server status', click: () => host?.showStatus() }] : []),
        { type: 'separator' },
        // on the main computer Quit asks first (it stops the server: before-quit below)
        host ? { label: 'Quit DinePOS (stops the server)', accelerator: 'CmdOrCtrl+Q', click: () => void host?.quit() } : { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const])],
    },
  ];
  // a Mac: its app and Edit menus (⌘C / ⌘V / ⌘Q), and the Server menu (this Mac as the main computer)
  Menu.setApplicationMenu(Menu.buildFromTemplate(IS_MAC ? macMenus([...template, macServerMenu({ isOn: () => isMainComputer({ userData: app.getPath('userData') }), turnOn: startHost, rebuild: buildMenu })]) : template));
}

function startHost(): void {
  if (host) return;
  host = startServerHost({ devUrl: DEV_URL, openPos, trusted, trayOnly: !START.window });
  if (IS_MAC) app.setLoginItemSettings({ openAtLogin: app.isPackaged });
}

app.on('second-instance', (_e, argv) => {
  // opening DinePOS again (shortcut, Start menu); an older "DinePOS Server" shortcut shows the server status
  const again = startMode(argv);
  if (host && again.forceServer) host.showStatus();
  else if (again.window) openPos(); // --tray again (Windows start): already running, nothing to show
});

app.on('web-contents-created', (_e, contents) => {
  const allowed = (url: string) => isAppUrl(url) || (DEV_URL !== undefined && url.startsWith(DEV_URL));
  contents.on('will-navigate', (e, url) => {
    if (!allowed(url)) e.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url); // help links only; never an in-app window
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

void app.whenReady().then(() => {
  // The POS needs no camera, microphone, location or notifications from the web layer. Writing to the clipboard (the
  // Copy buttons: cloud address, hardware id, print agent key) is allowed; reading it is not.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
  protocol.handle(SCHEME, serveApp);
  ipcMain.handle('desktop:info', (e) => {
    if (!trusted(e)) throw new Error('not a DinePOS page');
    return { mainComputer: host !== null, version: app.getVersion() };
  });
  // the in-app update (electron/desktop-update.ts): DinePOS windows offer it in their own pop-up at day start and day end
  const posFrame = (e: IpcMainInvokeEvent): boolean => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return trusted(e) && e.senderFrame === e.sender.mainFrame && !!win && posWindows.has(win);
  };
  ipcMain.handle('desktop:update-status', (e) => {
    if (!posFrame(e)) throw new Error('not a DinePOS terminal');
    return updater?.status() ?? null;
  });
  ipcMain.handle('desktop:update-install', (e) => {
    if (!posFrame(e)) throw new Error('not a DinePOS terminal');
    void updater?.install();
  });
  ipcMain.handle('desktop:update-stop', (e) => {
    if (!posFrame(e)) throw new Error('not a DinePOS terminal');
    updater?.stop();
  });
  ipcMain.handle('desktop:update-notes-seen', async (e) => {
    if (!posFrame(e)) throw new Error('not a DinePOS terminal');
    await updater?.notesSeen();
  });
  // P2-17: "Find the main PC" (Settings › This terminal, the cannot-reach screen) and following it to a new address
  ipcMain.handle('desktop:find-servers', (e) => {
    if (!trusted(e)) throw new Error('not a DinePOS page');
    return discoverServers();
  });
  if (runsServer()) startHost();
  if (app.isPackaged && process.platform === 'win32' && process.arch === 'x64') {
    updater = new DesktopUpdate({
      mainComputer: () => host !== null,
      install: async (file) => {
        const resume = await host?.pauseForUpdate();
        try {
          await launchWindowsUpdate(file);
        } catch (e) {
          await resume?.();
          throw e;
        }
        installingUpdate = true;
        // the pop-up already says "Installing"; DinePOS closes and the installer starts it again
        app.quit();
        return true;
      },
    });
    void updater.start().catch((e: unknown) => console.warn('DinePOS updater could not start:', e));
  }
  buildMenu();
  if (START.status && host) host.showStatus();
  if (START.window) createWindow();
  app.on('activate', () => {
    if (posWindows.size === 0) createWindow();
  });
});

// The main computer: Quit (menu, ⌘Q, the tray) asks first and stops the server; a terminal just quits.
app.on('before-quit', (e) => {
  if (host && !host.quitting() && !installingUpdate) {
    e.preventDefault();
    void host.quit();
  }
});

app.on('window-all-closed', () => {
  if (host) return; // the server keeps running by the clock (tray icon); other terminals carry on
  if (process.platform !== 'darwin') app.quit();
});
