/**
 * Feature-Management (SA29) mit abgesichertem Rollout (SA32).
 *
 *  - Auswertung je Kunde: eine Kundenzuweisung hat Vorrang vor dem Standard; alle Abhängigkeiten müssen für den
 *    Kunden ebenfalls aktiv sein.
 *  - Rollout bzw. Rücknahme für ALLE Kunden (Standard ändern) nur mit Begründung und Bestätigung des Schlüssels.
 *  - Ausgewählte Kunden: Zuweisung ein/aus oder zurück auf den Standard, jeweils mit Begründung.
 *  - Historie aus dem Audit-Log; jede Änderung wird protokolliert. Rückfall: Standard bzw. Zuweisung zurücksetzen.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog, featureFlagAssignments, featureFlags, staffUsers, tenants, type Tx } from '@okun/db';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound, precondition } from '../errors.js';
import { requireStaffRole, type StaffSession } from '../staff/staff-auth.js';

const FLAG_KEY = z.string().regex(/^[a-z][a-z0-9_]{2,60}$/);
/** Wie GLOBAL_STOP_FLAG in admin.ts – hier lokal, damit kein Importzyklus über publishing.ts entsteht. */
const GLOBAL_STOP_FLAG = 'global_job_stop';

/**
 * Wo ein Flag im Code wirkt. Flags ohne Eintrag sind vorbereitet und haben noch keine Wirkung – das zeigt die
 * Verwaltung an, damit ein „Rollout“ nie eine Wirkung vortäuscht.
 */
export const FLAG_EFFECTS: Record<string, string> = {
  global_job_stop: 'Hält alle eigenen Hintergrundjobs an (Steuerung unter Plattform-Status).',
  live_publishing_meta: 'Freigabe-Vorprüfung: Live-Veröffentlichung bei Meta nur für freigeschaltete Kunden (zusätzlich zum Live-Zugang).',
  live_publishing_google: 'Freigabe-Vorprüfung: Live-Veröffentlichung bei Google nur für freigeschaltete Kunden (zusätzlich zum Live-Zugang).',
};
const MAX_DEPTH = 5;

/** Ist die Funktion für den Mandanten des Transaktionskontexts aktiv? (Zuweisung vor Standard, Abhängigkeiten) */
export async function isFeatureEnabled(tx: Tx, key: string, depth = 0): Promise<boolean> {
  if (depth > MAX_DEPTH) return false;
  const [flag] = await tx.select().from(featureFlags).where(eq(featureFlags.key, key));
  if (!flag) return false;
  // RLS: im Mandantenkontext nur die eigene Zuweisung sichtbar
  const [assignment] = await tx.select({ enabled: featureFlagAssignments.enabled }).from(featureFlagAssignments).where(eq(featureFlagAssignments.flagKey, key));
  const own = assignment ? assignment.enabled : flag.defaultEnabled;
  if (!own) return false;
  for (const dep of flag.dependsOn) if (!(await isFeatureEnabled(tx, dep, depth + 1))) return false;
  return true;
}

export async function adminFlags(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, ['management', 'tech', 'audit']);
  const flags = await deps.db.system.select().from(featureFlags).orderBy(featureFlags.key);
  const assignments = await deps.db.system
    .select({ flagKey: featureFlagAssignments.flagKey, tenantId: featureFlagAssignments.tenantId, tenantName: tenants.name, enabled: featureFlagAssignments.enabled, updatedAt: featureFlagAssignments.updatedAt })
    .from(featureFlagAssignments)
    .innerJoin(tenants, eq(tenants.id, featureFlagAssignments.tenantId))
    .orderBy(tenants.name);
  const history = flags.length
    ? await deps.db.system
        .select({ key: auditLog.targetId, action: auditLog.action, changes: auditLog.changes, at: auditLog.createdAt, staffName: staffUsers.displayName, tenantName: tenants.name })
        .from(auditLog)
        .leftJoin(staffUsers, eq(staffUsers.id, auditLog.actorId))
        .leftJoin(tenants, eq(tenants.id, auditLog.tenantId))
        .where(and(eq(auditLog.targetType, 'feature_flag'), inArray(auditLog.targetId, flags.map((f) => f.key))))
        .orderBy(desc(auditLog.id))
        .limit(300)
    : [];
  return flags.map((f) => ({
    ...f,
    effect: FLAG_EFFECTS[f.key] ?? null,
    assignments: assignments.filter((a) => a.flagKey === f.key),
    dependents: flags.filter((x) => x.dependsOn.includes(f.key)).map((x) => x.key),
    history: history.filter((h) => h.key === f.key).slice(0, 8),
  }));
}

export const flagInput = z.object({
  key: FLAG_KEY,
  description: z.string().trim().max(300).optional(),
  defaultEnabled: z.boolean(),
  dependsOn: z.array(FLAG_KEY).max(10).optional(),
  reason: z.string().trim().min(5).max(300),
  /** Bei Änderung des Standards (Rollout/Rücknahme für alle): der Schlüssel als Bestätigung */
  confirm: z.string().trim().max(80).optional(),
});

