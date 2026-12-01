// Runs the kitchen app from source (the same maximised window; the close button does not ask).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const electron = createRequire(import.meta.url)('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // VS Code's terminal sets it; Electron would then behave as plain Node
spawn(electron, ['.'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env, stdio: 'inherit' });
