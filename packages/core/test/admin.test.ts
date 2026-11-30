import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { billingLeadAdjustments, billingLeadRecords, featureFlags, jobs, leadDisputes, tenants as tenantsTable, withTenant } from '@okun/db';
import { SandboxPayments } from '@okun/integrations';
import {
  adminDecideDispute,
  adminDisputes,
  adminOverview,
  adminTenants,
  adminTenantDetail,
  buildJobHandlers,
  createStaffUser,
  enqueueJob,
  ingestLead,
  JobWorker,
  resolveStaffSession,
  retryJob,
  runAction,
  setAiLimit,
  setGlobalStop,
  setTenantStatus,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${Math.random().toString(36).slice(2, 10)}@okun.test`;
  await createStaffUser(deps, { email, displayName: 'Test Mitarbeiter', roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

async function customer() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  return { ...u, run };
}

describe('Superadmin: Anmeldung und Rollen (SA37)', () => {
  it('MFA ist Pflicht; ohne bestätigten zweiten Faktor kein Zugriff; Rollen begrenzen Funktionen', async () => {
    const email = `staff-${Math.random().toString(36).slice(2, 10)}@okun.test`;
    await createStaffUser(deps, { email, displayName: 'Neu', roles: ['support'], password: 'Sehr-sicheres-Passwort-2026' });
    await expect(staffLogin(deps, { email, password: 'falsch-falsch-falsch' })).rejects.toMatchObject({ code: 'unauthenticated' });
    const { session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
    await expect(adminOverview(deps, session)).rejects.toMatchObject({ code: 'unauthenticated', details: { reason: 'mfa_required' } });
    const support = await staff(['support']);
    const c = await customer();
    const ov = await adminOverview(deps, support);
    expect(ov.tenants.total).toBeGreaterThan(0);
    expect(ov.platform.database.ok).toBe(true);
    // Kennzahlen je Kunde (korrelierte Unterabfragen mit qualifizierten Spalten)
    const [tenantRow] = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) => tx.select({ name: tenantsTable.name }).from(tenantsTable));
    const list = await adminTenants(deps, support, { q: tenantRow!.name, page: 1 });
    expect(list.rows.find((r) => r.id === c.tenantId)).toMatchObject({ members: 1, campaigns: 0 });
    // Support darf weder Kunden sperren noch Reklamationen entscheiden
    await expect(setTenantStatus(deps, support, { tenantId: c.tenantId, status: 'suspended', reason: 'Test der Rollen' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(adminDisputes(deps, support, 'open')).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('Superadmin: Kunden, Sperre, Limits (SA11–SA14, SA24)', () => {
  it('Sperre wirkt auf öffentliche Auslieferung und Hintergrundjobs; Änderungen werden protokolliert', async () => {
    const mgmt = await staff(['management']);
    const c = await customer();
    await setTenantStatus(deps, mgmt, { tenantId: c.tenantId, status: 'suspended', reason: 'Zahlungsausfall – Test' });
    const detail = await adminTenantDetail(deps, mgmt, c.tenantId);
    expect(detail.tenant.status).toBe('suspended');
    expect(detail.effectsOfSuspension.join(' ')).toContain('NICHT automatisch gestoppt');
    expect(detail.audit.some((a) => a.action === 'tenant.suspended')).toBe(true);
    // Job eines gesperrten Kunden wird pausiert statt ausgeführt
    const jobId = await enqueueJob(deps.db.system, 'notifications.email', { tenantId: c.tenantId, payload: { notificationId: '00000000-0000-4000-8000-000000000000' } });
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test' });
    const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: 1 }).where(eq(jobs.id, jobId!)).returning();
    await worker.process({ ...job!, id: Number(job!.id) } as never);
    const [after] = await deps.db.system.select().from(jobs).where(eq(jobs.id, jobId!));
    expect(after).toMatchObject({ status: 'queued', attempts: 0, lastError: 'Kunde gesperrt – pausiert' });
    await setTenantStatus(deps, mgmt, { tenantId: c.tenantId, status: 'active', reason: 'Zahlung eingegangen' });

    const fin = await staff(['finance']);
    await setAiLimit(deps, fin, { tenantId: c.tenantId, limitUsd: 25, reason: 'Pilotkunde mit kleinem Budget' });
    expect((await adminTenantDetail(deps, fin, c.tenantId)).ai).toMatchObject({ limitUsd: 25, customLimit: true });
  });
});

describe('Superadmin: Reklamationen (SA19, SA20)', () => {
  it('angenommene Reklamation eines geprüften Datensatzes → Ausschluss als eigene Buchung; doppelte Entscheidung abgelehnt', async () => {
    const c = await customer();
    await c.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
    const start = await c.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
    (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
    await c.run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
    const lead = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) =>
      ingestLead(tx, c.tenantId, { platform: 'okun', source: 'okun_form', submittedAt: new Date(), contact: { fullName: 'Spam Verdacht', email: 'spam@example.test' }, spamSignals: ['honeypot'] }),
    );
    // Interne Abrechnungsprüfung: Datensatz „in Prüfung“ (Spam-Signal) mit Reklamation zur Entscheidung
    // Testaufbau: Datensatz steht nach der Abrechnungsprüfung „in Prüfung“ (Spam-Signal)
    const [rec0] = await deps.db.system.update(billingLeadRecords).set({ status: 'in_review', exclusionReason: null }).where(eq(billingLeadRecords.leadId, lead.leadId)).returning();
    const [d0] = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) => tx.insert(leadDisputes).values({ tenantId: c.tenantId, leadId: lead.leadId, recordId: rec0!.id, reason: 'spam', description: 'Bot-Eintrag (Honeypot ausgefüllt)' }).returning());
    const disputeRes = { data: { disputeId: d0!.id } };
    const fin = await staff(['finance']);
    const open = await adminDisputes(deps, fin, 'open');
    const mine = open.find((d) => d.d.id === disputeRes.data.disputeId)!;
    expect(mine.contact?.email).toBe('spam@example.test');
    await adminDecideDispute(deps, fin, { disputeId: mine.d.id, decision: 'accepted', reason: 'Honeypot ausgefüllt, eindeutig automatisiert.' });
    const [rec] = await deps.db.system.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, lead.leadId));
    expect(rec).toMatchObject({ status: 'excluded', exclusionReason: 'spam' });
    const adj = await deps.db.system.select().from(billingLeadAdjustments).where(eq(billingLeadAdjustments.recordId, rec!.id));
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ fromStatus: 'in_review', toStatus: 'excluded', decidedByType: 'staff' });
    await expect(adminDecideDispute(deps, fin, { disputeId: mine.d.id, decision: 'rejected', reason: 'Zweite Entscheidung darf nicht gehen.' })).rejects.toMatchObject({ code: 'precondition_failed' });
  });
});

describe('Superadmin: Betrieb (SA28, SA40)', () => {
  it('globaler Stopp hält den Worker an; fehlgeschlagene Jobs lassen sich gezielt wiederholen', async () => {
    const tech = await staff(['tech']);
    await setGlobalStop(deps, tech, { stopped: true, reason: 'Notfalltest' });
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'stop-test' });
    expect(await worker.runOnce()).toBe(0);
    await setGlobalStop(deps, tech, { stopped: false, reason: 'Notfalltest beendet' });
    const [flag] = await deps.db.system.select().from(featureFlags).where(eq(featureFlags.key, 'global_job_stop'));
    expect(flag!.defaultEnabled).toBe(false);

    const id = await enqueueJob(deps.db.system, 'gibt.es.nicht', { payload: {} });
    await deps.db.system.update(jobs).set({ status: 'dead', lastError: 'Testfehler' }).where(eq(jobs.id, id!));
    await retryJob(deps, tech, id!);
    const [j] = await deps.db.system.select().from(jobs).where(eq(jobs.id, id!));
    expect(j).toMatchObject({ status: 'queued', attempts: 0 });
    await deps.db.system.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.id, id!));
  });
});
