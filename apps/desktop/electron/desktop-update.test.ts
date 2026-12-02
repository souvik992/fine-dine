import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, unlink, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { expect, it, vi } from 'vitest';
import { DesktopUpdate, downloadUpdate } from './desktop-update.js';
import * as manifest from './update-manifest.js';

const electron = vi.hoisted(() => ({
  app: { getPath: vi.fn<() => string>(), getVersion: vi.fn<() => string>() },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: vi.fn<(parent: BrowserWindow, options: MessageBoxOptions) => Promise<{ response: number }>>() },
}));
vi.mock('electron', () => electron);

const { newerVersion, updatePayload, verifiedUpdate } = manifest;

const bytes = Buffer.from('test installer');
const release = {
  version: '0.1.20', size: bytes.length, notes: 'Updated the terminal.',
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const keys = generateKeyPairSync('ed25519');
const key = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const signed = { ...release, signature: sign(null, Buffer.from(updatePayload(release)), keys.privateKey).toString('base64') };

it('only offers higher stable versions and refuses a changed or unsigned release', () => {
  expect(newerVersion('0.1.10', '0.1.9')).toBe(true);
  expect(newerVersion('0.1.9', '0.1.10')).toBe(false);
  expect(newerVersion('0.1.10', '0.1.10')).toBe(false);
  expect(newerVersion('0.1.11-beta.1', '0.1.10')).toBe(false);
  expect(verifiedUpdate(signed, key)).toEqual(signed);
  expect(verifiedUpdate({ ...signed, notes: 'Replaced notes' }, key)).toBeNull();
  expect(verifiedUpdate({ ...signed, sha256: '0'.repeat(64) }, key)).toBeNull();
  expect(verifiedUpdate(release, key)).toBeNull();
  expect(verifiedUpdate(signed)).toBeNull();
});

it('shows the update only when all windows are signed out, and closes release notes once', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dinepos-update-state-'));
  const updateDir = path.join(dir, 'desktop-update');
  const file = path.join(updateDir, 'state.json');
  const first = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), isVisible: () => true }) as unknown as BrowserWindow;
  const second = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), isVisible: () => true }) as unknown as BrowserWindow;
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(signed)));
  const verify = vi.spyOn(manifest, 'verifiedUpdate').mockImplementation((value) => verifiedUpdate(value, key));
  electron.app.getPath.mockReturnValue(dir);
  electron.app.getVersion.mockReturnValue('0.1.19');
  electron.dialog.showMessageBox.mockResolvedValue({ response: 1 });
  vi.stubGlobal('fetch', fetchMock);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const updater = new DesktopUpdate({ mainComputer: () => false, install: () => Promise.resolve(false) });
    updater.addWindow(first);
    updater.addWindow(second);
    await updater.start();
    updater.session(first, false);
    updater.session(second, true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    updater.session(second, false);
    await vi.waitFor(() => expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce());
    expect(electron.dialog.showMessageBox.mock.lastCall?.[1]).toMatchObject({
      buttons: ['Update now', 'Later'],
      detail: expect.stringContaining('0.1.19\nNew version  0.1.20') as unknown,
    });
    await vi.waitFor(async () => expect(await readFile(file, 'utf8')).toContain('"deferredVersion":"0.1.20"'));
    updater.session(first, false);
    expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce();

    await mkdir(updateDir, { recursive: true });
    await writeFile(file, JSON.stringify({ pending: signed }));
    electron.app.getVersion.mockReturnValue(signed.version);
    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    const restarted = new DesktopUpdate({ mainComputer: () => false, install: () => Promise.resolve(false) });
    restarted.addWindow(first);
    await restarted.start();
    restarted.session(first, false);
    await vi.waitFor(() => expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2));
    expect(electron.dialog.showMessageBox.mock.lastCall?.[1]).toMatchObject({
      message: 'DinePOS 0.1.20 is installed', detail: signed.notes, buttons: ['Close'],
    });
    await vi.waitFor(async () => expect(await readFile(file, 'utf8')).toBe('{}'));
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    verify.mockRestore();
    await unlink(file).catch(() => undefined);
    await rmdir(updateDir);
    await rmdir(dir);
  }
});

it('keeps the verified installer and removes a damaged or oversized download', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dinepos-update-'));
  const file = path.join(dir, 'test.exe');
  const respond = (body: string) => vi.fn<typeof fetch>(() => Promise.resolve(new Response(body, {
    headers: { 'content-length': String(bytes.length) },
  })));
  try {
    const request = respond(bytes.toString());
    await downloadUpdate(signed, file, request);
    expect(await readFile(file)).toEqual(bytes);
    expect(request.mock.calls[0]?.[0]).toBe(`${manifest.UPDATE_ORIGIN}/v1/desktop-updates/windows-x64/0.1.20/installer`);
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
    await unlink(file);

    await expect(downloadUpdate(signed, file, respond('x'.repeat(bytes.length)))).rejects.toThrow(/signed release/);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(downloadUpdate(signed, file, respond('x'.repeat(bytes.length + 1)))).rejects.toThrow(/signed size/);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await unlink(file).catch(() => undefined);
    await rmdir(dir);
  }
});
