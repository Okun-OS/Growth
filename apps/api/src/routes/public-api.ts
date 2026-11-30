/**
 * Öffentliche REST-API v1 für berechtigte Integrationen (I33): Authentifizierung per API-Schlüssel
 * (Authorization: Bearer okg_…), Ratenbegrenzung je Schlüssel, mandantengebunden (RLS), schreibend nur über
 * das Aktionsregister mit den Rechten des Schlüssels. Testschlüssel sehen und erzeugen nur Testleads.
 * Keine Cookies, daher ohne CSRF-Header.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { campaigns, leads, withTenant } from '@okun/db';
import { AppError, authenticateApiKey, leadPayload, requireScope, runAction, type ApiPrincipal, type CoreDeps } from '@okun/core';
import { PIPELINE_STAGES, QUALIFICATION_STATUSES } from '@okun/shared';

declare module 'fastify' {
  interface FastifyRequest {
    apiPrincipal?: ApiPrincipal;
  }
}

const principal = (req: FastifyRequest) => {
  if (!req.apiPrincipal) throw new AppError('unauthenticated', 'Fehlender API-Schlüssel.');
  return req.apiPrincipal;
};

export async function registerPublicApiRoutes(app: FastifyInstance, deps: CoreDeps) {
  await app.register(async (api) => {
    api.addHook('onRequest', async (req) => {
      req.apiPrincipal = await authenticateApiKey(deps, req.headers.authorization);
    });
    const limit = { config: { rateLimit: { max: 300, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `api:${req.apiPrincipal?.keyId ?? req.clientIp}` } } };
    const actor = (p: ApiPrincipal) => ({ type: 'integration' as const, userId: null, role: null, apiPermissions: p.permissions, apiKeyId: p.keyId, apiTest: p.test });

    api.get('/api/v1/ping', limit, async (req) => {
      const p = principal(req);
      return { ok: true, key: { name: p.name, scopes: p.scopes, mode: p.test ? 'test' : 'live' } };
    });

    api.get('/api/v1/leads', limit, async (req) => {
      const p = principal(req);
      requireScope(p, 'leads:read');
      const q = z.object({ updatedSince: z.iso.datetime({ offset: true }).optional(), limit: z.coerce.number().int().min(1).max(100).default(50), page: z.coerce.number().int().min(1).max(10_000).default(1) }).parse(req.query);
      return withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, async (tx) => {
        const where = and(eq(leads.isTest, p.test), sql`${leads.archivedAt} is null`, q.updatedSince ? gte(leads.updatedAt, new Date(q.updatedSince)) : undefined);
        const ids = await tx.select({ id: leads.id }).from(leads).where(where).orderBy(desc(leads.updatedAt)).limit(q.limit).offset((q.page - 1) * q.limit);
        const data = [];
        for (const r of ids) {
          const l = await leadPayload(tx, r.id);
          if (l) data.push(l);
        }
        return { data, page: q.page, limit: q.limit, hasMore: ids.length === q.limit };
      });
    });

    api.get<{ Params: { id: string } }>('/api/v1/leads/:id', limit, async (req) => {
      const p = principal(req);
      requireScope(p, 'leads:read');
      const id = z.uuid().parse(req.params.id);
      return withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, async (tx) => {
        const l = await leadPayload(tx, id);
        if (!l || l.isTest !== p.test) throw new AppError('not_found', 'Der Lead wurde nicht gefunden.');
        return { data: l };
      });
    });

    api.post('/api/v1/leads', limit, async (req, reply) => {
      const p = principal(req);
      requireScope(p, 'leads:write');
      const key = req.headers['idempotency-key'];
      const res = await runAction<{ leadId: string; created: boolean; duplicateOfLeadId: string | null }>(deps, deps.registry, {
        tenantId: p.tenantId,
        actor: actor(p),
        name: 'lead.createViaApi',
        input: req.body ?? {},
        idempotencyKey: typeof key === 'string' && key.length >= 8 && key.length <= 200 ? `api:${p.keyId}:${key}` : null,
        requestId: req.id,
      });
      const lead = await withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, (tx) => leadPayload(tx, res.data.leadId));
      reply.code(res.data.created && !res.replayed ? 201 : 200);
      return { data: lead, created: res.data.created && !res.replayed, duplicateOfLeadId: res.data.duplicateOfLeadId };
    });

    api.patch<{ Params: { id: string } }>('/api/v1/leads/:id', limit, async (req) => {
      const p = principal(req);
      requireScope(p, 'leads:write');
      const id = z.uuid().parse(req.params.id);
      const body = z
        .object({ stage: z.enum(PIPELINE_STAGES).optional(), lostReason: z.string().trim().max(300).optional(), revenueCents: z.number().int().min(0).max(1_000_000_000).optional(), qualificationStatus: z.enum(QUALIFICATION_STATUSES).optional(), qualificationReason: z.string().trim().max(500).optional() })
        .refine((b) => b.stage || b.qualificationStatus, 'stage oder qualificationStatus angeben')
        .parse(req.body ?? {});
      const own = await withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, (tx) => leadPayload(tx, id));
      if (!own || own.isTest !== p.test) throw new AppError('not_found', 'Der Lead wurde nicht gefunden.');
      if (body.stage) await runAction(deps, deps.registry, { tenantId: p.tenantId, actor: actor(p), name: 'lead.setStage', input: { leadId: id, stage: body.stage, lostReason: body.lostReason, revenueCents: body.revenueCents }, requestId: req.id });
      if (body.qualificationStatus) await runAction(deps, deps.registry, { tenantId: p.tenantId, actor: actor(p), name: 'lead.setQualification', input: { leadId: id, status: body.qualificationStatus, reason: body.qualificationReason ?? 'Über API aktualisiert' }, requestId: req.id });
      return { data: await withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, (tx) => leadPayload(tx, id)) };
    });

    api.get('/api/v1/campaigns', limit, async (req) => {
      const p = principal(req);
      requireScope(p, 'campaigns:read');
      return withTenant(deps.db.app, { tenantId: p.tenantId, userId: null }, async (tx) => ({
        data: await tx.select({ id: campaigns.id, name: campaigns.name, status: campaigns.status, goal: campaigns.goalType, createdAt: campaigns.createdAt }).from(campaigns).orderBy(desc(campaigns.createdAt)).limit(200),
      }));
    });
  });
}
