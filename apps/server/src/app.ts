import { newId } from '@dinepos/shared';
import { OnlineConnector, SYSTEM_ACTOR, type Execute } from './online/connector.js';
import { onlineRoutes } from './routes/online.js';
import { syncRoutes } from './routes/sync.js';
import { whatsappRoutes } from './routes/whatsapp.js';
import { SyncAgent } from './sync/sync-agent.js';
import { executeCommand, type ExecuteDeps } from './core/execute-command.js';
import fastifyCors from '@fastify/cors';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ulid } from 'ulid';
import { sessionAuth, type Authenticator } from './auth/authenticate.js';
import { commandRegistry, coreHandlers } from './commands/registry.js';
import type { AddonSet } from './addons/loader.js';
import { addonRoutes, RELAY_HEADER, relayedAddress } from './routes/addons.js';
import { CloudTunnel, type TunnelAnswer, type TunnelRequest } from './cloud/tunnel.js';
import { AgentBroker } from './print/agent-broker.js';
import { printAgentRoutes } from './routes/print-agent.js';
import { printerSetupRoutes, type PrinterSetupDeps } from './routes/printer-setup.js';
import { mapRoutes } from './routes/maps.js';
import type { WebSocket as WsSocket } from 'ws';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { GuestAnswer, GuestRequest } from './online/connector.js';
import { linkRow } from './online/online-support.js';
import { getFloor } from './queries/floor.js';
import { getMenu } from './queries/menu.js';
import { getOrderSnapshot } from './queries/order-snapshot.js';
import { getConfig } from './core/outlet-config.js';
import { lanAddresses } from './banner.js';
import { DEFAULT_ALLOWED_ORIGINS } from './config.js';
import { createRegistry, type CommandRegistry } from './core/command-handler.js';
import type { DeviceKind } from './core/context.js';
import { unenforcedGate, type LicenceGate } from './licence/gate.js';
import { PosError } from './core/errors.js';
import { EventBus, noopPrintWaker, type PrintWaker } from './core/events.js';
import { roleRights, type RightsPolicy } from './core/rights.js';
import type { Db } from './db/connection.js';
import type { PrinterStatus } from './print/print-queue.js';
import { RealtimeHub, type HubOptions } from './realtime/hub.js';
import { commandRoutes } from './routes/commands.js';
import { healthRoutes } from './routes/health.js';
import { licenceRoutes } from './routes/licence.js';
import { licenceActivationRoutes } from './routes/licence-activation.js';
import { queryRoutes } from './routes/queries.js';
import { sessionRoutes } from './routes/sessions.js';
import { stockRoutes } from './routes/stock.js';
import { couponRoutes } from './routes/coupons.js';
import { customerRoutes } from './routes/customers.js';
import { loyaltyRoutes } from './routes/loyalty.js';
import { cashierRoutes } from './routes/cashier.js';
import { deviceRoutes } from './routes/devices.js';
import { reportRoutes } from './routes/reports.js';
import { defaultWebDir, isWebAppPath, webAppRoutes } from './routes/web-apps.js';
import { deviceTokenOf, deviceUnpaired, isLoopback, MASTER_DEVICE_ID, resolveDevice, touchDevice } from './auth/devices.js';
import { backupRoutes } from './routes/backups.js';
import type { BackupScheduler } from './backup/scheduler.js';
import { isAllowedOrigin, streamRoutes } from './routes/stream.js';

