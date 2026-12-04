import { newId } from '@dinepos/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { resetApprovalLimiter } from '../auth/approval.js';
import type { Db } from '../db/connection.js';
import { DEV_OWNER, devSeedCommands, devSetupCommand, seedId } from '../seed/dev-seed.js';
import { createTestDb } from '../testing/test-db.js';

// Swiggy / Zomato set-up from the POS: the owner's details go to the hub's /v1/pos/urbanpiper with the outlet's key.

const now = () => new Date('2026-12-04T08:00:00Z');
let db: Db;
let app: FastifyInstance;
let hubCalls: Array<{ path: string; method: string; auth: string | null; body: unknown }>;
let hubAnswer: (path: string, method: string) => { status: number; body: unknown };

const VIEW = { available: true, set: false, city: '', address: '', phone: '', platforms: ['swiggy', 'zomato'], enabled: true, swiggyId: '', zomatoId: '', packMode: 'none', packValue: '', menuSent: false, pending: 0, log: [] };
const DETAILS = { city: 'Kolkata', address: '5 Park Street', phone: '9830012345', platforms: ['swiggy', 'zomato'], swiggyId: '123456', zomatoId: '18765432', enabled: true, packMode: 'none', packValue: '' };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fakeHub = ((input: string | URL | Request, init?: RequestInit) =>
  Promise.resolve().then(() => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!url.pathname.startsWith('/v1/pos/urbanpiper') && !url.pathname.startsWith('/v1/pos/ownly')) return json(404, { error: { message: 'Not in this test.' } });
    const method = init?.method ?? 'GET';
    hubCalls.push({ path: url.pathname, method, auth: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(init.body as string) : null });
    const a = hubAnswer(url.pathname, method);
    return json(a.status, a.body);
  })) as typeof fetch;

beforeEach(() => {
  resetApprovalLimiter();
  db = createTestDb();
  app = buildApp({ db, timeZone: 'Asia/Kolkata', now, onlineFetch: fakeHub });
  hubCalls = [];
  hubAnswer = (path, method) =>
    path === '/v1/pos/urbanpiper' ? { status: 200, body: method === 'PUT' ? { ...VIEW, ...DETAILS, set: true } : VIEW } : { status: 200, body: { ok: true, message: 'Store details sent.' } };
});
afterEach(async () => {
  await app.close();
  db.close();
});

async function send(type: string, payload: unknown, token?: string) {
  const res = await app.inject({ method: 'POST', url: '/v1/commands', headers: token ? { 'x-user-session': token } : {}, payload: { commandId: newId(), type, payload, createdAt: '2026-12-04T13:30:00+05:30' } });
  return res.json<{ ok: boolean }>();
}
const login = async (userId: string, pin: string) => (await app.inject({ method: 'POST', url: '/v1/sessions', payload: { userId, pin } })).json<{ token: string }>().token;
const link = () => db.prepare("UPDATE online_link SET hub_url = 'https://hub.test/', device_key = 'tpk_device', store_slug = 'spice', store_name = 'Spice' WHERE id = 1").run();
async function staff() {
  await send(devSetupCommand().type, devSetupCommand().payload);
  const owner = await login(DEV_OWNER.id, DEV_OWNER.pin);
  for (const c of devSeedCommands()) expect((await send(c.type, c.payload, owner)).ok).toBe(true);
  return { owner, cashier: await login(seedId('user:cashier'), '1111') };
}
type Failure = { error: { code: string; message: string; details?: { field?: string | null } } };
const failure = (r: { json: <T>() => T }) => r.json<Failure>().error;
const call = (token: string, method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { 'x-user-session': token }, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });

