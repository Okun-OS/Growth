/**
 * Superadmin (SA01–SA40): interne Verwaltung über die Systemrolle (BYPASSRLS) – nur nach Mitarbeiter-
 * Anmeldung mit MFA und Rollenprüfung. Jede Änderung wird mit Akteur, Ziel und Änderung protokolliert.
 * Keine erfundenen Kennzahlen: Werte stammen ausschließlich aus Datenbank und Konfiguration.
 */
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  aiUsageEvents,
  auditLog,
  billingLeadAdjustments,
  billingLeadRecords,
  billingSettings,
  campaignPlatforms,
  campaigns,
  companyProfiles,
  contacts,
  featureFlagAssignments,
  featureFlags,
  inboundWebhookEvents,
  integrationConnections,
  invoices,
  jobs,
  leadDisputes,
  leads,
  memberships,
  staffUsers,
  supportTicketEvents,
  supportTickets,
  tariffContracts,
  tenants,
  users,
  qcol,
} from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound, precondition } from '../errors.js';
import { writeAudit } from '../audit.js';
import { DEFAULT_MONTHLY_AI_LIMIT_MICROS } from '../ai/gateway.js';
import { billingRulesInput, decideDispute, setTenantBillingRules } from './billing.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';

const monthStart = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
};
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

export const GLOBAL_STOP_FLAG = 'global_job_stop';

// ---------------------------------------------------------------- Übersicht (SA01, SA07, SA08, SA26, SA34)

