/**
 * Superadmin – Support und Berichte:
 *  - SA16 Kontrollierter Support-Zugriff: befristete, begründete und protokollierte Sitzung, standardmäßig lesend.
 *    Schreibzugriff nur nach Freigabe durch eine zweite Person (Geschäftsführung) und nur für eine kleine Liste
 *    unterstützender Aktionen. Keine Passwortübernahme, keine versteckten Aktionen: der Kunde wird informiert.
 *  - SA10 Kunden anlegen: Workspace und Inhaber-Einladung, ohne Vertrag, Kosten oder Werbeschaltung.
 *  - SA33 Geschäftsentwicklung, SA34 Onboarding-Funnel, SA06/SA35 Reports und protokollierte Exporte.
 * Alle Werte stammen aus der Datenbank; Personenbezug wird in Ansichten und Exporten minimiert.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  aiUsageEvents,
  campaignPlatforms,
  campaigns,
  companyProfiles,
  conversations,
  emailOutbox,
  inboundWebhookEvents,
  integrationConnections,
  integrationLogs,
  invitations,
  invoices,
  jobs,
  leads,
  memberships,
  setterConfigs,
  staffUsers,
  supportAccessSessions,
  supportTickets,
  tariffContracts,
  tenants,
  users,
  qcol,
  withTenant,
} from '@okun/db';
import { CAMPAIGN_STATUS_LABEL, CONNECTION_STATUS_LABEL, CRM_SYNC_STATUS_LABEL, LEAD_SOURCE_LABEL, PIPELINE_STAGE_LABEL, PLATFORM_STATUS_LABEL, QUALIFICATION_LABEL, SETTER_CONFIG_STATUS_LABEL, TENANT_STATUS_LABEL } from '@okun/shared';
import { INTEGRATION_CATALOG } from './integrations.js';
import type { CoreDeps } from '../deps.js';
import { AppError, invalid, notFound, precondition } from '../errors.js';
import { writeAudit } from '../audit.js';
import { randomToken } from '../crypto.js';
import { sendEmail } from '../email/send.js';
import { runAction, SUPPORT_ACTIONS } from '../actions/framework.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';
import { notify } from './notifications.js';
import { seedTenantDefaults, uniqueTenantSlug } from '../services/tenants.js';

const staffIdOf = (s: StaffSession) => s.staffId;

// ---------------------------------------------------------------- SA16 Support-Zugriff

export const SUPPORT_SESSION_MAX_MINUTES = 240;

export const supportSessionInput = z.object({
  tenantId: z.uuid(),
  reason: z.string().trim().min(10, 'Bitte begründe den Zugriff (mind. 10 Zeichen).').max(500),
  ticketId: z.uuid().nullable().default(null),
  minutes: z.number().int().min(15).max(SUPPORT_SESSION_MAX_MINUTES).default(60),
  mode: z.enum(['read', 'write']).default('read'),
});

type SessionRow = typeof supportAccessSessions.$inferSelect;

function sessionState(s: SessionRow, now = new Date()): 'pending' | 'active' | 'expired' | 'ended' {
  if (s.endedAt) return 'ended';
  if (s.mode === 'write' && !s.approvedByStaffId) return 'pending';
  return s.expiresAt > now ? 'active' : 'expired';
}

async function informTenant(deps: CoreDeps, tenantId: string, title: string, body: string) {
  await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => notify(tx, { tenantId, type: 'system', title, body, linkPath: '/settings/help', email: false }));
}

export async function startSupportSession(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['support', 'management', 'tech']);
  const input = supportSessionInput.parse(raw);
  const db = deps.db.system;
  const [t] = await db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Kunde');
  if (input.ticketId) {
    const [tk] = await db.select({ id: supportTickets.id }).from(supportTickets).where(and(eq(supportTickets.id, input.ticketId), eq(supportTickets.targetTenantId, t.id)));
    if (!tk) throw invalid('Der Supportfall gehört nicht zu diesem Kunden.');
  }
  const now = new Date();
  const [open] = await db
    .select({ id: supportAccessSessions.id })
    .from(supportAccessSessions)
    .where(and(eq(supportAccessSessions.staffId, staffIdOf(s)), eq(supportAccessSessions.targetTenantId, t.id), isNull(supportAccessSessions.endedAt), gt(supportAccessSessions.expiresAt, now)));
  if (open) throw precondition('Für diesen Kunden hast du bereits eine offene Supportsitzung. Beende sie zuerst.');
  const [row] = await db
    .insert(supportAccessSessions)
    .values({ staffId: staffIdOf(s), targetTenantId: t.id, reason: input.reason, ticketId: input.ticketId, mode: input.mode, startsAt: now, expiresAt: new Date(now.getTime() + input.minutes * 60_000) })
    .returning();
  await writeAudit(db, { tenantId: t.id, actorType: 'staff', actorId: staffIdOf(s), action: input.mode === 'write' ? 'support.write_requested' : 'support.session_start', targetType: 'support_session', targetId: row!.id, changes: { reason: input.reason, minutes: input.minutes, mode: input.mode, ticketId: input.ticketId } });
  if (input.mode === 'read') {
    await informTenant(deps, t.id, 'OKUN-Support: Lesezugriff gestartet', `Grund: ${input.reason}. Der Zugriff ist lesend und endet spätestens ${row!.expiresAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}. Alle Zugriffe werden protokolliert.`);
  }
  return { session: row!, state: sessionState(row!) };
}

export const approveInput = z.object({ sessionId: z.uuid(), approve: z.boolean(), note: z.string().trim().max(300).default('') });

export async function decideSupportWrite(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management']);
  const input = approveInput.parse(raw);
  const db = deps.db.system;
  const [row] = await db.select().from(supportAccessSessions).where(eq(supportAccessSessions.id, input.sessionId));
  if (!row) throw notFound('Supportsitzung');
  if (sessionState(row) !== 'pending') throw precondition('Diese Sitzung wartet nicht auf eine Freigabe.');
  if (row.staffId === staffIdOf(s)) throw new AppError('forbidden', 'Den eigenen Schreibzugriff kann nur eine zweite Person freigeben.');
  const now = new Date();
  const minutes = Math.max(15, Math.round((row.expiresAt.getTime() - row.startsAt.getTime()) / 60_000));
  const [updated] = input.approve
    ? await db.update(supportAccessSessions).set({ approvedByStaffId: staffIdOf(s), startsAt: now, expiresAt: new Date(now.getTime() + minutes * 60_000) }).where(eq(supportAccessSessions.id, row.id)).returning()
    : await db.update(supportAccessSessions).set({ endedAt: now }).where(eq(supportAccessSessions.id, row.id)).returning();
  await writeAudit(db, { tenantId: row.targetTenantId, actorType: 'staff', actorId: staffIdOf(s), action: input.approve ? 'support.write_approved' : 'support.write_rejected', targetType: 'support_session', targetId: row.id, changes: { note: input.note, requestedBy: row.staffId } });
  if (input.approve) {
    await informTenant(deps, row.targetTenantId, 'OKUN-Support: Schreibzugriff freigegeben', `Grund: ${row.reason}. Der Support darf bis ${updated!.expiresAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} ausgewählte unterstützende Aktionen ausführen (z. B. Verbindung testen, fehlgeschlagene CRM-Übertragungen wiederholen). Jede Aktion wird protokolliert und dir gemeldet.`);
  }
  return { session: updated!, state: sessionState(updated!) };
}

export async function endSupportSession(deps: CoreDeps, staff: StaffSession | null, sessionId: string) {
  const s = requireStaffRole(staff, ['support', 'management', 'tech']);
  const db = deps.db.system;
  const [row] = await db.select().from(supportAccessSessions).where(eq(supportAccessSessions.id, sessionId));
  if (!row) throw notFound('Supportsitzung');
  if (row.staffId !== staffIdOf(s) && !s.roles.includes('management')) throw new AppError('forbidden', 'Nur die eigene Sitzung kann beendet werden.');
  if (row.endedAt) return { session: row, state: 'ended' as const };
  const [updated] = await db.update(supportAccessSessions).set({ endedAt: new Date() }).where(eq(supportAccessSessions.id, row.id)).returning();
  await writeAudit(db, { tenantId: row.targetTenantId, actorType: 'staff', actorId: staffIdOf(s), action: 'support.session_end', targetType: 'support_session', targetId: row.id });
  if (row.mode === 'read' || row.approvedByStaffId) await informTenant(deps, row.targetTenantId, 'OKUN-Support: Zugriff beendet', 'Die Supportsitzung wurde beendet.');
  return { session: updated!, state: 'ended' as const };
}

/** Prüft eine Sitzung: gehört dem Mitarbeiter, ist aktiv (und bei Schreibzugriff freigegeben). */
async function activeSession(deps: CoreDeps, s: StaffSession, sessionId: string, needWrite = false) {
  const [row] = await deps.db.system.select().from(supportAccessSessions).where(eq(supportAccessSessions.id, sessionId));
  if (!row || row.staffId !== staffIdOf(s)) throw notFound('Supportsitzung');
  const state = sessionState(row);
  if (state !== 'active') throw precondition(state === 'pending' ? 'Der Schreibzugriff wartet noch auf Freigabe.' : 'Die Supportsitzung ist beendet oder abgelaufen.');
  if (needWrite && row.mode !== 'write') throw new AppError('forbidden', 'Diese Sitzung ist nur lesend.');
  return row;
}

