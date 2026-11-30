/**
 * Notfallmechanismus für externe Kampagnen (SA40) – getrennt vom globalen Stopp eigener Jobs.
 *
 *  - Superadmin (Geschäftsführung oder Technik) pausiert die Auslieferung aller laufenden Plattformkampagnen eines
 *    Kunden oder aller Kunden. Begründung und Bestätigungswort sind Pflicht; alles wird protokolliert.
 *  - Ausgeführt wird über die Notfall-Warteschlange, die auch bei globalem Stopp und für gesperrte Kunden läuft.
 *  - Zusätzlich wird der Autopilot-Not-Aus der betroffenen Kunden gesetzt, damit keine Automatik wieder einschaltet.
 *  - „Pausiert“ gilt erst, wenn die Plattform den Status bestätigt (Statusabgleich nach dem Auftrag).
 */
import { and, desc, eq, gte, inArray, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { campaignPlatforms, campaigns, emergencyStops, jobs, tenants, type EmergencyTarget } from '@okun/db';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { applyDelivery } from './publishing.js';

const RUNNING = ['submitting', 'in_review', 'active'] as const;

export const emergencyPauseInput = z.object({
  scope: z.enum(['tenant', 'all']),
  tenantId: z.uuid().optional(),
  reason: z.string().trim().min(10, 'Bitte begründe den Notfall in einem Satz.').max(1000),
  confirm: z.string().trim(),
});

export async function emergencyPauseExternal(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management', 'tech']);
  const input = emergencyPauseInput.parse(raw);
  if (input.confirm.toUpperCase() !== 'PAUSIEREN') throw new AppError('validation', 'Bitte zur Bestätigung „PAUSIEREN“ eingeben.', { fields: { confirm: 'Bestätigungswort fehlt' } });
  if (input.scope === 'tenant' && !input.tenantId) throw new AppError('validation', 'Bitte einen Kunden wählen.');
  if (input.scope === 'tenant') {
    const [t] = await deps.db.system.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, input.tenantId!));
    if (!t) throw notFound('Kunde');
  }
  // Systemrolle: Superadmin-Notfall über alle bzw. einen Mandanten (explizite Mandantenfilter)
  const rows = await deps.db.system
    .select({ id: campaignPlatforms.id, tenantId: campaignPlatforms.tenantId, platform: campaignPlatforms.platform, status: campaignPlatforms.status, campaignId: campaigns.id, campaignName: campaigns.name, tenantName: tenants.name })
    .from(campaignPlatforms)
    .innerJoin(campaigns, eq(campaigns.id, campaignPlatforms.campaignId))
    .innerJoin(tenants, eq(tenants.id, campaignPlatforms.tenantId))
    .where(and(isNotNull(campaignPlatforms.externalCampaignId), inArray(campaignPlatforms.status, [...RUNNING]), ne(campaigns.status, 'archived'), input.scope === 'tenant' ? eq(campaignPlatforms.tenantId, input.tenantId!) : undefined));
  const targets: EmergencyTarget[] = rows.map((r) => ({ tenantId: r.tenantId, tenantName: r.tenantName, campaignId: r.campaignId, campaignName: r.campaignName, campaignPlatformId: r.id, platform: r.platform, statusBefore: r.status }));
  const tenantIds = [...new Set(targets.map((t) => t.tenantId).concat(input.scope === 'tenant' ? [input.tenantId!] : []))];
  const stop = await deps.db.system.transaction(async (tx) => {
    const [row] = await tx.insert(emergencyStops).values({ scope: input.scope, tenantId: input.scope === 'tenant' ? input.tenantId! : null, reason: input.reason, targets, createdByStaffId: s.staffId }).returning();
    if (tenantIds.length) await tx.update(tenants).set({ automationEmergencyStop: true, updatedAt: new Date() }).where(inArray(tenants.id, tenantIds));
    for (const t of targets) {
      await tx.update(campaignPlatforms).set({ statusDetail: 'Notfall-Pausierung durch OKUN beauftragt – Bestätigung der Plattform ausstehend', updatedAt: new Date() }).where(eq(campaignPlatforms.id, t.campaignPlatformId));
      await enqueueJob(tx, 'emergency.pauseExternal', { tenantId: t.tenantId, payload: { stopId: row!.id, campaignPlatformId: t.campaignPlatformId }, priority: 100, maxAttempts: 8, singletonKey: `emergency:${row!.id}:${t.campaignPlatformId}` });
    }
    await writeAudit(tx, { tenantId: input.scope === 'tenant' ? input.tenantId! : null, actorType: 'staff', actorId: s.staffId, action: 'system.emergency_pause', targetType: 'emergency_stop', targetId: row!.id, changes: { scope: input.scope, reason: input.reason, targets: targets.length, tenants: tenantIds.length } });
    return row!;
  });
  return { stopId: stop.id, targets: targets.length, tenants: tenantIds.length };
}

