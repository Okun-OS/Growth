/**
 * Unternehmensprofil & Wissensbasis – lesende Endpunkte (U01–U40): Kopfzeile mit Kennzahlen, Wissenseinträge,
 * Kategorien, Quellen, Widersprüche, Wissenspflege und KI-Profile. Schreibend ausschließlich über /api/actions.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, ne, sql } from 'drizzle-orm';
import { aiProfiles, knowledgeEntries, knowledgeSources, withTenant, type Tx } from '@okun/db';
import {
  AppError,
  aiProfilesOverview,
  aiProfileVersionsList,
  existingContentCandidates,
  knowledgeCategoriesOverview,
  knowledgeEntryDetail,
  knowledgeHealth,
  knowledgeSourceDetail,
  listConflicts,
  listKnowledge,
  listKnowledgeSources,
  listOffers,
  profileStatus,
  type CoreDeps,
} from '@okun/core';
import { AI_PROFILE_ROLES, roleHas, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

export async function registerKnowledgeRoutes(app: FastifyInstance, deps: CoreDeps) {
  // Kopfzeile und Übersicht (U01, U08, Referenz 10)
  app.get('/api/company/overview', async (req) =>
    scoped(deps, req, 'profile:read', async (tx, auth) => {
      const status = await profileStatus(tx, auth.tenantId);
      const [docs] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeSources).where(and(eq(knowledgeSources.kind, 'document'), ne(knowledgeSources.status, 'archived')));
      const [entries] = await tx.select({ n: sql<number>`count(*)::int`, confirmed: sql<number>`count(*) filter (where ${knowledgeEntries.status} = 'confirmed')::int` }).from(knowledgeEntries).where(ne(knowledgeEntries.status, 'archived'));
      const profiles = await tx.select({ role: aiProfiles.role, name: aiProfiles.name, status: aiProfiles.status, tone: aiProfiles.tone, instructions: aiProfiles.instructions, hasDraft: sql<boolean>`${aiProfiles.draft} is not null`, version: aiProfiles.version }).from(aiProfiles);
      const health = await knowledgeHealth(tx);
      return {
        status,
        counts: { documents: docs?.n ?? 0, entries: entries?.n ?? 0, confirmedEntries: entries?.confirmed ?? 0, activeProfiles: profiles.filter((p) => p.status === 'active').length },
        categories: await knowledgeCategoriesOverview(tx),
        offers: (await listOffers(tx)).slice(0, 6),
        profiles: profiles.sort((a, b) => AI_PROFILE_ROLES.indexOf(a.role) - AI_PROFILE_ROLES.indexOf(b.role)),
        health,
        importInfo: { malwareScan: Boolean(deps.external.scanner), documentImportAvailable: Boolean(deps.external.scanner) || !deps.config.isProduction },
      };
    }),
  );

  app.get('/api/knowledge', async (req) => {
    const q = z
      .object({
        campaignId: z.uuid().optional(),
        categoryId: z.uuid().optional(),
        sourceId: z.uuid().optional(),
        status: z.enum(['draft', 'confirmed', 'outdated', 'archived', 'review']).optional(),
        q: z.string().trim().max(100).optional(),
      })
      .parse(req.query);
    return scoped(deps, req, 'profile:read', (tx) => listKnowledge(tx, { campaignId: q.campaignId ?? null, categoryId: q.categoryId ?? null, sourceId: q.sourceId ?? null, status: q.status ?? null, q: q.q || null }));
  });
  app.get<{ Params: { id: string } }>('/api/knowledge/entries/:id', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'profile:read', (tx) => knowledgeEntryDetail(tx, id));
  });
  app.get('/api/knowledge/categories', async (req) => scoped(deps, req, 'profile:read', (tx) => knowledgeCategoriesOverview(tx)));
  app.get('/api/knowledge/sources', async (req) => scoped(deps, req, 'profile:read', (tx) => listKnowledgeSources(tx)));
  app.get<{ Params: { id: string } }>('/api/knowledge/sources/:id', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'profile:read', (tx) => knowledgeSourceDetail(tx, id));
  });
  app.get('/api/knowledge/conflicts', async (req) => {
    const q = z.object({ status: z.enum(['open', 'all']).default('open') }).parse(req.query);
    return scoped(deps, req, 'profile:read', (tx) => listConflicts(tx, q.status));
  });
  app.get('/api/knowledge/health', async (req) => scoped(deps, req, 'profile:read', (tx) => knowledgeHealth(tx)));
  app.get('/api/knowledge/existing', async (req) => scoped(deps, req, 'profile:write', (tx) => existingContentCandidates(tx)));

  // KI-Profile (U06, U30–U34)
  app.get('/api/ai-profiles', async (req) => scoped(deps, req, 'profile:read', (tx) => aiProfilesOverview(tx)));
  app.get<{ Params: { role: string } }>('/api/ai-profiles/:role/versions', async (req) => {
    const role = z.enum(AI_PROFILE_ROLES).parse(req.params.role);
    return scoped(deps, req, 'profile:read', (tx) => aiProfileVersionsList(tx, role));
  });
}
