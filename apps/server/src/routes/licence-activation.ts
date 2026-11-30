// P7-03 (ADR-0006): Settings › Licence › "Start free trial" / "Sign in to your account" / "Request free licence". The server (never the terminal)
// sends the account's email and password with this PC's hardware id to DinePOS Cloud, then installs the key it gets
// with InstallLicence and, the first time, stores the cloud link with SaveOnlineLink (so renewals arrive by
// themselves). The password is only passed through: never stored, logged or audited.
import { createHash } from 'node:crypto';
import type { LicenceInfo } from '@dinepos/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRight, sessionToken } from '../auth/require-right.js';
import { resolveSession } from '../auth/sessions.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import type { LicenceGate } from '../licence/gate.js';
import type { Execute, OnlineConnector } from '../online/connector.js';
import { PRODUCT } from '../licence/licence.js';
import { seatsUsed } from './licence.js';

/** DinePOS Cloud, unless the outlet is already linked to one (Settings › Online orders › Order hub) or DINEPOS_CLOUD_URL says otherwise. */
export const DEFAULT_CLOUD_URL = 'https://portal.posinext.com';

const body = z
  .object({
    mode: z.enum(['trial', 'signin']),
    email: z.string().trim().min(3).max(254),
    password: z.string().min(1).max(200),
  })
  .strict();
const freeBody = z
  .object({
    email: z.string().trim().min(3).max(254),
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
  deps: { db: Db; now: () => Date; licence: LicenceGate; execute: Execute; connector: OnlineConnector; cloudUrl?: string; fetch?: typeof fetch },
): void {
  const { db, now } = deps;
  /** Where to send the request (the linked cloud, else DinePOS Cloud), whether the outlet is linked, and its name. */
  const target = () => {
    const link = db.prepare('SELECT hub_url, device_key FROM online_link WHERE id = 1').get() as { hub_url: string | null; device_key: string | null } | undefined;
    const linked = !!link?.hub_url && !!link.device_key;
    const cloud = (deps.cloudUrl ?? (linked ? link.hub_url! : DEFAULT_CLOUD_URL)).replace(/\/+$/, '');
    const outlet = db.prepare("SELECT value FROM config WHERE key = 'outlet.name'").pluck().get() as string | undefined;
    return { linked, cloud, outletName: outlet ? (JSON.parse(outlet) as string) : 'DinePOS outlet' };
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

  app.post('/v1/licence/activate', async (req) => {
    requireRight(db, req, 'admin', now());
    const parsed = body.safeParse(req.body);
    if (!parsed.success) throw new PosError('VALIDATION', 'Enter your DinePOS account email and password.');
    if (!deps.licence.enforced) throw new PosError('INVALID_STATE', 'Licences are not checked in a development run.');
    const { linked, cloud, outletName } = target();
    const res = await post(req, cloud, '/v1/activate', { ...parsed.data, hardwareId: deps.licence.hardwareId, outletName, link: !linked, product: PRODUCT });
    const j = (await res.json().catch(() => null)) as CloudAnswer | null;
    if (!res.ok || !j?.key) throw refused(res, j, 'DinePOS Cloud could not activate this PC. Please try again.');

    const session = resolveSession(db, sessionToken(req), now());
    const actor = { deviceId: req.deviceId, userId: session.user.id, sessionKey: createHash('sha256').update(`approval:${sessionToken(req)}`).digest('hex').slice(0, 32) };
    deps.execute('InstallLicence', { key: j.key }, actor);
    if (!linked && j.deviceKey && j.store) {
      deps.execute('SaveOnlineLink', { hubUrl: cloud, deviceKey: j.deviceKey, storeSlug: j.store.slug, storeName: j.store.name }, actor);
      deps.connector.refresh();
    }
    const info: LicenceInfo = { ...deps.licence.status(db, now()), enforced: true, used: seatsUsed(db) };
    return { kind: j.kind ?? null, store: j.store ?? null, linked: linked || !!j.deviceKey, licence: info };
  });

  // 2026-11-30: Settings › Licence › "Request free licence". DinePOS Cloud opens a support ticket; nothing is installed
  // now. When the request is approved, a linked outlet gets the Free key by itself; otherwise "Sign in" installs it.
  app.post('/v1/licence/free-request', async (req) => {
    requireRight(db, req, 'admin', now());
    const parsed = freeBody.safeParse(req.body);
    if (!parsed.success) throw new PosError('VALIDATION', 'Enter your DinePOS account email and password.');
    if (!deps.licence.enforced) throw new PosError('INVALID_STATE', 'Licences are not checked in a development run.');
    const { cloud, outletName } = target();
    const res = await post(req, cloud, '/v1/free-licence/request', { ...parsed.data, hardwareId: deps.licence.hardwareId, outletName, product: PRODUCT });
    const j = (await res.json().catch(() => null)) as (CloudAnswer & { ticket?: number | null; again?: boolean }) | null;
    if (!res.ok || !j) throw refused(res, j, 'DinePOS Cloud could not send the request. Please try again.');
    return { ticket: j.ticket ?? null, again: j.again === true };
  });
}