export async function adminOverview(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const db = deps.db.system;
  const start = monthStart();
  const [t] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`(count(*) filter (where ${tenants.status} = 'active'))::int`,
      suspended: sql<number>`(count(*) filter (where ${tenants.status} = 'suspended'))::int`,
      cancelled: sql<number>`(count(*) filter (where ${tenants.status} = 'cancelled'))::int`,
      new30: sql<number>`(count(*) filter (where ${tenants.createdAt} >= ${daysAgo(30)}))::int`,
    })
    .from(tenants);
  const [u] = await db.select({ active30: sql<number>`(count(*) filter (where ${users.lastLoginAt} >= ${daysAgo(30)}))::int`, total: sql<number>`count(*)::int` }).from(users);
  // Aktive Kampagne = Status aktiv und mindestens eine LIVE veröffentlichte Plattform (Testmodus separat)
  const [c] = await db
    .select({
      live: sql<number>`count(distinct ${campaigns.id}) filter (where ${integrationConnections.mode} = 'live')`,
      sandbox: sql<number>`count(distinct ${campaigns.id}) filter (where ${integrationConnections.mode} = 'sandbox')`,
    })
    .from(campaigns)
    .innerJoin(campaignPlatforms, eq(campaignPlatforms.campaignId, campaigns.id))
    .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
    .where(and(eq(campaigns.status, 'active'), isNotNull(campaignPlatforms.externalCampaignId)));
  const [l] = await db.select({ mtd: sql<number>`count(*)::int` }).from(leads).where(and(eq(leads.isTest, false), gte(leads.submittedAt, start)));
  const [rev] = await db
    .select({
      subscriptionNet: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'subscription'), 0)::int`,
      performanceNet: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'performance'), 0)::int`,
      creditsNet: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'credit_note'), 0)::int`,
      paidNet: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.status} = 'paid' and ${invoices.kind} <> 'credit_note'), 0)::int`,
    })
    .from(invoices)
    .where(and(gte(invoices.periodStart, start), inArray(invoices.status, ['open', 'paid'])));
  const [billable] = await db
    .select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}), 0)::int` })
    .from(billingLeadRecords)
    .where(and(eq(billingLeadRecords.status, 'billable'), eq(billingLeadRecords.tariffAtEntry, 'performance'), gte(billingLeadRecords.enteredAt, start)));
  const tariffs = await db
    .select({ tariff: tariffContracts.tariff, n: sql<number>`count(distinct ${tariffContracts.tenantId})::int` })
    .from(tariffContracts)
    .where(and(eq(tariffContracts.status, 'active'), or(isNull(tariffContracts.effectiveTo), gte(tariffContracts.effectiveTo, new Date()))))
    .groupBy(tariffContracts.tariff);
  const [ai] = await db.select({ micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint`, unknown: sql<number>`(count(*) filter (where ${aiUsageEvents.costUsdMicros} is null))::int` }).from(aiUsageEvents).where(gte(aiUsageEvents.createdAt, start));
  const aiByTask = await db
    .select({ task: aiUsageEvents.task, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, start))
    .groupBy(aiUsageEvents.task);
  // Umsatzentwicklung (Netto, Software): Rechnungen der letzten 12 Monate nach Leistungsmonat; Gutschriften mindernd
  const since12 = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 11, 1));
  const monthly = await db
    .select({
      month: sql<string>`to_char(${invoices.periodStart} at time zone 'UTC', 'YYYY-MM')`,
      subscription: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'subscription'), 0)::int`,
      performance: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'performance'), 0)::int`,
      credits: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'credit_note'), 0)::int`,
    })
    .from(invoices)
    .where(and(gte(invoices.periodStart, since12), inArray(invoices.status, ['open', 'paid'])))
    .groupBy(sql`1`);
  const revenueByMonth = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(since12.getUTCFullYear(), since12.getUTCMonth() + i, 1));
    const key = d.toISOString().slice(0, 7);
    const m = monthly.find((x) => x.month === key);
    return { month: key, subscriptionCents: m?.subscription ?? 0, performanceCents: m?.performance ?? 0, creditsCents: m?.credits ?? 0 };
  });
  return {
    generatedAt: new Date().toISOString(),
    revenueByMonth,
    tenants: t!,
    users: u!,
    campaigns: { live: Number(c?.live ?? 0), sandbox: Number(c?.sandbox ?? 0) },
    leadsMtd: l?.mtd ?? 0,
    revenueMtd: { ...rev!, currency: 'EUR', performanceBillableUninvoiced: { count: billable?.n ?? 0, cents: billable?.cents ?? 0 } },
    customersByTariff: { subscription: tariffs.find((x) => x.tariff === 'subscription')?.n ?? 0, performance: tariffs.find((x) => x.tariff === 'performance')?.n ?? 0 },
    aiCostsMtd: { usd: Number(ai?.micros ?? 0) / 1e6, unknownCostEvents: ai?.unknown ?? 0, byTask: aiByTask.map((x) => ({ task: x.task, usd: Number(x.micros) / 1e6 })) },
    platform: await platformStatus(deps),
    onboardingFunnel: await onboardingFunnel(deps),
    alerts: await alerts(deps),
    activity: await recentActivity(deps, 15),
  };
}

/** SA26: echte Prüfungen statt Statusbehauptungen. */
export async function platformStatus(deps: CoreDeps) {
  const db = deps.db.system;
  const started = Date.now();
  let dbOk = true;
  try {
    await db.execute(sql`select 1`);
  } catch {
    dbOk = false;
  }
  const dbMs = Date.now() - started;
  const [q] = await db
    .select({
      queued: sql<number>`(count(*) filter (where ${jobs.status} = 'queued'))::int`,
      running: sql<number>`(count(*) filter (where ${jobs.status} = 'running'))::int`,
      dead: sql<number>`(count(*) filter (where ${jobs.status} = 'dead'))::int`,
      failed24: sql<number>`(count(*) filter (where ${jobs.status} in ('failed','dead') and coalesce(${jobs.finishedAt}, ${jobs.createdAt}) >= ${daysAgo(1)}))::int`,
      oldestQueued: sql<string | null>`min(${jobs.runAt}) filter (where ${jobs.status} = 'queued' and ${jobs.runAt} <= now())`,
    })
    .from(jobs);
  const [wh] = await db
    .select({ last: sql<string | null>`max(${inboundWebhookEvents.receivedAt})`, failed24: sql<number>`(count(*) filter (where ${inboundWebhookEvents.status} = 'failed' and ${inboundWebhookEvents.receivedAt} >= ${daysAgo(1)}))::int` })
    .from(inboundWebhookEvents);
  const [stop] = await db.select({ on: featureFlags.defaultEnabled }).from(featureFlags).where(eq(featureFlags.key, GLOBAL_STOP_FLAG));
  const modes = deps.config.adapterModes as Record<string, string>;
  return {
    database: { ok: dbOk, ms: dbMs },
    jobs: { queued: q?.queued ?? 0, running: q?.running ?? 0, dead: q?.dead ?? 0, failed24h: q?.failed24 ?? 0, oldestQueuedAt: q?.oldestQueued ?? null, globalStop: Boolean(stop?.on) },
    webhooks: { lastReceivedAt: wh?.last ?? null, failed24h: wh?.failed24 ?? 0 },
    adapters: modes,
  };
}

async function onboardingFunnel(deps: CoreDeps) {
  const db = deps.db.system;
  const since = daysAgo(30);
  const cohort = db.select({ id: tenants.id }).from(tenants).where(gte(tenants.createdAt, since));
  const [reg] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(gte(users.createdAt, since));
  const [ws] = await db.select({ n: sql<number>`count(*)::int` }).from(tenants).where(gte(tenants.createdAt, since));
  const [tariff] = await db.select({ n: sql<number>`count(distinct ${tariffContracts.tenantId})::int` }).from(tariffContracts).where(inArray(tariffContracts.tenantId, cohort));
  const [profile] = await db.select({ n: sql<number>`count(*)::int` }).from(companyProfiles).where(and(inArray(companyProfiles.tenantId, cohort), sql`coalesce(${companyProfiles.legalName}, '') <> ''`, sql`coalesce(${companyProfiles.industry}, '') <> ''`));
  const [integ] = await db.select({ n: sql<number>`count(distinct ${integrationConnections.tenantId})::int` }).from(integrationConnections).where(and(inArray(integrationConnections.tenantId, cohort), eq(integrationConnections.status, 'connected')));
  const [draft] = await db.select({ n: sql<number>`count(distinct ${campaigns.tenantId})::int` }).from(campaigns).where(inArray(campaigns.tenantId, cohort));
  const [pub] = await db
    .select({ n: sql<number>`count(distinct ${campaigns.tenantId})::int` })
    .from(campaigns)
    .innerJoin(campaignPlatforms, eq(campaignPlatforms.campaignId, campaigns.id))
    .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
    .where(and(inArray(campaigns.tenantId, cohort), isNotNull(campaignPlatforms.externalCampaignId), eq(integrationConnections.mode, 'live')));
  return {
    periodDays: 30,
    definition: 'Kohorte: in den letzten 30 Tagen angelegte Unternehmen; Registrierungen = neue Nutzerkonten im Zeitraum; „veröffentlicht“ nur über Live-Verbindungen.',
    steps: [
      { key: 'registered', label: 'Registrierungen', n: reg?.n ?? 0 },
      { key: 'workspace', label: 'Unternehmen angelegt', n: ws?.n ?? 0 },
      { key: 'tariff', label: 'Tarif ausgewählt', n: tariff?.n ?? 0 },
      { key: 'profile', label: 'Profil eingerichtet', n: profile?.n ?? 0 },
      { key: 'integration', label: 'Integration verbunden', n: integ?.n ?? 0 },
      { key: 'draft', label: 'Erste Kampagne erstellt', n: draft?.n ?? 0 },
      { key: 'published', label: 'Kampagne live veröffentlicht', n: pub?.n ?? 0 },
    ],
  };
}

async function alerts(deps: CoreDeps) {
  const db = deps.db.system;
  const [d] = await db.select({ n: sql<number>`count(*)::int` }).from(leadDisputes).where(inArray(leadDisputes.status, ['open', 'in_review']));
  const [dead] = await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.status, 'dead'));
  const [integ] = await db.select({ n: sql<number>`count(*)::int` }).from(integrationConnections).where(inArray(integrationConnections.status, ['error', 'expired']));
  const [tickets] = await db.select({ n: sql<number>`count(*)::int` }).from(supportTickets).where(and(inArray(supportTickets.status, ['open', 'in_progress']), inArray(supportTickets.priority, ['high', 'urgent'])));
  const start = monthStart();
  const usage = await db
    .select({ tenantId: aiUsageEvents.tenantId, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, start))
    .groupBy(aiUsageEvents.tenantId);
  const limits = usage.length ? await db.select({ tenantId: billingSettings.tenantId, limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(inArray(billingSettings.tenantId, usage.map((x) => x.tenantId))) : [];
  const nearLimit = usage.filter((x) => Number(x.micros) >= 0.8 * (limits.find((l) => l.tenantId === x.tenantId)?.limit ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS)).length;
  const list = [
    { key: 'disputes', label: 'Lead-Reklamationen zur Prüfung', count: d?.n ?? 0, severity: 'warning', link: '/admin/billing?tab=disputes' },
    { key: 'dead_jobs', label: 'Endgültig fehlgeschlagene Hintergrundjobs', count: dead?.n ?? 0, severity: 'error', link: '/admin/system?tab=jobs' },
    { key: 'integrations', label: 'Integrationen mit Fehler oder abgelaufenen Rechten', count: integ?.n ?? 0, severity: 'error', link: '/admin/system?tab=integrations' },
    { key: 'tickets', label: 'Dringende Supportfälle', count: tickets?.n ?? 0, severity: 'warning', link: '/admin/support' },
    { key: 'ai_limit', label: 'Kunden bei ≥ 80 % des KI-Kostenlimits', count: nearLimit, severity: 'warning', link: '/admin/ai' },
  ];
  return list.filter((a) => a.count > 0);
}

async function recentActivity(deps: CoreDeps, limit: number) {
  // Nur Aktion, Zeitpunkt und Unternehmen – keine Änderungsinhalte (personenbezogene Daten) in der Übersicht
  const rows = await deps.db.system
    .select({ id: auditLog.id, action: auditLog.action, actorType: auditLog.actorType, createdAt: auditLog.createdAt, tenantName: tenants.name, targetType: auditLog.targetType })
    .from(auditLog)
    .leftJoin(tenants, eq(tenants.id, auditLog.tenantId))
    // Wesentliche Ereignisse – Anmeldungen und reine Zwischenspeicherungen ausblenden
    .where(sql`${auditLog.action} not in ('auth.login','staff.login') and ${auditLog.action} not like '%.save' and ${auditLog.action} not like '%.updateDraft'`)
    .orderBy(desc(auditLog.id))
    .limit(limit);
  return rows;
}

// ---------------------------------------------------------------- Kunden (SA09–SA14)

export const tenantFilter = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['pending', 'active', 'suspended', 'cancelled']).optional(),
  tariff: z.enum(['subscription', 'performance', 'none']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function adminTenants(deps: CoreDeps, staff: StaffSession | null, filter: z.infer<typeof tenantFilter>) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const db = deps.db.system;
  const pageSize = 25;
  const activeContract = sql<string | null>`(select ${tariffContracts.tariff} from ${tariffContracts} where ${tariffContracts.tenantId} = ${qcol(tenants.id)} and ${tariffContracts.status} = 'active' and (${tariffContracts.effectiveTo} is null or ${tariffContracts.effectiveTo} > now()) order by ${tariffContracts.effectiveFrom} desc limit 1)`;
  const where = and(
    filter.q ? or(ilike(tenants.name, `%${filter.q}%`), ilike(tenants.slug, `%${filter.q}%`), sql`${tenants.id}::text = ${filter.q}`) : undefined,
    filter.status ? eq(tenants.status, filter.status) : undefined,
    filter.tariff === 'none' ? sql`${activeContract} is null` : filter.tariff ? sql`${activeContract} = ${filter.tariff}` : undefined,
  );
  const rows = await db
    .select({
      id: tenants.id,
      name: tenants.name,
      slug: tenants.slug,
      status: tenants.status,
      createdAt: tenants.createdAt,
      tariff: activeContract,
      members: sql<number>`(select count(*) from ${memberships} where ${memberships.tenantId} = ${qcol(tenants.id)} and ${memberships.status} = 'active')::int`,
      campaigns: sql<number>`(select count(*) from ${campaigns} where ${campaigns.tenantId} = ${qcol(tenants.id)})::int`,
      leads30: sql<number>`(select count(*) from ${leads} where ${leads.tenantId} = ${qcol(tenants.id)} and ${leads.isTest} = false and ${leads.submittedAt} >= now() - interval '30 days')::int`,
    })
    .from(tenants)
    .where(where)
    .orderBy(desc(tenants.createdAt))
    .limit(pageSize)
    .offset((filter.page - 1) * pageSize);
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(tenants).where(where);
  return { rows, total: count?.n ?? 0, page: filter.page, pageSize };
}

export async function adminTenantDetail(deps: CoreDeps, staff: StaffSession | null, tenantId: string) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const db = deps.db.system;
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('Kunde');
  const members = await db
    .select({ id: memberships.id, role: memberships.role, status: memberships.status, displayName: users.displayName, email: users.email, lastLoginAt: users.lastLoginAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.tenantId, tenantId));
  const contracts = await db.select().from(tariffContracts).where(eq(tariffContracts.tenantId, tenantId)).orderBy(desc(tariffContracts.effectiveFrom)).limit(20);
  const [settings] = await db.select().from(billingSettings).where(eq(billingSettings.tenantId, tenantId));
  const start = monthStart();
  const billing = await db
    .select({ status: billingLeadRecords.status, n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}),0)::int` })
    .from(billingLeadRecords)
    .where(and(eq(billingLeadRecords.tenantId, tenantId), gte(billingLeadRecords.enteredAt, start)))
    .groupBy(billingLeadRecords.status);
  const inv = await db.select().from(invoices).where(eq(invoices.tenantId, tenantId)).orderBy(desc(invoices.periodStart)).limit(24);
  const camp = await db.select({ status: campaigns.status, n: sql<number>`count(*)::int` }).from(campaigns).where(eq(campaigns.tenantId, tenantId)).groupBy(campaigns.status);
  const [lead30] = await db.select({ n: sql<number>`count(*)::int`, test: sql<number>`(count(*) filter (where ${leads.isTest}))::int` }).from(leads).where(and(eq(leads.tenantId, tenantId), gte(leads.submittedAt, daysAgo(30))));
  const [ai] = await db.select({ micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint` }).from(aiUsageEvents).where(and(eq(aiUsageEvents.tenantId, tenantId), gte(aiUsageEvents.createdAt, start)));
  const connections = await db
    .select({ id: integrationConnections.id, provider: integrationConnections.provider, mode: integrationConnections.mode, status: integrationConnections.status, lastError: integrationConnections.lastError, connectedAt: integrationConnections.connectedAt })
    .from(integrationConnections)
    .where(eq(integrationConnections.tenantId, tenantId));
  const tickets = await db.select().from(supportTickets).where(eq(supportTickets.targetTenantId, tenantId)).orderBy(desc(supportTickets.createdAt)).limit(20);
  const [profile] = await db.select({ legalName: companyProfiles.legalName, industry: companyProfiles.industry, website: companyProfiles.website }).from(companyProfiles).where(eq(companyProfiles.tenantId, tenantId));
  const audit = await db.select({ id: auditLog.id, action: auditLog.action, actorType: auditLog.actorType, createdAt: auditLog.createdAt, targetType: auditLog.targetType }).from(auditLog).where(eq(auditLog.tenantId, tenantId)).orderBy(desc(auditLog.id)).limit(25);
  return {
    tenant: t,
    profile: profile ?? null,
    members,
    contracts,
    billingSettings: settings ?? null,
    billingMonth: billing,
    invoices: inv,
    campaigns: camp,
    leads30: lead30 ?? { n: 0, test: 0 },
    ai: { usdMtd: Number(ai?.micros ?? 0) / 1e6, limitUsd: (settings?.aiMonthlyLimitUsdMicros ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS) / 1e6, customLimit: settings?.aiMonthlyLimitUsdMicros != null },
    connections,
    tickets,
    audit,
    effectsOfSuspension: [
      'Anmeldung und Datenzugriff des Kunden werden gesperrt.',
      'Öffentliche Formulare und Landingpages gehen offline.',
      'Automatische Folgeprozesse (Setter, Synchronisierung) pausieren.',
      'Laufende Anzeigen bei Meta/Google werden NICHT automatisch gestoppt – das muss separat und bestätigt erfolgen.',
    ],
  };
}

export const tenantStatusInput = z.object({ tenantId: z.uuid(), status: z.enum(['active', 'suspended']), reason: z.string().trim().min(5).max(500) });

export async function setTenantStatus(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof tenantStatusInput>) {
  const s = requireStaffRole(staff, ['management']);
  const [t] = await deps.db.system.select().from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Kunde');
  if (t.status === 'cancelled') throw precondition('Gekündigte Kunden können hier nicht reaktiviert werden.');
  await deps.db.system.transaction(async (tx) => {
    await tx.update(tenants).set({ status: input.status, updatedAt: new Date() }).where(eq(tenants.id, t.id));
    await writeAudit(tx, { tenantId: t.id, actorType: 'staff', actorId: s.staffId, action: input.status === 'suspended' ? 'tenant.suspended' : 'tenant.reactivated', targetType: 'tenant', targetId: t.id, changes: { from: t.status, to: input.status, reason: input.reason } });
  });
  return { ok: true };
}

export async function adminSetBillingRules(deps: CoreDeps, staff: StaffSession | null, tenantId: string, input: unknown) {
  const s = requireStaffRole(staff, ['management', 'finance']);
  const [t] = await deps.db.system.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('Kunde');
  await setTenantBillingRules(deps, s.staffId, tenantId, billingRulesInput.parse(input));
  return { ok: true };
}

export const aiLimitInput = z.object({ tenantId: z.uuid(), limitUsd: z.number().min(0).max(100_000).nullable(), reason: z.string().trim().min(5).max(500) });

/** SA24: Kostenlimit je Kunde (null = Standard). Bereits gebuchte Kosten werden nicht rückgängig gemacht. */
export async function setAiLimit(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof aiLimitInput>) {
  const s = requireStaffRole(staff, ['management', 'finance']);
  await deps.db.system.transaction(async (tx) => {
    const [before] = await tx.select({ limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(eq(billingSettings.tenantId, input.tenantId));
    if (!before) throw notFound('Abrechnungseinstellungen des Kunden');
    const micros = input.limitUsd === null ? null : Math.round(input.limitUsd * 1e6);
    await tx.update(billingSettings).set({ aiMonthlyLimitUsdMicros: micros, updatedAt: new Date() }).where(eq(billingSettings.tenantId, input.tenantId));
    await writeAudit(tx, { tenantId: input.tenantId, actorType: 'staff', actorId: s.staffId, action: 'ai.limit_changed', targetType: 'billing_settings', targetId: input.tenantId, changes: { fromUsd: before.limit === null ? null : before.limit / 1e6, toUsd: input.limitUsd, reason: input.reason } });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- Abrechnung (SA17–SA20)

export const recordFilter = z.object({
  tenantId: z.uuid().optional(),
  status: z.enum(['billable', 'excluded', 'in_review', 'credited']).optional(),
  period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function adminBillingRecords(deps: CoreDeps, staff: StaffSession | null, f: z.infer<typeof recordFilter>) {
  requireStaffRole(staff, ['management', 'finance', 'audit']);
  const pageSize = 50;
  const where = and(f.tenantId ? eq(billingLeadRecords.tenantId, f.tenantId) : undefined, f.status ? eq(billingLeadRecords.status, f.status) : undefined, f.period ? eq(billingLeadRecords.periodKey, f.period) : undefined);
  const rows = await deps.db.system
    .select({
      id: billingLeadRecords.id,
      tenantId: billingLeadRecords.tenantId,
      tenantName: tenants.name,
      leadId: billingLeadRecords.leadId,
      platform: billingLeadRecords.platform,
      source: billingLeadRecords.source,
      enteredAt: billingLeadRecords.enteredAt,
      tariff: billingLeadRecords.tariffAtEntry,
      status: billingLeadRecords.status,
      exclusionReason: billingLeadRecords.exclusionReason,
      priceCents: billingLeadRecords.priceCents,
      validation: billingLeadRecords.validation,
      rulesVersion: billingLeadRecords.rulesVersion,
    })
    .from(billingLeadRecords)
    .innerJoin(tenants, eq(tenants.id, billingLeadRecords.tenantId))
    .where(where)
    .orderBy(desc(billingLeadRecords.enteredAt))
    .limit(pageSize)
    .offset((f.page - 1) * pageSize);
  const [sum] = await deps.db.system
    .select({ n: sql<number>`count(*)::int`, billable: sql<number>`(count(*) filter (where ${billingLeadRecords.status} = 'billable'))::int`, cents: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}) filter (where ${billingLeadRecords.status} = 'billable'), 0)::int` })
    .from(billingLeadRecords)
    .where(where);
  return { rows, total: sum?.n ?? 0, billable: sum?.billable ?? 0, billableCents: sum?.cents ?? 0, page: f.page, pageSize };
}

