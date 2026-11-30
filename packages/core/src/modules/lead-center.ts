/**
 * Lead Center – Bereiche Qualifizierung, Termine & Kalender, CRM & Integrationen, Automatisierung und
 * Einstellungen (LC08–LC13, LC36, U22). Schreibend ausschließlich über Aktionen; Termine gelten nur als
 * gebucht, wenn sie bestätigt sind – ein Statuswechsel am Lead bucht keinen Termin (LC24).
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  appointments,
  campaigns,
  contacts,
  integrationConnections,
  leadCenterSettings,
  leadEvents,
  leads,
  memberships,
  offers,
  qualificationProfiles,
  tenants,
  users,
  withTenant,
  type Tx,
} from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import { conflict, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { calendarFor } from './setter-runtime.js';
import { scheduleNoShowFollowup } from './setter-reengage.js';
import { eventActor } from './leads.js';
import { appointmentPayload, emitWebhookEvent } from './api-access.js';

// ---------------------------------------------------------------- Qualifizierung (LC08, U22)

const profileInput = z.object({
  profileId: z.uuid().optional(),
  name: z.string().trim().min(2).max(120),
  offerId: z.uuid().nullable().default(null),
  minRequirements: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().trim().min(1).max(200) })).max(15).default([]),
  scoring: z.array(z.object({ criterion: z.string().trim().min(1).max(200), points: z.number().int().min(-100).max(100) })).max(30).default([]),
  exclusions: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  qualifiedThreshold: z.number().int().min(0).max(1000).default(50),
  handover: z.object({ to: z.enum(['crm', 'setter', 'booking', 'sales']), note: z.string().trim().max(300).optional() }).default({ to: 'sales' }),
});

export const saveQualificationProfile = defineAction({
  name: 'qualification.saveProfile',
  title: 'Qualifizierungsprofil speichern',
  description: 'Legt Mindestanforderungen, Punkte je Kriterium, Ausschlüsse, Schwelle und Übergabe für qualifizierte Leads fest (wiederverwendet in Formular und Setter).',
  input: profileInput,
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    if (input.offerId) {
      const [o] = await ctx.tx.select({ id: offers.id }).from(offers).where(eq(offers.id, input.offerId));
      if (!o) throw notFound('Das Angebot');
    }
    const { profileId, ...values } = input;
    if (profileId) {
      const [p] = await ctx.tx.select({ id: qualificationProfiles.id }).from(qualificationProfiles).where(eq(qualificationProfiles.id, profileId));
      if (!p) throw notFound('Das Qualifizierungsprofil');
      await ctx.tx.update(qualificationProfiles).set({ ...values, updatedAt: new Date() }).where(eq(qualificationProfiles.id, p.id));
      return { data: { profileId: p.id }, summary: `Qualifizierungsprofil „${input.name}“ gespeichert`, object: { type: 'qualification_profile', id: p.id, linkPath: '/leads/qualification' } };
    }
    const [row] = await ctx.tx.insert(qualificationProfiles).values({ tenantId: ctx.tenantId, ...values }).returning({ id: qualificationProfiles.id });
    return { data: { profileId: row!.id }, summary: `Qualifizierungsprofil „${input.name}“ angelegt`, object: { type: 'qualification_profile', id: row!.id, linkPath: '/leads/qualification' } };
  },
});

export const deleteQualificationProfile = defineAction({
  name: 'qualification.deleteProfile',
  title: 'Qualifizierungsprofil löschen',
  description: 'Löscht ein Qualifizierungsprofil. Bereits bewertete Leads behalten ihren Status.',
  input: z.object({ profileId: z.uuid() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [p] = await ctx.tx.delete(qualificationProfiles).where(eq(qualificationProfiles.id, input.profileId)).returning({ name: qualificationProfiles.name });
    if (!p) throw notFound('Das Qualifizierungsprofil');
    return { data: input, summary: `Qualifizierungsprofil „${p.name}“ gelöscht` };
  },
});

export async function qualificationOverview(tx: Tx, from: Date, to: Date) {
  const profiles = await tx
    .select({ id: qualificationProfiles.id, name: qualificationProfiles.name, offerId: qualificationProfiles.offerId, offerName: offers.name, minRequirements: qualificationProfiles.minRequirements, scoring: qualificationProfiles.scoring, exclusions: qualificationProfiles.exclusions, qualifiedThreshold: qualificationProfiles.qualifiedThreshold, handover: qualificationProfiles.handover, updatedAt: qualificationProfiles.updatedAt })
    .from(qualificationProfiles)
    .leftJoin(offers, eq(offers.id, qualificationProfiles.offerId))
    .orderBy(asc(qualificationProfiles.name));
  const base = and(eq(leads.isTest, false), sql`${leads.duplicateOfLeadId} is null`, gte(leads.receivedAt, from), lt(leads.receivedAt, to));
  const byStatus = await tx.select({ status: leads.qualificationStatus, n: sql<number>`count(*)::int` }).from(leads).where(base).groupBy(leads.qualificationStatus);
  const bySource = await tx
    .select({ platform: leads.platform, total: sql<number>`count(*)::int`, qualified: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'qualified')::int`, unknown: sql<number>`count(*) filter (where ${leads.qualificationStatus} in ('unknown','review'))::int` })
    .from(leads)
    .where(base)
    .groupBy(leads.platform);
  const byCampaign = await tx
    .select({ campaignId: leads.campaignId, name: campaigns.name, total: sql<number>`count(*)::int`, qualified: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'qualified')::int` })
    .from(leads)
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(base)
    .groupBy(leads.campaignId, campaigns.name)
    .orderBy(desc(sql`count(*)`))
    .limit(10);
  const [review] = await tx.select({ n: sql<number>`count(*)::int` }).from(leads).where(and(eq(leads.isTest, false), eq(leads.qualificationStatus, 'review'), sql`${leads.archivedAt} is null`));
  return { profiles, byStatus, bySource, byCampaign, openReviews: review?.n ?? 0 };
}

// ---------------------------------------------------------------- Termine & Kalender (LC10, LC36)

const APPT_STATUS_LABEL = { confirmed: 'bestätigt', completed: 'stattgefunden', no_show: 'nicht erschienen (No-show)', cancelled: 'abgesagt', rescheduled: 'umgebucht' } as const;

export const createAppointment = defineAction({
  name: 'appointment.create',
  title: 'Termin erfassen',
  description: 'Erfasst einen vereinbarten Termin zu einem Lead (z. B. telefonisch vereinbart). Ohne Kalenderverbindung wird er als manueller Termin geführt – es wird kein Kalendereintrag erzeugt.',
  input: z.object({ leadId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), durationMinutes: z.number().int().min(10).max(480).default(30), qualified: z.boolean().optional(), note: z.string().trim().max(500).optional() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: ['note'],
  async handler(ctx, input) {
    const [l] = await ctx.tx.select().from(leads).where(eq(leads.id, input.leadId));
    if (!l) throw notFound('Der Lead');
    if (l.erasedAt) throw precondition('Die personenbezogenen Daten dieses Leads wurden gelöscht.');
    if (l.isTest) throw precondition('Für Testleads werden keine Termine erfasst.');
    const start = new Date(input.startsAt);
    const end = new Date(start.getTime() + input.durationMinutes * 60_000);
    const [overlap] = await ctx.tx
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(eq(appointments.leadId, l.id), eq(appointments.status, 'confirmed'), lt(appointments.startsAt, end), sql`${appointments.endsAt} > ${start}`))
      .limit(1);
    if (overlap) throw conflict('Für diesen Lead gibt es zu dieser Zeit bereits einen bestätigten Termin.');
    const [t] = await ctx.tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    const [a] = await ctx.tx
      .insert(appointments)
      .values({ tenantId: ctx.tenantId, leadId: l.id, campaignId: l.campaignId, provider: 'manual', startsAt: start, endsAt: end, timezone: t?.tz ?? 'Europe/Berlin', status: 'confirmed', qualified: input.qualified ?? l.qualificationStatus === 'qualified', bookedBy: 'user' })
      .returning({ id: appointments.id });
    if (['new', 'qualifying', 'qualified'].includes(l.pipelineStage)) await ctx.tx.update(leads).set({ pipelineStage: 'appointment', updatedAt: new Date() }).where(eq(leads.id, l.id));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: l.id, type: 'appointment', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: `Termin erfasst (manuell): ${start.toISOString()}${input.note ? ` – ${input.note}` : ''}`, payload: { appointmentId: a!.id } });
    await enqueueJob(ctx.tx, 'crm.syncLead', { tenantId: ctx.tenantId, payload: { leadId: l.id }, singletonKey: `crm-lead:${l.id}` });
    const ap = await appointmentPayload(ctx.tx, a!.id);
    if (ap) await emitWebhookEvent(ctx.tx, ctx.tenantId, 'appointment.booked', ap);
    return { data: { appointmentId: a!.id }, summary: 'Termin erfasst (manueller Termin, kein Kalendereintrag)', object: { type: 'appointment', id: a!.id, linkPath: '/leads/appointments' } };
  },
});

export const setAppointmentStatus = defineAction({
  name: 'appointment.setStatus',
  title: 'Terminstatus setzen',
  description: 'Markiert einen Termin als stattgefunden, nicht erschienen (No-show) oder abgesagt. Abgesagte Kalendertermine werden auch im verbundenen Kalender storniert; das CRM wird aktualisiert.',
  input: z.object({ appointmentId: z.uuid(), status: z.enum(['completed', 'no_show', 'cancelled']), note: z.string().trim().max(500).optional() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: ['note'],
  async handler(ctx, input) {
    const [a] = await ctx.tx.select().from(appointments).where(eq(appointments.id, input.appointmentId)).for('update');
    if (!a) throw notFound('Der Termin');
    if (a.status !== 'confirmed' && !(a.status === 'no_show' && input.status === 'completed') && !(a.status === 'completed' && input.status === 'no_show')) throw precondition('Dieser Termin ist bereits abgeschlossen oder abgesagt.');
    if (input.status !== 'cancelled' && a.startsAt > new Date()) throw precondition('Der Termin liegt in der Zukunft – „stattgefunden“ oder „nicht erschienen“ erst nach Terminbeginn.');
    await ctx.tx.update(appointments).set({ status: input.status, cancelledAt: input.status === 'cancelled' ? new Date() : a.cancelledAt }).where(eq(appointments.id, a.id));
    if (input.status === 'cancelled' && a.externalEventId && a.connectionId) {
      await enqueueJob(ctx.tx, 'appointments.cancelExternal', { tenantId: ctx.tenantId, payload: { appointmentId: a.id }, singletonKey: `appt-cancel:${a.id}` });
    }
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: a.leadId, type: 'appointment', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: `Termin ${APPT_STATUS_LABEL[input.status]}${input.note ? ` – ${input.note}` : ''}`, payload: { appointmentId: a.id, status: input.status } });
    // No-Show: KI-Setter fasst nach der eingestellten Wartezeit nach und bietet einen neuen Termin an (falls aktiviert)
    const noShowFollowup = input.status === 'no_show' && a.status !== 'no_show' ? await scheduleNoShowFollowup(ctx.tx, ctx.tenantId, { id: a.id, campaignId: a.campaignId }) : false;
    await enqueueJob(ctx.tx, 'crm.syncLead', { tenantId: ctx.tenantId, payload: { leadId: a.leadId }, singletonKey: `crm-lead:${a.leadId}` });
    const ap = await appointmentPayload(ctx.tx, a.id);
    if (ap) await emitWebhookEvent(ctx.tx, ctx.tenantId, 'appointment.updated', ap);
    return {
      data: { ...input, noShowFollowup },
      summary: `Termin als ${APPT_STATUS_LABEL[input.status]} markiert${input.status === 'cancelled' && a.externalEventId ? ' – Kalenderstornierung beauftragt' : ''}${noShowFollowup ? ' – der KI-Setter fasst nach und bietet einen neuen Termin an' : ''}`,
      object: { type: 'appointment', id: a.id, linkPath: '/leads/appointments' },
    };
  },
});

export const rescheduleAppointment = defineAction({
  name: 'appointment.reschedule',
  title: 'Termin umbuchen',
  description: 'Verlegt einen bestätigten Termin. Der alte Termin wird als umgebucht geführt, der neue verweist darauf (Kalendertermine werden storniert und als manueller Termin neu erfasst).',
  input: z.object({ appointmentId: z.uuid(), startsAt: z.iso.datetime({ offset: true }) }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  personalData: ['note'],
  async handler(ctx, input) {
    const [a] = await ctx.tx.select().from(appointments).where(eq(appointments.id, input.appointmentId)).for('update');
    if (!a) throw notFound('Der Termin');
    if (a.status !== 'confirmed') throw precondition('Nur bestätigte Termine können umgebucht werden.');
    const start = new Date(input.startsAt);
    if (start < new Date()) throw precondition('Der neue Termin muss in der Zukunft liegen.');
    const duration = a.endsAt.getTime() - a.startsAt.getTime();
    await ctx.tx.update(appointments).set({ status: 'rescheduled' }).where(eq(appointments.id, a.id));
    if (a.externalEventId && a.connectionId) await enqueueJob(ctx.tx, 'appointments.cancelExternal', { tenantId: ctx.tenantId, payload: { appointmentId: a.id }, singletonKey: `appt-cancel:${a.id}` });
    const [n] = await ctx.tx
      .insert(appointments)
      .values({ tenantId: ctx.tenantId, leadId: a.leadId, campaignId: a.campaignId, provider: 'manual', startsAt: start, endsAt: new Date(start.getTime() + duration), timezone: a.timezone, status: 'confirmed', qualified: a.qualified, bookedBy: 'user', rescheduledFromId: a.id })
      .returning({ id: appointments.id });
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: a.leadId, type: 'appointment', actorType: 'user', actorId: ctx.actor.userId, summary: `Termin umgebucht auf ${start.toISOString()}`, payload: { from: a.id, to: n!.id } });
    await enqueueJob(ctx.tx, 'crm.syncLead', { tenantId: ctx.tenantId, payload: { leadId: a.leadId }, singletonKey: `crm-lead:${a.leadId}` });
    const ap = await appointmentPayload(ctx.tx, n!.id);
    if (ap) await emitWebhookEvent(ctx.tx, ctx.tenantId, 'appointment.updated', { ...ap, rescheduled: true });
    return { data: { appointmentId: n!.id }, summary: 'Termin umgebucht', object: { type: 'appointment', id: n!.id, linkPath: '/leads/appointments' } };
  },
});

async function cancelExternalAppointment(deps: CoreDeps, tenantId: string, appointmentId: string) {
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
    if (!a?.externalEventId || !a.connectionId) return null;
    return { a, cal: await calendarFor(deps, tx, a.connectionId) };
  });
  if (!data) return { skipped: 'no_external_event' };
  if (!data.cal) return { skipped: 'calendar_unavailable' };
  await data.cal.provider.cancelEvent(data.cal.ctx, { externalEventId: data.a.externalEventId! });
  await withTenant(deps.db.app, { tenantId, userId: null }, (tx) =>
    tx.insert(leadEvents).values({ tenantId, leadId: data.a.leadId, type: 'appointment', actorType: 'integration', summary: `Kalendertermin storniert${data.cal!.ctx.mode === 'sandbox' ? ' (Testkalender)' : ''}`, payload: { appointmentId } }),
  );
  return { cancelled: true };
}

export const appointmentFilter = z.object({
  range: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
  status: z.enum(['confirmed', 'completed', 'no_show', 'cancelled', 'rescheduled']).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function listAppointments(tx: Tx, f: z.infer<typeof appointmentFilter>) {
  const now = new Date();
  const where = and(
    f.range === 'upcoming' ? gte(appointments.endsAt, now) : f.range === 'past' ? lt(appointments.endsAt, now) : undefined,
    f.status ? eq(appointments.status, f.status) : undefined,
    f.from ? gte(appointments.startsAt, new Date(f.from)) : undefined,
    f.to ? lt(appointments.startsAt, new Date(f.to)) : undefined,
  );
  const pageSize = 50;
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(appointments).where(where);
  const rows = await tx
    .select({
      id: appointments.id,
      leadId: appointments.leadId,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
      status: appointments.status,
      provider: appointments.provider,
      bookedBy: appointments.bookedBy,
      qualified: appointments.qualified,
      externalEventId: appointments.externalEventId,
      rescheduledFromId: appointments.rescheduledFromId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      company: contacts.company,
      campaignName: campaigns.name,
      assignee: users.displayName,
    })
    .from(appointments)
    .innerJoin(leads, eq(leads.id, appointments.leadId))
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(campaigns, eq(campaigns.id, appointments.campaignId))
    .leftJoin(users, eq(users.id, leads.assigneeUserId))
    .where(where)
    .orderBy(f.range === 'past' ? desc(appointments.startsAt) : asc(appointments.startsAt))
    .limit(pageSize)
    .offset((f.page - 1) * pageSize);
  const cals = await tx
    .select({ id: integrationConnections.id, provider: integrationConnections.provider, mode: integrationConnections.mode, label: integrationConnections.accountLabel })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, ['google_calendar', 'microsoft_calendar', 'calcom']), eq(integrationConnections.status, 'connected')));
  const [stats] = await tx
    .select({
      upcoming: sql<number>`count(*) filter (where ${appointments.status} = 'confirmed' and ${appointments.startsAt} >= now())::int`,
      completed30: sql<number>`count(*) filter (where ${appointments.status} = 'completed' and ${appointments.startsAt} >= now() - interval '30 days')::int`,
      noShow30: sql<number>`count(*) filter (where ${appointments.status} = 'no_show' and ${appointments.startsAt} >= now() - interval '30 days')::int`,
      open30: sql<number>`count(*) filter (where ${appointments.status} = 'confirmed' and ${appointments.endsAt} < now() and ${appointments.startsAt} >= now() - interval '30 days')::int`,
    })
    .from(appointments);
  return { total: count?.n ?? 0, page: f.page, pageSize, rows, calendars: cals, stats };
}

// ---------------------------------------------------------------- CRM & Integrationen (LC11)

export async function crmOverview(tx: Tx) {
  const conns = await tx
    .select({ id: integrationConnections.id, provider: integrationConnections.provider, mode: integrationConnections.mode, label: integrationConnections.accountLabel, lastSuccessAt: integrationConnections.lastSuccessAt, lastError: integrationConnections.lastError })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, ['okun_crm', 'hubspot', 'pipedrive', 'salesforce']), eq(integrationConnections.status, 'connected')));
  const counts = await tx
    .select({ status: leads.crmSyncStatus, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.isTest, false), sql`${leads.archivedAt} is null`))
    .groupBy(leads.crmSyncStatus);
  const errors = await tx
    .select({ id: leads.id, firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, updatedAt: leads.updatedAt })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(eq(leads.crmSyncStatus, 'error'))
    .orderBy(desc(leads.updatedAt))
    .limit(20);
  return { connections: conns, counts, errors };
}

export const retryCrmSync = defineAction({
  name: 'crm.retryFailed',
  title: 'CRM-Synchronisierung wiederholen',
  description: 'Plant die Synchronisierung für Leads mit CRM-Fehler erneut ein. Externe Referenzen verhindern Dubletten im CRM.',
  input: z.object({ leadId: z.uuid().optional() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const ids = input.leadId ? [input.leadId] : (await ctx.tx.select({ id: leads.id }).from(leads).where(eq(leads.crmSyncStatus, 'error')).limit(500)).map((r) => r.id);
    for (const id of ids) await enqueueJob(ctx.tx, 'crm.syncLead', { tenantId: ctx.tenantId, payload: { leadId: id }, singletonKey: `crm-lead:${id}` });
    return { data: { queued: ids.length }, summary: ids.length ? `${ids.length} Lead(s) zur erneuten Synchronisierung eingeplant` : 'Keine Leads mit Synchronisierungsfehler' };
  },
});

// ---------------------------------------------------------------- Automatisierung & Einstellungen (LC12, LC13)

export const saveAssignmentRule = defineAction({
  name: 'leadCenter.saveAssignment',
  title: 'Automatische Zuweisung speichern',
  description: 'Verteilt neue Leads im Rundlauf auf ausgewählte Teammitglieder (keine Test-, Dubletten- oder Importleads).',
  input: z.object({ enabled: z.boolean(), userIds: z.array(z.uuid()).max(50).default([]), onlyCampaignLeads: z.boolean().default(false) }),
  permission: 'tenant:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    if (input.enabled && !input.userIds.length) throw precondition('Wähle mindestens eine Person für die Zuweisung.');
    if (input.userIds.length) {
      const found = await ctx.tx.select({ userId: memberships.userId }).from(memberships).where(and(inArray(memberships.userId, input.userIds), eq(memberships.status, 'active')));
      if (found.length !== new Set(input.userIds).size) throw notFound('Eine der gewählten Personen');
    }
    const assignment = { enabled: input.enabled, userIds: [...new Set(input.userIds)], cursor: 0, onlyCampaignLeads: input.onlyCampaignLeads };
    await ctx.tx
      .insert(leadCenterSettings)
      .values({ tenantId: ctx.tenantId, assignment, updatedBy: ctx.actor.userId })
      .onConflictDoUpdate({ target: leadCenterSettings.tenantId, set: { assignment, updatedBy: ctx.actor.userId, updatedAt: new Date() } });
    return { data: assignment, summary: input.enabled ? `Automatische Zuweisung aktiv (${assignment.userIds.length} Person(en), Rundlauf)` : 'Automatische Zuweisung ausgeschaltet' };
  },
});

export const setTenantAutomationStop = defineAction({
  name: 'automation.setCompanyStop',
  title: 'Not-Aus für alle Automatisierungen',
  description: 'Stoppt unternehmensweit alle automatischen Änderungen des Autopiloten (alle Kampagnen). Empfehlungen werden weiter zur Freigabe vorgelegt.',
  input: z.object({ stopped: z.boolean() }),
  permission: 'automation:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await ctx.tx.update(tenants).set({ automationEmergencyStop: input.stopped, updatedAt: new Date() }).where(eq(tenants.id, ctx.tenantId));
    return { data: input, summary: input.stopped ? 'Unternehmensweiter Not-Aus aktiv – keine automatischen Änderungen' : 'Unternehmensweiter Not-Aus aufgehoben' };
  },
});

export async function leadCenterSettingsView(tx: Tx, tenantId: string) {
  const [s] = await tx.select().from(leadCenterSettings).where(eq(leadCenterSettings.tenantId, tenantId));
  const [t] = await tx.select({ stop: tenants.automationEmergencyStop }).from(tenants).where(eq(tenants.id, tenantId));
  const team = await tx
    .select({ userId: users.id, name: users.displayName, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.status, 'active'));
  return { assignment: s?.assignment ?? { enabled: false, userIds: [], cursor: 0, onlyCampaignLeads: false }, companyStop: Boolean(t?.stop), team };
}

/** CSV-Export (LC25) – nur mit Exportrecht, protokolliert; ohne Testleads, mit Einwilligungsstatus statt Einwilligungstext. */
export async function exportLeadsCsv(tx: Tx, tenantId: string, actorUserId: string, opts: { from?: Date; to?: Date; campaignId?: string }) {
  const rows = await tx
    .select({
      receivedAt: leads.receivedAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      company: contacts.company,
      campaign: campaigns.name,
      platform: leads.platform,
      source: leads.source,
      stage: leads.pipelineStage,
      qualification: leads.qualificationStatus,
      score: leads.score,
      contactStop: leads.contactStop,
      whatsapp: sql<boolean>`coalesce((${leads.consent} -> 'whatsapp' ->> 'granted')::boolean, false)`,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(and(eq(leads.isTest, false), sql`${leads.archivedAt} is null`, opts.from ? gte(leads.receivedAt, opts.from) : undefined, opts.to ? lt(leads.receivedAt, opts.to) : undefined, opts.campaignId ? eq(leads.campaignId, opts.campaignId) : undefined, isNotNull(leads.contactId)))
    .orderBy(desc(leads.receivedAt))
    .limit(20_000);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    // CSV-/Formel-Injektion verhindern (=, +, -, @ am Anfang)
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ['Eingang', 'Vorname', 'Nachname', 'E-Mail', 'Telefon', 'Unternehmen', 'Kampagne', 'Plattform', 'Quelle', 'Phase', 'Qualifizierung', 'Score', 'Kontaktstopp', 'WhatsApp-Einwilligung'];
  const lines = [header.join(';'), ...rows.map((r) => [r.receivedAt, r.firstName, r.lastName, r.email, r.phone, r.company, r.campaign, r.platform, r.source, r.stage, r.qualification, r.score, r.contactStop ? 'ja' : 'nein', r.whatsapp ? 'ja' : 'nein'].map(esc).join(';'))];
  await writeAudit(tx, { tenantId, actorType: 'user', actorId: actorUserId, action: 'lead.export', targetType: 'lead', targetId: null, changes: { rows: rows.length, filter: { from: opts.from?.toISOString() ?? null, to: opts.to?.toISOString() ?? null, campaignId: opts.campaignId ?? null } }, requestId: null });
  return { csv: `﻿${lines.join('\r\n')}\r\n`, rows: rows.length };
}

export const leadCenterActions = [saveQualificationProfile, deleteQualificationProfile, createAppointment, setAppointmentStatus, rescheduleAppointment, retryCrmSync, saveAssignmentRule, setTenantAutomationStop];

registerJobHandlers((deps) => ({
  'appointments.cancelExternal': async (job) => cancelExternalAppointment(deps, String(job.tenantId), String(job.payload.appointmentId)),
}));