const SECTIONS = ['overview', 'campaigns', 'integrations', 'leads', 'setter', 'errors'] as const;
export type SupportSection = (typeof SECTIONS)[number];

function maskEmail(e: string | null): string {
  if (!e) return '–';
  const [u, d] = e.split('@');
  return `${(u ?? '').slice(0, 1)}***@${d ?? ''}`;
}

function providerName(provider: string): string {
  return INTEGRATION_CATALOG.find((c) => c.provider === provider)?.name ?? provider;
}

/** Lesende Kundensicht während einer Supportsitzung – jeder Abruf wird protokolliert, Personendaten minimiert. */
export async function supportView(deps: CoreDeps, staff: StaffSession | null, sessionId: string, sectionRaw: string) {
  const s = requireStaffRole(staff, ['support', 'management', 'tech']);
  const section = z.enum(SECTIONS).parse(sectionRaw);
  const session = await activeSession(deps, s, sessionId);
  const tenantId = session.targetTenantId;
  await writeAudit(deps.db.system, { tenantId, actorType: 'staff', actorId: staffIdOf(s), action: 'support.view', targetType: 'support_session', targetId: session.id, changes: { section } });
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    if (section === 'overview') {
      const [t] = await tx.select({ name: tenants.name, status: tenants.status, timezone: tenants.timezone, createdAt: tenants.createdAt }).from(tenants);
      const [c] = await tx.select({ n: sql<number>`count(*)::int`, active: sql<number>`count(*) filter (where ${campaigns.status} = 'active')::int` }).from(campaigns);
      const [l] = await tx.select({ n: sql<number>`count(*)::int`, test: sql<number>`count(*) filter (where ${leads.isTest})::int`, last30: sql<number>`count(*) filter (where ${leads.receivedAt} >= now() - interval '30 days' and not ${leads.isTest})::int` }).from(leads);
      const [m] = await tx.select({ n: sql<number>`count(*)::int` }).from(memberships).where(eq(memberships.status, 'active'));
      const [i] = await tx.select({ n: sql<number>`count(*)::int`, broken: sql<number>`count(*) filter (where ${integrationConnections.status} in ('error','expired'))::int` }).from(integrationConnections).where(ne(integrationConnections.status, 'disconnected'));
      const [p] = await tx.select({ legalName: companyProfiles.legalName, industry: companyProfiles.industry }).from(companyProfiles);
      return { tenant: t ? { ...t, statusLabel: TENANT_STATUS_LABEL[t.status] } : null, profile: p ?? null, counts: { campaigns: c?.n ?? 0, activeCampaigns: c?.active ?? 0, leads: l?.n ?? 0, testLeads: l?.test ?? 0, leads30: l?.last30 ?? 0, members: m?.n ?? 0, integrations: i?.n ?? 0, brokenIntegrations: i?.broken ?? 0 } };
    }
    if (section === 'campaigns') {
      const rows = await tx.select({ id: campaigns.id, name: campaigns.name, status: campaigns.status, goal: campaigns.goalType, updatedAt: campaigns.updatedAt }).from(campaigns).orderBy(desc(campaigns.updatedAt)).limit(100);
      const plats = await tx.select({ campaignId: campaignPlatforms.campaignId, platform: campaignPlatforms.platform, status: campaignPlatforms.status, lastError: campaignPlatforms.lastError }).from(campaignPlatforms);
      return { rows: rows.map((r) => ({ ...r, statusLabel: CAMPAIGN_STATUS_LABEL[r.status], platforms: plats.filter((p) => p.campaignId === r.id).map((p) => ({ ...p, platformLabel: p.platform === 'meta' ? 'Meta Ads' : 'Google Ads', statusLabel: PLATFORM_STATUS_LABEL[p.status] })) })) };
    }
    if (section === 'integrations') {
      const conns = await tx.select({ id: integrationConnections.id, provider: integrationConnections.provider, mode: integrationConnections.mode, status: integrationConnections.status, lastSuccessAt: integrationConnections.lastSuccessAt, lastError: integrationConnections.lastError }).from(integrationConnections).where(ne(integrationConnections.status, 'disconnected'));
      return { rows: conns.map((c) => ({ ...c, providerName: providerName(c.provider), statusLabel: CONNECTION_STATUS_LABEL[c.status] })) };
    }
    if (section === 'leads') {
      const rows = await tx
        .select({ id: leads.id, receivedAt: leads.receivedAt, platform: leads.platform, source: leads.source, stage: leads.pipelineStage, qualification: leads.qualificationStatus, isTest: leads.isTest, crmSyncStatus: leads.crmSyncStatus, email: sql<string | null>`(select c.email from contacts c where c.id = ${qcol(leads.contactId)})` })
        .from(leads)
        .orderBy(desc(leads.receivedAt))
        .limit(50);
      // Datenminimierung: keine Namen/Telefonnummern, E-Mail maskiert
      return { rows: rows.map((r) => ({ ...r, email: maskEmail(r.email), stageLabel: PIPELINE_STAGE_LABEL[r.stage], sourceLabel: LEAD_SOURCE_LABEL[r.source], qualificationLabel: QUALIFICATION_LABEL[r.qualification], crmLabel: CRM_SYNC_STATUS_LABEL[r.crmSyncStatus] })) };
    }
    if (section === 'setter') {
      const cfgs = await tx.select({ id: setterConfigs.id, campaignId: setterConfigs.campaignId, status: setterConfigs.status, publishedVersionNo: setterConfigs.publishedVersionNo }).from(setterConfigs);
      const [conv] = await tx.select({ open: sql<number>`count(*) filter (where ${conversations.status} = 'open')::int`, total: sql<number>`count(*)::int` }).from(conversations);
      return { configs: cfgs.map((c) => ({ ...c, statusLabel: SETTER_CONFIG_STATUS_LABEL[c.status] })), conversations: conv ?? { open: 0, total: 0 } };
    }
    const logs = await tx.select({ createdAt: integrationLogs.createdAt, provider: integrationLogs.provider, action: integrationLogs.action, message: integrationLogs.message }).from(integrationLogs).where(eq(integrationLogs.status, 'failure')).orderBy(desc(integrationLogs.createdAt)).limit(30);
    return { integrationErrors: logs.map((l) => ({ ...l, providerName: providerName(l.provider) })) };
  });
  const failedJobs = section === 'errors' ? await deps.db.system.select({ id: jobs.id, queue: jobs.queue, status: jobs.status, lastError: jobs.lastError, finishedAt: jobs.finishedAt, createdAt: jobs.createdAt }).from(jobs).where(and(eq(jobs.tenantId, tenantId), inArray(jobs.status, ['failed', 'dead']))).orderBy(desc(jobs.createdAt)).limit(30) : [];
  return { section, session: { id: session.id, mode: session.mode, expiresAt: session.expiresAt, approved: Boolean(session.approvedByStaffId) }, data, failedJobs };
}

