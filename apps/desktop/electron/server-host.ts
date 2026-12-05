// P2-17: on the main computer DinePOS itself runs the outlet server (one app, one shortcut). This host keeps the server
// under a ServerSupervisor (a separate Node process: the single writer of the database), puts an icon by the clock,
// offers an add-on restart, and shows the server's state: Settings › This terminal inside DinePOS, and the Server status window
// (server.html) from the tray. Closing every DinePOS window keeps the server running, so other terminals, captain phones
// and kitchen screens carry on; only Quit (after a warning) stops it.
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import { addonsDirOf, AddonWatcher } from './addon-watch.js';
import { ORIGIN } from './protocol.js';
import { connectedDevices, quitWarning, ServerSupervisor, type ServerCommand } from './server-supervisor.js';

/** How to run the server: the installed bundle, or (development and tests) DINEPOS_SERVER_NODE / _ARGS / _CWD. */
export function serverCommand(env: NodeJS.ProcessEnv = process.env, resources = process.resourcesPath, platform: NodeJS.Platform = process.platform): ServerCommand {
  const port = Number(env.DINEPOS_PORT ?? 7420) || 7420;
  // the server's own default (apps/server/src/config.ts): ProgramData on Windows, /Users/Shared on a Mac
  const dataDir = env.DATA_DIR ?? (platform === 'darwin' ? '/Users/Shared/DinePOS' : path.join(env.ProgramData ?? 'C:\\ProgramData', 'DinePOS'));
  const clean: NodeJS.ProcessEnv = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  if (env.DINEPOS_SERVER_NODE) {
    return { node: env.DINEPOS_SERVER_NODE, args: JSON.parse(env.DINEPOS_SERVER_ARGS ?? '[]') as string[], cwd: env.DINEPOS_SERVER_CWD ?? process.cwd(), env: clean, port, dataDir };
  }
  const dir = path.join(resources, 'server');
  // the Node runtime packed beside the server: node.exe on Windows, node (Apple chip or Intel build) in the Mac app
  return { node: path.join(dir, platform === 'win32' ? 'node.exe' : 'node'), args: [path.join(dir, 'server.mjs')], cwd: dir, env: { ...clean, NODE_ENV: 'production' }, port, dataDir };
}

/** A small round tray icon (green running, amber starting, red stopped), drawn here: no image file needed. */
function dot(rgb: [number, number, number]): Electron.NativeImage {
  const size = 32;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 15.5, y - 15.5);
      const a = d <= 13 ? 255 : d <= 14.5 ? Math.round(255 * (14.5 - d) / 1.5) : 0;
      row.set([rgb[0], rgb[1], rgb[2], a], 1 + x * 4);
    }
    rows.push(row);
  }
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
  return nativeImage.createFromBuffer(png);
}

/** The DinePOS logo shipped for the tray (resources/tray-icon.png; build/icon.png when run from source), or null. */
function trayLogo(): Electron.NativeImage | null {
  const file = app.isPackaged ? path.join(process.resourcesPath, 'tray-icon.png') : path.join(app.getAppPath(), 'build', 'icon.png');
  const img = nativeImage.createFromPath(file);
  return img.isEmpty() ? null : img.resize({ width: 32, height: 32, quality: 'best' });
}

/**
 * The tray icon: the DinePOS logo with the server's state as a small dot at its bottom right (green running, amber
 * starting, red stopped) in a white ring. Without the logo file, just the dot.
 */
export function trayIcon(logo: Electron.NativeImage | null, rgb: [number, number, number]): Electron.NativeImage {
  if (!logo) return dot(rgb);
  const { width: w, height: h } = logo.getSize();
  const px = Buffer.from(logo.toBitmap()); // BGRA, premultiplied
  const cx = w - 7.5;
  const cy = h - 7.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > 7.5) continue;
      const [r, g, b] = d <= 5.5 ? rgb : [255, 255, 255];
      const edge = d > 6.5 ? 7.5 - d : 1; // soft outer edge
      const i = (y * w + x) * 4;
      const a = px[i + 3]! / 255;
      const keep = 1 - edge;
      px[i] = Math.round(b * edge + px[i]! * keep);
      px[i + 1] = Math.round(g * edge + px[i + 1]! * keep);
      px[i + 2] = Math.round(r * edge + px[i + 2]! * keep);
      px[i + 3] = Math.round(255 * (edge + a * keep));
    }
  }
  return nativeImage.createFromBitmap(px, { width: w, height: h });
}

export interface ServerHost {
  /** The Server status window (server.html). */
  showStatus(): void;
  /** Asks first (when the server runs here), stops the server and quits DinePOS. */
  quit(): Promise<void>;
  /** True once Quit was confirmed (the app may close). */
  quitting(): boolean;
  /** Stop the server this app owns, and return a way to resume if the installer cannot start. */
  pauseForUpdate(): Promise<(() => Promise<void>) | undefined>;
}

export interface ServerHostOptions {
  devUrl: string | undefined;
  /** Opens (or brings forward) a DinePOS window. */
  openPos(): void;
  /** May this page use the server controls? (DinePOS's own pages only.) */
  trusted(e: IpcMainInvokeEvent): boolean;
  /** Started at Windows start without a window: say where DinePOS went. */
  trayOnly: boolean;
}