type TargetState = 'confirmed' | 'pending' | 'failed';

/** Stand je Ziel: bestätigt erst, wenn die Plattform „pausiert“ meldet (nach dem Notfallauftrag). */
export async function emergencyStatus(deps: CoreDeps, staff: StaffSession | null, stopId: string) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const [stop] = await deps.db.system.select().from(emergencyStops).where(eq(emergencyStops.id, stopId));
  if (!stop) throw notFound('Notfallaktion');
  const ids = stop.targets.map((t) => t.campaignPlatformId);
  const current = ids.length ? await deps.db.system.select({ id: campaignPlatforms.id, status: campaignPlatforms.status, confirmedAt: campaignPlatforms.statusConfirmedAt, detail: campaignPlatforms.statusDetail, lastError: campaignPlatforms.lastError }).from(campaignPlatforms).where(inArray(campaignPlatforms.id, ids)) : [];
  const deadJobs = await deps.db.system
    .select({ payload: jobs.payload, lastError: jobs.lastError })
    .from(jobs)
    .where(and(eq(jobs.queue, 'emergency.pauseExternal'), inArray(jobs.status, ['dead', 'failed']), gte(jobs.createdAt, stop.createdAt)));
  const items = stop.targets.map((t) => {
    const c = current.find((x) => x.id === t.campaignPlatformId);
    const dead = deadJobs.find((j) => (j.payload as { stopId?: string; campaignPlatformId?: string }).stopId === stop.id && (j.payload as { campaignPlatformId?: string }).campaignPlatformId === t.campaignPlatformId);
    const confirmed = c?.status === 'paused' && c.confirmedAt !== null && c.confirmedAt >= stop.createdAt;
    const state: TargetState = confirmed ? 'confirmed' : dead ? 'failed' : 'pending';
    return { ...t, state, status: c?.status ?? 'unknown', detail: dead?.lastError ?? c?.lastError?.message ?? c?.detail ?? null };
  });
  return {
    id: stop.id,
    scope: stop.scope,
    tenantId: stop.tenantId,
    reason: stop.reason,
    createdAt: stop.createdAt,
    counts: { total: items.length, confirmed: items.filter((i) => i.state === 'confirmed').length, pending: items.filter((i) => i.state === 'pending').length, failed: items.filter((i) => i.state === 'failed').length },
    items,
  };
}

export async function listEmergencyStops(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const rows = await deps.db.system.select({ id: emergencyStops.id }).from(emergencyStops).orderBy(desc(emergencyStops.createdAt)).limit(5);
  return Promise.all(rows.map((r) => emergencyStatus(deps, staff, r.id)));
}

registerJobHandlers((deps) => ({
  /** Läuft auch bei globalem Stopp und für gesperrte Kunden (EMERGENCY_QUEUES). */
  'emergency.pauseExternal': async (job, h) => {
    if (!job.tenantId) h.fatal('Notfallauftrag ohne Mandant');
    const [stop] = await deps.db.system.select({ id: emergencyStops.id }).from(emergencyStops).where(eq(emergencyStops.id, String(job.payload.stopId ?? '')));
    if (!stop) h.fatal('Notfallaktion nicht gefunden');
    const r = await applyDelivery(deps, job.tenantId!, String(job.payload.campaignPlatformId ?? ''), 'paused');
    // Nicht ausführbar → sichtbar fehlschlagen lassen, damit OKUN direkt in der Werbeplattform pausiert
    if ('skipped' in r && r.skipped) {
      h.fatal(r.skipped === 'no_account' ? 'Kein verbundenes Werbekonto – bitte direkt in der Werbeplattform pausieren.' : r.skipped === 'publisher_unavailable' ? 'Live-Steuerung nicht verfügbar – bitte direkt in der Werbeplattform pausieren.' : `Nicht ausgeführt (${String(r.skipped)}).`);
    }
    if ('failed' in r && r.failed) h.fatal(`Plattform hat die Pausierung abgelehnt (${String(r.failed)}) – bitte direkt in der Werbeplattform prüfen.`);
    return r;
  },
}));
