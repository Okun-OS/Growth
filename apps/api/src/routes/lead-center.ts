/**
 * Lead Center – lesende Endpunkte der Bereiche Qualifizierung, Termine, CRM, Automatisierung/Einstellungen
 * sowie der protokollierte CSV-Export (LC08–LC13, LC25). Schreibend über /api/actions.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@okun/db';
import { AppError, appointmentFilter, crmOverview, exportLeadsCsv, leadCenterSettingsView, listAppointments, qualificationOverview, resolveTenantPeriod, type CoreDeps } from '@okun/core';
import { PERIOD_PRESETS, roleHas, zonedTimeToUtc, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

const periodQuery = z.object({ period: z.enum(PERIOD_PRESETS).default('30d'), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const day = (s: string, tz: string, plus = 0) => {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  return zonedTimeToUtc(y, m, d + plus, 0, 0, tz);
};

export async function registerLeadCenterRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/leads/qualification', async (req) => {
    const q = periodQuery.parse(req.query);
    return scoped(deps, req, 'lead:read', async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      return { period, ...(await qualificationOverview(tx, day(period.current.from, period.timezone), day(period.current.to, period.timezone, 1))) };
    });
  });

  app.get('/api/leads/appointments', async (req) => {
    const f = appointmentFilter.parse(req.query);
    return scoped(deps, req, 'lead:read', (tx) => listAppointments(tx, f));
  });

  app.get('/api/leads/crm', async (req) => scoped(deps, req, 'lead:read', (tx) => crmOverview(tx)));

  app.get('/api/leads/center-settings', async (req) => scoped(deps, req, 'lead:read', (tx, auth) => leadCenterSettingsView(tx, auth.tenantId)));

  app.get('/api/leads/export.csv', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const q = periodQuery.extend({ campaignId: z.uuid().optional() }).parse(req.query);
    const out = await scoped(deps, req, 'lead:export', async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      return exportLeadsCsv(tx, auth.tenantId, auth.userId, { from: day(period.current.from, period.timezone), to: day(period.current.to, period.timezone, 1), campaignId: q.campaignId });
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="okun-leads-${new Date().toISOString().slice(0, 10)}.csv"`)
      .header('cache-control', 'no-store')
      .send(out.csv);
  });
}