export const supportActionInput = z.object({ sessionId: z.uuid(), name: z.string().max(80), input: z.record(z.string(), z.unknown()).default({}) });

/** Unterstützende Aktion mit freigegebenem Schreibzugriff – über das Aktionsregister, protokolliert, Kunde informiert. */
export async function supportAction(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['support', 'management', 'tech']);
  const input = supportActionInput.parse(raw);
  if (!SUPPORT_ACTIONS.has(input.name)) throw new AppError('forbidden', 'Diese Aktion ist im Supportweg nicht erlaubt.');
  const session = await activeSession(deps, s, input.sessionId, true);
  const res = await runAction(deps, deps.registry, { tenantId: session.targetTenantId, actor: { type: 'staff', userId: null, role: null, staffId: staffIdOf(s), supportSessionId: session.id }, name: input.name, input: input.input });
  await informTenant(deps, session.targetTenantId, 'OKUN-Support hat eine Aktion ausgeführt', `${res.title}: ${res.summary} (Supportsitzung, Grund: ${session.reason})`);
  return { result: { title: res.title, summary: res.summary } };
}

export async function listSupportSessions(deps: CoreDeps, staff: StaffSession | null, f: { tenantId?: string; scope?: 'open' | 'all' }) {
  requireStaffRole(staff, ['support', 'management', 'tech', 'audit']);
  const db = deps.db.system;
  const now = new Date();
  const rows = await db
    .select({ s: supportAccessSessions, staffName: staffUsers.displayName, tenantName: tenants.name })
    .from(supportAccessSessions)
    .innerJoin(staffUsers, eq(staffUsers.id, supportAccessSessions.staffId))
    .innerJoin(tenants, eq(tenants.id, supportAccessSessions.targetTenantId))
    .where(and(f.tenantId ? eq(supportAccessSessions.targetTenantId, f.tenantId) : undefined, f.scope === 'open' ? and(isNull(supportAccessSessions.endedAt), gt(supportAccessSessions.expiresAt, now)) : undefined))
    .orderBy(desc(supportAccessSessions.startsAt))
    .limit(100);
  const approvers = await db.select({ id: staffUsers.id, name: staffUsers.displayName }).from(staffUsers);
  return rows.map((r) => ({ ...r.s, state: sessionState(r.s, now), staffName: r.staffName, tenantName: r.tenantName, approvedByName: approvers.find((a) => a.id === r.s.approvedByStaffId)?.name ?? null, own: r.s.staffId === staff?.staffId }));
}

