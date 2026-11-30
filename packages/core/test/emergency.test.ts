/**
 * Notfall-Pausierung externer Kampagnen (SA40): läuft auch bei globalem Stopp und für gesperrte Kunden, setzt den
 * Autopilot-Not-Aus, Bestätigung erst durch die Plattform; Rollen, Bestätigungswort, Audit; andere Jobs bleiben stehen.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog, campaignPlatforms, jobs, tenants, withTenant } from '@okun/db';
import { SandboxPayments, sandboxAdsWorld } from '@okun/integrations';
import {
  buildJobHandlers,
  createStaffUser,
  emergencyPauseExternal,
  emergencyStatus,
  enqueueJob,
  JobWorker,
  resolveStaffSession,
  runAction,
  setGlobalStop,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
beforeEach(() => sandboxAdsWorld.reset());

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${Math.random().toString(36).slice(2, 10)}@okun.test`;
  await createStaffUser(deps, { email, displayName: 'Test Mitarbeiter', roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

async function drainTenant(tenantId: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < 10; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
  }
}

async function publishedCampaign() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  await run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
  await run('integration.connectSandbox', { provider: 'google_ads' });
  const offer = await run<{ id: string }>('offer.create', { name: 'Beratung', description: 'Beratung für den Mittelstand', activate: true });
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Notfalltest', goalType: 'leads' });
  const id = c.data.campaignId;
  await run('campaign.updateDraft', { campaignId: id, offerId: offer.data.id, audience: { decisionMakers: ['Geschäftsführer'], regions: ['Deutschland'] }, platforms: ['google'], budget: { budgetType: 'daily', amountCents: 5000, startDate: '2026-12-01' }, conversionPaths: [{ platform: 'google', path: 'external_website', url: 'https://example.com/angebot' }], leadProcess: { consentChecked: true } });
  await run('campaign.generateStrategy', { campaignId: id });
  const [s] = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
  await run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
  await run('ad.createDraft', { campaignId: id, platform: 'google', name: 'Suche', content: { headlines: ['Vertrieb digitalisieren', 'Beratung für KMU', 'Jetzt Termin sichern'], descriptions: ['Klare Prozesse statt Zettelwirtschaft.', 'Kostenloses Erstgespräch vereinbaren.'], keywords: [{ text: 'vertrieb digitalisieren', match: 'phrase' }] } });
  const req = await run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
  await run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
  await drainTenant(u.tenantId);
  return { ...u, campaignId: id };
}

describe('Notfall-Pausierung externer Kampagnen (SA40)', () => {
  let mgmt: StaffSession;
  afterEach(async () => {
    if (mgmt) await setGlobalStop(deps, mgmt, { stopped: false, reason: 'Testende – Stopp aufheben' });
  });

  it('pausiert trotz globalem Stopp und Sperre, setzt den Autopilot-Not-Aus und wartet auf die Bestätigung der Plattform', async () => {
    const t = await publishedCampaign();
    const [before] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, t.campaignId)));
    expect(['in_review', 'active']).toContain(before!.status);
    mgmt = await staff(['management']);
    const support = await staff(['support']);
    await expect(emergencyPauseExternal(deps, support, { scope: 'tenant', tenantId: t.tenantId, reason: 'Fehlerhafte Anzeigen im Umlauf', confirm: 'PAUSIEREN' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(emergencyPauseExternal(deps, mgmt, { scope: 'tenant', tenantId: t.tenantId, reason: 'Fehlerhafte Anzeigen im Umlauf', confirm: 'ja' })).rejects.toMatchObject({ code: 'validation' });

    // Globaler Stopp aktiv und Kunde gesperrt – der Notfallauftrag läuft trotzdem
    await setGlobalStop(deps, mgmt, { stopped: true, reason: 'Störung in der Verarbeitung' });
    await deps.db.system.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, t.tenantId));
    const other = await enqueueJob(deps.db.system, 'maintenance.purge', { tenantId: null, payload: {} });
    const res = await emergencyPauseExternal(deps, mgmt, { scope: 'tenant', tenantId: t.tenantId, reason: 'Fehlerhafte Anzeigen im Umlauf', confirm: 'pausieren' });
    expect(res).toMatchObject({ targets: 1, tenants: 1 });
    let st = await emergencyStatus(deps, mgmt, res.stopId);
    expect(st.counts).toMatchObject({ total: 1, pending: 1, confirmed: 0 });

    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'notfall', pollIntervalMs: 10, batchSize: 20 });
    expect(await worker.runOnce()).toBeGreaterThanOrEqual(1);
    st = await emergencyStatus(deps, mgmt, res.stopId);
    expect(st.counts).toMatchObject({ confirmed: 1, pending: 0, failed: 0 });
    expect(st.items[0]).toMatchObject({ state: 'confirmed', status: 'paused', campaignName: 'Notfalltest' });
    // Andere Jobs bleiben während des globalen Stopps liegen
    const [o] = await deps.db.system.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, other!));
    expect(o!.status).toBe('queued');
    await deps.db.system.delete(jobs).where(eq(jobs.id, other!));

    const [tn] = await deps.db.system.select({ stop: tenants.automationEmergencyStop }).from(tenants).where(eq(tenants.id, t.tenantId));
    expect(tn!.stop).toBe(true);
    const audit = await deps.db.system.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.tenantId, t.tenantId), eq(auditLog.action, 'system.emergency_pause')));
    expect(audit).toHaveLength(1);

    // Erneuter Notfall: nichts mehr zu pausieren
    const again = await emergencyPauseExternal(deps, mgmt, { scope: 'tenant', tenantId: t.tenantId, reason: 'Zweite Prüfung des Notfalls', confirm: 'PAUSIEREN' });
    expect(again.targets).toBe(0);
  });
});