export async function adminDisputes(deps: CoreDeps, staff: StaffSession | null, status: 'open' | 'decided') {
  requireStaffRole(staff, ['management', 'finance', 'audit']);
  const db = deps.db.system;
  const rows = await db
    .select({ d: leadDisputes, tenantName: tenants.name, record: billingLeadRecords, lead: { id: leads.id, submittedAt: leads.submittedAt, source: leads.source, platform: leads.platform, contactId: leads.contactId, duplicateOfLeadId: leads.duplicateOfLeadId } })
    .from(leadDisputes)
    .innerJoin(tenants, eq(tenants.id, leadDisputes.tenantId))
    .innerJoin(billingLeadRecords, eq(billingLeadRecords.id, leadDisputes.recordId))
    .innerJoin(leads, eq(leads.id, leadDisputes.leadId))
    .where(status === 'open' ? inArray(leadDisputes.status, ['open', 'in_review']) : inArray(leadDisputes.status, ['accepted', 'rejected']))
    .orderBy(status === 'open' ? leadDisputes.createdAt : desc(leadDisputes.decidedAt))
    .limit(100);
  // Für die Prüfung erforderliche Kontaktdaten (Finance/Management) und mögliche Dubletten desselben Mandanten
  const contactIds = rows.map((r) => r.lead.contactId);
  const cts = contactIds.length ? await db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone, emailNormalized: contacts.emailNormalized, phoneNormalized: contacts.phoneNormalized }).from(contacts).where(inArray(contacts.id, contactIds)) : [];
  const out = [];
  for (const r of rows) {
    const c = cts.find((x) => x.id === r.lead.contactId);
    const others = c
      ? await db
          .select({ id: leads.id, submittedAt: leads.submittedAt, isTest: leads.isTest })
          .from(leads)
          .where(and(eq(leads.tenantId, r.d.tenantId), eq(leads.contactId, c.id), sql`${leads.id} <> ${r.lead.id}`))
          .orderBy(desc(leads.submittedAt))
          .limit(5)
      : [];
    const showContact = staff!.roles.some((x) => x === 'finance' || x === 'management');
    out.push({ ...r, contact: c && showContact ? { name: `${c.firstName} ${c.lastName}`.trim(), email: c.email, phone: c.phone } : null, otherLeadsOfContact: others });
  }
  return out;
}

