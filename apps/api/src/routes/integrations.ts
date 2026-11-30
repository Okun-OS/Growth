/**
 * Integrationscenter – lesende Endpunkte für Übersicht mit Zustand je Verbindung, Synchronisierungsläufe,
 * Feldzuordnung und Einstellungen (I01–I40). Schreibend ausschließlich über /api/actions.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@okun/db';
import { createHash } from 'node:crypto';
import { AppError, fieldMappingView, integrationCenterOverview, integrationSettingsFor, isAppError, LIVE_PROVIDERS, listSyncRuns, readOauthState, runAction, type CoreDeps, type LiveProvider } from '@okun/core';
import { roleHas, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

export async function registerIntegrationRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/integrations/center', async (req) => scoped(deps, req, 'integration:read', (tx) => integrationCenterOverview(deps, tx)));
  app.get('/api/integrations/sync-runs', async (req) => {
    const q = z.object({ connectionId: z.uuid().optional() }).parse(req.query);
    return scoped(deps, req, 'integration:read', (tx) => listSyncRuns(tx, q.connectionId ?? null));
  });
  app.get('/api/integrations/settings', async (req) => scoped(deps, req, 'integration:read', (tx) => integrationSettingsFor(tx)));
  /**
   * Rückleitung nach der Anmeldung beim Anbieter (OAuth). Als Browser-Navigation ohne CSRF-Header – geschützt durch den
   * signierten, befristeten state, der an Unternehmen und Person der angemeldeten Sitzung gebunden ist. Der Code wird
   * sofort über das Aktionsregister eingelöst und nie protokolliert.
   */
  app.get<{ Params: { provider: string } }>('/api/integrations/:provider/callback', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const provider = LIVE_PROVIDERS.includes(req.params.provider as LiveProvider) ? (req.params.provider as LiveProvider) : null;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const back = (result: 'ok' | 'failed' | 'cancelled', reason?: string) => {
      const u = new URL('/settings/integrations', deps.config.APP_BASE_URL);
      if (provider) u.searchParams.set('provider', provider);
      u.searchParams.set('connect', result);
      if (reason) u.searchParams.set('reason', reason);
      return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').redirect(u.toString(), 303);
    };
    if (!provider) return back('failed', 'provider');
    const state = typeof q.state === 'string' ? readOauthState(deps, q.state) : null;
    if (!state || state.provider !== provider) return back('failed', 'state');
    const auth = req.auth;
    if (!auth || !auth.role || auth.tenantId !== state.tenantId || auth.session.userId !== state.userId) return back('failed', 'session');
    if (typeof q.error === 'string' || typeof q.error_reason === 'string') return back('cancelled');
    const code = typeof q.code === 'string' && q.code.length <= 4000 ? q.code : null;
    if (!code) return back('failed', 'code');
    try {
      const r = await runAction<{ ok: boolean; reason?: string }>(deps, deps.registry, {
        tenantId: auth.tenantId,
        actor: { type: 'user', userId: auth.session.userId, role: auth.role },
        name: 'integration.completeLiveConnect',
        input: { provider, code },
        // Doppelter Aufruf derselben Rückleitung (Neuladen) löst den Code nicht zweimal ein
        idempotencyKey: `oauth:${createHash('sha256').update(code).digest('hex').slice(0, 40)}`,
        requestId: req.id,
      });
      return r.data.ok ? back('ok') : back('failed', r.data.reason ?? 'external');
    } catch (err) {
      req.log.warn({ code: isAppError(err) ? err.code : (err as { code?: string }).code, provider }, 'Live-Verbindung konnte nicht abgeschlossen werden');
      return back('failed', isAppError(err) ? err.code : 'external');
    }
  });

  app.get<{ Params: { id: string } }>('/api/integrations/:id/field-mapping', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'integration:read', (tx) => fieldMappingView(tx, id));
  });
}
