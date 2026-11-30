/**
 * Generischer Aktionsendpunkt: Die Web-App führt alle schreibenden Vorgänge über dieselben
 * Aktionen aus, die auch Growth AI nutzt (D08, E22). Idempotenz über den Header „Idempotency-Key“.
 */
import type { FastifyInstance } from 'fastify';
import { ACCESS_PENDING_ACTIONS, runAction, type CoreDeps } from '@okun/core';
import { requireTenant } from '../server.js';

export async function registerActionRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.post<{ Params: { name: string } }>('/api/actions/:name', async (req) => {
    // Ohne Freischaltung nur Tarifbuchung und Demo-Anfrage
    const auth = requireTenant(req, { allowPending: ACCESS_PENDING_ACTIONS.has(req.params.name) });
    const key = req.headers['idempotency-key'];
    const idempotencyKey = typeof key === 'string' && key.length >= 8 && key.length <= 200 ? key : null;
    const result = await runAction(deps, deps.registry, {
      tenantId: auth.tenantId,
      actor: { type: 'user', userId: auth.userId, role: auth.role },
      name: req.params.name,
      input: req.body ?? {},
      idempotencyKey,
      requestId: req.id,
    });
    return result;
  });

  /** Für Transparenz: welche Aktionen gibt es, welche darf die Rolle ausführen, welche nutzt die KI. */
  app.get('/api/actions', async (req) => {
    const auth = requireTenant(req);
    return {
      actions: deps.registry.list().map((a) => ({ name: a.name, title: a.title, effect: a.effect, permission: a.permission, aiExposed: a.aiExposed })),
      role: auth.role,
    };
  });
}
