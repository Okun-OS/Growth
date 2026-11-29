import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenant } from '@okun/db';
import { listNotifications, type CoreDeps } from '@okun/core';
import { requireTenant } from '../server.js';

export async function registerNotificationRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/notifications', async (req) => {
    const auth = requireTenant(req);
    const { filter } = z.object({ filter: z.enum(['all', 'unread', 'approvals']).default('all') }).parse(req.query);
    return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => listNotifications(tx, auth.userId, filter));
  });
}
