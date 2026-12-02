// P7-03 (ADR-0006): Settings › Licence › "Start free trial" / "Sign in to your account" / "Request free licence". The server (never the terminal)
// signs in to DinePOS Cloud, then saves the verified account and licence together. The password is only passed through.
import { createHash } from 'node:crypto';
import type { LicenceInfo } from '@dinepos/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRight, sessionToken } from '../auth/require-right.js';
import { resolveSession } from '../auth/sessions.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { accountInfo, licenceAccount, requireLicenceEmail } from '../licence/account.js';
import type { LicenceGate } from '../licence/gate.js';
import type { Execute, OnlineConnector } from '../online/connector.js';
import { PRODUCT } from '../licence/licence.js';
import type { SyncAgent } from '../sync/sync-agent.js';
import { seatsUsed } from './licence.js';

/** DinePOS Cloud, unless the outlet is already linked to one (Settings › Online orders › Order hub) or DINEPOS_CLOUD_URL says otherwise. */
export const DEFAULT_CLOUD_URL = 'https://portal.posinext.com';
const accountEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));

const body = z
  .object({
    mode: z.enum(['trial', 'signin']),
    email: accountEmail,
    password: z.string().min(1).max(200),
  })
  .strict();
const freeBody = z
  .object({
    email: accountEmail,
    password: z.string().min(1).max(200),
  })
  .strict();

interface CloudAnswer {
  kind?: string;
  key?: string;
  expiresAt?: number;
  store?: { slug: string; name: string };
  deviceKey?: string | null;
  error?: { code?: string; message?: string };
}

