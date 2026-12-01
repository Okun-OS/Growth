/**
 * Lesende Endpunkte der Kundenoberfläche. Alle Abfragen laufen mandantengebunden (withTenant/RLS).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import {
  appointments,
  campaignPlatforms,
  campaigns,
  creatives,
  creativeVersions,
  forms,
  integrationConnections,
  landingPages,
  leads,
  platformMetricsDaily,
  recommendations,
  tenants,
  withTenant,
  type Tx,
} from '@okun/db';
import {
  AppError,
  billingOverview,
  explainBilling,
  customerReleaseNotes,
  exportCreatives,
  funnelSegments,
  campaignOptions,
  campaignOptimization,
  apiAccessOverview,
  campaignSeries,
  campaignCostBreakdown,
  campaignRetargeting,
  computeKpis,
  getCampaignDetail,
  getCompanyProfile,
  getLeadDetail,
  leadSeries,
  listBillingRecords,
  listCampaignRows,
  listLeads,
  listMembers,
  listOffers,
  companyProfileHistory,
  offerHistory,
  listPersonas,
  listInvitations,
  notificationSettings,
  getBrandProfile,
  integrationOverview,
  integrationLog,
  publishingOverview,
  campaignChangeOverview,
  onboardingStateTracked,
  proactiveGuidance,
  marketingExperiences,
  creativeStudio,
  creativeVersionsOf,
  listWebForms,
  webFormDetail,
  listPages,
  pageDetail,
  profileStatus,
  resolveTenantPeriod,
  type CoreDeps,
  accessOverview,
} from '@okun/core';
import { CONVERSION_PATHS, LEAD_PLATFORMS, LEAD_SOURCES, PERIOD_PRESETS, PIPELINE_STAGES, QUALIFICATION_STATUSES, roleHas, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

const periodQuery = z.object({
  period: z.enum(PERIOD_PRESETS).default('30d'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/**
 * Leserechte je Route (Rollenmatrix). Fehlt eine Regel, wird der Zugriff verweigert (fail closed) –
 * neue Lese-Endpunkte müssen ihre Berechtigung hier ausdrücklich angeben.
 */
const READ_PERMISSIONS: Record<string, Permission> = {
  '/api/dashboard': 'tenant:read',
  '/api/campaigns': 'campaign:read',
  '/api/campaigns/options': 'campaign:read',
  '/api/campaigns/:id': 'campaign:read',
  '/api/campaigns/:id/publishing': 'campaign:read',
  '/api/campaigns/:id/changes': 'campaign:read',
  '/api/campaigns/:id/optimization': 'campaign:read',
  '/api/campaigns/:id/creatives': 'campaign:read',
  '/api/creatives/:id/versions': 'campaign:read',
  '/api/campaigns/:id/forms': 'campaign:read',
  '/api/forms/:id': 'campaign:read',
  '/api/campaigns/:id/pages': 'campaign:read',
  '/api/pages/:id': 'campaign:read',
  '/api/onboarding': 'tenant:read',
  '/api/guidance': 'tenant:read',
  '/api/company': 'profile:read',
  '/api/company/history': 'profile:read',
  '/api/company/learnings': 'profile:read',
  '/api/offers/:id/history': 'profile:read',
  '/api/offers': 'profile:read',
  '/api/personas': 'profile:read',
  '/api/team': 'tenant:read',
  '/api/team/invitations': 'tenant:manage',
  '/api/me/notification-settings': 'tenant:read',
  '/api/brand': 'profile:read',
  '/api/leads': 'lead:read',
  '/api/leads/:id': 'lead:read',
  '/api/leads/summary': 'lead:read',
  '/api/billing': 'billing:read',
  '/api/integrations': 'integration:read',
  '/api/integrations/logs': 'integration:read',
  '/api/integrations/api-access': 'integration:manage',
  '/api/billing/records': 'billing:read',
  '/api/billing/explanation': 'billing:read',
  '/api/release-notes': 'tenant:read',
  '/api/funnel/segments': 'campaign:read',
};

/** Lesende Endpunkte, die auch ohne Freischaltung nötig sind (Tarifbuchung auf der Zugangsseite) */
const PENDING_READABLE = new Set(['/api/billing']);