// ---------------------------------------------------------------- SA10 Kunden anlegen

export const createCustomerInput = z.object({ name: z.string().trim().min(2).max(120), ownerEmail: z.email().max(254), timezone: z.string().trim().min(3).max(60).default('Europe/Berlin') });

async function sendOwnerInvite(deps: CoreDeps, tenantId: string, tenantName: string, email: string, staffId: string) {
  const token = randomToken();
  const [inv] = await deps.db.system
    .insert(invitations)
    .values({ tenantId, email, role: 'owner', tokenHash: deps.crypto.hashToken(token), invitedBy: null, expiresAt: new Date(Date.now() + 14 * 86400_000) })
    .returning({ id: invitations.id });
  await writeAudit(deps.db.system, { tenantId, actorType: 'staff', actorId: staffId, action: 'tenant.owner_invite', targetType: 'invitation', targetId: inv!.id, changes: { email } });
  await sendEmail(deps, { tenantId, to: email, template: 'invite', data: { inviter: 'OKUN Growth', tenant: tenantName, role: 'Inhaber:in', url: `${deps.config.APP_BASE_URL}/auth/invite?token=${token}` } });
  return inv!.id;
}

/** Workspace mit Inhaber-Einladung – kein Vertrag, keine Kosten, keine Werbeschaltung (SA10). */
export async function createCustomer(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management', 'support']);
  const input = createCustomerInput.parse(raw);
  const email = input.ownerEmail.trim().toLowerCase();
  const slug = await uniqueTenantSlug(deps, input.name);
  const tenantId = randomUUID();
  await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: input.name, slug, timezone: input.timezone });
    await seedTenantDefaults(tx, tenantId, input.name, null);
  });
  await writeAudit(deps.db.system, { tenantId, actorType: 'staff', actorId: staffIdOf(s), action: 'tenant.create', targetType: 'tenant', targetId: tenantId, changes: { name: input.name, slug, createdBy: 'okun' } });
  const invitationId = await sendOwnerInvite(deps, tenantId, input.name, email, staffIdOf(s));
  return { tenantId, invitationId, slug };
}