export interface AppDeps {
  db: Db;
  timeZone: string;
  now?: () => Date;
  startedAt?: Date;
  logger?: FastifyServerOptions['logger'];
  registry?: CommandRegistry;
  rights?: RightsPolicy;
  auth?: Authenticator;
  bus?: EventBus;
  printWaker?: PrintWaker;
  /** Live printer status for GET /v1/printers. */
  printQueue?: { status(printerId: string): PrinterStatus | undefined; error?(printerId: string): string | undefined };
  /** Browser origins allowed for CORS and the stream. */
  allowedOrigins?: readonly string[];
  hub?: HubOptions;
  /**
   * Device tokens (P2-02): 'required' (default) refuses requests from unpaired devices; 'off' for tools and tests
   * that predate pairing. The master PC (loopback) is trusted unless `trustLoopback` is false (tests).
   */
  devices?: 'required' | 'off';
  /** Built captain app folder (P3-01); defaults to the repo build or the bundle's web/captain. */
  captainDir?: string;
  /** P7-03: DinePOS Cloud for licence activation (default: the linked order hub, else portal.posinext.com). */
  cloudUrl?: string;
  /** P7-04: the billing terminal's built screens for a browser (/pos); defaults like captainDir. */
  posDir?: string;
  /** Built kitchen display app folder (P4-02); defaults like captainDir. */
  kdsDir?: string;
  trustLoopback?: boolean;
  /** Backups and restore (P2-08); absent in tests that do not need them. */
  backups?: { scheduler: BackupScheduler; dataDir: string; requestRestart: () => void };
  /** P2-09: the licence check (default: not enforced, as in tests). */
  licence?: LicenceGate;
  /** P4-06 / P4-05: how the connector and the sync agent reach the order hub (tests pass a fake). */
  onlineFetch?: typeof fetch;
  /** Tests: what Settings › Printers finds plugged into the PC (default: the real scan on Windows). */
  printerScan?: PrinterSetupDeps['scan'];
  /** Where map pictures are saved for offline use (<data dir>/tiles); tests pass a fake fetch. */
  maps?: { dir?: string; fetch?: typeof fetch };
  /** P5-01: the signed add-ons loaded at start (server.ts); absent when none. */
  addons?: AddonSet;
  /** P6-04: a hosted outlet's host key (DinePOS Cloud on the same machine acts as the master device with it). */
  hostKey?: string;
  /** P6-03: print agents (shared with the print queue). */
  agents?: AgentBroker;
  /** The port the server listens on (add-ons print it in links such as table QR codes). */
  port?: number;
}

// Secrets never reach the log (docs/07-security-licensing.md).
export const LOG_REDACT = [
  'req.headers.authorization',
  'req.headers["x-user-session"]',
  'req.headers["x-manager-pin"]',
];

export type DinePosApp = FastifyInstance & { realtime: RealtimeHub; online: OnlineConnector; sync: SyncAgent; guestRelay: (r: GuestRequest) => Promise<GuestAnswer>; cloud: CloudTunnel };

/** Builds the HTTP app without listening, so tests can use `app.inject()`. */
/** P6-04: the header DinePOS Cloud sends with a hosted outlet's host key. */
export const HOST_KEY_HEADER = 'x-dinepos-host-key';