function scoped<T>(deps: CoreDeps, req: FastifyRequest, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req, { allowPending: PENDING_READABLE.has(req.routeOptions.url ?? '') });
  const permission = READ_PERMISSIONS[req.routeOptions.url ?? ''];
  if (!permission) throw new AppError('forbidden', 'Für diesen Bereich ist keine Leseberechtigung definiert.');
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

export async function registerQueryRoutes(app: FastifyInstance, deps: CoreDeps) {
  // ------------------------------------------------------------ Dashboard (D02, D13–D20)
  app.get('/api/dashboard', async (req) => {
    const q = periodQuery.parse(req.query);
    return scoped(deps, req, async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      const kpis = await computeKpis(tx, auth.tenantId, period);
      const series = await leadSeries(tx, auth.tenantId, period);
      const counts = await tx
        .select({ status: campaigns.status, n: sql<number>`count(*)::int` })
        .from(campaigns)
        .groupBy(campaigns.status);
      const by = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
      const total = counts.reduce((s, c) => s + c.n, 0);
      const openRecs = await tx
        .select()
        .from(recommendations)
        .where(and(eq(recommendations.status, 'open')))
        .orderBy(desc(recommendations.priority), desc(recommendations.createdAt))
        .limit(5);
      // Nur über Live-Verbindungen bestätigte Kampagnen gelten als „laufend“ (Testmodus nie als Produktiverfolg)
      const [live] = await tx
        .select({ n: sql<number>`count(distinct ${campaignPlatforms.campaignId})::int` })
        .from(campaignPlatforms)
        .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
        .where(and(eq(campaignPlatforms.status, 'active'), eq(integrationConnections.mode, 'live')));
      const liveActive = live?.n ?? 0;
      const weekPeriod = await resolveTenantPeriod(tx, auth.tenantId, '7d');
      const week = await computeKpis(tx, auth.tenantId, weekPeriod);
      // Begrüßung nach tatsächlichem Zustand (S. 13); Priorität: Handlungsbedarf > Erfolg > aktiv > neu
      let greeting: { key: string; title: string; accent: string; text: string };
      if (total === 0) greeting = { key: 'new', title: 'Dein Wachstum', accent: 'beginnt hier.', text: 'Starte deine erste Kampagne. Wir begleiten dich Schritt für Schritt.' };
      else if (openRecs.length > 0)
        greeting = { key: 'action', title: 'Dein Wachstum.', accent: 'Deine Entscheidungen.', text: `Deine KI hat ${openRecs.length} ${openRecs.length === 1 ? 'neuen Optimierungsvorschlag' : 'neue Optimierungsvorschläge'} für dich vorbereitet.` };
      else if ((week.leads.current ?? 0) > 0 && (week.leads.change ?? 0) > 0)
        greeting = { key: 'success', title: 'Dein Wachstum', accent: 'nimmt Fahrt auf.', text: `Du hast diese Woche ${week.leads.current} neue Leads generiert.` };
      else if (liveActive > 0) greeting = { key: 'active', title: 'Bereit für mehr', accent: 'Wachstum?', text: 'Deine Kampagnen laufen. Wir kümmern uns um die Performance.' };
      else if (by('active') > 0) greeting = { key: 'sandbox', title: 'Dein Wachstum', accent: 'ist vorbereitet.', text: 'Deine Kampagne läuft bisher nur im Testmodus. Für echte Ergebnisse verbinde deine Werbekonten.' };
      else greeting = { key: 'new', title: 'Dein Wachstum', accent: 'beginnt hier.', text: by('draft') > 0 ? 'Dein Kampagnenentwurf wartet. Wir begleiten dich Schritt für Schritt.' : 'Starte deine erste Kampagne. Wir begleiten dich Schritt für Schritt.' };
      return {
        greeting,
        period,
        kpis,
        series,
        campaigns: { total, active: by('active'), liveActive, drafts: by('draft'), paused: by('paused') },
        recommendations: openRecs,
      };
    });
  });

  // ------------------------------------------------------------ Kampagnen (K01–K15)
  app.get('/api/campaigns', async (req) => {
    const q = periodQuery
      .extend({
        status: z.enum(['all', 'active', 'draft', 'paused', 'archived']).default('all'),
        q: z.string().max(100).optional(),
        sort: z.enum(['newest', 'name', 'leads', 'cpl', 'performance']).default('newest'),
      })
      .parse(req.query);
    return scoped(deps, req, async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      const all = await listCampaignRows(tx);
      const ids = all.map((c) => c.id);
      const tz = period.timezone;
      const leadCounts = ids.length
        ? await tx
            .select({ campaignId: leads.campaignId, n: sql<number>`count(*)::int` })
            .from(leads)
            .where(and(inArray(leads.campaignId, ids), eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), sql`(${leads.submittedAt} at time zone ${tz})::date between ${period.current.from}::date and ${period.current.to}::date`))
            .groupBy(leads.campaignId)
        : [];
      const spend = ids.length
        ? await tx
            .select({ campaignId: platformMetricsDaily.campaignId, spend: sql<number>`sum(${platformMetricsDaily.spendCents})::bigint`, days: sql<number>`count(distinct ${platformMetricsDaily.date})::int` })
            .from(platformMetricsDaily)
            .where(and(inArray(platformMetricsDaily.campaignId, ids), sql`${platformMetricsDaily.source} <> 'sandbox'`, sql`${platformMetricsDaily.date} between ${period.current.from}::date and ${period.current.to}::date`))
            .groupBy(platformMetricsDaily.campaignId)
        : [];
      const appts = ids.length
        ? await tx.execute<{ campaign_id: string; n: number }>(sql`
            select campaign_id, count(*)::int as n from appointments
            where campaign_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and qualified and status in ('confirmed','completed','no_show')
              and (booked_at at time zone ${tz})::date between ${period.current.from}::date and ${period.current.to}::date
            group by campaign_id`)
        : { rows: [] };
      const sparkRows = ids.length
        ? await tx
            .select({ campaignId: leads.campaignId, day: sql<string>`to_char((${leads.submittedAt} at time zone ${tz})::date, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
            .from(leads)
            .where(and(inArray(leads.campaignId, ids), eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), sql`(${leads.submittedAt} at time zone ${tz})::date between ${period.current.from}::date and ${period.current.to}::date`))
            .groupBy(leads.campaignId, sql`2`)
        : [];
      const recs = ids.length ? await tx.select({ campaignId: recommendations.campaignId, n: sql<number>`count(*)::int` }).from(recommendations).where(and(inArray(recommendations.campaignId, ids), eq(recommendations.status, 'open'))).groupBy(recommendations.campaignId) : [];
      const rows = all.map((c) => {
        const l = leadCounts.find((x) => x.campaignId === c.id)?.n ?? 0;
        const s = spend.find((x) => x.campaignId === c.id);
        const spendCents = s && s.days > 0 ? Number(s.spend) : null;
        return {
          id: c.id,
          name: c.name,
          shortDescription: c.shortDescription,
          status: c.status,
          overall: c.overall,
          platforms: c.platforms,
          platformStatuses: c.platformStatuses,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
          leads: c.status === 'draft' && !c.everPublished ? null : l,
          spendCents,
          cplCents: spendCents !== null && l > 0 ? Math.round(spendCents / l) : null,
          appointments: c.status === 'draft' && !c.everPublished ? null : (appts.rows.find((x) => x.campaign_id === c.id)?.n ?? 0),
          dailyBudgetCents: c.budgetType === 'daily' ? c.budgetAmountCents : null,
          wizardState: c.wizardState,
          openRecommendations: recs.find((r) => r.campaignId === c.id)?.n ?? 0,
          spark: sparkRows.filter((r) => r.campaignId === c.id).map((r) => ({ date: r.day, value: r.n })),
        };
      });
      const statusCounts = {
        all: rows.filter((r) => r.status !== 'archived').length,
        active: rows.filter((r) => r.status === 'active').length,
        draft: rows.filter((r) => r.status === 'draft').length,
        paused: rows.filter((r) => r.status === 'paused').length,
        archived: rows.filter((r) => r.status === 'archived').length,
        attention: rows.filter((r) => r.overall.attention).length,
      };
      let list = rows.filter((r) => (q.status === 'all' ? r.status !== 'archived' : r.status === q.status));
      if (q.q) {
        const needle = q.q.toLowerCase();
        list = list.filter((r) => r.name.toLowerCase().includes(needle) || r.shortDescription.toLowerCase().includes(needle) || r.platforms.some((p) => p.includes(needle)));
      }
      const nullsLast = (a: number | null, b: number | null, dir: 1 | -1) => (a === null && b === null ? 0 : a === null ? 1 : b === null ? -1 : (a - b) * dir);
      list.sort((a, b) => {
        let r = 0;
        if (q.sort === 'name') r = a.name.localeCompare(b.name, 'de');
        else if (q.sort === 'leads') r = nullsLast(a.leads, b.leads, -1);
        else if (q.sort === 'cpl') r = nullsLast(a.cplCents, b.cplCents, 1);
        else if (q.sort === 'performance') r = nullsLast(a.leads && a.spendCents ? a.leads / a.spendCents : null, b.leads && b.spendCents ? b.leads / b.spendCents : null, -1);
        else r = b.createdAt.getTime() - a.createdAt.getTime();
        return r !== 0 ? r : a.id.localeCompare(b.id); // stabile Sortierung
      });
      const kpis = await computeKpis(tx, auth.tenantId, period);
      return { period, statusCounts, campaigns: list, kpis: { activeCampaigns: statusCounts.active, leads: kpis.leads, appointments: kpis.appointments, spend: { current: kpis.cpl.spendCents, available: kpis.cpl.spendAvailable } } };
    });
  });

  app.get('/api/campaigns/options', async (req) => scoped(deps, req, (tx) => campaignOptions(tx)));

  app.get<{ Params: { id: string } }>('/api/campaigns/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = periodQuery.parse(req.query);
    return scoped(deps, req, async (tx, auth) => {
      const detail = await getCampaignDetail(tx, id);
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      const kpis = await computeKpis(tx, auth.tenantId, period, { campaignIds: [id] });
      const series = await campaignSeries(tx, auth.tenantId, id, period);
      const activeCreatives = await tx
        .select({ id: creatives.id, name: creatives.name, status: creatives.status, format: creatives.format, previewAssetId: sql<string | null>`coalesce(${creativeVersions.renderAssetId}, ${creativeVersions.baseAssetId})` })
        .from(creatives)
        .leftJoin(creativeVersions, eq(creativeVersions.id, creatives.currentVersionId))
        .where(and(eq(creatives.campaignId, id), inArray(creatives.status, ['active', 'approved', 'ready'])))
        .orderBy(desc(creatives.updatedAt))
        .limit(6);
      const recs = await tx.select().from(recommendations).where(and(eq(recommendations.campaignId, id), eq(recommendations.status, 'open'))).orderBy(desc(recommendations.priority)).limit(5);
      // Zielerreichung (C17) nur mit definiertem Zielwert
      let goalProgress: { target: number; actual: number; from: string | null; to: string | null } | null = null;
      if (detail.campaign.goalTargetValue && detail.campaign.goalType !== 'awareness') {
        const from = detail.campaign.goalPeriodStart ?? period.current.from;
        const to = detail.campaign.goalPeriodEnd ?? period.current.to;
        const k = await computeKpis(tx, auth.tenantId, { ...period, current: { from, to } }, { campaignIds: [id] });
        const actual = detail.campaign.goalType === 'appointments' ? (k.appointments.current ?? 0) : detail.campaign.goalType === 'sales' ? (k.customers.current ?? 0) : (k.leads.current ?? 0);
        goalProgress = { target: detail.campaign.goalTargetValue, actual, from, to };
      }
      const costBreakdown = await campaignCostBreakdown(tx, id, period);
      const retargeting = await campaignRetargeting(tx, id, period);
      return { ...detail, period, kpis, series, activeCreatives, recommendations: recs, goalProgress, costBreakdown, retargeting };
    });
  });

  // ------------------------------------------------------------ Anzeigenmanager & Publishing (P09–P34)
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/optimization', async (req) => {
    const id = z.string().uuid().parse(req.params.id);
    return scoped(deps, req, (tx) => campaignOptimization(tx, id));
  });

  app.get<{ Params: { id: string } }>('/api/campaigns/:id/changes', async (req) => {
    const id = z.string().uuid().parse(req.params.id);
    return scoped(deps, req, (tx) => campaignChangeOverview(tx, id));
  });
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/publishing', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, (tx) => publishingOverview(deps, tx, id));
  });

  // ------------------------------------------------------------ Creative Studio (S05–S38)
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/creatives', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z.object({ strategy: z.string().uuid().optional().catch(undefined) }).parse(req.query);
    return scoped(deps, req, (tx) => creativeStudio(deps, tx, id, { strategyId: q.strategy }));
  });
  // S21/S33: ausgewählte Creatives als ZIP (Motive + Werbetexte separat) – rein lesend
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/creatives/export', { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z.object({ ids: z.string().min(1).max(4000) }).parse(req.query);
    const auth = requireTenant(req);
    if (!roleHas(auth.role, 'campaign:read')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const ids = z.array(z.string().uuid()).min(1).parse(q.ids.split(',').filter(Boolean));
    const out = await exportCreatives(deps, { tenantId: auth.tenantId, userId: auth.userId }, id, ids);
    const ascii = out.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`)
      .header('cache-control', 'no-store')
      .send(out.buffer);
  });
  app.get<{ Params: { id: string } }>('/api/creatives/:id/versions', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, (tx) => creativeVersionsOf(tx, id));
  });

  // ------------------------------------------------------------ Leadformular- & Quiz-Builder (F08–F14, F32)
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/forms', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, async (tx) => {
      const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, id));
      if (!c) throw new AppError('not_found', 'Kampagne nicht gefunden.');
      return { forms: await listWebForms(tx, id) };
    });
  });
  app.get<{ Params: { id: string } }>('/api/forms/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, (tx) => webFormDetail(deps, tx, id));
  });

  // ------------------------------------------------------------ KI-Landingpage-Builder (L05–L12, L36)
  app.get<{ Params: { id: string } }>('/api/campaigns/:id/pages', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, async (tx) => {
      const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, id));
      if (!c) throw new AppError('not_found', 'Kampagne nicht gefunden.');
      return { pages: await listPages(deps, tx, id) };
    });
  });
  app.get<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, (tx) => pageDetail(deps, tx, id));
  });

  // ------------------------------------------------------------ Onboarding (O14–O16, O37)
  app.get('/api/onboarding', async (req) => scoped(deps, req, (tx, auth) => onboardingStateTracked(tx, auth.tenantId)));
  app.get('/api/guidance', async (req) => scoped(deps, req, (tx, auth) => proactiveGuidance(tx, auth.tenantId)));
  app.get('/api/company/learnings', async (req) => scoped(deps, req, (tx) => marketingExperiences(tx, 20)));

  // ------------------------------------------------------------ Unternehmen (U)
  app.get('/api/company', async (req) =>
    scoped(deps, req, async (tx, auth) => {
      const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, auth.tenantId));
      return { tenant, profile: await getCompanyProfile(tx, auth.tenantId), status: await profileStatus(tx, auth.tenantId) };
    }),
  );
  app.get('/api/offers', async (req) => scoped(deps, req, (tx) => listOffers(tx)));
  // Versionsverlauf mit Änderungen je Stand (U37)
  app.get('/api/company/history', async (req) => scoped(deps, req, (tx, auth) => companyProfileHistory(tx, auth.tenantId)));
  app.get<{ Params: { id: string } }>('/api/offers/:id/history', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, (tx) => offerHistory(tx, id));
  });
  app.get('/api/personas', async (req) => scoped(deps, req, (tx) => listPersonas(tx)));
  app.get('/api/team', async (req) => scoped(deps, req, (tx) => listMembers(tx)));
  app.get('/api/team/invitations', async (req) => scoped(deps, req, (tx) => listInvitations(tx)));
  app.get('/api/me/notification-settings', async (req) => scoped(deps, req, (tx, auth) => notificationSettings(tx, auth.userId)));
  app.get('/api/brand', async (req) => scoped(deps, req, (tx, auth) => getBrandProfile(tx, auth.tenantId)));

  // ------------------------------------------------------------ Integrationscenter (I01–I40)
  app.get('/api/integrations', async (req) => scoped(deps, req, (tx) => integrationOverview(tx, deps.config)));
  app.get('/api/integrations/api-access', async (req) => scoped(deps, req, async (tx) => ({ ...(await apiAccessOverview(tx)), apiBaseUrl: `${deps.config.API_BASE_URL}/api/v1` })));
  app.get('/api/integrations/logs', async (req) => {
    const q = z.object({ connectionId: z.string().uuid().optional() }).parse(req.query);
    return scoped(deps, req, (tx) => integrationLog(tx, q.connectionId));
  });

  // ------------------------------------------------------------ Leads (LC)
  app.get('/api/leads', async (req) => {
    const q = z
      .object({
        stage: z.enum(PIPELINE_STAGES).optional(),
        platform: z.enum(LEAD_PLATFORMS).optional(),
        source: z.enum(LEAD_SOURCES).optional(),
        conversionPath: z.enum(CONVERSION_PATHS).optional(),
        campaignId: z.string().uuid().optional(),
        q: z.string().max(100).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        appointments: z.enum(['booked', 'qualified_booked']).optional(),
        customers: z.stringbool().optional(),
        favorite: z.stringbool().optional(),
        qualification: z.enum(QUALIFICATION_STATUSES).optional(),
        assigneeUserId: z.string().uuid().optional(),
        includeTests: z.stringbool().optional(),
        pageSize: z.coerce.number().int().min(10).max(100).optional(),
        sort: z.enum(['newest', 'oldest', 'score', 'name']).default('newest'),
        page: z.coerce.number().int().min(1).max(10000).default(1),
      })
      .parse(req.query);
    return scoped(deps, req, async (tx, auth) => {
      const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, auth.tenantId));
      return listLeads(tx, { ...q, tz: t?.tz });
    });
  });

  app.get<{ Params: { id: string } }>('/api/leads/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return scoped(deps, req, async (tx, auth) => {
      const detail = await getLeadDetail(tx, id);
      // Preis- und Tarifdetails nur mit Abrechnungsrecht; der Status bleibt für die Leadarbeit sichtbar (LC40)
      if (roleHas(auth.role, 'billing:read')) return detail;
      return { ...detail, billing: detail.billing ? { status: detail.billing.status, exclusionReason: detail.billing.exclusionReason, validation: [], priceCents: null, tariffAtEntry: null, rulesVersion: null, enteredAt: detail.billing.enteredAt, reportedAt: null } : null, disputes: [] };
    });
  });

  app.get('/api/leads/summary', async (req) => {
    const q = periodQuery.extend({ campaignId: z.string().uuid().optional() }).parse(req.query);
    return scoped(deps, req, async (tx, auth) => {
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      const scope = q.campaignId ? { campaignIds: [q.campaignId] } : {};
      const kpis = await computeKpis(tx, auth.tenantId, period, scope);
      const tz = period.timezone;
      const inPeriod = (col: unknown) => sql`(${col} at time zone ${tz})::date between ${period.current.from}::date and ${period.current.to}::date`;
      const campaignFilter = q.campaignId ? eq(leads.campaignId, q.campaignId) : undefined;
      // LC01: Anfragen und eindeutige Kontakte getrennt; LC02 qualifizierte Leads (Kohorte: Eingang im Zeitraum)
      const [counts] = await tx
        .select({
          inquiries: sql<number>`count(*)::int`,
          contacts: sql<number>`count(distinct ${leads.contactId})::int`,
          qualified: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'qualified')::int`,
        })
        .from(leads)
        .where(and(eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), isNull(leads.archivedAt), inPeriod(leads.submittedAt), campaignFilter));
      // LC03: bestätigte Termine nach Buchungsdatum; Stornos und Umbuchungen separat
      const [appts] = await tx
        .select({
          booked: sql<number>`count(*) filter (where ${appointments.status} in ('confirmed','completed','no_show'))::int`,
          cancelled: sql<number>`count(*) filter (where ${appointments.status} = 'cancelled')::int`,
          rescheduled: sql<number>`count(*) filter (where ${appointments.status} = 'rescheduled')::int`,
        })
        .from(appointments)
        .where(and(inPeriod(appointments.bookedAt), q.campaignId ? eq(appointments.campaignId, q.campaignId) : undefined));
      // LC05: nur erfasster, zuordenbarer Umsatz mit Währung und Quelle; Testleads ausgeschlossen
      const revenueRows = await tx
        .select({ currency: leads.revenueCurrency, cents: sql<number>`sum(${leads.revenueCents})::bigint`, n: sql<number>`count(*)::int` })
        .from(leads)
        .where(and(eq(leads.isTest, false), isNotNull(leads.wonAt), isNotNull(leads.revenueCents), inPeriod(leads.wonAt), campaignFilter))
        .groupBy(leads.revenueCurrency);
      const eur = revenueRows.find((r) => (r.currency ?? 'EUR') === 'EUR');
      return {
        period,
        kpis,
        inquiries: counts?.inquiries ?? 0,
        uniqueContacts: counts?.contacts ?? 0,
        qualified: counts?.qualified ?? 0,
        appointments: { booked: appts?.booked ?? 0, cancelled: appts?.cancelled ?? 0, rescheduled: appts?.rescheduled ?? 0 },
        revenue: { cents: eur ? Number(eur.cents) : null, currency: 'EUR', deals: eur?.n ?? 0, otherCurrencies: revenueRows.filter((r) => (r.currency ?? 'EUR') !== 'EUR').map((r) => r.currency) },
      };
    });
  });

  // ------------------------------------------------------------ Zugang (Demo oder Tarif ausstehend)
  app.get('/api/access', async (req) => {
    const auth = requireTenant(req, { allowPending: true });
    return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => accessOverview(deps, tx, auth.tenantId));
  });

  // ------------------------------------------------------------ Abrechnung (B07–B08)
  app.get('/api/billing', async (req) => {
    const q = z.object({ periodKey: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
    return scoped(deps, req, async (tx, auth) => billingOverview(tx, auth.tenantId, q.periodKey ?? new Date().toISOString().slice(0, 7)));
  });
  // A05–A07: Conversion-Weg nach Gerät, Quelle, Anzeige und Version für einen frei wählbaren Zeitraum
  app.get('/api/funnel/segments', async (req) => {
    const q = periodQuery.extend({ formId: z.string().uuid().optional(), pageId: z.string().uuid().optional() }).parse(req.query);
    if (Boolean(q.formId) === Boolean(q.pageId)) throw new AppError('validation', 'Bitte genau ein Formular oder eine Landingpage angeben.');
    return scoped(deps, req, async (tx, auth) => {
      const [exists] = q.formId ? await tx.select({ id: forms.id }).from(forms).where(eq(forms.id, q.formId)) : await tx.select({ id: landingPages.id }).from(landingPages).where(eq(landingPages.id, q.pageId!));
      if (!exists) throw new AppError('not_found', q.formId ? 'Formular nicht gefunden.' : 'Landingpage nicht gefunden.');
      const period = await resolveTenantPeriod(tx, auth.tenantId, q.period, { from: q.from, to: q.to });
      if (period.days > 366) throw new AppError('validation', 'Der Zeitraum darf höchstens 366 Tage umfassen.');
      const segments = await funnelSegments(tx, q.formId ? { formId: q.formId } : { pageId: q.pageId! }, { range: period.current, tz: period.timezone });
      return { ...segments, period: { preset: period.preset, from: period.current.from, to: period.current.to, days: period.days } };
    });
  });
  // SA32: Neuigkeiten (veröffentlichte Kundeneinträge des Änderungsprotokolls)
  app.get('/api/release-notes', async (req) => scoped(deps, req, (tx) => customerReleaseNotes(tx)));
  // B12: Kosten und Nachweise erklärt (deterministisch, lesend)
  app.get('/api/billing/explanation', async (req) => {
    const q = z.object({ periodKey: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
    return scoped(deps, req, async (tx, auth) => explainBilling(tx, auth.tenantId, q.periodKey ?? new Date().toISOString().slice(0, 7)));
  });
  app.get('/api/billing/records', async (req) => {
    const q = z.object({ periodKey: z.string().regex(/^\d{4}-\d{2}$/).optional(), status: z.enum(['billable', 'excluded', 'in_review', 'credited']).optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
    return scoped(deps, req, (tx) => listBillingRecords(tx, q));
  });
}

export { ne };
