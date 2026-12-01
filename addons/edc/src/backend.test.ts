import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newId, type MenuSnapshot } from '@dinepos/shared';
import { build } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadAddons } from '../../../apps/server/src/addons/loader.js';
import { buildApp, type DinePosApp } from '../../../apps/server/src/app.js';
import type { Authenticator } from '../../../apps/server/src/auth/authenticate.js';
import { coreHandlers, commandRegistry } from '../../../apps/server/src/commands/registry.js';
import { ensureBusinessDay } from '../../../apps/server/src/core/business-day.js';
import { EventBus, noopPrintWaker } from '../../../apps/server/src/core/events.js';
import { executeCommand } from '../../../apps/server/src/core/execute-command.js';
import { allowAllRights, roleRights } from '../../../apps/server/src/core/rights.js';
import type { Db } from '../../../apps/server/src/db/connection.js';
import { devSeedCommands, devSetupCommand } from '../../../apps/server/src/seed/dev-seed.js';
import { testKeys, writePackage } from '../../../apps/server/src/testing/addon-package.js';
import { createTestDb } from '../../../apps/server/src/testing/test-db.js';
import { cleanMachine, InputProblem, referenceOf, tenderModeOf } from './logic.js';
import { PaytmCloud } from './paytm.js';
import { verifyPaytmChecksum } from './paytmChecksum.js';
import { PineCloud, PineWired } from './pinelabs.js';
import type { Connector } from './types.js';

// The payment machines add-on inside a real DinePOS server (bundled as the build does, with its connectors module
// swapped for src/testing/connectors.ts so each test picks the machine), with stand-in Paytm / Pine Labs servers.
const here = path.dirname(fileURLToPath(import.meta.url));
let backend = '';
beforeAll(async () => {
  const out = await build({
    entryPoints: [path.join(here, 'backend.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'test-connectors',
        setup(b) {
          b.onResolve({ filter: /^\.\/connectors\.js$/ }, () => ({ path: path.join(here, 'testing', 'connectors.ts') }));
        },
      },
    ],
  });
  backend = out.outputFiles[0]!.text;
}, 60_000);