export const disputeDecisionInput = z.object({ disputeId: z.uuid(), decision: z.enum(['accepted', 'rejected']), reason: z.string().trim().min(10).max(1000) });

/**
 * SA19/SA20: Entscheidung über eine Reklamation (nur Finance/Geschäftsführung). Annahme → Gutschrift bzw.
 * Ausschluss als neue, unveränderliche Buchung (billing.decideDispute); die Ursprungsbuchung bleibt erhalten.
 */
export async function adminDecideDispute(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof disputeDecisionInput>) {
  const s = requireStaffRole(staff, ['management', 'finance']);
  await decideDispute(deps, s.staffId, input.disputeId, input.decision === 'accepted', input.reason);
  return { ok: true };
}

// ---------------------------------------------------------------- KI & Kosten (SA05, SA22, SA24)

export async function adminAiCosts(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, ['management', 'finance', 'tech', 'audit']);
  const db = deps.db.system;
  const start = monthStart();
  const byTenant = await db
    .select({ tenantId: aiUsageEvents.tenantId, tenantName: tenants.name, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint`, events: sql<number>`count(*)::int`, unknown: sql<number>`(count(*) filter (where ${aiUsageEvents.costUsdMicros} is null))::int` })
    .from(aiUsageEvents)
    .innerJoin(tenants, eq(tenants.id, aiUsageEvents.tenantId))
    .where(gte(aiUsageEvents.createdAt, start))
    .groupBy(aiUsageEvents.tenantId, tenants.name)
    .orderBy(desc(sql`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)`))
    .limit(100);
  const limits = byTenant.length ? await db.select({ tenantId: billingSettings.tenantId, limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(inArray(billingSettings.tenantId, byTenant.map((x) => x.tenantId))) : [];
  const byModel = await db
    .select({ task: aiUsageEvents.task, provider: aiUsageEvents.provider, modelId: aiUsageEvents.modelId, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint`, events: sql<number>`count(*)::int` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, start))
    .groupBy(aiUsageEvents.task, aiUsageEvents.provider, aiUsageEvents.modelId)
    .orderBy(desc(sql`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)`));
  return {
    month: start.toISOString().slice(0, 7),
    defaultLimitUsd: DEFAULT_MONTHLY_AI_LIMIT_MICROS / 1e6,
    byTenant: byTenant.map((x) => ({ tenantId: x.tenantId, tenantName: x.tenantName, usd: Number(x.micros) / 1e6, events: x.events, unknownCostEvents: x.unknown, limitUsd: (limits.find((l) => l.tenantId === x.tenantId)?.limit ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS) / 1e6 })),
    byModel: byModel.map((x) => ({ ...x, usd: Number(x.micros) / 1e6 })),
  };
}

