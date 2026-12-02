// P8-11: builds the Windows installers on this PC and uploads them to DinePOS Cloud, which offers them in the customer
// portal (Client area > Downloads). CI only tests; installers are built here.
//
//   npm run release                 build DinePOS, Table QR, DinePOS Kitchen (KDS), the Captain APK and DinePOS for Android, then upload them
//   npm run release -- --no-build   upload the installers already built (the newest version of each)
//   npm run release -- --only dinepos   (or --only tableqr, --only edc, --only kitchen, --only captain, --only android)
//   npm run release -- --only dinepos --update-notes release-notes.txt   publish an in-app Windows update as well
//   npm run release -- --allow-dirty    build even with uncommitted changes (not recommended)
//
// Where to upload: %USERPROFILE%\.dinepos\release.json  {"hubUrl": "https://cloud.example.com", "adminKey": "..."}
// (or DINEPOS_HUB_URL and DINEPOS_HUB_ADMIN_KEY). Never in the repository: the admin key runs the whole cloud.
// Table QR is signed with %USERPROFILE%\.dinepos\addon-signing\private.pem (or DINEPOS_ADDON_SIGNING_KEY); without the
// key it is skipped. Each file is sent with its SHA-256; the cloud keeps it only if the bytes match.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const publishUpdate = flag('--update-notes');

const ITEMS = [
  { id: 'dinepos', name: 'DinePOS', dir: path.join(repo, 'apps', 'desktop', 'release'), file: /^DinePOS-Setup-(.+)\.exe$/, build: ['run', 'dist', '-w', '@dinepos/desktop'] },
  {
    id: 'dinepos-tableqr', name: 'Table QR', dir: path.join(repo, 'addons', 'dist', 'installers'), file: /^DinePOS-TableQR-Setup-(.+)\.exe$/,
    build: ['run', 'installer', '-w', '@dinepos/addon-tableqr'],
    needs: () => process.env.DINEPOS_ADDON_SIGNING_KEY ?? path.join(homedir(), '.dinepos', 'addon-signing', 'private.pem'),
  },
  {
    id: 'dinepos-edc', name: 'Payment machines', dir: path.join(repo, 'addons', 'dist', 'installers'), file: /^DinePOS-PaymentMachines-Setup-(.+)\.exe$/,
    build: ['run', 'installer', '-w', '@dinepos/addon-edc'],
    needs: () => process.env.DINEPOS_ADDON_SIGNING_KEY ?? path.join(homedir(), '.dinepos', 'addon-signing', 'private.pem'),
  },
  // the kitchen display (KDS) for a kitchen PC: apps/kitchen
  { id: 'dinepos-kitchen', name: 'DinePOS Kitchen (KDS)', dir: path.join(repo, 'apps', 'kitchen', 'release'), file: /^DinePOS-Kitchen-Setup-(.+)\.exe$/, build: ['run', 'dist', '-w', '@dinepos/kitchen'] },
  // the captain app for waiters' Android phones: apps/captain-android (needs Android Studio's JDK and SDK; signed with its keystore)
  {
    id: 'dinepos-captain', name: 'DinePOS Captain (Android)', dir: path.join(repo, 'apps', 'captain-android', 'release'), file: /^DinePOS-Captain-(.+)\.apk$/,
    build: ['run', 'apk', '-w', '@dinepos/captain-android'], needs: () => path.join(repo, 'apps', 'captain-android', 'keystore.properties'),
  },
  // DinePOS for Android, the whole outlet on a phone, tablet or POS machine: apps/android (signed with the captain app's key).
  // One build makes both: 64-bit for most devices, 32-bit for older POS machines.
  {
    id: 'dinepos-android', name: 'DinePOS for Android (64-bit)', dir: path.join(repo, 'apps', 'android', 'release'), file: /^DinePOS-(\d+\.\d+\.\d+)-arm64-v8a-release\.apk$/,
    build: ['run', 'apk', '-w', '@dinepos/android'], needs: () => path.join(repo, 'apps', 'captain-android', 'keystore.properties'),
  },
  {
    id: 'dinepos-android-32', name: 'DinePOS for Android (32-bit)', dir: path.join(repo, 'apps', 'android', 'release'), file: /^DinePOS-(\d+\.\d+\.\d+)-armeabi-v7a-release\.apk$/,
    builtWith: 'dinepos-android', needs: () => path.join(repo, 'apps', 'captain-android', 'keystore.properties'),
  },
].filter((i) => !only || [i.id, i.builtWith].some((x) => x === only || x === `dinepos-${only}`));
if (!ITEMS.length) fail('--only must be dinepos, tableqr, edc, kitchen, captain or android');

