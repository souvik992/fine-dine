// Is this PC the main computer (the one that runs the outlet server)? P2-17: then DinePOS itself runs the server.
// - Windows: the installer's "Install as master" (HKLM\Software\DinePOS, value Master = "1").
// - Mac (no installer script): Server › "This Mac is the main computer", a marker file in this app's profile.
// - Development and tests: DINEPOS_MAIN_COMPUTER=1 or 0 decides.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** `reg query` output → true when it shows Master = "1". */
export function parseRegMaster(stdout: string): boolean {
  return /^\s*Master\s+REG_SZ\s+1\s*$/m.test(stdout);
}

function windowsMaster(): boolean {
  // the installer is a 32-bit program: its value may sit in either registry view
  for (const view of ['/reg:64', '/reg:32']) {
    try {
      const out = execFileSync('reg.exe', ['query', 'HKLM\\Software\\DinePOS', '/v', 'Master', view], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (parseRegMaster(out)) return true;
    } catch {
      // no such key in this view (a terminal, or never installed)
    }
  }
  return false;
}

const macFlag = (userData: string) => path.join(userData, 'main-computer');

export interface MainComputerInput {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** This app's profile folder (the Mac marker lives there). */
  userData: string;
  /** Windows registry reader (tests pass their own). */
  readWindows?: () => boolean;
}

export function isMainComputer({ env = process.env, platform = process.platform, userData, readWindows = windowsMaster }: MainComputerInput): boolean {
  const forced = env.DINEPOS_MAIN_COMPUTER;
  if (forced === '1' || forced === '0') return forced === '1';
  if (platform === 'win32') return readWindows();
  if (platform === 'darwin') return existsSync(macFlag(userData));
  return false;
}

/** The Mac menu's switch. */
export function setMacMainComputer(userData: string, on: boolean): void {
  if (on) writeFileSync(macFlag(userData), 'This Mac runs the DinePOS outlet server.\n');
  else rmSync(macFlag(userData), { force: true });
}

/** How DinePOS was started. `--tray` (Windows start): only the server, in the tray. `--server`: older shortcuts, same. */
export interface StartMode {
  /** Open a DinePOS window now. */
  window: boolean;
  /** Open the server status (support, tests). */
  status: boolean;
  /** Run the server even if this PC is not marked as the main computer (an older "DinePOS Server" shortcut). */
  forceServer: boolean;
}

export function startMode(argv: readonly string[]): StartMode {
  const server = argv.includes('--server');
  const tray = server || argv.includes('--tray');
  return { window: !tray, status: argv.includes('--show'), forceServer: server };
}