// ---------------------------------------------------------------- System (SA25–SA29, SA40)

export async function adminJobs(deps: CoreDeps, staff: StaffSession | null, status: 'failed' | 'dead' | 'queued') {
  requireStaffRole(staff, ['management', 'tech', 'audit']);
  return deps.db.system
    .select({ id: jobs.id, queue: jobs.queue, tenantId: jobs.tenantId, tenantName: tenants.name, status: jobs.status, attempts: jobs.attempts, maxAttempts: jobs.maxAttempts, lastError: jobs.lastError, runAt: jobs.runAt, finishedAt: jobs.finishedAt, createdAt: jobs.createdAt })
    .from(jobs)
    .leftJoin(tenants, eq(tenants.id, jobs.tenantId))
    .where(eq(jobs.status, status))
    .orderBy(desc(sql`coalesce(${jobs.finishedAt}, ${jobs.createdAt})`))
    .limit(100);
}

/** SA28: gezielte Wiederholung – Handler sind idempotent (keine doppelten Anzeigen, Nachrichten, Rechnungen). */
export async function retryJob(deps: CoreDeps, staff: StaffSession | null, jobId: number) {
  const s = requireStaffRole(staff, ['tech', 'management']);
  const [j] = await deps.db.system.select().from(jobs).where(eq(jobs.id, jobId));
  if (!j) throw notFound('Job');
  if (j.status !== 'dead' && j.status !== 'failed') throw precondition('Nur fehlgeschlagene Jobs können erneut gestartet werden.');
  await deps.db.system.update(jobs).set({ status: 'queued', attempts: 0, runAt: new Date(), lastError: null, finishedAt: null, lockedUntil: null }).where(eq(jobs.id, j.id));
  await writeAudit(deps.db.system, { tenantId: j.tenantId, actorType: 'staff', actorId: s.staffId, action: 'job.retried', targetType: 'job', targetId: String(j.id), changes: { queue: j.queue, previousStatus: j.status } });
  return { ok: true };
}

