/**
 * Änderungsprotokoll (SA32): Versionen und Änderungen dokumentieren, veröffentlichen oder zurücknehmen.
 * Einträge für Kunden erscheinen nach der Veröffentlichung unter „Neuigkeiten“ in der Hilfe; interne Einträge nur im
 * Superadmin. Veröffentlichte Einträge werden nicht nachträglich verändert (Nachvollziehbarkeit) – Korrekturen
 * erfolgen über eine neue Version oder eine begründete Rücknahme. Die Auslieferung selbst (Deployment) erfolgt
 * außerhalb der Anwendung über den Release-Prozess des Hostings (SA30); hier wird sie nur dokumentiert.
 */
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { staffUsers, systemReleases, type Tx } from '@okun/db';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { conflict, notFound, precondition } from '../errors.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';

const EDITORS = ['tech', 'management'] as const;

export const releaseInput = z.object({
  id: z.uuid().optional(),
  version: z
    .string()
    .trim()
    .regex(/^\d{1,4}\.\d{1,4}(\.\d{1,4})?([-+][0-9A-Za-z.-]{1,30})?$/, 'Version im Format 1.2 oder 1.2.3 (optional mit Zusatz, z. B. 1.2.3-beta)'),
  title: z.string().trim().min(3, 'Bitte einen Titel angeben.').max(140),
  notes: z.string().trim().max(5000).default(''),
  audience: z.enum(['internal', 'customers']),
  testStatus: z.enum(['unknown', 'passed', 'failed']).default('unknown'),
});

export async function listReleases(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const creator = staffUsers;
  const rows = await deps.db.system
    .select({ r: systemReleases, createdByName: creator.displayName })
    .from(systemReleases)
    .leftJoin(creator, eq(creator.id, systemReleases.createdBy))
    .orderBy(desc(sql`coalesce(${systemReleases.releasedAt}, ${systemReleases.createdAt})`))
    .limit(100);
  const approverIds = [...new Set(rows.map((x) => x.r.approvedBy).filter((x): x is string => Boolean(x)))];
  const approvers = approverIds.length ? await deps.db.system.select({ id: staffUsers.id, name: staffUsers.displayName }).from(staffUsers).where(inArray(staffUsers.id, approverIds)) : [];
  return rows.map(({ r, createdByName }) => ({ ...r, createdByName, approvedByName: approvers.find((a) => a.id === r.approvedBy)?.name ?? null }));
}

export async function saveRelease(deps: CoreDeps, staff: StaffSession | null, raw: z.input<typeof releaseInput>) {
  const s = requireStaffRole(staff, EDITORS);
  const input = releaseInput.parse(raw);
  return deps.db.system.transaction(async (tx) => {
    const [dupe] = await tx
      .select({ id: systemReleases.id })
      .from(systemReleases)
      .where(and(eq(systemReleases.version, input.version), ne(systemReleases.status, 'rolled_back'), input.id ? ne(systemReleases.id, input.id) : undefined));
    if (dupe) throw conflict(`Version ${input.version} ist bereits dokumentiert.`);
    if (input.id) {
      const [cur] = await tx.select().from(systemReleases).where(eq(systemReleases.id, input.id)).for('update');
      if (!cur) throw notFound('Eintrag');
      if (cur.status !== 'planned') throw precondition('Veröffentlichte oder zurückgenommene Einträge werden nicht verändert – lege eine neue Version an.');
      await tx.update(systemReleases).set({ version: input.version, title: input.title, notes: input.notes, audience: input.audience, testStatus: input.testStatus }).where(eq(systemReleases.id, cur.id));
      await writeAudit(tx, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'release.updated', targetType: 'system_release', targetId: cur.id, changes: { version: input.version, audience: input.audience, testStatus: input.testStatus } });
      return { id: cur.id };
    }
    const [row] = await tx.insert(systemReleases).values({ version: input.version, title: input.title, notes: input.notes, audience: input.audience, testStatus: input.testStatus, status: 'planned', createdBy: s.staffId }).returning({ id: systemReleases.id });
    await writeAudit(tx, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'release.created', targetType: 'system_release', targetId: row!.id, changes: { version: input.version, audience: input.audience } });
    return { id: row!.id };
  });
}

/** Veröffentlicht einen Entwurf; Kundeneinträge sind danach unter „Neuigkeiten“ sichtbar. Nicht mit fehlgeschlagenen Tests. */
export async function publishRelease(deps: CoreDeps, staff: StaffSession | null, id: string) {
  const s = requireStaffRole(staff, EDITORS);
  return deps.db.system.transaction(async (tx) => {
    const [cur] = await tx.select().from(systemReleases).where(eq(systemReleases.id, id)).for('update');
    if (!cur) throw notFound('Eintrag');
    if (cur.status !== 'planned') throw precondition('Nur Entwürfe können veröffentlicht werden.');
    if (cur.testStatus === 'failed') throw precondition('Mit fehlgeschlagenen Tests wird nichts veröffentlicht.');
    await tx.update(systemReleases).set({ status: 'released', releasedAt: new Date(), approvedBy: s.staffId }).where(eq(systemReleases.id, cur.id));
    await writeAudit(tx, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'release.published', targetType: 'system_release', targetId: cur.id, changes: { version: cur.version, audience: cur.audience } });
    return { id: cur.id };
  });
}

export const rollbackInput = z.object({ id: z.uuid(), reason: z.string().trim().min(10, 'Bitte begründe die Rücknahme in einem Satz.').max(500) });

/** Dokumentiert die Rücknahme einer Version; Kundeneinträge verschwinden aus den Neuigkeiten. */
export async function rollbackRelease(deps: CoreDeps, staff: StaffSession | null, raw: z.input<typeof rollbackInput>) {
  const s = requireStaffRole(staff, EDITORS);
  const input = rollbackInput.parse(raw);
  return deps.db.system.transaction(async (tx) => {
    const [cur] = await tx.select().from(systemReleases).where(eq(systemReleases.id, input.id)).for('update');
    if (!cur) throw notFound('Eintrag');
    if (cur.status !== 'released') throw precondition('Nur veröffentlichte Einträge können zurückgenommen werden.');
    await tx.update(systemReleases).set({ status: 'rolled_back', statusReason: input.reason }).where(eq(systemReleases.id, cur.id));
    await writeAudit(tx, { tenantId: null, actorType: 'staff', actorId: s.staffId, action: 'release.rolled_back', targetType: 'system_release', targetId: cur.id, changes: { version: cur.version, reason: input.reason } });
    return { id: cur.id };
  });
}

/** Neuigkeiten für Kunden: nur veröffentlichte Kundeneinträge (Lesezugriff der App-Rolle auf globale Tabelle). */
export async function customerReleaseNotes(tx: Tx) {
  return tx
    .select({ id: systemReleases.id, version: systemReleases.version, title: systemReleases.title, notes: systemReleases.notes, releasedAt: systemReleases.releasedAt })
    .from(systemReleases)
    .where(and(eq(systemReleases.status, 'released'), eq(systemReleases.audience, 'customers')))
    .orderBy(desc(systemReleases.releasedAt))
    .limit(20);
}