export async function resendOwnerInvite(deps: CoreDeps, staff: StaffSession | null, tenantId: string) {
  const s = requireStaffRole(staff, ['management', 'support']);
  const db = deps.db.system;
  const [t] = await db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('Kunde');
  const [owner] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.tenantId, t.id), eq(memberships.role, 'owner'), eq(memberships.status, 'active')));
  if (owner) throw precondition('Der Kunde hat bereits eine aktive Inhaberin bzw. einen aktiven Inhaber.');
  const [last] = await db.select().from(invitations).where(and(eq(invitations.tenantId, t.id), eq(invitations.role, 'owner'))).orderBy(desc(invitations.createdAt)).limit(1);
  if (!last) throw precondition('Für diesen Kunden gibt es keine Inhaber-Einladung.');
  await db.update(invitations).set({ revokedAt: new Date() }).where(and(eq(invitations.tenantId, t.id), eq(invitations.role, 'owner'), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
  const invitationId = await sendOwnerInvite(deps, t.id, t.name, last.email, staffIdOf(s));
  return { invitationId };
}

export async function ownerInviteStatus(deps: CoreDeps, tenantId: string) {
  const db = deps.db.system;
  const [owner] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'owner'), eq(memberships.status, 'active')));
  const [inv] = await db.select({ email: invitations.email, createdAt: invitations.createdAt, expiresAt: invitations.expiresAt, acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt }).from(invitations).where(and(eq(invitations.tenantId, tenantId), eq(invitations.role, 'owner'))).orderBy(desc(invitations.createdAt)).limit(1);
  return { hasOwner: Boolean(owner), invitation: inv ? { ...inv, email: maskEmail(inv.email) } : null };
}

// ---------------------------------------------------------------- SA33 Geschäftsentwicklung

const monthKey = (d: Date) => d.toISOString().slice(0, 7);
function monthStarts(n: number): Date[] {
  const now = new Date();
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1 - i), 1)));
}

