import { generateKeyPairSync, sign } from 'node:crypto';
import { newId } from '@dinepos/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { currentBusinessDate } from '../core/business-day.js';
import type { Db } from '../db/connection.js';
import { createLicenceGate } from '../licence/gate.js';
import type { LicencePayload } from '../licence/licence.js';
import { DEV_OWNER, DEV_STAFF, devSeedCommands, devSetupCommand, seedId } from '../seed/dev-seed.js';
import { createTestDb } from '../testing/test-db.js';

// P7-03: Settings › Licence › Start free trial / Sign in, through a stand-in DinePOS Cloud.
const HW = 'AB12-CD34-EF56-7890-1A2B';
const cloudKey = generateKeyPairSync('ed25519');
const DAY = 86_400_000;

function trialKey(days = 14, override: Partial<LicencePayload> = {}): string {
  const issuedAt = new Date();
  const payload = { v: 1, kid: 'cloud', licensee: 'Spice Garden', hardwareId: HW, issuedAt: issuedAt.toISOString(), expiresAt: new Date(issuedAt.getTime() + days * DAY).toISOString(), seats: { terminals: 1, captains: 1, kds: 1 }, features: [], ...override };
  const body = Buffer.from(JSON.stringify(payload));
  return `${body.toString('base64url')}.${sign(null, body, cloudKey.privateKey).toString('base64url')}`;
}

let db: Db;
let app: ReturnType<typeof buildApp>;
let owner = '';
let cashier = '';
let calls: Array<{ url: string; body: Record<string, unknown> }> = [];
let answer: () => Promise<Response> = () => Promise.resolve(new Response('{}'));
let cloudLicence: string | null;
let licenceAuthorization: string | null;
let startApp: () => ReturnType<typeof buildApp>;

beforeEach(async () => {
  calls = [];
  cloudLicence = null;
  licenceAuthorization = null;
  db = createTestDb();
  const fakeFetch = ((url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/v1/pos/licence')) {
      licenceAuthorization = new Headers(init?.headers).get('authorization');
      return ok({ key: cloudLicence })();
    }
    if (u.endsWith('/v1/activate') || u.endsWith('/v1/free-licence/request')) {
      calls.push({ url: u, body: JSON.parse(init?.body as string) as Record<string, unknown> });
      return answer();
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  }) as typeof fetch;
  startApp = () => buildApp({
    db, timeZone: 'Asia/Kolkata', trustLoopback: true, cloudUrl: 'https://cloud.test', onlineFetch: fakeFetch,
    licence: createLicenceGate({ keys: [{ id: 'cloud', publicKey: cloudKey.publicKey, maxDays: 400 }], hardwareId: HW }),
  });
  app = startApp();
  const send = async (type: string, payload: unknown, token?: string) =>
    (await app.inject({ method: 'POST', url: '/v1/commands', headers: token ? { 'x-user-session': token } : {}, payload: { commandId: newId(), type, payload, createdAt: new Date().toISOString() } })).json<{ ok: boolean }>();
  await send(devSetupCommand().type, devSetupCommand().payload);
  owner = (await app.inject({ method: 'POST', url: '/v1/sessions', payload: { userId: DEV_OWNER.id, pin: DEV_OWNER.pin } })).json<{ token: string }>().token;
  for (const c of devSeedCommands()) await send(c.type, c.payload, owner);
  const c = DEV_STAFF.find((s) => s.key === 'cashier')!;
  cashier = (await app.inject({ method: 'POST', url: '/v1/sessions', payload: { userId: seedId('user:cashier'), pin: c.pin } })).json<{ token: string }>().token;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const activate = (payload: Record<string, unknown>, token = owner) => app.inject({ method: 'POST', url: '/v1/licence/activate', headers: { 'x-user-session': token }, payload });
const account = (token = owner) => app.inject({ method: 'GET', url: '/v1/licence/account', headers: { 'x-user-session': token } });
const refresh = () => app.inject({ method: 'POST', url: '/v1/licence/refresh', headers: { 'x-user-session': owner } });
const ok = (j: unknown) => () => Promise.resolve(new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } }));

