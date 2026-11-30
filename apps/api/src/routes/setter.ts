/**
 * KI-WhatsApp-Setter (WA01–WA40): lesende Endpunkte der Setter-Oberfläche und der WhatsApp-Webhook.
 * Schreibende Vorgänge laufen über /api/actions (setter.*, knowledge.*).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { setterConfigs, setterConfigVersions, withTenant, type Tx } from '@okun/db';
import {
  AppError,
  conversationDetail,
  conversationFilter,
  listSetterConversations,
  listSetterVersions,
  listSimulationRuns,
  metaVerifyChallenge,
  reactivationPreview,
  receiveWhatsAppWebhook,
  resolveTenantPeriod,
  setterFunnel,
  setterWeakPoints,
  setterKpis,
  setterOverview,
  teamMembers,
  validationContext,
  type CoreDeps,
} from '@okun/core';
import { PERIOD_PRESETS, roleHas, validateSetterDefinition, zonedTimeToUtc, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

const periodQuery = z.object({
  period: z.enum(PERIOD_PRESETS).default('30d'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

function rangeToInstants(range: { from: string; to: string }, tz: string) {
  const [fy, fm, fd] = range.from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = range.to.split('-').map(Number) as [number, number, number];
  return { from: zonedTimeToUtc(fy, fm, fd, 0, 0, tz), to: zonedTimeToUtc(ty, tm, td + 1, 0, 0, tz) };
}

export async function registerSetterRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/setter/overview', async (req) => {
    const q = periodQuery.parse(req.query);
    return scoped(deps, req, 'setter:read', async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      const r = rangeToInstants(period.current, period.timezone);
      const [overview, kpis, funnel] = [await setterOverview(tx, deps), await setterKpis(tx, r.from, r.to), await setterFunnel(tx, r.from, r.to)];
      const weakPoints = await setterWeakPoints(tx, r.from, r.to, funnel);
      return { ...overview, kpis, funnel, weakPoints, period };
    });
  });

  // Reaktivierung von Bestandsleads: Vorschau ohne Versand (wer würde angeschrieben, wer ist warum ausgeschlossen)
  app.get('/api/setter/reactivation/preview', async (req) => {
    const q = z
      .object({
        campaignId: z.uuid().optional(),
        segment: z.enum(['not_reached', 'no_appointment', 'no_show']).default('not_reached'),
        minAgeDays: z.coerce.number().int().min(7).max(730).default(14),
        maxLeads: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    return scoped(deps, req, 'setter:manage', (tx) => reactivationPreview(tx, { ...q, campaignId: q.campaignId ?? null }));
  });

  app.get('/api/setter/conversations', async (req) => {
    const f = conversationFilter.parse(req.query);
    return scoped(deps, req, 'setter:read', (tx) => listSetterConversations(tx, f));
  });

  app.get<{ Params: { id: string } }>('/api/setter/conversations/:id', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'setter:read', (tx) => conversationDetail(tx, id));
  });

  app.get<{ Params: { id: string } }>('/api/setter/configs/:id', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'setter:read', async (tx) => {
      const [cfg] = await tx.select().from(setterConfigs).where(eq(setterConfigs.id, id));
      if (!cfg) throw new AppError('not_found', 'Die Setter-Konfiguration wurde nicht gefunden.');
      const versions = await listSetterVersions(tx, cfg.id);
      const [published] = cfg.publishedVersionNo
        ? await tx.select({ definition: setterConfigVersions.definition }).from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, cfg.id), eq(setterConfigVersions.versionNo, cfg.publishedVersionNo)))
        : [];
      const vctx = await validationContext(tx);
      return {
        config: { id: cfg.id, campaignId: cfg.campaignId, status: cfg.status, revision: cfg.revision, publishedVersionNo: cfg.publishedVersionNo, updatedAt: cfg.updatedAt, draft: cfg.draft },
        published: published?.definition ?? null,
        draftDiffersFromPublished: published ? JSON.stringify(published.definition) !== JSON.stringify(cfg.draft) : true,
        issues: validateSetterDefinition(cfg.draft, vctx),
        versions: versions.map((v) => ({ versionNo: v.versionNo, createdAt: v.createdAt, publishedBy: v.publishedBy })),
      };
    });
  });

  app.get<{ Params: { id: string; versionNo: string } }>('/api/setter/configs/:id/versions/:versionNo', async (req) => {
    const id = z.uuid().parse(req.params.id);
    const versionNo = z.coerce.number().int().positive().parse(req.params.versionNo);
    return scoped(deps, req, 'setter:read', async (tx) => {
      const [v] = await tx.select().from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, id), eq(setterConfigVersions.versionNo, versionNo)));
      if (!v) throw new AppError('not_found', 'Die Version wurde nicht gefunden.');
      return { versionNo: v.versionNo, createdAt: v.createdAt, definition: v.definition };
    });
  });

  app.get('/api/setter/simulations', async (req) => {
    const q = z.object({ configId: z.uuid().optional() }).parse(req.query);
    return scoped(deps, req, 'setter:read', (tx) => listSimulationRuns(tx, q.configId));
  });

  app.get('/api/setter/team', async (req) => scoped(deps, req, 'setter:read', (tx) => teamMembers(tx)));

  // ------------------------------------------------------------ WhatsApp-Webhook (WA38)
  app.get('/api/webhooks/whatsapp', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const challenge = metaVerifyChallenge(deps, req.query as Record<string, unknown>);
    if (!challenge) return reply.code(403).type('text/plain; charset=utf-8').send('Verifizierung fehlgeschlagen');
    return reply.type('text/plain; charset=utf-8').send(challenge);
  });

  app.post('/api/webhooks/whatsapp', { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } }, bodyLimit: 1024 * 1024 }, async (req) => {
    const result = await receiveWhatsAppWebhook(deps, req.rawBody ?? '', req.headers['x-hub-signature-256'] as string | undefined);
    return { ok: true, ...result };
  });
}
