import { newId } from '@dinepos/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { Db } from '../db/connection.js';
import { DEV_OWNER, devSeedCommands, devSetupCommand, seedId } from '../seed/dev-seed.js';
import { createTestDb } from '../testing/test-db.js';
import { listCustomers } from './customers.js';

// Settings › Customers: customers built from the name and mobile typed on orders.

let db: Db;
beforeEach(() => {
  db = createTestDb();
});
afterEach(() => db.close());

function order(o: { name?: string | null; phone?: string | null; address?: string | null; at: string; type?: string; state?: string; bills?: Array<{ total: number; state?: string; gstin?: string }> }): string {
  const id = newId();
  db.prepare(
    `INSERT INTO "order" (id, business_date, type, customer_name, customer_phone, delivery_address, state, opened_at)
     VALUES (?, '2026-11-02', ?, ?, ?, ?, ?, ?)`,
  ).run(id, o.type ?? 'takeaway', o.name ?? null, o.phone ?? null, o.address ?? null, o.state ?? 'settled', o.at);
  (o.bills ?? []).forEach((b, i) =>
    db
      .prepare(`INSERT INTO bill (id, order_id, fy, bill_no, subtotal_paise, total_paise, customer_gstin, printed_at, state) VALUES (?, ?, '2026-27', ?, ?, ?, ?, ?, ?)`)
      .run(newId(), id, Math.floor(Math.random() * 1e9) + i, b.total, b.total, b.gstin ?? null, o.at, b.state ?? 'settled'),
  );
  return id;
}

describe('listCustomers', () => {
  it('groups one mobile however it was typed, keeps the newest name, address and GSTIN, and adds up the bills', () => {
    order({ name: 'Ravi', phone: '+91 98450-12345', at: '2026-11-01T10:00:00Z', bills: [{ total: 50_000, gstin: '29ABCDE1234F1Z5' }] });
    order({ name: 'Ravi Kumar', phone: '09845012345', address: '12 MG Road', type: 'delivery', at: '2026-11-02T10:00:00Z', bills: [{ total: 30_000 }] });
    order({ name: null, phone: '9845012345', at: '2026-11-03T10:00:00Z', type: 'dine_in', bills: [{ total: 20_000 }, { total: 99_000, state: 'superseded' }, { total: 1, state: 'void' }] });

    const { customers, total } = listCustomers(db);
    expect(total).toBe(1);
    expect(customers[0]).toEqual({
      key: 'm:9845012345',
      name: 'Ravi Kumar',
      phone: '9845012345',
      address: '12 MG Road',
      gstin: '29ABCDE1234F1Z5',
      orders: 3,
      spentPaise: 100_000,
      firstVisit: '2026-11-01T10:00:00Z',
      lastVisit: '2026-11-03T10:00:00Z',
      points: 0,
      lastType: 'dine_in',
    });
  });

  it('groups name-only orders by name, skips orders with no customer and voided or merged orders, newest first', () => {
    order({ name: 'Meera', at: '2026-11-01T10:00:00Z' });
    order({ name: ' meera ', at: '2026-11-02T10:00:00Z' });
    order({ name: 'Sunil', phone: '9900011111', at: '2026-11-03T10:00:00Z' });
    order({ name: '  ', phone: '', at: '2026-11-04T10:00:00Z' });
    order({ name: 'Ghost', at: '2026-11-04T10:00:00Z', state: 'void' });
    order({ name: 'Merged', at: '2026-11-04T10:00:00Z', state: 'merged' });

    const { customers } = listCustomers(db);
    expect(customers.map((c) => [c.name, c.orders])).toEqual([
      ['Sunil', 1],
      ['meera', 2],
    ]);
  });

  it('searches by part of the name (any case) or of the mobile (any format)', () => {
    order({ name: 'Ravi Kumar', phone: '+91 98450 12345', at: '2026-11-01T10:00:00Z' });
    order({ name: 'Anita', phone: '9900011111', at: '2026-11-02T10:00:00Z' });
    order({ name: 'Kumaran', at: '2026-11-03T10:00:00Z' });

    const names = (q: string) => listCustomers(db, { q }).customers.map((c) => c.name);
    expect(names('kumar')).toEqual(['Kumaran', 'Ravi Kumar']);
    expect(names('98450')).toEqual(['Ravi Kumar']);
    expect(names('99000 111')).toEqual(['Anita']);
    expect(names('zzz')).toEqual([]);
    expect(names('')).toHaveLength(3);
  });

  it('stops at the limit but reports how many matched', () => {
    for (let i = 0; i < 5; i++) order({ name: `Guest ${i}`, at: `2026-11-0${i + 1}T10:00:00Z` });
    expect(listCustomers(db, { limit: 2 })).toMatchObject({ total: 5, customers: [{ name: 'Guest 4' }, { name: 'Guest 3' }] });
  });
});

describe('GET /v1/customers', () => {
  let app: FastifyInstance;
  const now = () => new Date('2026-11-02T08:00:00Z');
  beforeEach(() => {
    app = buildApp({ db, timeZone: 'Asia/Kolkata', now });
  });
  afterEach(async () => {
    await app.close();
  });

  const send = async (type: string, payload: unknown, token?: string) =>
    (await app.inject({ method: 'POST', url: '/v1/commands', headers: token ? { 'x-user-session': token } : {}, payload: { commandId: newId(), type, payload, createdAt: '2026-11-02T13:30:00+05:30' } })).json<{ ok: boolean }>();
  const login = async (userId: string, pin: string) => (await app.inject({ method: 'POST', url: '/v1/sessions', payload: { userId, pin } })).json<{ token: string }>().token;
  const get = (url: string, token?: string) => app.inject({ method: 'GET', url, headers: token ? { 'x-user-session': token } : {} });

  it('an admin gets the matching customers; a cashier is refused, nobody signed in is 401; a bad query is a validation error', async () => {
    await send(devSetupCommand().type, devSetupCommand().payload);
    const owner = await login(DEV_OWNER.id, DEV_OWNER.pin);
    for (const c of devSeedCommands()) expect((await send(c.type, c.payload, owner)).ok).toBe(true);
    order({ name: 'Ravi', phone: '9845012345', at: '2026-11-01T10:00:00Z' });
    order({ name: 'Anita', phone: '9900011111', at: '2026-11-02T10:00:00Z' });

    const res = await get('/v1/customers?q=ravi', owner);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 1, customers: [{ name: 'Ravi', phone: '9845012345' }] });

    const cashier = await login(seedId('user:cashier'), '1111');
    expect((await get('/v1/customers', cashier)).statusCode).toBe(403);
    expect((await get('/v1/customers')).statusCode).toBe(401);
    expect((await get('/v1/customers?limit=0', owner)).statusCode).toBe(400);
  });
});