describe('licence activation through DinePOS Cloud (P7-03)', () => {
  it('a trial: the cloud gets this PC’s hardware id and outlet name; the key is installed, a day opens, the outlet is linked', async () => {
    answer = ok({ kind: 'trial', key: trialKey(), expiresAt: Date.now() + 14 * DAY, store: { slug: 'spice-garden-1234', name: 'Spice Garden' }, deviceKey: 'tpk_device-key' });
    expect(currentBusinessDate(db)).toBeNull();
    const r = await activate({ mode: 'trial', email: 'asha@spicegarden.in', password: 'tandoor-2026' });
    expect(r.statusCode).toBe(200);
    const j = r.json<{ kind: string; linked: boolean; licence: { state: string; seats: unknown } }>();
    expect(j).toMatchObject({ kind: 'trial', linked: true, licence: { state: 'expiring', seats: { terminals: 1, captains: 1, kds: 1 } } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://cloud.test/v1/activate');
    expect(calls[0]!.body).toMatchObject({ mode: 'trial', email: 'asha@spicegarden.in', hardwareId: HW, link: true, product: 'fine_dine' });
    expect(typeof calls[0]!.body.outletName).toBe('string');
    expect(currentBusinessDate(db)).not.toBeNull();
    const link = db.prepare('SELECT hub_url, device_key, store_slug FROM online_link WHERE id = 1').get();
    expect(link).toEqual({ hub_url: 'https://cloud.test', device_key: 'tpk_device-key', store_slug: 'spice-garden-1234' });
    // the password is passed through only: never in the database or the audit log
    const dump = JSON.stringify(db.prepare('SELECT * FROM audit_event').all()) + JSON.stringify(db.prepare('SELECT * FROM config').all());
    expect(dump).not.toContain('tandoor-2026');
    // Reconnecting rotates the licence credential without resetting the order hub link.
    answer = ok({ kind: 'trial', key: trialKey(), store: { slug: 'spice-garden-1234', name: 'Spice Garden' }, deviceKey: 'tpk_reconnected-key' });
    await activate({ mode: 'signin', email: 'asha@spicegarden.in', password: 'tandoor-2026' });
    expect(calls[1]!.body.link).toBe(true);
    expect(db.prepare('SELECT device_key FROM online_link WHERE id = 1').pluck().get()).toBe('tpk_device-key');
    expect((await account()).json()).toEqual({ email: 'asha@spicegarden.in', canRefresh: true, freeRequest: null });
  });

  it('the cloud’s refusal is shown as it says; no internet says to connect or paste a key; nothing installed', async () => {
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: { code: 'TRIAL_USED', message: 'This PC has already had a free trial.' } }), { status: 409 }));
    const used = await activate({ mode: 'trial', email: 'a@b.in', password: 'x' });
    expect(used.statusCode).toBe(422);
    expect(used.json()).toMatchObject({ error: { code: 'INVALID_STATE', message: 'This PC has already had a free trial.', details: { reason: 'trial_used' } } });
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: { code: 'BAD_LOGIN', message: 'The email or password is not right.' } }), { status: 401 }));
    expect((await activate({ mode: 'signin', email: 'a@b.in', password: 'x' })).json()).toMatchObject({ error: { code: 'VALIDATION', message: 'The email or password is not right.' } });
    answer = () => Promise.reject(new TypeError('fetch failed'));
    const offline = await activate({ mode: 'trial', email: 'a@b.in', password: 'x' });
    expect(offline.json()).toMatchObject({ error: { code: 'INVALID_STATE', details: { reason: 'cloud_unreachable' } } });
    expect(offline.json<{ error: { message: string } }>().error.message).toMatch(/Connect this PC to the internet to activate, or paste a licence key/);
    // a key that is not genuine is refused by InstallLicence, as when pasted
    answer = ok({ kind: 'trial', key: `${trialKey().split('.')[0]}.AAAA`, store: { slug: 's', name: 'S' }, deviceKey: 'k' });
    expect((await activate({ mode: 'trial', email: 'a@b.in', password: 'x' })).json()).toMatchObject({ error: { code: 'VALIDATION' } });
    expect(db.prepare('SELECT licence_key FROM licence WHERE id = 1').pluck().get()).toBeNull();
    expect(db.prepare('SELECT device_key FROM online_link WHERE id = 1').pluck().get()).toBeNull();
    expect((await account()).json()).toEqual({ email: null, canRefresh: false, freeRequest: null });
  });

  it('locks the saved account, remembers a free request and refreshes a replacement on the licence store', async () => {
    const outletId = 'licence-store';
    const trial = trialKey(30, { outletId, features: ['trial'], issuedAt: new Date(Date.now() - DAY).toISOString() });
    db.prepare("UPDATE online_link SET hub_url = 'https://orders.test', device_key = 'tpk_orders-link', store_slug = 'existing-orders' WHERE id = 1").run();
    answer = ok({ kind: 'trial', key: trial, store: { slug: 'licence-store', name: 'Spice Garden' }, deviceKey: 'tpk_licence-link' });
    expect((await activate({ mode: 'trial', email: '  Asha@SpiceGarden.in ', password: 'tandoor-2026' })).statusCode).toBe(200);
    expect((await account()).json()).toEqual({ email: 'asha@spicegarden.in', canRefresh: true, freeRequest: null });
    expect((await account(cashier)).statusCode).toBe(403);
    expect((await activate({ mode: 'signin', email: 'other@example.com', password: 'x' })).statusCode).toBe(422);
    expect(calls).toHaveLength(1);

    answer = ok({ ticket: 1042, status: 'pending', again: false });
    const request = await app.inject({ method: 'POST', url: '/v1/licence/free-request', headers: { 'x-user-session': owner }, payload: { email: 'asha@spicegarden.in', password: 'tandoor-2026' } });
    expect(request.statusCode).toBe(200);
    await app.close();
    app = startApp();
    expect((await account()).json()).toEqual({ email: 'asha@spicegarden.in', canRefresh: true, freeRequest: { ticket: 1042 } });
    cloudLicence = trial;
    expect((await refresh()).json()).toMatchObject({ licence: { trial: true }, account: { freeRequest: { ticket: 1042 } } });

    cloudLicence = trialKey(20, { outletId, features: ['plan:free'] });
    expect((await refresh()).json()).toMatchObject({ licence: { plan: 'free', trial: false }, account: { freeRequest: null } });
    expect(licenceAuthorization).toBe('Bearer tpk_licence-link');
    expect(db.prepare('SELECT device_key FROM online_link WHERE id = 1').pluck().get()).toBe('tpk_orders-link');
    expect(db.prepare('SELECT licence_key FROM licence WHERE id = 1').pluck().get()).toBe(cloudLicence);
    cloudLicence = trial;
    const stale = (await refresh()).json<{ licence: { plan: string }; message: string }>();
    expect(stale.licence.plan).toBe('free');
    expect(stale.message).toContain('older licence');
    expect(JSON.stringify(db.prepare('SELECT * FROM licence').get())).not.toContain('tandoor-2026');
  });

  it('needs the admin right (a cashier cannot) and an email and password', async () => {
    answer = ok({ kind: 'trial', key: trialKey(), store: { slug: 's', name: 'S' }, deviceKey: 'k' });
    expect((await activate({ mode: 'trial', email: 'a@b.in', password: 'x' }, cashier)).json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect((await activate({ mode: 'trial', email: '', password: '' })).json()).toMatchObject({ error: { code: 'VALIDATION' } });
    expect(calls).toHaveLength(0);
  });

  it('Request free licence: the cloud gets the account, this PC and the product; the ticket number comes back; nothing installed', async () => {
    const ask = (payload: Record<string, unknown>, token = owner) => app.inject({ method: 'POST', url: '/v1/licence/free-request', headers: { 'x-user-session': token }, payload });
    answer = ok({ ticket: 1042, status: 'pending', again: false });
    const r = await ask({ email: 'asha@spicegarden.in', password: 'tandoor-2026' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ticket: 1042, again: false });
    expect(calls[0]!.url).toBe('https://cloud.test/v1/free-licence/request');
    expect(calls[0]!.body).toMatchObject({ email: 'asha@spicegarden.in', hardwareId: HW, product: 'fine_dine' });
    expect(typeof calls[0]!.body.outletName).toBe('string');
    expect(db.prepare('SELECT licence_key FROM licence WHERE id = 1').pluck().get()).toBeNull();
    // the cloud's refusal is shown as it says
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: { code: 'ALREADY_LICENSED', message: 'This PC already has a DinePOS licence.' } }), { status: 409 }));
    expect((await ask({ email: 'a@b.in', password: 'x' })).json()).toMatchObject({ error: { code: 'INVALID_STATE', message: 'This PC already has a DinePOS licence.', details: { reason: 'already_licensed' } } });
    // the admin right and an email and password are needed
    expect((await ask({ email: 'a@b.in', password: 'x' }, cashier)).json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect((await ask({ email: '', password: '' })).json()).toMatchObject({ error: { code: 'VALIDATION' } });
    expect(calls).toHaveLength(2);
  });
});
