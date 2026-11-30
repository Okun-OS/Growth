/**
 * Integrationscenter – lesende Endpunkte für Übersicht mit Zustand je Verbindung, Synchronisierungsläufe,
 * Feldzuordnung und Einstellungen (I01–I40). Schreibend ausschließlich über /api/actions.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@okun/db';
import { AppError, fieldMappingView, integrationCenterOverview, integrationSettingsFor, listSyncRuns, type CoreDeps } from '@okun/core';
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
  app.get<{ Params: { id: string } }>('/api/integrations/:id/field-mapping', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'integration:read', (tx) => fieldMappingView(tx, id));
  });
}
