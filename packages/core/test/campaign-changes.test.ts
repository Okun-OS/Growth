/**
 * Änderungen an gestarteten Kampagnen (C08, C15, C16): Vorschlag mit alt/neu, Kosten und Risiken; Freigabe nur durch
 * Menschen; Übertragung je Plattform über den Adapter (Testmodus); Konflikt bei geänderter Kampagne; Fehler und
 * Wiederholung; neue Plattform als Entwurf; Mandantentrennung.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { approvals, campaignChanges, campaignPlatforms, campaigns, integrationConnections, jobs, notifications, withTenant } from '@okun/db';
import { SandboxAdsPublisher, SandboxPayments, sandboxAdsWorld } from '@okun/integrations';
import { buildJobHandlers, campaignChangeOverview, JobWorker, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
beforeEach(() => sandboxAdsWorld.reset());

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, actor, ai, run, tx };
}
type T = Awaited<ReturnType<typeof setup>>;

async function drain(tenantId: string, rounds = 10) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < rounds; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
  }
}

/** Veröffentlichte Google-Kampagne im Testmodus (5.000 Cent pro Tag). */
async function publishedCampaign(t: T) {
  await t.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
  await t.run('integration.connectSandbox', { provider: 'google_ads' });
  const offer = await t.run<{ id: string }>('offer.create', { name: 'Vertriebsberatung', description: 'Beratung für den Mittelstand', activate: true });
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Neukunden', goalType: 'leads' });
  const id = c.data.campaignId;
  await t.run('campaign.updateDraft', {
    campaignId: id,
    offerId: offer.data.id,
    audience: { decisionMakers: ['Geschäftsführer'], regions: ['Deutschland'] },
    platforms: ['google'],
    budget: { budgetType: 'daily', amountCents: 5000, startDate: '2026-12-01' },
    conversionPaths: [{ platform: 'google', path: 'external_website', url: 'https://example.com/angebot' }],
    leadProcess: { consentChecked: true },
  });
  await t.run('campaign.generateStrategy', { campaignId: id });
  const [s] = await t.tx((x) => x.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
  await t.run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
  await t.run('ad.createDraft', {
    campaignId: id,
    platform: 'google',
    name: 'Suche Beratung',
    content: { headlines: ['Vertrieb digitalisieren', 'Beratung für KMU', 'Jetzt Termin sichern'], descriptions: ['Klare Prozesse statt Zettelwirtschaft.', 'Kostenloses Erstgespräch vereinbaren.'], keywords: [{ text: 'vertrieb digitalisieren', match: 'phrase' }] },
  });
  const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
  await t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
  await drain(t.tenantId);
  const [row] = await t.tx((x) => x.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
  expect(row!.externalCampaignId).toBeTruthy();
  return { id, externalCampaignId: row!.externalCampaignId! };
}

const sandboxGoogle = () => deps.external.ads.google.sandbox as SandboxAdsPublisher;

describe('Änderungen an gestarteten Kampagnen (C15, C16)', () => {
  it('Vorschlag mit alt/neu, Kosten und Risiken; nur Menschen geben frei; Übertragung an die Plattform, dann Übernahme in OKUN', async () => {
    const t = await setup();
    const { id, externalCampaignId } = await publishedCampaign(t);
    await expect(t.run('campaign.proposeChange', { campaignId: id })).rejects.toThrow(/nichts geändert/);
    await expect(t.run('campaign.proposeChange', { campaignId: id, endDate: '2020-01-01' })).rejects.toMatchObject({ code: 'validation' });

    const p = await t.run<{ approvalId: string; snapshotHash: string; snapshot: any }>('campaign.proposeChange', { campaignId: id, amountCents: 8000, endDate: '2027-06-30' }, t.ai);
    expect(p.data.snapshot).toMatchObject({
      budgetType: 'daily',
      before: { amountCents: 5000, split: { google: 5000 }, endDate: null },
      after: { amountCents: 8000, split: { google: 8000 }, endDate: '2027-06-30' },
      changedFields: ['budget', 'endDate'],
      platforms: [{ platform: 'google', published: true, mode: 'sandbox', beforeCents: 5000, afterCents: 8000 }],
      costs: { beforeCents: 5000, afterCents: 8000, monthlyBeforeCents: 152000, monthlyAfterCents: 243200 },
      sandbox: true,
    });
    expect(p.data.snapshot.risks.join(' ')).toMatch(/steigen um 30,00/);
    expect(p.data.snapshot.risks.join(' ')).toMatch(/Testmodus/);
    const [n] = await t.tx((x) => x.select().from(notifications).where(eq(notifications.dedupeKey, `approval:${p.data.approvalId}`)));
    expect(n).toMatchObject({ type: 'approval_required', isApproval: true });

    await expect(t.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true }, { type: 'user', userId: t.userId, role: 'sales' })).rejects.toMatchObject({ code: 'forbidden' });
    const other = await setup();
    await expect(other.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true })).rejects.toMatchObject({ code: 'not_found' });

    const ok = await t.run<{ changeId: string; sandbox: boolean }>('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true });
    expect(ok.summary).toMatch(/Testmodus/);
    // Vor der Bestätigung der Plattform bleibt OKUN beim alten Wert
    let [c] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c!.budgetAmountCents).toBe(5000);
    await drain(t.tenantId);
    [c] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c).toMatchObject({ budgetAmountCents: 8000, budgetSplit: { google: 8000 }, endDate: '2027-06-30' });
    const [row] = await t.tx((x) => x.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.budgetCents).toBe(8000);
    expect(sandboxGoogle().inspect(externalCampaignId)).toMatchObject({ budget: { type: 'daily', amountCents: 8000 }, endDate: '2027-06-30' });
    const o = await t.tx((x) => campaignChangeOverview(x, id));
    expect(o.pending).toBeNull();
    expect(o.history[0]).toMatchObject({ status: 'applied', results: { google: { status: 'applied', mode: 'sandbox' } } });
    // Bereits freigegeben → kein zweites Mal
    await expect(t.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true })).rejects.toThrow(/nicht mehr offen/);
  });

  it('Kampagne nach dem Vorschlag geändert → Konflikt; Verwerfen; Plattformfehler bleibt sichtbar und lässt sich wiederholen', async () => {
    const t = await setup();
    const { id, externalCampaignId } = await publishedCampaign(t);
    const p1 = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.proposeChange', { campaignId: id, amountCents: 6000 });
    const [c0] = await t.tx((x) => x.select({ revision: campaigns.revision }).from(campaigns).where(eq(campaigns.id, id)));
    await t.run('campaign.updateDraft', { campaignId: id, expectedRevision: c0!.revision, name: 'Neukunden Winter' });
    await expect(t.run('campaign.approveChange', { approvalId: p1.data.approvalId, snapshotHash: p1.data.snapshotHash, confirm: true })).rejects.toMatchObject({ code: 'conflict' });
    await t.run('campaign.rejectChange', { approvalId: p1.data.approvalId });
    const [ap] = await t.tx((x) => x.select().from(approvals).where(eq(approvals.id, p1.data.approvalId)));
    expect(ap!.decision).toBe('rejected');

    // Testmodus-Szenario: Budgetänderung schlägt einmal fehl
    await t.tx((x) => x.update(integrationConnections).set({ settings: { sandboxScenario: { failStep: 'budget', failMode: 'once' } } }).where(eq(integrationConnections.provider, 'google_ads')));
    const p2 = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.proposeChange', { campaignId: id, amountCents: 4000 });
    const ok = await t.run<{ changeId: string }>('campaign.approveChange', { approvalId: p2.data.approvalId, snapshotHash: p2.data.snapshotHash, confirm: true });
    await drain(t.tenantId);
    let [ch] = await t.tx((x) => x.select().from(campaignChanges).where(eq(campaignChanges.id, ok.data.changeId)));
    expect(ch).toMatchObject({ status: 'failed', results: { google: { status: 'failed' } } });
    expect(ch!.results.google!.error).toMatch(/Testmodus-Fehler/);
    let [c] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c!.budgetAmountCents).toBe(5000);
    const [warn] = await t.tx((x) => x.select().from(notifications).where(eq(notifications.dedupeKey, `campaign-change:${ok.data.changeId}:failed`)));
    expect(warn).toBeTruthy();

    await t.run('campaign.retryChange', { changeId: ok.data.changeId });
    await drain(t.tenantId);
    [ch] = await t.tx((x) => x.select().from(campaignChanges).where(eq(campaignChanges.id, ok.data.changeId)));
    expect(ch!.status).toBe('applied');
    [c] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c!.budgetAmountCents).toBe(4000);
    expect(sandboxGoogle().inspect(externalCampaignId)?.budget).toEqual({ type: 'daily', amountCents: 4000 });
    await expect(t.run('campaign.retryChange', { changeId: ok.data.changeId })).rejects.toThrow(/nicht fehlgeschlagen/);
  });

  it('Neue Plattform als Entwurf; Verteilung über beide Plattformen; Entwürfe und direkte Budgetänderungen bleiben gesperrt', async () => {
    const t = await setup();
    const draft = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Entwurf', goalType: 'leads' });
    await expect(t.run('campaign.proposeChange', { campaignId: draft.data.campaignId, amountCents: 1000 })).rejects.toThrow(/noch ein Entwurf/);
    const { id } = await publishedCampaign(t);
    await expect(t.run('campaign.updateDraft', { campaignId: id, budget: { budgetType: 'daily', amountCents: 9000 } })).rejects.toMatchObject({ code: 'approval_required' });

    await t.run('campaign.addPlatform', { campaignId: id, platform: 'meta', budgetCents: 3000 }, t.ai);
    await expect(t.run('campaign.addPlatform', { campaignId: id, platform: 'meta', budgetCents: 3000 })).rejects.toThrow(/bereits/);
    const [c] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c).toMatchObject({ platforms: ['google', 'meta'], budgetSplit: { google: 5000, meta: 3000 }, budgetAmountCents: 8000 });
    const [meta] = await t.tx((x) => x.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, id), eq(campaignPlatforms.platform, 'meta'))));
    expect(meta).toMatchObject({ status: 'draft', budgetCents: 3000, externalCampaignId: null });

    await expect(t.run('campaign.proposeChange', { campaignId: id, split: { google: 5000, meta: 4000 } })).rejects.toThrow(/ergibt nicht das Gesamtbudget/);
    const p = await t.run<{ approvalId: string; snapshotHash: string; snapshot: any }>('campaign.proposeChange', { campaignId: id, amountCents: 9000, split: { google: 5000, meta: 4000 } });
    expect(p.data.snapshot.platforms).toEqual([
      { platform: 'google', published: true, mode: 'sandbox', beforeCents: 5000, afterCents: 5000 },
      { platform: 'meta', published: false, mode: 'internal', beforeCents: 3000, afterCents: 4000 },
    ]);
    await t.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true });
    await drain(t.tenantId);
    const o = await t.tx((x) => campaignChangeOverview(x, id));
    expect(o.history[0]).toMatchObject({ status: 'applied', results: { google: { status: 'applied' }, meta: { status: 'applied', mode: 'internal' } } });
    const [after] = await t.tx((x) => x.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(after).toMatchObject({ budgetAmountCents: 9000, budgetSplit: { google: 5000, meta: 4000 } });
  });
});