function fail(msg) { console.error(`\n✖ ${msg}\n`); process.exit(1); }

function target() {
  let cfg = {};
  const file = path.join(homedir(), '.dinepos', 'release.json');
  if (existsSync(file)) {
    // a BOM (PowerShell 5.1's Set-Content -Encoding utf8 writes one) is not JSON; trimStart() drops it
    try { cfg = JSON.parse(readFileSync(file, 'utf8').trimStart()); } catch (e) { fail(`${file} is not valid JSON (${e.message}).`); }
  }
  const hubUrl = (process.env.DINEPOS_HUB_URL ?? cfg.hubUrl ?? '').replace(/\/+$/, '');
  const adminKey = process.env.DINEPOS_HUB_ADMIN_KEY ?? cfg.adminKey ?? '';
  if (!hubUrl || !adminKey) {
    fail(`Say where to upload. Create ${file} with:\n  {"hubUrl": "https://<your DinePOS Cloud address>", "adminKey": "<HUB_ADMIN_KEY of that server>"}`);
  }
  if (!/^https:\/\//.test(hubUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(hubUrl)) fail('hubUrl must be https:// (the admin key must not travel unencrypted).');
  return { hubUrl, adminKey };
}

/** The newest installer in a folder (by its file's time). */
function newest(item) {
  if (!existsSync(item.dir)) return null;
  const files = readdirSync(item.dir).filter((f) => item.file.test(f)).map((f) => ({ f, t: statSync(path.join(item.dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  return files[0] ? path.join(item.dir, files[0].f) : null;
}

const sha256 = (file) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

function updateSigning() {
  if (!publishUpdate) return null;
  if (!ITEMS.some((item) => item.id === 'dinepos')) fail('--update-notes requires a DinePOS desktop release.');
  const notesFile = args[args.indexOf('--update-notes') + 1];
  if (!notesFile || !existsSync(notesFile)) fail('Pass the release notes file after --update-notes.');
  const notes = readFileSync(notesFile, 'utf8').trim();
  if (!notes || notes.length > 1800) fail('Release notes must contain 1–1800 characters.');
  const keyFile = process.env.DINEPOS_ADDON_SIGNING_KEY ?? path.join(homedir(), '.dinepos', 'addon-signing', 'private.pem');
  if (!existsSync(keyFile)) fail('The DinePOS release signing key is unavailable.');
  const key = createPrivateKey(readFileSync(keyFile));
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  if (publicKey !== 'MCowBQYDK2VwAyEAkQhyHnqHIgHhqo+ACpcY1iia+fwdbqVNO3VUvv82GwQ=') {
    fail('The release signing key does not match the public key trusted by DinePOS.');
  }
  return { key, notes };
}

async function publishDesktopUpdate({ hubUrl, adminKey }, { key, notes }, version, size, sha256) {
  if (!/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(version) || size < 1 || size > 500_000_000) {
    throw new Error('Windows updates require a stable version and an installer up to 500 MB.');
  }
  const payload = JSON.stringify(['dinepos-desktop-update-v1', 'windows-x64', version, size, sha256, notes]);
  const signature = sign(null, Buffer.from(payload), key).toString('base64');
  const response = await fetch(`${hubUrl}/v1/admin/desktop-updates/windows-x64`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-admin-key': adminKey },
    body: JSON.stringify({ version, size, sha256, notes, signature }), signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Installer uploaded, but publishing the Windows update failed (HTTP ${response.status}).`);
  await response.body?.cancel();
  console.warn(`DinePOS ${version} is available for in-app Windows updates.`);
}

/** PUT the file to the cloud, with progress. */
async function upload({ hubUrl, adminKey }, item, file, size, hash) {
  const name = path.basename(file);
  const url = new URL(`${hubUrl}/v1/admin/downloads/${item.id}/${encodeURIComponent(name)}`);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'content-length': size, 'x-content-sha256': hash, 'x-admin-key': adminKey },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        process.stdout.write('\n');
        let body = null;
        try { body = JSON.parse(text); } catch { /* not JSON */ }
        if (res.statusCode === 200) resolve(body.file);
        else reject(new Error(`${res.statusCode}: ${body?.error?.message ?? text.slice(0, 200)}`));
      });
    });
    req.on('error', reject);
    let sent = 0, last = 0;
    const started = Date.now();
    createReadStream(file).on('data', (c) => {
      sent += c.length;
      if (Date.now() - last > 500 || sent === size) {
        last = Date.now();
        const mbps = sent / 1e6 / Math.max(0.001, (Date.now() - started) / 1000);
        process.stdout.write(`\r  uploading ${name}: ${Math.round((sent / size) * 100)}% of ${(size / 1e6).toFixed(1)} MB (${mbps.toFixed(1)} MB/s)   `);
      }
    }).pipe(req);
  });
}

const run = (cmd, a, env = process.env) => execFileSync(cmd, a, { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32', env });
const git = (a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();

const t = target();
const update = updateSigning();
// the address and the key, before a long build and before sending 150 MB
try {
  const r = await fetch(`${t.hubUrl}/v1/admin/downloads`, { headers: { 'x-admin-key': t.adminKey }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 403 || r.status === 429) fail(`${t.hubUrl} refused the admin key (check adminKey in release.json).`);
  if (!r.ok) fail(`${t.hubUrl} answered ${r.status}; is it DinePOS Cloud, and updated?`);
} catch (e) { fail(`Cannot reach ${t.hubUrl}: ${e.cause?.code || e.cause?.message || e.message}`); }
const built = [];
if (!flag('--no-build')) {
  if (process.platform !== 'win32') fail('The Windows installers are built on Windows.');
  const dirty = git(['status', '--porcelain']);
  if (dirty && !flag('--allow-dirty')) fail(`There are uncommitted changes; commit them first so the installer matches a commit:\n${dirty}`);
  console.warn(`Building from ${git(['rev-parse', '--abbrev-ref', 'HEAD'])} @ ${git(['rev-parse', '--short', 'HEAD'])}`);
  for (const item of ITEMS) {
    if (item.needs && !existsSync(item.needs())) { console.warn(`\n! ${item.name} skipped: its signing key (${item.needs()}) is not on this PC.`); continue; }
    if (item.builtWith) { if (built.includes(item.builtWith)) built.push(item.id); continue; } // made by that item's build
    console.warn(`\n=== Building ${item.name}`);
    const updateOrigin = new URL(t.hubUrl);
    const env = item.id === 'dinepos' && updateOrigin.protocol === 'https:' ? { ...process.env, DINEPOS_UPDATE_ORIGIN: updateOrigin.origin } : process.env;
    run('npm', item.build, env);
    built.push(item.id);
  }
}

console.warn(`\n=== Uploading to ${t.hubUrl}`);
let failed = 0;
for (const item of ITEMS) {
  if (!flag('--no-build') && !built.includes(item.id)) continue;
  const file = newest(item);
  if (!file) {
    console.warn(`! ${item.name}: no installer in ${item.dir}`);
    if (update && item.id === 'dinepos') failed++;
    continue;
  }
  try {
    const size = statSync(file).size;
    const hash = await sha256(file);
    const f = await upload(t, item, file, size, hash);
    if (update && item.id === 'dinepos') await publishDesktopUpdate(t, update, item.file.exec(path.basename(file))[1], size, hash);
    console.warn(`✔ ${item.name} ${f.version} is live (${(f.size / 1e6).toFixed(1)} MB, sha256 ${f.sha256.slice(0, 12)}…)`);
  } catch (e) { failed++; console.error(`✖ ${item.name}: ${e.message}`); }
}
if (failed) process.exit(1);
console.warn('\nCustomers now get these from the portal: Client area > Downloads.');
