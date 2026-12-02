import { configSchemas, loginSchema, unlockSchema, type OutletConfig, type RoleInfo, type StaffMember } from '@dinepos/shared';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireRight as requireSessionRight, sessionToken as token } from '../auth/require-right.js';
import { lockSession, login, logout, resolveSession, unlockSession, roleRights, setupState } from '../auth/sessions.js';
import { sampleBillDocument } from '../commands/bill-design.js';
import { checkedDesign, renderOutletBill, renderOutletKot, sampleKotTicket } from '../commands/print-designs.js';
import { PosError } from '../core/errors.js';
import { getConfig } from '../core/outlet-config.js';
import { getAdminCatalog } from '../queries/admin-catalog.js';
import type { Db } from '../db/connection.js';

const kotPreviewSchema = z
  .object({
    widthMm: z.union([z.literal(58), z.literal(80)]),
    config: z.object({ 'kot.display': configSchemas['kot.display'], 'kot.design': configSchemas['kot.design'] }).partial().strict().default({}),
  })
  .strict();

const billPreviewSchema = z
  .object({ widthMm: z.union([z.literal(58), z.literal(80)]), config: z.object(configSchemas).partial().strict().default({}) })
  .strict();

export function sessionRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date; timeZone: string }): void {
  const { db, now, timeZone } = deps;
  const noStore = { 'cache-control': 'no-store' };

  /** Public: what the terminal shows before sign-in (first-run setup, or the staff list). No PINs or hashes. */
  app.get('/v1/setup-state', (_req, reply) => reply.headers(noStore).send(setupState(db)));

  app.post('/v1/sessions', (req, reply) => {
    const body = loginSchema.safeParse(req.body);
    if (!body.success) throw new PosError('VALIDATION', 'Choose your name and type your PIN (4 to 6 digits).');
    return reply.headers(noStore).send(login(db, body.data.userId, body.data.pin, now(), req.deviceId ?? undefined));
  });

  app.get('/v1/session', (req, reply) => reply.headers(noStore).send(resolveSession(db, token(req), now())));

  /** The Lock button (as in Tiffin POS): the sign-in stays; only the same person's PIN continues. */
  app.post('/v1/session/lock', (req, reply) => {
    lockSession(db, token(req), now());
    return reply.status(204).send();
  });

  app.post('/v1/session/unlock', (req, reply) => {
    const body = unlockSchema.safeParse(req.body);
    if (!body.success) throw new PosError('VALIDATION', 'Type your PIN (4 to 6 digits).');
    return reply.headers(noStore).send(unlockSession(db, token(req), body.data.pin, now()));
  });

  app.delete('/v1/session', (req, reply) => {
    logout(db, token(req), now());
    return reply.status(204).send();
  });

  /** Settings reads need a session whose role has the right without a PIN. */
  const requireRight = (req: FastifyRequest, right: 'users.manage' | 'admin') => requireSessionRight(db, req, right, now());
  const requireManageStaff = (req: FastifyRequest) => requireRight(req, 'users.manage');

  /** Everything the menu, floor and printer settings edit (inactive items included). */
  app.get('/v1/admin/catalog', (req, reply) => {
    requireRight(req, 'admin');
    return reply.headers(noStore).send(getAdminCatalog(db));
  });

  /**
   * Bill design preview (not a write): the sample bill rendered with the saved settings plus the unsaved ones in
   * the body, so the settings screen shows changes before they are saved.
   */
  app.post('/v1/bill-preview', (req, reply) => {
    requireRight(req, 'admin');
    const body = billPreviewSchema.safeParse(req.body);
    if (!body.success) {
      throw new PosError('VALIDATION', 'Invalid bill settings.', body.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    const cfg = { ...getConfig(db), ...body.data.config } as OutletConfig;
    // an unsaved design file is checked as SetConfig would (its problems come back as a list)
    if (cfg['bill.design'] && body.data.config['bill.design']) cfg['bill.design'] = checkedDesign('bill', cfg['bill.design'], now().toISOString());
    const { preview } = renderOutletBill(cfg, sampleBillDocument(cfg, now(), timeZone), body.data.widthMm);
    return reply.headers(noStore).send({ preview });
  });

  /** KOT design preview (Settings › Kitchen): a made-up ticket with the saved settings plus the unsaved ones sent. */
  app.post('/v1/kot-preview', (req, reply) => {
    requireRight(req, 'admin');
    const body = kotPreviewSchema.safeParse(req.body);
    if (!body.success) {
      throw new PosError('VALIDATION', 'Invalid KOT settings.', body.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    const cfg = { ...getConfig(db), ...body.data.config };
    if (cfg['kot.design'] && body.data.config['kot.design']) cfg['kot.design'] = checkedDesign('kot', cfg['kot.design'], now().toISOString());
    const { preview } = renderOutletKot(cfg, sampleKotTicket(now(), timeZone), body.data.widthMm);
    return reply.headers(noStore).send({ preview });
  });

  app.get('/v1/staff', (req, reply) => {
    requireManageStaff(req);
    const at = now().toISOString();
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.role_id AS roleId, r.name AS roleName, u.active, u.locked_until
         FROM app_user u JOIN role r ON r.id = u.role_id ORDER BY u.active DESC, u.name COLLATE NOCASE`,
      )
      .all() as Array<{ id: string; name: string; roleId: string; roleName: string; active: number; locked_until: string | null }>;
    const staff: StaffMember[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      roleId: r.roleId,
      roleName: r.roleName,
      active: r.active === 1,
      locked: r.locked_until !== null && r.locked_until > at,
    }));
    return reply.headers(noStore).send({ staff });
  });

  app.get('/v1/roles', (req, reply) => {
    requireManageStaff(req);
    const rows = db
      .prepare(`SELECT r.id, r.name, r.discount_limit_bp, (SELECT count(*) FROM app_user u WHERE u.role_id = r.id AND u.active = 1) AS members FROM role r ORDER BY r.rowid`)
      .all() as Array<{ id: string; name: string; discount_limit_bp: number; members: number }>;
    const roles: RoleInfo[] = rows.map((r) => ({ id: r.id, name: r.name, discountLimitBp: r.discount_limit_bp, members: r.members, rights: roleRights(db, r.id) }));
    return reply.headers(noStore).send({ roles });
  });
}