export function licenceActivationRoutes(
  app: FastifyInstance,
  deps: { db: Db; now: () => Date; licence: LicenceGate; execute: Execute; connector: OnlineConnector; sync: SyncAgent; cloudUrl?: string; fetch?: typeof fetch },
): void {
  const { db, now } = deps;
  const licenceInfo = (): LicenceInfo => ({ ...deps.licence.status(db, now()), enforced: deps.licence.enforced, used: seatsUsed(db) });

  /** Prefer the cloud where this account activated its licence. */
  const target = () => {
    const hub = db.prepare('SELECT hub_url FROM online_link WHERE id = 1 AND device_key IS NOT NULL').pluck().get() as string | undefined;
    const cloud = (licenceAccount(db).account_cloud_url ?? deps.cloudUrl ?? hub ?? DEFAULT_CLOUD_URL).replace(/\/+$/, '');
    const outlet = db.prepare("SELECT value FROM config WHERE key = 'outlet.name'").pluck().get() as string | undefined;
    return { cloud, outletName: outlet ? (JSON.parse(outlet) as string) : 'DinePOS outlet' };
  };
  /** POSTs to the cloud; a network failure becomes a clear message (and the cause, for the log and the screen's details). */
  const post = async (req: { log: { warn: (o: object, m: string) => void } }, cloud: string, path: string, payload: object): Promise<Response> => {
    try {
      return await (deps.fetch ?? fetch)(`${cloud}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      const cause = e instanceof Error ? ((e.cause as { code?: string; message?: string } | undefined)?.code ?? (e.cause as Error | undefined)?.message ?? e.message) : String(e);
      req.log.warn({ cloud, cause }, `licence ${path}: DinePOS Cloud not reached`);
      const here = process.platform === 'android' ? 'this device' : 'this PC';
      throw new PosError('INVALID_STATE', `DinePOS Cloud could not be reached. Connect ${here} to the internet to activate, or paste a licence key below.`, { reason: 'cloud_unreachable', cause });
    }
  };
  const refused = (res: Response, j: CloudAnswer | null, fallback: string) => {
    const code = j?.error?.code ?? 'CLOUD_ERROR';
    return new PosError(res.status === 401 || res.status === 400 ? 'VALIDATION' : 'INVALID_STATE', j?.error?.message ?? fallback, { reason: code.toLowerCase() });
  };

  app.get('/v1/licence/account', (req, reply) => {
    requireRight(db, req, 'admin', now());
    return reply.header('cache-control', 'no-store').send(accountInfo(db));
  });

  app.post('/v1/licence/refresh', async (req) => {
    requireRight(db, req, 'admin', now());
    if (!deps.licence.enforced) throw new PosError('INVALID_STATE', 'Licences are not checked in a development run.');
    if (!accountInfo(db).canRefresh) throw new PosError('INVALID_STATE', 'Sign in to connect your DinePOS account first.');
    await deps.sync.checkLicence();
    return { licence: licenceInfo(), account: accountInfo(db), message: deps.sync.status().licence.result };
  });

  app.post('/v1/licence/activate', async (req) => {
    requireRight(db, req, 'admin', now());
    const parsed = body.safeParse(req.body);
    if (!parsed.success) throw new PosError('VALIDATION', 'Enter your DinePOS account email and password.');
    if (!deps.licence.enforced) throw new PosError('INVALID_STATE', 'Licences are not checked in a development run.');
    requireLicenceEmail(licenceAccount(db), parsed.data.email);
    const { cloud, outletName } = target();
    const res = await post(req, cloud, '/v1/activate', { ...parsed.data, hardwareId: deps.licence.hardwareId, outletName, link: true, product: PRODUCT });
    const j = (await res.json().catch(() => null)) as CloudAnswer | null;
    if (!res.ok || !j?.key) throw refused(res, j, 'DinePOS Cloud could not activate this PC. Please try again.');

    const session = resolveSession(db, sessionToken(req), now());
    const actor = { deviceId: req.deviceId, userId: session.user.id, sessionKey: createHash('sha256').update(`approval:${sessionToken(req)}`).digest('hex').slice(0, 32) };
    const link = j.deviceKey && j.store ? { hubUrl: cloud, deviceKey: j.deviceKey, storeSlug: j.store.slug, storeName: j.store.name } : undefined;
    deps.execute('ActivateLicence', { key: j.key, email: parsed.data.email, ...(link ? { link } : {}) }, actor);
    deps.connector.refresh();
    const account = accountInfo(db);
    return { kind: j.kind ?? null, store: j.store ?? null, linked: account.canRefresh, account, licence: licenceInfo() };
  });

  // 2026-11-30: Settings › Licence › "Request free licence". DinePOS Cloud opens a support ticket; nothing is installed
  // now. When the request is approved, a linked outlet gets the Free key by itself; otherwise "Sign in" installs it.
  app.post('/v1/licence/free-request', async (req) => {
    requireRight(db, req, 'admin', now());
    const parsed = freeBody.safeParse(req.body);
    if (!parsed.success) throw new PosError('VALIDATION', 'Enter your DinePOS account email and password.');
    if (!deps.licence.enforced) throw new PosError('INVALID_STATE', 'Licences are not checked in a development run.');
    requireLicenceEmail(licenceAccount(db), parsed.data.email);
    const { cloud, outletName } = target();
    const res = await post(req, cloud, '/v1/free-licence/request', { ...parsed.data, hardwareId: deps.licence.hardwareId, outletName, product: PRODUCT });
    const j = (await res.json().catch(() => null)) as (CloudAnswer & { ticket?: number | null; again?: boolean }) | null;
    if (!res.ok || !j) throw refused(res, j, 'DinePOS Cloud could not send the request. Please try again.');
    requireRight(db, req, 'admin', now());
    requireLicenceEmail(licenceAccount(db), parsed.data.email);
    const licence = deps.licence.status(db, now());
    if (licence.plan !== 'free' || licence.state === 'grace' || licence.state === 'expired') {
      db.prepare('UPDATE licence SET free_request_email = ?, free_request_ticket = ? WHERE id = 1').run(parsed.data.email, j.ticket ?? null);
    }
    return { ticket: j.ticket ?? null, again: j.again === true };
  });
}