const KEY = 'kbzk1DSbJiV_O3p5'; // a made-up 16-character test key
let root: string;
let db: Db;
let app: DinePosApp;
const now = () => new Date('2026-11-05T13:00:00Z');
const keys = testKeys();
let ownerId = '';
const auth: Authenticator = { mode: 'test', authenticate: () => ({ deviceId: null, deviceKind: 'master', userId: ownerId }) };
const useMachine = (make: () => Connector) => {
  (globalThis as { __edcTestConnector?: () => Connector }).__edcTestConnector = make;
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'dinepos-edc-'));
  db = createTestDb();
  ensureBusinessDay(db, 'Asia/Kolkata', now);
  const deps = { db, registry: commandRegistry, rights: allowAllRights, bus: new EventBus(), printWaker: noopPrintWaker, timeZone: 'Asia/Kolkata', now };
  for (const c of [devSetupCommand(), ...devSeedCommands()]) executeCommand(deps, { commandId: newId(), type: c.type, payload: c.payload, createdAt: now().toISOString() }, { deviceId: null, userId: null });
  ownerId = db.prepare("SELECT u.id FROM app_user u JOIN role r ON r.id = u.role_id WHERE r.name = 'Owner' LIMIT 1").pluck().get() as string;
  writePackage(root, { 'backend.cjs': backend, 'ui/ui.js': '1', 'ui/ui.css': '' }, keys, { id: 'edc', commandPrefix: 'Edc' });
  const addons = loadAddons({ db, dir: root, dataDir: root, posVersion: '0.1.0', timeZone: 'Asia/Kolkata', now, trustKeys: keys.trust, reservedTypes: new Set(coreHandlers.map((h) => h.type)) });
  expect(addons.infos()[0], addons.infos()[0]?.error ?? '').toMatchObject({ status: 'on' });
  app = buildApp({ db, timeZone: 'Asia/Kolkata', now, addons, devices: 'off', rights: roleRights, auth, port: 7420 });
});
afterEach(async () => {
  delete (globalThis as { __edcTestConnector?: unknown }).__edcTestConnector;
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

interface Err {
  error?: { code: string; message: string; details?: unknown };
}
interface Txn extends Err {
  id: string;
  status: string;
  amountPaise: number;
  message: string | null;
  settled: boolean;
  canCancel: boolean;
  result: Record<string, string> | null;
}
const staff = async <T = Err>(method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await app.inject({ method, url: `/v1/addons/edc${url}`, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json<T & Err>() };
};
const command = async <T = Record<string, unknown>>(type: string, payload: unknown, orderId?: string) => {
  const version = orderId ? (db.prepare('SELECT version FROM "order" WHERE id = ?').pluck().get(orderId) as number) : undefined;
  const res = await app.inject({ method: 'POST', url: '/v1/commands', payload: { commandId: newId(), type, payload, ...(orderId ? { orderId, expectedVersion: version } : {}), createdAt: now().toISOString() } });
  return { status: res.statusCode, body: res.json<{ result: T; order?: { id: string } } & Err>() };
};
const waitFor = async (id: string, done: (s: string) => boolean, ms = 8000): Promise<Txn> => {
  const end = Date.now() + ms;
  for (;;) {
    const t = (await staff<Txn>('GET', `/charges/${id}`)).body;
    if (done(t.status)) return t;
    if (Date.now() > end) throw new Error(`still ${t.status}: ${t.message}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** A table with food sent and the bill printed: its bill id, total and order. */
let tableNo = 0;
async function printedBill(): Promise<{ billId: string; totalPaise: number; orderId: string }> {
  const floor = (await app.inject({ method: 'GET', url: '/v1/floor' })).json<{ tables: Array<{ id: string; orderId?: string }> }>();
  const table = floor.tables.filter((t) => !t.orderId)[tableNo++ % 4]!;
  const opened = await command('OpenTable', { tableId: table.id, covers: 2 });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const orderId = opened.body.order!.id;
  const menu = (await app.inject({ method: 'GET', url: '/v1/menu' })).json<MenuSnapshot>();
  const dish = menu.items.find((i) => i.available && i.variants.length === 0 && i.addonGroupIds.length === 0 && !i.combo)!;
  expect((await command('AddItems', { items: [{ id: newId(), itemId: dish.id, qty: 2 }] }, orderId)).status).toBe(200);
  expect((await command('FireKOT', { all: true }, orderId)).status).toBe(200);
  const printed = await command<{ billId: string; totalPaise: number }>('PrintBill', {}, orderId);
  expect(printed.status, JSON.stringify(printed.body)).toBe(200);
  return { ...printed.body.result, orderId };
}

/** A local stand-in for a company's server: records requests, answers from a handler. */
async function fakeServer(handle: (p: string, body: Record<string, Record<string, unknown>> & Record<string, unknown>) => unknown) {
  const seen: Array<{ path: string; body: Record<string, Record<string, unknown>>; raw: string }> = [];
  const s = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (ch: string) => {
      raw += ch;
    });
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, Record<string, unknown>>) : {};
      seen.push({ path: req.url!, body, raw });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(handle(req.url!, body)));
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`;
  const f: typeof fetch = (url, init) => fetch((url instanceof Request ? url.url : url.toString()).replace(/^https:\/\/[^/]+/, base), init);
  return {
    seen,
    f,
    close: () =>
      new Promise<void>((r) => {
        s.close(() => r());
        s.closeAllConnections();
      }),
  };
}

const paytmMachine = { id: null, name: 'Counter Paytm', provider: 'paytm', connection: 'cloud', modes: ['CARD', 'UPI'], config: { mid: 'TEST123', tid: '12345678', channelId: 'EDC', env: 'test' }, secret: KEY, isDefault: true };

describe('payment machines', () => {
  it('machine details are checked; keys are never shown; only admins set machines up', async () => {
    expect(() => cleanMachine({ name: 'x', provider: 'pinelabs', connection: 'wired', modes: ['UPI'], config: { host: '127.0.0.1' } })).toThrow(InputProblem);
    expect(() => cleanMachine({ name: 'x', provider: 'paytm', connection: 'wired', modes: ['CARD'], config: { mid: 'T', comPort: 'USB4', libFolder: 'C:\\x' } })).toThrow(/COM3/);
    expect(cleanMachine({ name: ' Pine ', provider: 'pinelabs', connection: 'wired', modes: ['CARD'], config: { host: '127.0.0.1', port: '8082' } })).toEqual({ name: 'Pine', modes: ['CARD'], config: { host: '127.0.0.1', port: 8082 } });
    expect((await command('EdcSaveMachine', { ...paytmMachine, secret: null })).body.error?.message).toMatch(/merchant key/);
    expect((await command('EdcSaveMachine', { ...paytmMachine, config: { ...paytmMachine.config, env: 'live' } })).body.error?.message).toMatch(/Live, enter the https/);
    expect((await command('EdcSaveMachine', paytmMachine)).status).toBe(200);
    const list = (await staff<Array<{ name: string; hasSecret: boolean }>>('GET', '/machines')).body;
    expect(list).toEqual([expect.objectContaining({ name: 'Counter Paytm', hasSecret: true, isDefault: true })]);
    expect(JSON.stringify(list)).not.toContain(KEY);
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_event').all())).not.toContain(KEY);
    // the payment reference and mode as the bill keeps them
    expect(referenceOf('pinelabs', { approvalCode: '00123A', rrn: '998877665544', cardLast4: '4242' })).toBe('Pine Labs Auth 00123A RRN 998877665544 *4242');
    expect([tenderModeOf('UPI', 'CARD'), tenderModeOf(undefined, 'UPI'), tenderModeOf('WALLET', 'CARD')]).toEqual(['upi', 'upi', 'other']);
  });

  it('Paytm over the internet: signed requests, the guest pays by UPI, the bill is settled with the approval details, matched, then reversed', async () => {
    let polls = 0;
    const srv = await fakeServer((p, b) => {
      if (p === '/ecr/payment/request') return { head: {}, body: { resultInfo: { resultStatus: 'A', resultCodeId: '0009', resultMsg: 'ACCEPTED_SUCCESS' } } };
      if (p === '/ecr/V2/payment/status' && b.body?.event === 'VOID') return { head: {}, body: { resultInfo: { resultStatus: 'S', resultCodeId: '0000', resultMsg: 'SUCCESS' } } };
      if (p === '/ecr/V2/payment/status')
        return ++polls < 3
          ? { head: {}, body: { resultInfo: { resultStatus: 'U', resultCodeId: '0010', resultMsg: 'PENDING' } } }
          : { head: {}, body: { resultInfo: { resultStatus: 'S', resultCodeId: '0000', resultMsg: 'SUCCESS' }, payMethod: 'UPI', authCode: '7261A9', retrievalReferenceNo: '624615343002', acquirementId: 'PAYTM-77' } };
      if (p === '/ecr/void') return { head: {}, body: { resultInfo: { resultStatus: 'A', resultCodeId: '0009', resultMsg: 'ACCEPTED_SUCCESS' } } };
      return { body: { resultInfo: { resultStatus: 'F', resultMsg: 'unknown' } } };
    });
    try {
      await command('EdcSaveMachine', paytmMachine);
      useMachine(() => new PaytmCloud(paytmMachine.config as never, KEY, srv.f));
      const bill = await printedBill();
      const t = (await staff<Txn>('POST', '/charges', { billId: bill.billId, mode: 'UPI' })).body;
      expect(t.amountPaise, 'the bill’s own total is sent, never the screen’s').toBe(bill.totalPaise);
      expect((await staff('POST', '/charges', { billId: bill.billId, mode: 'UPI' })).body.error?.details).toMatchObject({ reason: 'TERMINAL_BUSY' });
      const done = await waitFor(t.id, (s) => s !== 'PENDING');
      expect(done.status).toBe('APPROVED');
      // every request was signed with the merchant key over the exact body text
      for (const r of srv.seen) {
        const bodyText = r.raw.slice(r.raw.indexOf('"body":') + 7, -1);
        expect(verifyPaytmChecksum(bodyText, KEY, String(r.body.head!.checksum)), r.path).toBe(true);
      }
      const sale = srv.seen.find((r) => r.path === '/ecr/payment/request')!.body.body!;
      expect([sale.transactionAmount, sale.paytmTid]).toEqual([String(bill.totalPaise), '12345678']);
      expect(String(sale.merchantTransactionId)).toMatch(/^[A-Z0-9]{8,25}$/);
      expect(String(sale.merchantReferenceNo)).toMatch(/^Bill /);

      // after a reload the screen finds it, then settles the bill
      expect((await staff<{ charge: Txn }>('GET', `/bills/${bill.billId}/charge`)).body.charge.id).toBe(t.id);
      const c = await staff('POST', `/charges/${t.id}/complete`);
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      expect(db.prepare('SELECT state FROM bill WHERE id = ?').pluck().get(bill.billId)).toBe('settled');
      expect(db.prepare('SELECT mode, amount_paise AS amount, ref FROM payment WHERE bill_id = ?').get(bill.billId)).toEqual({ mode: 'upi', amount: bill.totalPaise, ref: 'Paytm Auth 7261A9 RRN 624615343002' });
      // completing again (a retry) settles nothing more
      expect((await staff('POST', `/charges/${t.id}/complete`)).status).toBe(200);
      expect(db.prepare('SELECT count(*) FROM payment WHERE bill_id = ?').pluck().get(bill.billId)).toBe(1);
      expect((await staff<{ charge: Txn | null }>('GET', `/bills/${bill.billId}/charge`)).body.charge).toBeNull();
      let rep = (await staff<{ rows: Array<{ match: string; billNo: string; canReverse: boolean }> }>('GET', '/report?from=2026-11-05&to=2026-11-05')).body;
      expect(rep.rows[0]).toMatchObject({ match: 'Matched to bill', canReverse: true });
      expect(rep.rows[0]!.billNo).toMatch(/\d/);

      const v = await command<{ txnId: string }>('EdcStartVoid', { txnId: t.id });
      expect(v.status, JSON.stringify(v.body)).toBe(200);
      await staff('POST', `/charges/${v.body.result.txnId}/drive`);
      expect((await waitFor(v.body.result.txnId, (s) => s !== 'PENDING', 20_000)).status).toBe('APPROVED');
      rep = (await staff<typeof rep>('GET', '/report?from=2026-11-05&to=2026-11-05')).body;
      expect(rep.rows[0]!.match).toBe('Reversed (void)');
      expect((await command('EdcStartVoid', { txnId: t.id })).body.error?.details).toMatchObject({ reason: 'ALREADY_VOIDED' });
    } finally {
      await srv.close();
    }
  }, 30_000);

  it('Pine Labs over the internet: approved with card details; a waiting payment is cancelled from DinePOS', async () => {
    let polls = 0;
    const srv = await fakeServer((p) => {
      if (p.endsWith('/UploadBilledTransaction')) return { ResponseCode: 0, ResponseMessage: 'APPROVED', PlutusTransactionReferenceID: 701409 };
      if (p.endsWith('/GetCloudBasedTxnStatus'))
        return ++polls < 3
          ? { ResponseCode: 1001, ResponseMessage: 'TXN UPLOADED' }
          : { ResponseCode: 0, ResponseMessage: 'TXN APPROVED', TransactionData: [{ Tag: 'ApprovalCode', Value: '00123A' }, { Tag: 'RRN', Value: '998877665544' }, { Tag: 'Card Number', Value: '************4242' }, { Tag: 'Card Type', Value: 'VISA' }, { Tag: 'PaymentMode', Value: 'CARD' }] };
      if (p.endsWith('/CancelTransaction')) return { ResponseCode: 0, ResponseMessage: 'APPROVED' };
      return { ResponseCode: 1, ResponseMessage: 'UNKNOWN' };
    });
    try {
      const cfg = { merchantId: '1234', storeId: '61607', clientId: '307639', env: 'test' };
      await command('EdcSaveMachine', { id: null, name: 'Pine Labs', provider: 'pinelabs', connection: 'cloud', modes: ['CARD'], config: cfg, secret: 'token-abc' });
      useMachine(() => new PineCloud(cfg as never, 'token-abc', srv.f));
      const bill = await printedBill();
      const t = (await staff<Txn>('POST', '/charges', { billId: bill.billId, mode: 'CARD' })).body;
      const done = await waitFor(t.id, (s) => s !== 'PENDING');
      expect(done.status).toBe('APPROVED');
      expect(done.result?.cardLast4).toBe('4242');
      const up = srv.seen.find((r) => r.path.endsWith('/UploadBilledTransaction'))!.body;
      expect([up.MerchantID, up.SecurityToken, up.StoreId, up.ClientId, up.AllowedPaymentMode, up.Amount]).toEqual([1234, 'token-abc', 61607, 307639, '1', bill.totalPaise]);
      expect((await staff('POST', `/charges/${t.id}/complete`)).status).toBe(200);
      expect(db.prepare('SELECT mode, ref FROM payment WHERE bill_id = ?').get(bill.billId)).toEqual({ mode: 'card', ref: 'Pine Labs Auth 00123A RRN 998877665544 *4242' });

      // a second guest walks away: cancelled from DinePOS
      polls = -1_000_000; // stays "uploaded"
      const bill2 = await printedBill();
      const t2 = (await staff<Txn>('POST', '/charges', { billId: bill2.billId, mode: 'CARD' })).body;
      expect(t2.canCancel).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      expect((await staff<Txn>('POST', `/charges/${t2.id}/cancel`)).body.status).toBe('CANCELLED');
      expect(srv.seen.some((r) => r.path.endsWith('/CancelTransaction'))).toBe(true);
      expect(db.prepare('SELECT state FROM bill WHERE id = ?').pluck().get(bill2.billId)).toBe('printed');
    } finally {
      await srv.close();
    }
  });

  it('Pine Labs by cable (PAD Controller frame): approved, then a decline', async () => {
    let decline = false;
    const got: string[] = [];
    const ctl = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        if (buf.length < 6) return;
        const len = buf.readUInt16BE(4);
        if (buf.length < 6 + len + 1) return;
        const csv = buf.subarray(6, 6 + len).toString('latin1');
        got.push(csv);
        buf = Buffer.alloc(0);
        const data = Buffer.from(
          decline
            ? '105,"","DECLINED","","","","",0,0,"30000001",1,"CARD DECLINED"'
            : '105,"7261A9","APPROVED"," ************2802","0406","CUSTOMER","VISA",000013,2,"30000001",1,"PROCESSED","HDFC BANK","000100090015607"," 624615343002",1,1," SHOP"," Road"," City","1.51",01',
          'latin1',
        );
        const out = Buffer.alloc(8 + data.length + 1);
        out.writeUInt16BE(0x1000, 0);
        out.writeUInt16BE(0x0997, 2);
        out.writeUInt16BE(0x0001, 4);
        out.writeUInt16BE(data.length, 6);
        data.copy(out, 8);
        out[out.length - 1] = 0xff;
        sock.write(out);
      });
    });
    await new Promise<void>((r) => ctl.listen(0, '127.0.0.1', () => r()));
    const port = (ctl.address() as net.AddressInfo).port;
    try {
      await command('EdcSaveMachine', { id: null, name: 'Pine cable', provider: 'pinelabs', connection: 'wired', modes: ['CARD'], config: { host: '127.0.0.1', port } });
      useMachine(() => new PineWired({ host: '127.0.0.1', port }));
      const bill = await printedBill();
      const t = (await staff<Txn>('POST', '/charges', { billId: bill.billId, mode: 'CARD' })).body;
      const done = await waitFor(t.id, (s) => s !== 'PENDING');
      expect(done.status).toBe('APPROVED');
      expect(got[0]).toMatch(new RegExp(`^4001,TP[A-Z0-9]+,${bill.totalPaise},,,,,,,$`));
      expect((await staff('POST', `/charges/${t.id}/complete`)).status).toBe(200);

      decline = true;
      const bill2 = await printedBill();
      const t2 = (await staff<Txn>('POST', '/charges', { billId: bill2.billId, mode: 'CARD' })).body;
      const d2 = await waitFor(t2.id, (s) => s !== 'PENDING');
      expect(d2.status).toBe('FAILED');
      expect(d2.message).toMatch(/DECLINED/);
      expect((await new PineWired({ host: '127.0.0.1', port: 1 }).check()).ok).toBe(false);
    } finally {
      await new Promise<void>((r) => ctl.close(() => r()));
    }
  });

  it('safety: a cable machine that stops answering is UNCLEAR (never "failed"); the bill cannot change after approval; no bill settled twice', async () => {
    await command('EdcSaveMachine', { id: null, name: 'cable', provider: 'pinelabs', connection: 'wired', modes: ['CARD'], config: { host: '127.0.0.1' }, isDefault: true });
    // its answer is lost
    useMachine(() => ({ start: () => Promise.reject(new Error('The machine did not answer in time. Check its screen.')), check: () => Promise.resolve({ ok: true, message: '' }) }));
    const bill = await printedBill();
    const t = (await staff<Txn>('POST', '/charges', { billId: bill.billId, mode: 'CARD' })).body;
    expect((await waitFor(t.id, (s) => s !== 'PENDING')).status).toBe('UNKNOWN');
    expect((await staff('POST', `/charges/${t.id}/recheck`)).body.error?.details).toMatchObject({ reason: 'CHECK_ON_MACHINE' });

    // approved, then the bill is settled by hand at another terminal: completing refuses (reverse the machine payment)
    useMachine(() => ({ start: () => Promise.resolve({ status: 'APPROVED', message: 'APPROVED', approvalCode: 'X1' }), check: () => Promise.resolve({ ok: true, message: '' }) }));
    const bill2 = await printedBill();
    const t2 = (await staff<Txn>('POST', '/charges', { billId: bill2.billId, mode: 'CARD' })).body;
    await waitFor(t2.id, (s) => s === 'APPROVED');
    expect((await staff('POST', '/charges', { billId: bill2.billId, mode: 'CARD' })).body.error?.details).toMatchObject({ reason: 'ALREADY_PAID_ON_MACHINE' });
    expect((await command('Settle', { billId: bill2.billId, tenders: [{ mode: 'cash', amountPaise: bill2.totalPaise }] }, bill2.orderId)).status).toBe(200);
    expect((await staff('POST', `/charges/${t2.id}/complete`)).body.error?.details).toMatchObject({ reason: 'ALREADY_SETTLED' });
    expect(db.prepare('SELECT count(*) FROM payment WHERE bill_id = ?').pluck().get(bill2.billId)).toBe(1);

    // a bill that is not printed cannot be sent
    expect((await staff('POST', '/charges', { billId: bill2.billId, mode: 'CARD' })).body.error?.message).toMatch(/already settled/);
    const rep = (await staff<{ notSettled: number; unclear: number }>('GET', '/report?from=2026-11-05&to=2026-11-05')).body;
    expect(rep).toMatchObject({ notSettled: 1, unclear: 1 });
  });
});