export async function businessDevelopment(deps: CoreDeps, staff: StaffSession | null, months = 12) {
  requireStaffRole(staff, ['management', 'finance']);
  const db = deps.db.system;
  const starts = monthStarts(Math.min(24, Math.max(3, months)));
  const from = starts[0]!;
  const contracts = await db.select({ tenantId: tariffContracts.tenantId, tariff: tariffContracts.tariff, status: tariffContracts.status, priceCents: tariffContracts.priceCents, effectiveFrom: tariffContracts.effectiveFrom, effectiveTo: tariffContracts.effectiveTo }).from(tariffContracts).where(ne(tariffContracts.status, 'pending_payment_method'));
  const tenantRows = await db.select({ id: tenants.id, createdAt: tenants.createdAt, status: tenants.status }).from(tenants);
  const perf = await db
    .select({ month: sql<string>`to_char(${invoices.periodStart} at time zone 'UTC', 'YYYY-MM')`, net: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'performance'), 0)::int`, credits: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'credit_note'), 0)::int`, sub: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'subscription'), 0)::int` })
    .from(invoices)
    .where(and(gte(invoices.periodStart, from), inArray(invoices.status, ['open', 'paid'])))
    .groupBy(sql`1`);
  const covering = (at: Date) => contracts.filter((c) => c.effectiveFrom <= at && (!c.effectiveTo || c.effectiveTo > at));
  const rows = starts.map((start) => {
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const atEnd = new Date(Math.min(end.getTime() - 1, Date.now()));
    const active = covering(atEnd);
    const activeTenants = new Set(active.map((c) => c.tenantId));
    const prevEnd = new Date(start.getTime() - 1);
    const prevTenants = new Set(covering(prevEnd).map((c) => c.tenantId));
    const churned = [...prevTenants].filter((t) => !activeTenants.has(t)).length;
    const p = perf.find((x) => x.month === monthKey(start));
    return {
      month: monthKey(start),
      newCustomers: tenantRows.filter((t) => t.createdAt >= start && t.createdAt < end).length,
      activeCustomers: activeTenants.size,
      subscriptionCustomers: new Set(active.filter((c) => c.tariff === 'subscription').map((c) => c.tenantId)).size,
      performanceCustomers: new Set(active.filter((c) => c.tariff === 'performance').map((c) => c.tenantId)).size,
      churned,
      // Abo-MRR ausschließlich aus aktiven Abo-Verträgen – kein MRR aus Lead-Erlösen
      subscriptionMrrCents: active.filter((c) => c.tariff === 'subscription').reduce((n, c) => n + c.priceCents, 0),
      performanceRevenueCents: p?.net ?? 0,
      subscriptionInvoicedCents: p?.sub ?? 0,
      creditsCents: p?.credits ?? 0,
    };
  });
  // Kohorten nach Anlagemonat: Anteil mit aktivem Vertrag zum Monatsende k Monate später
  const cohorts = starts.slice(-6).map((start) => {
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const members = tenantRows.filter((t) => t.createdAt >= start && t.createdAt < end).map((t) => t.id);
    const retention = Array.from({ length: 6 }, (_, k) => {
      const at = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k + 1, 1) - 1);
      if (at.getTime() > Date.now()) return null;
      const act = new Set(covering(at).map((c) => c.tenantId));
      return members.length ? members.filter((m) => act.has(m)).length : 0;
    });
    return { month: monthKey(start), size: members.length, activeAfter: retention };
  });
  return {
    generatedAt: new Date().toISOString(),
    currency: 'EUR',
    definitions: {
      activeCustomers: 'Unternehmen mit einem gültigen Tarifvertrag zum Monatsende (ohne Verträge, die auf eine Zahlungsmethode warten).',
      churned: 'Unternehmen mit Vertrag am Ende des Vormonats, aber ohne Vertrag am Monatsende.',
      subscriptionMrr: 'Summe der aktiven Growth-Subscription-Verträge zum Monatsende. Leistungsabhängige Lead-Erlöse sind nicht enthalten.',
      performanceRevenue: 'Netto aus Performance-Rechnungen nach Leistungsmonat (offen oder bezahlt); Gutschriften separat.',
      cohorts: 'Anlagemonat des Unternehmens; Anzahl mit gültigem Vertrag am Ende des jeweiligen Folgemonats.',
    },
    rows,
    cohorts,
  };
}

// ---------------------------------------------------------------- SA34 Onboarding-Funnel

export async function onboardingFunnelReport(deps: CoreDeps, staff: StaffSession | null, days: number) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const db = deps.db.system;
  const window = [7, 30, 90].includes(days) ? days : 30;
  const since = new Date(Date.now() - window * 86400_000);
  const cohort = db.select({ id: tenants.id }).from(tenants).where(gte(tenants.createdAt, since));
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const steps = [
    { key: 'registered', label: 'Registrierung (neue Nutzerkonten)', n: await count(db.select({ n: sql<number>`count(*)::int` }).from(users).where(gte(users.createdAt, since))) },
    { key: 'workspace', label: 'Unternehmen angelegt', n: await count(db.select({ n: sql<number>`count(*)::int` }).from(tenants).where(gte(tenants.createdAt, since))) },
    { key: 'tariff', label: 'Tarif gewählt (Vertrag vorhanden)', n: await count(db.select({ n: sql<number>`count(distinct ${tariffContracts.tenantId})::int` }).from(tariffContracts).where(inArray(tariffContracts.tenantId, cohort))) },
    { key: 'profile', label: 'Profil: Name und Branche hinterlegt', n: await count(db.select({ n: sql<number>`count(*)::int` }).from(companyProfiles).where(and(inArray(companyProfiles.tenantId, cohort), sql`coalesce(${companyProfiles.legalName}, '') <> ''`, sql`coalesce(${companyProfiles.industry}, '') <> ''`))) },
    { key: 'integration', label: 'Mindestens eine Verbindung aktiv', n: await count(db.select({ n: sql<number>`count(distinct ${integrationConnections.tenantId})::int` }).from(integrationConnections).where(and(inArray(integrationConnections.tenantId, cohort), eq(integrationConnections.status, 'connected')))) },
    { key: 'draft', label: 'Kampagnenentwurf erstellt', n: await count(db.select({ n: sql<number>`count(distinct ${campaigns.tenantId})::int` }).from(campaigns).where(inArray(campaigns.tenantId, cohort))) },
    {
      key: 'published',
      label: 'Bestätigte Veröffentlichung (nur Live-Verbindung)',
      n: await count(
        db
          .select({ n: sql<number>`count(distinct ${campaigns.tenantId})::int` })
          .from(campaigns)
          .innerJoin(campaignPlatforms, eq(campaignPlatforms.campaignId, campaigns.id))
          .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
          .where(and(inArray(campaigns.tenantId, cohort), sql`${campaignPlatforms.externalCampaignId} is not null`, eq(integrationConnections.mode, 'live'))),
      ),
    },
  ];
  return { windowDays: window, since: since.toISOString(), definition: `Kohorte: Unternehmen, die in den letzten ${window} Tagen angelegt wurden. Registrierungen zählen neue Nutzerkonten im selben Zeitraum. Testverbindungen zählen nicht als Veröffentlichung.`, steps };
}

// ---------------------------------------------------------------- SA06/SA35 Reports und Exporte

export const REPORTS = {
  tenants: { label: 'Kunden & Nutzung (ohne Personendaten)', roles: ['management', 'support', 'finance'] },
  revenue: { label: 'Umsatz nach Monat', roles: ['management', 'finance'] },
  ai_costs: { label: 'KI-Kosten nach Kunde und Aufgabe', roles: ['management', 'finance', 'tech'] },
  lead_quality: { label: 'Leadqualität je Kunde (nur Anzahlen)', roles: ['management', 'finance'] },
  system: { label: 'Systembetrieb (Jobs, Webhooks, Integrationsfehler)', roles: ['management', 'tech'] },
} as const;
export type ReportKey = keyof typeof REPORTS;

export const exportInput = z.object({ report: z.enum(Object.keys(REPORTS) as [ReportKey, ...ReportKey[]]), from: z.iso.date(), to: z.iso.date() });

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(header: string[], rows: unknown[][]): string {
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

const euro = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export async function adminExport(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const input = exportInput.parse(raw);
  const def = REPORTS[input.report];
  const s = requireStaffRole(staff, def.roles as unknown as Parameters<typeof requireStaffRole>[1]);
  const from = new Date(`${input.from}T00:00:00Z`);
  const to = new Date(new Date(`${input.to}T00:00:00Z`).getTime() + 86400_000);
  if (to <= from) throw invalid('Der Zeitraum ist ungültig.');
  if (to.getTime() - from.getTime() > 400 * 86400_000) throw invalid('Bitte höchstens 13 Monate je Export.');
  const db = deps.db.system;
  let header: string[] = [];
  let rows: unknown[][] = [];
  if (input.report === 'tenants') {
    const r = await db
      .select({
        id: tenants.id,
        name: tenants.name,
        status: tenants.status,
        createdAt: tenants.createdAt,
        tariff: sql<string | null>`(select tc.tariff from tariff_contracts tc where tc.tenant_id = ${qcol(tenants.id)} and tc.status = 'active' order by tc.effective_from desc limit 1)`,
        members: sql<number>`(select count(*)::int from memberships m where m.tenant_id = ${qcol(tenants.id)} and m.status = 'active')`,
        campaigns: sql<number>`(select count(*)::int from campaigns c where c.tenant_id = ${qcol(tenants.id)})`,
        leads: sql<number>`(select count(*)::int from leads l where l.tenant_id = ${qcol(tenants.id)} and not l.is_test and l.received_at >= ${from} and l.received_at < ${to})`,
      })
      .from(tenants)
      .orderBy(tenants.createdAt);
    header = ['Kunden-ID', 'Name', 'Status', 'Angelegt', 'Tarif', 'Aktive Mitglieder', 'Kampagnen', 'Leads im Zeitraum'];
    rows = r.map((x) => [x.id, x.name, x.status, x.createdAt, x.tariff ?? '', x.members, x.campaigns, x.leads]);
  } else if (input.report === 'revenue') {
    const r = await db
      .select({
        month: sql<string>`to_char(${invoices.periodStart} at time zone 'UTC', 'YYYY-MM')`,
        sub: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'subscription'), 0)::int`,
        perf: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'performance'), 0)::int`,
        credits: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.kind} = 'credit_note'), 0)::int`,
        paid: sql<number>`coalesce(sum(${invoices.netCents}) filter (where ${invoices.status} = 'paid' and ${invoices.kind} <> 'credit_note'), 0)::int`,
      })
      .from(invoices)
      .where(and(gte(invoices.periodStart, from), lt(invoices.periodStart, to), inArray(invoices.status, ['open', 'paid'])))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    header = ['Monat', 'Subscription netto (EUR)', 'Performance netto (EUR)', 'Gutschriften netto (EUR)', 'davon bezahlt netto (EUR)'];
    rows = r.map((x) => [x.month, euro(x.sub), euro(x.perf), euro(x.credits), euro(x.paid)]);
  } else if (input.report === 'ai_costs') {
    const r = await db
      .select({ tenantId: aiUsageEvents.tenantId, tenantName: tenants.name, task: aiUsageEvents.task, events: sql<number>`count(*)::int`, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint`, unknown: sql<number>`(count(*) filter (where ${aiUsageEvents.costUsdMicros} is null))::int` })
      .from(aiUsageEvents)
      .leftJoin(tenants, eq(tenants.id, aiUsageEvents.tenantId))
      .where(and(gte(aiUsageEvents.createdAt, from), lt(aiUsageEvents.createdAt, to)))
      .groupBy(aiUsageEvents.tenantId, tenants.name, aiUsageEvents.task)
      .orderBy(desc(sql`5`));
    header = ['Kunden-ID', 'Kunde', 'Aufgabe', 'Aufrufe', 'Kosten (USD)', 'Aufrufe ohne bekannten Preis'];
    rows = r.map((x) => [x.tenantId ?? '', x.tenantName ?? '', x.task, x.events, (Number(x.micros) / 1e6).toFixed(4).replace('.', ','), x.unknown]);
  } else if (input.report === 'lead_quality') {
    const r = await db
      .select({
        tenantId: leads.tenantId,
        tenantName: tenants.name,
        total: sql<number>`count(*)::int`,
        qualified: sql<number>`(count(*) filter (where ${leads.qualificationStatus} = 'qualified'))::int`,
        disqualified: sql<number>`(count(*) filter (where ${leads.qualificationStatus} = 'disqualified'))::int`,
        duplicates: sql<number>`(count(*) filter (where ${leads.duplicateOfLeadId} is not null))::int`,
        billable: sql<number>`(select count(*)::int from billing_lead_records b where b.tenant_id = ${qcol(leads.tenantId)} and b.status = 'billable' and b.entered_at >= ${from} and b.entered_at < ${to})`,
        disputes: sql<number>`(select count(*)::int from lead_disputes d where d.tenant_id = ${qcol(leads.tenantId)} and d.created_at >= ${from} and d.created_at < ${to})`,
      })
      .from(leads)
      .innerJoin(tenants, eq(tenants.id, leads.tenantId))
      .where(and(eq(leads.isTest, false), gte(leads.receivedAt, from), lt(leads.receivedAt, to)))
      .groupBy(leads.tenantId, tenants.name);
    header = ['Kunden-ID', 'Kunde', 'Leads', 'Qualifiziert', 'Nicht qualifiziert', 'Dubletten', 'Abrechenbar', 'Reklamationen'];
    rows = r.map((x) => [x.tenantId, x.tenantName, x.total, x.qualified, x.disqualified, x.duplicates, x.billable, x.disputes]);
  } else {
    const jobRows = await db.select({ queue: jobs.queue, status: jobs.status, n: sql<number>`count(*)::int` }).from(jobs).where(and(gte(jobs.createdAt, from), lt(jobs.createdAt, to), inArray(jobs.status, ['failed', 'dead', 'succeeded']))).groupBy(jobs.queue, jobs.status);
    const hooks = await db.select({ provider: inboundWebhookEvents.provider, status: inboundWebhookEvents.status, n: sql<number>`count(*)::int` }).from(inboundWebhookEvents).where(and(gte(inboundWebhookEvents.receivedAt, from), lt(inboundWebhookEvents.receivedAt, to))).groupBy(inboundWebhookEvents.provider, inboundWebhookEvents.status);
    const integ = await db.select({ provider: integrationLogs.provider, n: sql<number>`count(*)::int` }).from(integrationLogs).where(and(eq(integrationLogs.status, 'failure'), gte(integrationLogs.createdAt, from), lt(integrationLogs.createdAt, to))).groupBy(integrationLogs.provider);
    header = ['Bereich', 'Name', 'Status', 'Anzahl'];
    rows = [...jobRows.map((x) => ['Job', x.queue, x.status, x.n]), ...hooks.map((x) => ['Webhook', x.provider, x.status, x.n]), ...integ.map((x) => ['Integrationsfehler', x.provider, 'failure', x.n])];
  }
  const asOf = new Date();
  await writeAudit(db, { tenantId: null, actorType: 'staff', actorId: staffIdOf(s), action: 'admin.export', targetType: 'report', targetId: input.report, changes: { from: input.from, to: input.to, rows: rows.length } });
  return { filename: `okun-${input.report}-${input.from}_${input.to}.csv`, csv: toCsv(header, rows), rows: rows.length, asOf: asOf.toISOString() };
}

export function reportCatalog(staff: StaffSession | null) {
  const s = requireStaffRole(staff, STAFF_READ_ROLES);
  return Object.entries(REPORTS).map(([key, r]) => ({ key, label: r.label, allowed: s.roles.some((role) => (r.roles as readonly string[]).includes(role)) }));
}

// ---------------------------------------------------------------- Testumgebung: E-Mail-Postausgang (SA31)

/** Postausgang ist verfügbar, wenn außerhalb der Produktion keine E-Mails versendet werden. */
export function outboxAvailable(deps: CoreDeps): boolean {
  return deps.config.stage !== 'production' && !(deps.config.EMAIL_TRANSPORT === 'resend' && deps.config.RESEND_API_KEY);
}

/**
 * Gehostete Testumgebung ohne E-Mail-Versand: Bestätigungs- und Einladungs-E-Mails liegen nur im Postausgang. Einsicht
 * ausschließlich für angemeldete Mitarbeitende (MFA), jede Einsicht wird protokolliert – nie als öffentliche Route.
 */
export async function adminOutbox(deps: CoreDeps, staff: StaffSession | null) {
  const s = requireStaffRole(staff, ['management', 'support', 'tech']);
  if (!outboxAvailable(deps)) throw notFound('Postausgang');
  const rows = await deps.db.system
    .select({ id: emailOutbox.id, to: emailOutbox.toEmail, subject: emailOutbox.subject, template: emailOutbox.template, text: emailOutbox.bodyText, createdAt: emailOutbox.createdAt })
    .from(emailOutbox)
    .orderBy(desc(emailOutbox.createdAt))
    .limit(50);
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'staff.outbox_viewed', targetType: 'email_outbox', targetId: null, changes: { count: rows.length } });
  return { notice: 'Testumgebung: E-Mails werden nicht versendet, sondern hier abgelegt. Links nur an die jeweilige Person weitergeben.', mails: rows };
}
