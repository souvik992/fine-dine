import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, BrowserWindow, dialog, type MessageBoxOptions } from 'electron';
import { newerVersion, UPDATE_ORIGIN, UPDATE_PATH, verifiedUpdate, type UpdateRelease } from './update-manifest.js';

const CHECK_INTERVAL = 15 * 60_000;
const RETRY_INTERVAL = 30_000;
const REMIND_AFTER = 24 * 60 * 60_000;
const CACHE_FILE = 'DinePOS-Update.exe';

/** Stream the signed package into a private app directory, with a hard byte limit and no redirects. */
export async function downloadUpdate(release: UpdateRelease, destination: string, request = fetch): Promise<void> {
  const response = await request(`${UPDATE_ORIGIN}${UPDATE_PATH}/${release.version}/installer`, {
    redirect: 'error', signal: AbortSignal.timeout(15 * 60_000),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) !== release.size) {
    await response.body?.cancel();
    throw new Error('The release download is unavailable.');
  }
  const hash = createHash('sha256');
  let size = 0;
  const validate = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > release.size) return callback(new Error('The download exceeds its signed size.'));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), validate, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    if (size !== release.size || hash.digest('hex') !== release.sha256) throw new Error('The installer did not match the signed release.');
  } catch (e) {
    await unlink(destination).catch(() => undefined);
    throw e;
  }
}

interface UpdateState {
  deferredVersion?: string;
  remindAt?: number;
  pending?: UpdateRelease;
}

/** One coordinator for all local POS windows. A window is busy until its renderer reports it is signed out. */
export class DesktopUpdate {
  private readonly windows = new Map<BrowserWindow, boolean>();
  private state: UpdateState = {};
  private release: UpdateRelease | null = null;
  private ready = false;
  private presenting = false;
  private prompt: AbortController | undefined;
  private checking = false;
  private nextCheckAt = 0;
  private readonly dir: string;
  private readonly file: string;

