import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, type BrowserWindow } from 'electron';
import { newerVersion, UPDATE_ORIGIN, UPDATE_PATH, verifiedUpdate, type UpdateRelease } from './update-manifest.js';

const CHECK_INTERVAL = 15 * 60_000;
const RETRY_INTERVAL = 30_000;
const CACHE_FILE = 'DinePOS-Update.exe';

/** Stream the signed package into a private app directory, with a hard byte limit and no redirects. */
export async function downloadUpdate(
  release: UpdateRelease,
  destination: string,
  request = fetch,
  progress?: (received: number) => void,
  cancel?: AbortSignal,
): Promise<void> {
  const timeout = AbortSignal.timeout(15 * 60_000);
  const response = await request(`${UPDATE_ORIGIN}${UPDATE_PATH}/${release.version}/installer`, {
    redirect: 'error', signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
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
      progress?.(size);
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

/** What a DinePOS window shows: a newer release on offer, release notes of the version just installed, an update under way. */
export interface UpdateStatus {
  installed: string;
  mainComputer: boolean;
  available: { version: string; notes: string; size: number } | null;
  justInstalled: { version: string; notes: string } | null;
  progress: UpdateProgress | null;
}

export type UpdateProgress =
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'verifying' | 'installing' }
  | { phase: 'failed'; message: string };

interface UpdateState {
  /** the release being installed: its notes are shown once it is the running version */
  pending?: UpdateRelease;
}

/**
 * The DinePOS update for all local POS windows (docs: in-app updates). It checks the signed feed every 15 minutes; the
 * windows decide when to offer it (day start, day end) in their own pop-up, and "Later" only closes the pop-up, so the
 * update is offered again at the next day start or day end. Installing downloads with progress sent to every window,
 * checks the signature's size and SHA-256, then hands over to the installer (DinePOS restarts by itself).
 */
export class DesktopUpdate {
  private readonly windows = new Set<BrowserWindow>();
  private state: UpdateState = {};
  private release: UpdateRelease | null = null;
  private progress: UpdateProgress | null = null;
  private running: Promise<void> | null = null;
  private cancel: AbortController | null = null;
  private readonly dir: string;
  private readonly file: string;

  constructor(private readonly options: { mainComputer(): boolean; install(file: string): Promise<boolean>; request?: typeof fetch }) {
    this.dir = path.join(app.getPath('userData'), 'desktop-update');
    this.file = path.join(this.dir, 'state.json');
  }

  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as UpdateState | null;
      const pending = verifiedUpdate(value?.pending);
      this.state = pending ? { pending } : {};
    } catch { /* no update state yet */ }
    await unlink(path.join(this.dir, CACHE_FILE)).catch(() => undefined);
    await this.check();
    setInterval(() => void this.check(), CHECK_INTERVAL).unref();
  }

  addWindow(window: BrowserWindow): void {
    this.windows.add(window);
    window.on('closed', () => this.windows.delete(window));
  }

  status(): UpdateStatus {
    const installed = app.getVersion();
    const r = this.release && newerVersion(this.release.version, installed) ? this.release : null;
    const p = this.state.pending?.version === installed ? this.state.pending : null;
    return {
      installed,
      mainComputer: this.options.mainComputer(),
      available: r ? { version: r.version, notes: r.notes, size: r.size } : null,
      justInstalled: p ? { version: p.version, notes: p.notes } : null,
      progress: this.progress,
    };
  }

  /** The release notes were seen: not shown again. */
  async notesSeen(): Promise<void> {
    if (this.state.pending) await this.save({});
  }

  /** Stop a download under way (nothing is installed). */
  stop(): void {
    if (this.progress?.phase === 'downloading') this.cancel?.abort();
  }

  /** Download, check and install the release on offer; one at a time, whichever window asked. */
  install(): Promise<void> {
    this.running ??= this.run().finally(() => { this.running = null; });
    return this.running;
  }

  private async check(): Promise<void> {
    const request = this.options.request ?? fetch;
    try {
      const response = await request(`${UPDATE_ORIGIN}${UPDATE_PATH}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok || Number(response.headers.get('content-length')) > 16 * 1024) {
        await response.body?.cancel();
        throw new Error('The update feed is unavailable.');
      }
      this.release = response.status === 204 ? null : verifiedUpdate(await response.json());
    } catch {
      /* keep what is known; the next check tries again */
      if (!this.release) setTimeout(() => void this.check(), RETRY_INTERVAL).unref();
    }
  }

  private async save(state: UpdateState): Promise<void> {
    await writeFile(`${this.file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    await rename(`${this.file}.tmp`, this.file);
    this.state = state;
  }

  private lastSent = 0;
  private report(progress: UpdateProgress | null, force = true): void {
    this.progress = progress;
    const now = Date.now();
    if (!force && now - this.lastSent < 120) return;
    this.lastSent = now;
    for (const window of this.windows) {
      if (window.isDestroyed()) continue;
      window.webContents.send('desktop:update-progress', progress);
      if (progress?.phase === 'downloading') window.setProgressBar(progress.total ? progress.received / progress.total : 2);
      else if (progress?.phase === 'verifying' || progress?.phase === 'installing') window.setProgressBar(2);
      else window.setProgressBar(-1);
    }
  }

  private async run(): Promise<void> {
    const release = this.release;
    if (!release || !newerVersion(release.version, app.getVersion())) return;
    const file = path.join(this.dir, CACHE_FILE);
    const cancel = new AbortController();
    this.cancel = cancel;
    let started = false;
    await unlink(file).catch(() => undefined);
    this.report({ phase: 'downloading', received: 0, total: release.size });
    try {
      await downloadUpdate(release, file, this.options.request, (received) => this.report({ phase: 'downloading', received, total: release.size }, received === release.size), cancel.signal);
      this.report({ phase: 'verifying' });
      await this.save({ pending: release });
      this.report({ phase: 'installing' });
      started = await this.options.install(file);
      if (!started) throw new Error('The installer did not start.');
    } catch (error) {
      if (cancel.signal.aborted) {
        this.report(null);
      } else {
        console.warn('DinePOS update:', error instanceof Error ? error.message : String(error));
        this.report({ phase: 'failed', message: 'The update could not be installed. You can keep using DinePOS; it is offered again at the next day start or day end.' });
      }
      await this.save({}).catch(() => undefined);
    } finally {
      this.cancel = null;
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