describe('Swiggy & Zomato set-up from the POS', () => {
  it('needs the hub link and the admin right', async () => {
    const { owner, cashier } = await staff();
    const notLinked = await call(owner, 'GET', '/v1/online/platforms');
    expect(notLinked.statusCode).toBe(422);
    expect(failure(notLinked).message).toMatch(/Connect to the order hub first/);
    link();
    expect((await call(cashier, 'GET', '/v1/online/platforms')).statusCode).toBe(403);
    expect(hubCalls).toEqual([]);
    const ok = await call(owner, 'GET', '/v1/online/platforms');
    expect(ok.statusCode).toBe(200);
    expect(ok.json<Record<string, unknown>>()).toMatchObject({ available: true, set: false });
    expect(hubCalls[0]).toMatchObject({ path: '/v1/pos/urbanpiper', method: 'GET', auth: 'Bearer tpk_device' });
  }, 20_000);

  it('saves the details at the hub; each platform chosen needs its restaurant id (checked here and at the hub)', async () => {
    const { owner } = await staff();
    link();
    const missing = await call(owner, 'POST', '/v1/online/platforms', { ...DETAILS, zomatoId: '' });
    expect(missing.statusCode).toBe(400);
    expect(failure(missing)).toMatchObject({ code: 'VALIDATION', details: { field: 'zomatoId' } });
    expect(hubCalls).toEqual([]);

    const saved = await call(owner, 'POST', '/v1/online/platforms', { ...DETAILS, city: ' Kolkata ' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<Record<string, unknown>>()).toMatchObject({ set: true, zomatoId: '18765432' });
    expect(hubCalls[0]).toMatchObject({ path: '/v1/pos/urbanpiper', method: 'PUT', body: { ...DETAILS, city: 'Kolkata' } });

    // the hub's own refusal comes back with its words and field
    hubAnswer = () => ({ status: 400, body: { error: { code: 'VALIDATION', message: 'Enter a phone number (digits only).', details: { fields: { phone: 'x' } } } } });
    const refused = await call(owner, 'POST', '/v1/online/platforms', DETAILS);
    expect(refused.statusCode).toBe(400);
    expect(failure(refused)).toMatchObject({ message: 'Enter a phone number (digits only).', details: { field: 'phone' } });
  }, 20_000);

  it('sends the store, then the menu; the hub saying "not available", "once a minute" or "unknown outlet" is told plainly', async () => {
    const { owner } = await staff();
    link();
    const store = await call(owner, 'POST', '/v1/online/platforms/store');
    expect(store.json<Record<string, unknown>>()).toEqual({ ok: true, message: 'Store details sent.' });
    expect((await call(owner, 'POST', '/v1/online/platforms/menu')).statusCode).toBe(200);
    expect(hubCalls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v1/pos/urbanpiper/store', 'POST /v1/pos/urbanpiper/menu']);

    hubAnswer = () => ({ status: 429, body: { error: { message: 'Already sent a moment ago. Try again in 40 seconds.' } } });
    expect(failure(await call(owner, 'POST', '/v1/online/platforms/menu'))).toMatchObject({ code: 'RATE_LIMITED', message: 'Already sent a moment ago. Try again in 40 seconds.' });
    hubAnswer = () => ({ status: 409, body: { error: { message: 'Swiggy and Zomato are not available on this hub yet. Ask your POS provider to turn them on.' } } });
    const notOn = failure(await call(owner, 'POST', '/v1/online/platforms/store'));
    expect(notOn.code).toBe('INVALID_STATE');
    expect(notOn.message).toMatch(/not available on this hub/);
    hubAnswer = () => ({ status: 401, body: { error: { message: 'This POS is not connected to the hub. Pair it again.' } } });
    expect(failure(await call(owner, 'GET', '/v1/online/platforms')).message).toMatch(/Connect it again in Settings › Online orders/);
  }, 20_000);

  it('Ownly: the keys go to the hub and are never sent back; Republish publishes first', async () => {
    const { owner, cashier } = await staff();
    link();
    const OWNLY = { ready: true, linked: true, restaurantId: 'ownly-spice', enabled: true, menuPublished: false, menuPending: false, ordering: null, lastError: null, pendingUpdates: 0, failedUpdates: 0, webhooks: { order: 'https://hub.test/v1/ownly/spice/api/v1/order/', status: 's', rider: 'r' } };
    hubAnswer = () => ({ status: 200, body: OWNLY });
    const keys = { restaurantId: 'ownly-spice', apiKey: 'outgoing-secret', inventoryAuth: 'Basic dGVzdDpwdw==', webhookKey: 'incoming-secret', enabled: true };

    expect((await call(cashier, 'POST', '/v1/online/ownly', keys)).statusCode).toBe(403);
    expect(failure(await call(owner, 'POST', '/v1/online/ownly', { ...keys, inventoryAuth: 'dGVzdDpwdw==' })).details?.field).toBe('inventoryAuth');
    expect(hubCalls).toEqual([]);

    const saved = await call(owner, 'POST', '/v1/online/ownly', keys);
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toMatch(/secret|dGVzdDpwdw/);
    expect(hubCalls[0]).toMatchObject({ path: '/v1/pos/ownly', method: 'PUT', auth: 'Bearer tpk_device', body: keys });
    expect((await call(owner, 'GET', '/v1/online/ownly')).json<Record<string, unknown>>()).toMatchObject({ linked: true, restaurantId: 'ownly-spice' });
    expect((await call(owner, 'POST', '/v1/online/ownly/menu')).statusCode).toBe(200);
    expect(hubCalls.at(-1)).toMatchObject({ path: '/v1/pos/ownly/menu', method: 'POST' });

    hubAnswer = () => ({ status: 409, body: { error: { message: 'Ownly is not available on this hub yet. Ask your POS provider to turn it on.' } } });
    expect(failure(await call(owner, 'POST', '/v1/online/ownly', keys)).message).toMatch(/Ownly is not available/);
  }, 20_000);
});