/** SA40: globaler Stopp eigener automatisierter Jobs. Externe Kampagnen laufen weiter (separat steuern). */
export async function setGlobalStop(deps: CoreDeps, staff: StaffSession | null, input: { stopped: boolean; reason: string }) {
  const s = requireStaffRole(staff, ['tech', 'management']);
  if (input.reason.trim().length < 5) throw new AppError('validation', 'Bitte eine Begründung angeben.');
  await deps.db.system
    .insert(featureFlags)
    .values({ key: GLOBAL_STOP_FLAG, description: 'Globaler Stopp aller automatisierten Hintergrundjobs (SA40)', defaultEnabled: input.stopped, updatedBy: s.staffId })
    .onConflictDoUpdate({ target: featureFlags.key, set: { defaultEnabled: input.stopped, updatedBy: s.staffId, updatedAt: new Date() } });
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: input.stopped ? 'system.global_stop' : 'system.global_resume', targetType: 'feature_flag', targetId: GLOBAL_STOP_FLAG, changes: { reason: input.reason } });
  return { ok: true, stopped: input.stopped };
}

export async function adminIntegrations(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, ['management', 'tech', 'support', 'audit']);
  const db = deps.db.system;
  const summary = await db
    .select({ provider: integrationConnections.provider, mode: integrationConnections.mode, status: integrationConnections.status, n: sql<number>`count(*)::int` })
    .from(integrationConnections)
    .groupBy(integrationConnections.provider, integrationConnections.mode, integrationConnections.status);
  const problems = await db
    .select({ id: integrationConnections.id, tenantId: integrationConnections.tenantId, tenantName: tenants.name, provider: integrationConnections.provider, mode: integrationConnections.mode, status: integrationConnections.status, lastError: integrationConnections.lastError })
    .from(integrationConnections)
    .innerJoin(tenants, eq(tenants.id, integrationConnections.tenantId))
    .where(inArray(integrationConnections.status, ['error', 'expired']))
    .limit(100);
  const webhooks = await db
    .select({ provider: inboundWebhookEvents.provider, status: inboundWebhookEvents.status, n: sql<number>`count(*)::int` })
    .from(inboundWebhookEvents)
    .where(gte(inboundWebhookEvents.receivedAt, daysAgo(7)))
    .groupBy(inboundWebhookEvents.provider, inboundWebhookEvents.status);
  return { summary, problems, webhooks };
}