function isHostKey(given: string | string[] | undefined, key: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildApp(deps: AppDeps): DinePosApp {
  const { db, timeZone, now = () => new Date(), logger = false } = deps;
  const startedAt = deps.startedAt ?? now();
  const allowedOrigins = deps.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const bus = deps.bus ?? new EventBus();
  const app = Fastify({
    logger,
    bodyLimit: 1024 * 1024,
    genReqId: () => ulid(),
    requestIdHeader: false,
  });

  app.addHook('onSend', async (req, reply) => {
    void reply.header('x-request-id', req.id);
  });

  // P5-03 / P6-02: requests that came through the cloud are replayed here with this secret (never a LAN client's)
  const relaySecret = randomBytes(24).toString('base64url');
  app.decorateRequest('viaCloud', false);
  app.addHook('onRequest', (req, _reply, done) => {
    req.viaCloud = relayedAddress(req.headers[RELAY_HEADER], relaySecret) !== null;
    done();
  });

  // Every request names its device (P2-02): a paired device's token, or the master PC itself (loopback).
  const trustLoopback = deps.trustLoopback ?? true;
  const hostKey = deps.hostKey;
  app.decorateRequest('deviceId', null);
  app.decorateRequest('deviceKind', null);
  if (deps.devices !== 'off') {
    app.addHook('onRequest', (req, _reply, done) => {
      const url = req.url.split('?')[0]!;
      // Public: health, pairing itself, CORS preflight; the stream checks its hello instead.
      if (req.method === 'OPTIONS' || url === '/v1/health' || url === '/v1/stream' || url.startsWith('/v1/pairing-requests')) return done();
      // The apps' files; their API calls carry a token.
      if (isWebAppPath(url)) return done();
      // P5-01: add-ons' guest pages and guest API (public, rate limited) and their signed screens
      if (url.startsWith('/a/')) return done();
      // P6-03: print agents carry their own key (routes/print-agent.ts)
      if (url.startsWith('/v1/print-agent/')) return done();
      // P6-04: the DinePOS Cloud process hosting this outlet (the owner's first steps from its admin page)
      if (hostKey && isHostKey(req.headers[HOST_KEY_HEADER], hostKey)) {
        req.deviceId = MASTER_DEVICE_ID;
        req.deviceKind = 'master';
        return done();
      }
      // through the cloud it is a remote device, whatever the replay's own address (P6-02)
      if (trustLoopback && isLoopback(req.ip) && !req.viaCloud) {
        req.deviceId = MASTER_DEVICE_ID;
        req.deviceKind = 'master';
        return done();
      }
      const device = resolveDevice(db, deviceTokenOf(req.headers.authorization));
      if (!device) return done(deviceUnpaired());
      req.deviceId = device.id;
      req.deviceKind = device.kind;
      touchDevice(db, device.id, now());
      done();
    });
  }

  void app.register(fastifyCors, {
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin, undefined, allowedOrigins)),
    methods: ['GET', 'POST'],
    allowedHeaders: ['content-type', 'authorization', 'x-user-session', 'x-manager-pin'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });
  void app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof PosError) {
      if (err.httpStatus >= 500) req.log.error({ err }, 'command failed');
      return reply
        .status(err.httpStatus)
        .send({ ...errorBody(err.code, err.message, err.details), ...(err.order ? { order: err.order } : {}) });
    }
    const e = err as { validation?: unknown; statusCode?: number; message?: string };
    if (e.validation) {
      return reply.status(400).send(errorBody('VALIDATION', e.message ?? 'Invalid request.', e.validation));
    }
    if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
      // Fastify's own client errors (bad JSON, body too large, wrong content type).
      return reply.status(e.statusCode).send(errorBody('VALIDATION', e.message ?? 'Bad request.'));
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send(errorBody('INTERNAL', 'Something went wrong on the server. Please try again.'));
  });

  app.setNotFoundHandler((req, reply) =>
    reply.status(404).send(errorBody('NOT_FOUND', `No route for ${req.method} ${req.url.split('?')[0]}.`)),
  );

  const hub = new RealtimeHub(db, bus, {
    now,
    authorizeDevice:
      deps.devices === 'off'
        ? () => MASTER_DEVICE_ID
        : (token, ip) => (trustLoopback && isLoopback(ip) ? MASTER_DEVICE_ID : (resolveDevice(db, token ?? undefined)?.id ?? null)),
    ...deps.hub,
  });
  app.addHook('preClose', (done) => {
    hub.closeAll();
    done();
  });

  const licenceGate = deps.licence ?? unenforcedGate();
  healthRoutes(app, { db, timeZone, now, startedAt, backupStatus: deps.backups ? () => deps.backups!.scheduler.status() : undefined, licence: () => licenceGate.status(db, now()) });
  licenceRoutes(app, { db, now, licence: licenceGate });
  const addons = deps.addons;
  queryRoutes(app, { db, timeZone, now, badges: addons ? () => addons.badges() : undefined, printerStatus: deps.printQueue ? (id) => deps.printQueue!.status(id) : undefined, printerError: deps.printQueue ? (id) => deps.printQueue!.error?.(id) : undefined });
  const executeDeps: ExecuteDeps = {
      db,
      timeZone,
      now,
      registry: deps.registry ?? (addons?.commands().length ? createRegistry([...coreHandlers, ...addons.commands()]) : commandRegistry),
      rights: deps.rights ?? roleRights,
      bus,
      printWaker: deps.printWaker ?? noopPrintWaker,
      licence: licenceGate,
      hosted: Boolean(deps.hostKey),
      onPostCommitError: (err, stage) => app.log.error({ err, stage }, 'post-commit step failed'),
    };
  const auth = deps.auth ?? sessionAuth(db, now);
  // P5-03: guest requests the order hub relays (phones on mobile data) are replayed here, for add-on guest pages only
  const guestRelay = async (r: GuestRequest): Promise<GuestAnswer> => {
    const m = /^\/a\/([a-z][a-z0-9]{1,19})\//.exec(String(r.path));
    if (!m || r.path.includes('..') || r.path.includes('/_pkg/') || !addons?.hubAllowed(m[1]!)) {
      const body = { ok: false, error: { code: 'NOT_FOUND', message: 'This page is not available through the internet. Please ask a member of staff.' } };
      return { status: 404, contentType: 'application/json; charset=utf-8', cacheControl: 'no-store', bodyBase64: Buffer.from(JSON.stringify(body)).toString('base64') };
    }
    const headers: Record<string, string> = { [RELAY_HEADER]: `${relaySecret} ${String(r.ip).replace(/\s/g, '')}` };
    if (r.method === 'POST') headers['content-type'] = 'application/json';
    const res = await app.inject({ method: r.method === 'POST' ? 'POST' : 'GET', url: `${r.path}${r.query ? `?${r.query}` : ''}`, headers, ...(r.method === 'POST' ? { payload: r.body ?? '{}' } : {}) });
    const cc = res.headers['cache-control'];
    return { status: res.statusCode, contentType: String(res.headers['content-type'] ?? 'application/octet-stream'), cacheControl: typeof cc === 'string' ? cc : null, bodyBase64: res.rawPayload.toString('base64') };
  };
  commandRoutes(app, executeDeps, auth);
  if (addons) {
    addons.bind({
      execute: (body, actor) => executeCommand(executeDeps, body, actor),
      floor: () => getFloor(db, now(), timeZone, () => addons.badges()),
      menu: () => getMenu(db),
      order: (orderId) => getOrderSnapshot(db, orderId) ?? null,
      config: () => getConfig(db),
      network: () => ({ addresses: lanAddresses(), port: deps.port ?? 0 }),
      hub: () => {
        const l = linkRow(db);
        return l.device_key && l.hub_url && l.store_slug ? { url: l.hub_url.replace(/\/+$/, ''), storeSlug: l.store_slug, connected: online.status().connection === 'connected' } : null;
      },
      newId,
    });
    addonRoutes(app, { db, addons, auth, rights: executeDeps.rights, relaySecret });
    app.addHook('onClose', async () => addons.stop());
  }

  // P4-06: online orders through the order hub. Started by the server (server.ts); idle unless switched on and paired.
  const execute: Execute = (type, payload, actor = SYSTEM_ACTOR) =>
    executeCommand(executeDeps, { commandId: newId(), type, payload, createdAt: now().toISOString() }, actor);
  const online = new OnlineConnector({ db, now, execute, bus, relay: guestRelay, wantsHub: () => addons?.wantsHub() ?? false, ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}), log: { info: (m, d) => app.log.info(d ?? {}, m), warn: (m, d) => app.log.warn(d ?? {}, m) } });
  // P4-05: the outbox sent up to the same hub, licence renewals fetched down. Started by the server; idle unless paired.
  const sync = new SyncAgent({ db, now, execute, bus, ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}), log: { info: (m, d) => app.log.info(d ?? {}, m), warn: (m, d) => app.log.warn(d ?? {}, m) } });
  // P6-02: terminals, captain phones and kitchen screens through DinePOS Cloud (tunnelled to this PC)
  const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'] as const;
  const cloudInject = async (r: TunnelRequest): Promise<TunnelAnswer> => {
    const method = METHODS.find((m) => m === r.method.toUpperCase());
    if (!method || !r.path.startsWith('/') || r.path.startsWith('//')) {
      return { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' }, body: Buffer.from(JSON.stringify(errorBody('VALIDATION', 'Bad request.'))) };
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers)) if (k !== 'host' && k !== RELAY_HEADER && k !== HOST_KEY_HEADER && typeof v === 'string') headers[k] = v;
    headers[RELAY_HEADER] = `${relaySecret} cloud`;
    const res = await app.inject({ method, url: r.path, headers, ...(r.body?.length ? { payload: r.body } : {}) });
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) {
      if (k === 'content-length' || k === 'transfer-encoding' || k === 'connection' || v === undefined) continue;
      out[k] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    return { status: res.statusCode, headers: out, body: res.rawPayload };
  };
  const cloud = new CloudTunnel({
    db,
    bus,
    inject: cloudInject,
    // a device's stream through the cloud is never the master PC's own: authorised by its device token alone
    attachStream: (socket) => hub.attach(socket as unknown as WsSocket, 'cloud'),
    ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}),
    log: { info: (m, d) => app.log.info(d ?? {}, m), warn: (m, d) => app.log.warn(d ?? {}, m) },
  });
  app.get('/v1/cloud', (_req, reply) => reply.header('cache-control', 'no-store').send(cloud.status()));
  const agents = deps.agents ?? new AgentBroker();
  printAgentRoutes(app, { db, agents, now });
  printerSetupRoutes(app, { db, now, ...(deps.printerScan ? { scan: deps.printerScan } : {}) });
  mapRoutes(app, { now, ...deps.maps });
  app.addHook('onClose', async () => {
    await online.stop();
    await sync.stop();
    await cloud.stop();
    agents.close();
  });
  onlineRoutes(app, { db, now, connector: online, execute, ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}) });
  // P7-03: trial / sign-in activation through DinePOS Cloud (DINEPOS_CLOUD_URL for a test cloud)
  const cloudUrl = deps.cloudUrl ?? process.env.DINEPOS_CLOUD_URL;
  licenceActivationRoutes(app, { db, now, licence: licenceGate, execute, connector: online, sync, ...(cloudUrl ? { cloudUrl } : {}), ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}) });
  syncRoutes(app, { db, now, agent: sync });
  whatsappRoutes(app, { db, now, ...(deps.onlineFetch ? { fetch: deps.onlineFetch } : {}) });
  sessionRoutes(app, { db, now, timeZone });
  stockRoutes(app, { db, now });
  couponRoutes(app, { db, now, timeZone });
  customerRoutes(app, { db, now });
  loyaltyRoutes(app, { db, now });
  cashierRoutes(app, { db, now, timeZone });
  deviceRoutes(app, { db, now });
  reportRoutes(app, { db, now, timeZone });
  webAppRoutes(app, 'captain', deps.captainDir ?? defaultWebDir('captain'));
  webAppRoutes(app, 'kds', deps.kdsDir ?? defaultWebDir('kds'));
  webAppRoutes(app, 'pos', deps.posDir ?? defaultWebDir('pos'));
  if (deps.backups) backupRoutes(app, { db, now, timeZone, dataDir: deps.backups.dataDir, backups: deps.backups.scheduler, requestRestart: deps.backups.requestRestart });
  streamRoutes(app, hub, allowedOrigins);
  return Object.assign(app, { realtime: hub, online, sync, guestRelay, cloud });
}

function errorBody(code: string, message: string, details?: unknown) {
  return { ok: false as const, error: { code, message, ...(details === undefined ? {} : { details }) } };
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the device check (P2-02); null when devices are off. */
    deviceId: string | null;
    /** The paired device's kind, or `master` for the master PC itself (P4-02: device rights). */
    deviceKind: DeviceKind | null;
    /** P6-02: replayed from DinePOS Cloud (a remote device), never the master PC itself. */
    viaCloud: boolean;
  }
}
