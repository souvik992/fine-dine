import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { DesktopUpdate, downloadUpdate } from './desktop-update.js';
import * as manifest from './update-manifest.js';

const electron = vi.hoisted(() => ({
  app: { getPath: vi.fn<() => string>(), getVersion: vi.fn<() => string>() },
  BrowserWindow: { getFocusedWindow: () => null },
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

it('offers a newer release to the windows, installs it with progress, and shows its notes once installed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dinepos-update-state-'));
  const updateDir = path.join(dir, 'desktop-update');
  const file = path.join(updateDir, 'state.json');
  const sent: unknown[] = [];
  const window = Object.assign(new EventEmitter(), {
    webContents: { send: (_channel: string, progress: unknown) => sent.push(progress) },
    isDestroyed: () => false,
    setProgressBar: vi.fn(),
  }) as unknown as BrowserWindow;
  const request = vi.fn<typeof fetch>((url) => Promise.resolve((url instanceof Request ? url.url : url.toString()).endsWith('/installer')
    ? new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
    : Response.json(signed)));
  const verify = vi.spyOn(manifest, 'verifiedUpdate').mockImplementation((value) => verifiedUpdate(value, key));
  electron.app.getPath.mockReturnValue(dir);
  electron.app.getVersion.mockReturnValue('0.1.19');
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const install = vi.fn((installer: string) => readFile(installer).then((b) => b.equals(bytes)));
    const updater = new DesktopUpdate({ mainComputer: () => true, install, request });
    updater.addWindow(window);
    await updater.start();
    expect(updater.status()).toMatchObject({
      installed: '0.1.19', mainComputer: true, progress: null, justInstalled: null,
      available: { version: '0.1.20', notes: signed.notes, size: bytes.length },
    });
    await updater.install();
    expect(install).toHaveBeenCalledOnce();
    await expect(install.mock.results[0]?.value).resolves.toBe(true);
    expect(sent[0]).toEqual({ phase: 'downloading', received: 0, total: bytes.length });
    expect(sent).toContainEqual({ phase: 'downloading', received: bytes.length, total: bytes.length });
    expect(sent.slice(-2)).toEqual([{ phase: 'verifying' }, { phase: 'installing' }]);
    expect(await readFile(file, 'utf8')).toContain('"version":"0.1.20"');

    // the next start is the new version: its notes are offered once
    electron.app.getVersion.mockReturnValue(signed.version);
    const restarted = new DesktopUpdate({ mainComputer: () => false, install, request });
    await restarted.start();
    expect(restarted.status()).toMatchObject({ available: null, justInstalled: { version: '0.1.20', notes: signed.notes } });
    await restarted.notesSeen();
    expect(restarted.status().justInstalled).toBeNull();
    expect(await readFile(file, 'utf8')).toBe('{}');

    // an installer that does not start: the windows hear it failed and nothing is kept
    electron.app.getVersion.mockReturnValue('0.1.19');
    sent.length = 0;
    const failing = new DesktopUpdate({ mainComputer: () => false, install: () => Promise.resolve(false), request });
    failing.addWindow(window);
    await failing.start();
    await failing.install();
    expect(sent.at(-1)).toMatchObject({ phase: 'failed' });
    expect(failing.status().progress).toMatchObject({ phase: 'failed' });
    expect(await readFile(file, 'utf8')).toBe('{}');
  } finally {
    vi.useRealTimers();
    verify.mockRestore();
    await unlink(path.join(updateDir, 'DinePOS-Update.exe')).catch(() => undefined);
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