export async function setFeatureFlag(deps: CoreDeps, staff: StaffSession | null, raw: z.input<typeof flagInput>) {
  const s = requireStaffRole(staff, ['tech', 'management']);
  const input = flagInput.parse(raw);
  if (input.key === GLOBAL_STOP_FLAG) throw precondition('Der globale Stopp wird über die eigene Notfallfunktion gesteuert.');
  const [existing] = await deps.db.system.select().from(featureFlags).where(eq(featureFlags.key, input.key));
  const defaultChanges = existing ? existing.defaultEnabled !== input.defaultEnabled : input.defaultEnabled;
  if (defaultChanges) {
    if (input.reason.length < 10) throw new AppError('validation', 'Bitte begründe den Rollout bzw. die Rücknahme in einem Satz (mindestens 10 Zeichen).', { fields: { reason: 'Begründung zu kurz' } });
    if (input.confirm !== input.key) throw new AppError('validation', `Bitte zur Bestätigung den Schlüssel „${input.key}“ eingeben.`, { fields: { confirm: 'Bestätigung fehlt' } });
  }
  const dependsOn = [...new Set(input.dependsOn ?? existing?.dependsOn ?? [])];
  if (dependsOn.includes(input.key)) throw new AppError('validation', 'Ein Flag kann nicht von sich selbst abhängen.');
  const depFlags = dependsOn.length ? await deps.db.system.select().from(featureFlags).where(inArray(featureFlags.key, dependsOn)) : [];
  const unknown = dependsOn.filter((k) => !depFlags.some((f) => f.key === k));
  if (unknown.length) throw new AppError('validation', `Unbekannte Abhängigkeit: ${unknown.join(', ')}.`);
  const cyclic = depFlags.filter((f) => f.dependsOn.includes(input.key)).map((f) => f.key);
  if (cyclic.length) throw new AppError('validation', `Gegenseitige Abhängigkeit mit ${cyclic.join(', ')} ist nicht erlaubt.`);
  if (input.defaultEnabled && defaultChanges) {
    const off = depFlags.filter((f) => !f.defaultEnabled).map((f) => f.key);
    if (off.length) throw precondition(`Erst die Abhängigkeiten für alle einschalten: ${off.join(', ')}.`);
  }
  await deps.db.system.transaction(async (tx) => {
    await tx
      .insert(featureFlags)
      .values({ key: input.key, description: input.description ?? '', defaultEnabled: input.defaultEnabled, dependsOn, updatedBy: s.staffId })
      .onConflictDoUpdate({ target: featureFlags.key, set: { defaultEnabled: input.defaultEnabled, dependsOn, ...(input.description !== undefined ? { description: input.description } : {}), updatedBy: s.staffId, updatedAt: new Date() } });
    const action = !existing ? 'feature_flag.created' : defaultChanges ? (input.defaultEnabled ? 'feature_flag.rolled_out' : 'feature_flag.rolled_back') : 'feature_flag.changed';
    await writeAudit(tx, { tenantId: null, actorType: 'staff', actorId: s.staffId, action, targetType: 'feature_flag', targetId: input.key, changes: { defaultEnabled: input.defaultEnabled, dependsOn, reason: input.reason } });
  });
  return { ok: true, rolledOut: defaultChanges && input.defaultEnabled, rolledBack: defaultChanges && !input.defaultEnabled };
}

export const flagAssignmentInput = z.object({
  key: FLAG_KEY,
  tenantId: z.uuid(),
  /** null = Zuweisung entfernen, der Kunde folgt wieder dem Standard */
  enabled: z.boolean().nullable(),
  reason: z.string().trim().min(5).max(300),
});

/** Funktion für ausgewählte Kunden ein- oder ausschalten (begrenzter Rollout) bzw. auf den Standard zurücksetzen. */
export async function setFlagAssignment(deps: CoreDeps, staff: StaffSession | null, raw: z.input<typeof flagAssignmentInput>) {
  const s = requireStaffRole(staff, ['tech', 'management']);
  const input = flagAssignmentInput.parse(raw);
  if (input.key === GLOBAL_STOP_FLAG) throw precondition('Der globale Stopp gilt immer für alle Kunden.');
  const [flag] = await deps.db.system.select().from(featureFlags).where(eq(featureFlags.key, input.key));
  if (!flag) throw notFound('Feature Flag');
  const [tenant] = await deps.db.system.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, input.tenantId));
  if (!tenant) throw notFound('Kunde');
  if (input.enabled && flag.dependsOn.length) {
    // Abhängigkeiten müssen für diesen Kunden aktiv sein (Zuweisung vor Standard; Systemrolle mit explizitem Filter)
    const depFlags = await deps.db.system.select().from(featureFlags).where(inArray(featureFlags.key, flag.dependsOn));
    const depAssignments = await deps.db.system.select().from(featureFlagAssignments).where(and(eq(featureFlagAssignments.tenantId, tenant.id), inArray(featureFlagAssignments.flagKey, flag.dependsOn)));
    const off = depFlags.filter((f) => !(depAssignments.find((a) => a.flagKey === f.key)?.enabled ?? f.defaultEnabled)).map((f) => f.key);
    if (off.length) throw precondition(`Für „${tenant.name}“ sind Abhängigkeiten nicht aktiv: ${off.join(', ')}.`);
  }
  await deps.db.system.transaction(async (tx) => {
    if (input.enabled === null) {
      await tx.delete(featureFlagAssignments).where(and(eq(featureFlagAssignments.flagKey, input.key), eq(featureFlagAssignments.tenantId, tenant.id)));
    } else {
      await tx
        .insert(featureFlagAssignments)
        .values({ flagKey: input.key, tenantId: tenant.id, enabled: input.enabled, updatedBy: s.staffId })
        .onConflictDoUpdate({ target: [featureFlagAssignments.flagKey, featureFlagAssignments.tenantId], set: { enabled: input.enabled, updatedBy: s.staffId, updatedAt: new Date() } });
    }
    await writeAudit(tx, { tenantId: tenant.id, actorType: 'staff', actorId: s.staffId, action: input.enabled === null ? 'feature_flag.assignment_removed' : 'feature_flag.assigned', targetType: 'feature_flag', targetId: input.key, changes: { enabled: input.enabled, reason: input.reason } });
  });
  return { ok: true };
}
