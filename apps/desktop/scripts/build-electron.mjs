// Bundles the Electron main process (electron/*.ts) to dist-electron/main.js (ESM).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const update = process.env.DINEPOS_UPDATE_ORIGIN ? new URL(process.env.DINEPOS_UPDATE_ORIGIN) : null;
if (update && (update.protocol !== 'https:' || update.username || update.password)) throw new Error('The desktop update origin must use HTTPS.');
await build({
  absWorkingDir: root,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  ...(update ? { define: { __DINEPOS_UPDATE_ORIGIN__: JSON.stringify(update.origin) } } : {}),
  external: ['electron'],
  sourcemap: true,
  logLevel: 'warning',
});
// The preloads of the DinePOS window and the Server status window (a sandboxed preload must be CommonJS; only electron
// is required).
for (const name of ['pos-preload', 'server-preload']) {
  await build({
    absWorkingDir: root,
    entryPoints: [`electron/${name}.ts`],
    outfile: `dist-electron/${name}.cjs`,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'warning',
  });
}
console.warn('built dist-electron/main.js, pos-preload.cjs and server-preload.cjs');