/** Called once the app is ready (after the app:// pages are served). */
export function startServerHost(o: ServerHostOptions): ServerHost {
  const command = serverCommand();
  let win: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let quitting = false;
  const logo = trayLogo();
  const icons = { running: trayIcon(logo, [22, 163, 74]), starting: trayIcon(logo, [217, 119, 6]), stopped: trayIcon(logo, [100, 100, 110]) };
  let lastPhase: string | null = null;
  const supervisor: ServerSupervisor = new ServerSupervisor({
    command,
    onChange: () => {
      const phase = supervisor.snapshot().phase;
      // the server reads the add-ons folder as it starts
      if (phase === 'starting' && lastPhase !== 'starting') addons.serverStarted();
      lastPhase = phase;
      tray?.setImage(phase === 'running' || phase === 'external' ? icons.running : phase === 'starting' || phase === 'stopping' ? icons.starting : icons.stopped);
      tray?.setToolTip(`DinePOS: server ${phase === 'external' ? 'running' : phase}`);
    },
  });

  // an add-on installed, updated or removed while the server runs: offer a restart (never forced: a bill may be open)
  const addons = new AddonWatcher({
    dir: addonsDirOf(command),
    onChanged: () => {
      if (supervisor.snapshot().phase !== 'running') return; // not started by this DinePOS: it cannot restart it
      void dialog
        .showMessageBox({
          type: 'info',
          title: 'DinePOS',
          message: 'An add-on was installed, updated or removed.',
          detail: 'Restart the DinePOS server to use it. Terminals pause for a few seconds; bills already saved are safe. During service you can choose Later and restart from the DinePOS icon by the clock.',
          buttons: ['Restart the server now', 'Later'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        .then((r) => {
          if (r.response === 0) void supervisor.restart();
        });
    },
  });

  const showStatus = () => {
    if (!win) {
      win = new BrowserWindow({
        width: 1180,
        height: 820,
        minWidth: 900,
        minHeight: 600,
        title: 'DinePOS Server status',
        backgroundColor: '#f7f4ef',
        autoHideMenuBar: true,
        icon: icons.running,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, preload: path.join(app.getAppPath(), 'dist-electron', 'server-preload.cjs'), devTools: !app.isPackaged },
      });
      win.setMenu(null);
      void win.loadURL(o.devUrl ? `${o.devUrl}/server.html` : `${ORIGIN}/server.html`);
      win.on('closed', () => (win = null));
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const quit = async () => {
    if (quitting) return;
    const s = supervisor.snapshot();
    if (s.phase !== 'stopped' && s.phase !== 'external') {
      const parent = BrowserWindow.getFocusedWindow();
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        buttons: ['Stop the server and quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Quit DinePOS?',
        message: 'Quit DinePOS and stop the outlet server?',
        detail: quitWarning(connectedDevices(s)),
      };
      const r = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
      if (r.response !== 0) return;
    }
    quitting = true;
    await supervisor.stop();
    tray?.destroy();
    tray = null;
    app.quit();
  };

  // the server controls: Settings › This terminal and the Server status window, DinePOS's own pages only
  const guard = (e: IpcMainInvokeEvent) => {
    if (!o.trusted(e)) throw new Error('not a DinePOS page');
  };
  ipcMain.handle('server:snapshot', (e) => {
    guard(e);
    return { ...supervisor.snapshot(), log: supervisor.log(), version: app.getVersion() };
  });
  ipcMain.handle('server:start', (e) => (guard(e), supervisor.start()));
  ipcMain.handle('server:stop', (e) => (guard(e), supervisor.stop()));
  ipcMain.handle('server:restart', (e) => (guard(e), supervisor.restart()));
  ipcMain.handle('server:open-data', (e) => (guard(e), shell.openPath(command.dataDir)));
  ipcMain.handle('server:open-logs', (e) => (guard(e), shell.openPath(path.join(command.dataDir, 'logs'))));
  ipcMain.handle('server:open-terminal', (e) => (guard(e), o.openPos()));
  ipcMain.handle('server:quit', (e) => (guard(e), quit()));

  tray = new Tray(icons.starting);
  tray.setToolTip('DinePOS');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open DinePOS', click: () => o.openPos() },
      { label: 'Server status', click: showStatus },
      { label: 'Restart the server', click: () => void supervisor.restart() },
      { type: 'separator' },
      { label: 'Quit DinePOS (stops the server)', click: () => void quit() },
    ]),
  );
  tray.on('click', () => o.openPos());
  if (o.trayOnly && process.platform === 'win32') {
    tray.displayBalloon({ title: 'DinePOS is running', content: 'The outlet server runs in the background. Click the DinePOS icon by the clock to open DinePOS.', noSound: true });
  }

  void (async () => {
    await supervisor.start();
    addons.start();
    setInterval(() => void supervisor.poll(), 3000).unref();
    void supervisor.poll();
  })();

  return {
    showStatus, quit, quitting: () => quitting,
    async pauseForUpdate() {
      const phase = supervisor.snapshot().phase;
      if (phase === 'stopped' || phase === 'external') return;
      await supervisor.stop();
      return () => supervisor.start();
    },
  };
}
