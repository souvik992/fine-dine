import { phoneDigits, type LoyaltyAccount } from '@dinepos/shared';
import type { FastifyInstance } from 'fastify';
import { requireRight } from '../auth/require-right.js';
import { PosError } from '../core/errors.js';
import { getConfig } from '../core/outlet-config.js';
import type { Db } from '../db/connection.js';
import { loyaltyBalance } from '../commands/loyalty-support.js';

/** Loyalty points (docs/03 "Loyalty points"). Earning and redeeming happen in Settle and PrintBill. */
export function loyaltyRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date }): void {
  const { db, now } = deps;

  // The bill dialog's Points tab: a guest's balance and the outlet's rules
  app.get<{ Params: { phone: string } }>('/v1/loyalty/:phone', (req, reply) => {
    requireRight(db, req, 'bill.print', now());
    const phone = req.params.phone.length <= 20 ? phoneDigits(req.params.phone) : null;
    if (!phone || phone.length < 6) throw new PosError('VALIDATION', 'Type the guest’s mobile number.');
    const settings = getConfig(db)['loyalty.settings'];
    const body: LoyaltyAccount = { enabled: settings.enabled, phone, balance: loyaltyBalance(db, phone), settings };
    return reply.header('cache-control', 'no-store').send(body);
  });
}