export async function adminFlags(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, ['management', 'tech', 'audit']);
  const flags = await deps.db.system.select().from(featureFlags).orderBy(featureFlags.key);
  const assignments = await deps.db.system
    .select({ flagKey: featureFlagAssignments.flagKey, tenantId: featureFlagAssignments.tenantId, tenantName: tenants.name, enabled: featureFlagAssignments.enabled })
    .from(featureFlagAssignments)
    .innerJoin(tenants, eq(tenants.id, featureFlagAssignments.tenantId));
  return flags.map((f) => ({ ...f, assignments: assignments.filter((a) => a.flagKey === f.key) }));
}

export const flagInput = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{2,60}$/), description: z.string().trim().max(300).optional(), defaultEnabled: z.boolean(), reason: z.string().trim().min(5).max(300) });

export async function setFeatureFlag(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof flagInput>) {
  const s = requireStaffRole(staff, ['tech', 'management']);
  if (input.key === GLOBAL_STOP_FLAG) throw precondition('Der globale Stopp wird über die eigene Notfallfunktion gesteuert.');
  await deps.db.system
    .insert(featureFlags)
    .values({ key: input.key, description: input.description ?? '', defaultEnabled: input.defaultEnabled, updatedBy: s.staffId })
    .onConflictDoUpdate({ target: featureFlags.key, set: { defaultEnabled: input.defaultEnabled, ...(input.description !== undefined ? { description: input.description } : {}), updatedBy: s.staffId, updatedAt: new Date() } });
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'feature_flag.changed', targetType: 'feature_flag', targetId: input.key, changes: { defaultEnabled: input.defaultEnabled, reason: input.reason } });
  return { ok: true };
}