  constructor(private readonly options: { mainComputer(): boolean; install(file: string, stillSignedOut: () => boolean): Promise<boolean> }) {
    this.dir = path.join(app.getPath('userData'), 'desktop-update');
    this.file = path.join(this.dir, 'state.json');
  }

  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as UpdateState | null;
      this.state = {
        deferredVersion: value?.deferredVersion,
        remindAt: value?.remindAt,
        pending: verifiedUpdate(value?.pending) ?? undefined,
      };
    } catch { /* no update state yet */ }
    await unlink(path.join(this.dir, CACHE_FILE)).catch(() => undefined);
    this.ready = true;
    this.wake();
    setInterval(() => this.wake(), RETRY_INTERVAL).unref();
  }

  addWindow(window: BrowserWindow): void {
    this.windows.set(window, true);
    this.prompt?.abort();
    window.webContents.on('did-start-navigation', (navigation) => {
      if (navigation.isMainFrame && !navigation.isSameDocument) this.session(window, true);
    });
    window.on('closed', () => {
      this.windows.delete(window);
      this.wake();
    });
  }

  session(window: BrowserWindow, signedIn: boolean): void {
    if (!this.windows.has(window)) return;
    this.windows.set(window, signedIn);
    if (signedIn) this.prompt?.abort();
    this.wake();
  }

  private eligible(): BrowserWindow | undefined {
    if (!this.windows.size || [...this.windows.values()].some(Boolean)) return;
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && this.windows.has(focused)) return focused;
    return [...this.windows.keys()].find((window) => window.isVisible());
  }

  private async save(state: UpdateState): Promise<void> {
    await writeFile(`${this.file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    await rename(`${this.file}.tmp`, this.file);
    this.state = state;
  }

  private wake(): void {
    if (!this.ready) return;
    if (!this.checking && Date.now() >= this.nextCheckAt) {
      this.checking = true;
      void this.check().finally(() => {
        this.checking = false;
        this.present();
      });
    }
    this.present();
  }

  private async check(): Promise<void> {
    try {
      const response = await fetch(`${UPDATE_ORIGIN}${UPDATE_PATH}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok || Number(response.headers.get('content-length')) > 16 * 1024) {
        await response.body?.cancel();
        throw new Error('The update feed is unavailable.');
      }
      this.release = response.status === 204 ? null : verifiedUpdate(await response.json());
      this.nextCheckAt = Date.now() + CHECK_INTERVAL;
    } catch {
      this.release = null;
      this.nextCheckAt = Date.now() + RETRY_INTERVAL;
    }
  }

  private present(): void {
    if (this.presenting || !this.eligible() || (this.checking && this.state.pending?.version !== app.getVersion())) return;
    this.presenting = true;
    void this.offer().catch((error: unknown) => {
      console.warn('DinePOS update:', error instanceof Error ? error.message : String(error));
    }).finally(() => { this.presenting = false; });
  }

  private async show(parent: BrowserWindow, options: MessageBoxOptions): Promise<number | undefined> {
    const prompt = new AbortController();
    this.prompt = prompt;
    const close = () => prompt.abort();
    parent.once('closed', close);
    try {
      const { response } = await dialog.showMessageBox(parent, { ...options, signal: prompt.signal });
      return prompt.signal.aborted ? undefined : response;
    } finally {
      parent.removeListener('closed', close);
      this.prompt = undefined;
    }
  }

  private async offer(): Promise<void> {
    const installed = app.getVersion();
    const before = this.eligible();
    if (!before) return;
    const installedRelease = this.state.pending;
    if (installedRelease?.version === installed) {
      const closed = await this.show(before, {
        title: 'Release notes', message: `DinePOS ${installed} is installed`, detail: installedRelease.notes,
        buttons: ['Close'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (closed === undefined) return;
      await this.save({ ...this.state, pending: undefined });
    }
    const release = this.release;
    const parent = this.eligible();
    if (!parent || this.checking || !release || !newerVersion(release.version, installed)
      || (this.state.deferredVersion === release.version && (this.state.remindAt ?? 0) > Date.now())) return;
    const response = await this.show(parent, {
      type: 'info', title: 'DinePOS update', message: 'An update is available',
      detail: `Installed version  ${installed}\nNew version  ${release.version}\n\n${this.options.mainComputer() ? 'The outlet server will restart. Connected terminals will pause during the update.' : 'DinePOS will restart after installing the update.'}`,
      buttons: ['Update now', 'Later'], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (response === undefined) return;
    if (response !== 0) {
      await this.save({ ...this.state, deferredVersion: release.version, remindAt: Date.now() + REMIND_AFTER });
      return;
    }
    if (!this.eligible()) return;
    const file = path.join(this.dir, CACHE_FILE);
    let started = false;
    parent.setProgressBar(2);
    try {
      await downloadUpdate(release, file);
      if (!this.eligible()) return;
      await this.save({ ...this.state, pending: release });
      started = await this.options.install(file, () => Boolean(this.eligible()));
    } catch (error) {
      console.warn('DinePOS update install:', error instanceof Error ? error.message : String(error));
      const window = this.eligible();
      if (window) {
        await this.show(window, {
          type: 'error', title: 'DinePOS update', message: 'DinePOS could not start the update',
          detail: 'You can keep using DinePOS. The update will be offered again later.', buttons: ['Close'], noLink: true,
        });
      }
      await this.save({ ...this.state, deferredVersion: release.version, remindAt: Date.now() + CHECK_INTERVAL });
    } finally {
      if (!parent.isDestroyed()) parent.setProgressBar(-1);
      if (!started) await unlink(file).catch(() => undefined);
    }
  }
}

export function launchWindowsUpdate(file: string): Promise<void> {
  const helper = path.join(process.resourcesPath, 'elevate.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [file, '/S', '--updated', '--force-run', '/allusers'], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
