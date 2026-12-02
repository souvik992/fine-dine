import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isMainComputer, parseRegMaster, setMacMainComputer, startMode } from './main-computer.js';

// P2-17: one DinePOS app; on the main computer it also runs the outlet server.
let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe('main computer', () => {
  it('Windows: the installer’s "Install as master" (HKLM\\Software\\DinePOS Master = 1)', () => {
    const out = '\r\nHKEY_LOCAL_MACHINE\\Software\\DinePOS\r\n    Master    REG_SZ    1\r\n\r\n';
    expect(parseRegMaster(out)).toBe(true);
    expect(parseRegMaster(out.replace('REG_SZ    1', 'REG_SZ    0'))).toBe(false);
    expect(parseRegMaster('')).toBe(false);
    expect(isMainComputer({ platform: 'win32', env: {}, userData: 'x', readWindows: () => true })).toBe(true);
    expect(isMainComputer({ platform: 'win32', env: {}, userData: 'x', readWindows: () => false })).toBe(false);
  });

  it('Mac: the Server menu’s marker in the profile', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'dinepos-main-'));
    expect(isMainComputer({ platform: 'darwin', env: {}, userData: dir })).toBe(false);
    setMacMainComputer(dir, true);
    expect(isMainComputer({ platform: 'darwin', env: {}, userData: dir })).toBe(true);
    setMacMainComputer(dir, false);
    expect(existsSync(path.join(dir, 'main-computer'))).toBe(false);
    expect(isMainComputer({ platform: 'darwin', env: {}, userData: dir })).toBe(false);
  });

  it('DINEPOS_MAIN_COMPUTER decides in development and tests', () => {
    expect(isMainComputer({ platform: 'win32', env: { DINEPOS_MAIN_COMPUTER: '1' }, userData: 'x', readWindows: () => false })).toBe(true);
    expect(isMainComputer({ platform: 'win32', env: { DINEPOS_MAIN_COMPUTER: '0' }, userData: 'x', readWindows: () => true })).toBe(false);
    expect(isMainComputer({ platform: 'linux', env: {}, userData: 'x' })).toBe(false);
  });
});

describe('how DinePOS starts', () => {
  it('opened by a person: a DinePOS window', () => {
    expect(startMode(['DinePOS.exe'])).toEqual({ window: true, status: false, forceServer: false });
  });

  it('at Windows start (--tray): only the server, by the clock', () => {
    expect(startMode(['DinePOS.exe', '--tray'])).toEqual({ window: false, status: false, forceServer: false });
  });

  it('an older "DinePOS Server" shortcut (--server, --minimized): the server by the clock, even before the next install', () => {
    expect(startMode(['DinePOS.exe', '--server'])).toEqual({ window: false, status: false, forceServer: true });
    expect(startMode(['DinePOS.exe', '--server', '--minimized'])).toEqual({ window: false, status: false, forceServer: true });
  });

  it('--show opens the server status too (support, tests)', () => {
    expect(startMode(['DinePOS.exe', '--server', '--show']).status).toBe(true);
  });
});