// ---------------------------------------------------------------- Support (SA15)

export const ticketInput = z.object({ tenantId: z.uuid(), subject: z.string().trim().min(3).max(200), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'), note: z.string().trim().max(4000).default('') });

export async function createTicket(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof ticketInput>) {
  const s = requireStaffRole(staff, ['support', 'management']);
  return deps.db.system.transaction(async (tx) => {
    const [t] = await tx.insert(supportTickets).values({ targetTenantId: input.tenantId, subject: input.subject, priority: input.priority, assigneeStaffId: s.staffId }).returning({ id: supportTickets.id });
    if (input.note) await tx.insert(supportTicketEvents).values({ ticketId: t!.id, staffId: s.staffId, kind: 'note', body: input.note });
    await writeAudit(tx, { tenantId: input.tenantId, actorType: 'staff', actorId: s.staffId, action: 'support.ticket_created', targetType: 'support_ticket', targetId: t!.id, changes: { subject: input.subject, priority: input.priority } });
    return { ticketId: t!.id };
  });
}

export const ticketUpdateInput = z.object({ ticketId: z.uuid(), status: z.enum(['open', 'in_progress', 'waiting', 'resolved', 'closed']).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), note: z.string().trim().max(4000).optional() });

export async function updateTicket(deps: CoreDeps, staff: StaffSession | null, input: z.infer<typeof ticketUpdateInput>) {
  const s = requireStaffRole(staff, ['support', 'management']);
  return deps.db.system.transaction(async (tx) => {
    const [t] = await tx.select().from(supportTickets).where(eq(supportTickets.id, input.ticketId));
    if (!t) throw notFound('Supportfall');
    await tx.update(supportTickets).set({ ...(input.status ? { status: input.status } : {}), ...(input.priority ? { priority: input.priority } : {}), updatedAt: new Date() }).where(eq(supportTickets.id, t.id));
    if (input.status && input.status !== t.status) await tx.insert(supportTicketEvents).values({ ticketId: t.id, staffId: s.staffId, kind: 'status', body: `${t.status} → ${input.status}` });
    if (input.note) await tx.insert(supportTicketEvents).values({ ticketId: t.id, staffId: s.staffId, kind: 'note', body: input.note });
    await writeAudit(tx, { tenantId: t.targetTenantId, actorType: 'staff', actorId: s.staffId, action: 'support.ticket_updated', targetType: 'support_ticket', targetId: t.id, changes: { status: input.status ?? null, priority: input.priority ?? null, note: Boolean(input.note) } });
    return { ok: true };
  });
}

export async function adminTickets(deps: CoreDeps, staff: StaffSession | null, status: 'open' | 'all') {
  requireStaffRole(staff, ['support', 'management', 'audit']);
  const rows = await deps.db.system
    .select({ t: supportTickets, tenantName: tenants.name, assignee: staffUsers.displayName })
    .from(supportTickets)
    .innerJoin(tenants, eq(tenants.id, supportTickets.targetTenantId))
    .leftJoin(staffUsers, eq(staffUsers.id, supportTickets.assigneeStaffId))
    .where(status === 'open' ? inArray(supportTickets.status, ['open', 'in_progress', 'waiting']) : undefined)
    .orderBy(desc(supportTickets.updatedAt))
    .limit(200);
  const ids = rows.map((r) => r.t.id);
  const events = ids.length ? await deps.db.system.select().from(supportTicketEvents).where(inArray(supportTicketEvents.ticketId, ids)).orderBy(desc(supportTicketEvents.createdAt)) : [];
  return rows.map((r) => ({ ...r.t, tenantName: r.tenantName, assignee: r.assignee, events: events.filter((e) => e.ticketId === r.t.id).slice(0, 20) }));
}

// ---------------------------------------------------------------- Audit (SA38)

export const auditFilter = z.object({ tenantId: z.uuid().optional(), actorType: z.enum(['user', 'ai', 'system', 'staff']).optional(), action: z.string().max(80).optional(), before: z.coerce.number().int().positive().optional() });

export async function adminAudit(deps: CoreDeps, staff: StaffSession | null, f: z.infer<typeof auditFilter>) {
  requireStaffRole(staff, ['audit', 'management', 'tech']);
  return deps.db.system
    .select({ id: auditLog.id, tenantId: auditLog.tenantId, tenantName: tenants.name, actorType: auditLog.actorType, actorId: auditLog.actorId, action: auditLog.action, targetType: auditLog.targetType, targetId: auditLog.targetId, changes: auditLog.changes, createdAt: auditLog.createdAt, hash: auditLog.hash })
    .from(auditLog)
    .leftJoin(tenants, eq(tenants.id, auditLog.tenantId))
    .where(and(f.tenantId ? eq(auditLog.tenantId, f.tenantId) : undefined, f.actorType ? eq(auditLog.actorType, f.actorType) : undefined, f.action ? ilike(auditLog.action, `${f.action}%`) : undefined, f.before ? lt(auditLog.id, f.before) : undefined))
    .orderBy(desc(auditLog.id))
    .limit(100);
}
