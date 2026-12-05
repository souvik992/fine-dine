import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRight } from '../auth/require-right.js';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { listCustomers } from '../queries/customers.js';

const customersQuery = z.object({ q: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).strict();

/** Settings › Customers (read only; customers come from the name and mobile typed on orders). */
export function customerRoutes(app: FastifyInstance, deps: { db: Db; now: () => Date }): void {
  const { db, now } = deps;
  app.get('/v1/customers', (req, reply) => {
    requireRight(db, req, 'admin', now());
    const q = customersQuery.safeParse(req.query);
    if (!q.success) throw new PosError('VALIDATION', 'Search by up to 60 letters or digits.', q.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    return reply.header('cache-control', 'no-store').send(listCustomers(db, q.data));
  });
}
