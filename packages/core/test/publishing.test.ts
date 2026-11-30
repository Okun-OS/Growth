import { describe, expect, it, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ads, campaignPlatforms, campaigns, creatives, creativeVersions, integrationConnections, jobs, publishJobs, withTenant } from '@okun/db';
import { SandboxPayments, sandboxAdsWorld } from '@okun/integrations';
import { buildJobHandlers, JobWorker, listCampaignRows, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

beforeEach(() => sandboxAdsWorld.reset());

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  return { ...u, actor, ai, run };
}

type T = Awaited<ReturnType<typeof setup>>;

/** Verarbeitet die Jobs dieses Mandanten (inkl. Folgejobs) – ohne fremde Jobs anzufassen. */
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

async function readyCampaign(t: T, platforms: ('meta' | 'google')[]) {
  // Tarif (Testmodus) und Testverbindungen
  await t.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
  for (const p of platforms) await t.run('integration.connectSandbox', { provider: p === 'meta' ? 'meta_ads' : 'google_ads' });
  const offer = await t.run<{ id: string }>('offer.create', { name: 'Vertriebsberatung', description: 'Beratung für den Mittelstand', activate: true });
  const c = await t.run<{ campaignId: string; revision: number }>('campaign.createDraft', { name: 'Neukunden', goalType: 'leads' });
  const id = c.data.campaignId;
  const split = platforms.length > 1 ? { meta: 3000, google: 2000 } : undefined;
  await t.run('campaign.updateDraft', {
    campaignId: id,
    offerId: offer.data.id,
    audience: { decisionMakers: ['Geschäftsführer'], regions: ['Deutschland'] },
    platforms,
    budget: { budgetType: 'daily', amountCents: 5000, split, startDate: '2026-12-01' },
    conversionPaths: platforms.map((p) => ({ platform: p, path: 'external_website', url: 'https://example.com/angebot' })),
    leadProcess: { consentChecked: true },
  });
  await t.run('campaign.generateStrategy', { campaignId: id });
  const [s] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
  await t.run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
  return id;
}

async function addGoogleAd(t: T, campaignId: string) {
  const r = await t.run<{ adId: string; issues: { severity: string }[] }>('ad.createDraft', {
    campaignId,
    platform: 'google',
    name: 'Suche Beratung',
    content: { headlines: ['Vertrieb digitalisieren', 'Beratung für KMU', 'Jetzt Termin sichern'], descriptions: ['Klare Prozesse statt Zettelwirtschaft.', 'Kostenloses Erstgespräch vereinbaren.'], keywords: [{ text: 'vertrieb digitalisieren', match: 'phrase' }] },
  });
  expect(r.data.issues.filter((i) => i.severity === 'blocker')).toEqual([]);
  return r.data.adId;
}

describe('Publishing Engine (P25–P34)', () => {
  it('Startprüfung blockiert ohne Anzeigen; Freigabe bindet an Entwurfsfassung; Growth AI darf nicht veröffentlichen', async () => {
    const t = await setup();
    const id = await readyCampaign(t, ['google']);
    await expect(t.run('campaign.requestPublish', { campaignId: id, platforms: ['google'] })).rejects.toMatchObject({ code: 'precondition_failed' });
    const adId = await addGoogleAd(t, id);
    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] }, t.ai);
    await expect(t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
    // Änderung nach der Prüfung → Freigabe ungültig
    await t.run('ad.update', { adId, content: { descriptions: ['Klare Prozesse statt Zettelwirtschaft.', 'Jetzt kostenloses Erstgespräch.'] } });
    await expect(t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('ein Klick → Auftrag je Plattform → Prüfung → aktiv erst nach Plattformbestätigung', async () => {
    const t = await setup();
    const id = await readyCampaign(t, ['google']);
    await addGoogleAd(t, id);
    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
    const pub = await t.run<{ jobIds: string[]; sandbox: boolean }>('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    expect(pub.data.sandbox).toBe(true);
    // Doppelte Freigabe derselben Anfrage ist nicht möglich
    await expect(t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });

    let [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('submitting');
    await drain(t.tenantId);
    [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('active');
    expect(row!.externalCampaignId).toMatch(/^sbx_gads_campaign_/);
    expect(row!.statusConfirmedAt).not.toBeNull();
    const [ad] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(ads).where(eq(ads.campaignId, id)));
    expect(ad!.status).toBe('active');
    expect(ad!.publishedRevision).toBe(ad!.revision);
    expect(sandboxAdsWorld.createCalls.filter((c) => c.kind === 'campaign')).toHaveLength(1);
    // Testveröffentlichungen werden nie als echter Live-Status ausgewiesen
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => listCampaignRows(tx));
    expect(rows.find((r) => r.id === id)!.overall).toMatchObject({ status: 'active', sandbox: true });
  });

  it('Teilfehler: Meta erfolgreich, Google-Fehler → nur Google wird wiederholt, ohne Duplikate', async () => {
    const t = await setup();
    const id = await readyCampaign(t, ['meta', 'google']);
    // Freigegebenes Creative (wie aus dem Creative Studio) für die Meta-Anzeige
    const versionId = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
      const [cr] = await tx.insert(creatives).values({ tenantId: t.tenantId, campaignId: id, name: 'Motiv A', type: 'image', format: '1:1', status: 'approved', platforms: ['meta'] }).returning();
      const [v] = await tx.insert(creativeVersions).values({ tenantId: t.tenantId, creativeId: cr!.id, versionNo: 1, copy: { headline: 'Motiv A', primaryText: '', description: '', cta: '' } as never }).returning();
      await tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
      return v!.id;
    });
    await t.run('ad.createDraft', { campaignId: id, platform: 'meta', name: 'Meta Motiv A', content: { headlines: ['Vertrieb digitalisieren'], primaryText: 'Klare Prozesse statt Zettelwirtschaft.' }, creativeVersionIds: [versionId] });
    await addGoogleAd(t, id);
    const [gconn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'google_ads')));
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.update(integrationConnections).set({ settings: { sandboxScenario: { failStep: 'responsive_search_ad', failMode: 'once', failCode: 'payment_missing' } } }).where(eq(integrationConnections.id, gconn!.id)));
    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['meta', 'google'] });
    const pub = await t.run<{ jobIds: string[] }>('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    expect(pub.data.jobIds).toHaveLength(2);
    await drain(t.tenantId);
    const jobsAfter = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(publishJobs).where(eq(publishJobs.campaignId, id)));
    const gJob = jobsAfter.find((j) => j.platform === 'google')!;
    const mJob = jobsAfter.find((j) => j.platform === 'meta')!;
    expect(mJob.status).toBe('active');
    expect(gJob.status).toBe('error');
    expect(gJob.lastError?.retryable).toBe(false);
    const metaCallsBefore = sandboxAdsWorld.createCalls.filter((c) => c.platform === 'meta').length;

    // Fehler behoben → nur Google wiederholen; erledigte Google-Schritte und Meta bleiben unverändert
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.update(integrationConnections).set({ settings: {} }).where(eq(integrationConnections.id, gconn!.id)));
    await t.run('publishing.retry', { publishJobId: gJob.id });
    await drain(t.tenantId);
    expect(sandboxAdsWorld.createCalls.filter((c) => c.platform === 'meta')).toHaveLength(metaCallsBefore);
    const g = sandboxAdsWorld.createCalls.filter((c) => c.platform === 'google');
    expect(g.filter((c) => c.kind === 'campaign')).toHaveLength(1);
    expect(g.filter((c) => c.kind === 'ad_group')).toHaveLength(1);
    expect(g.filter((c) => c.kind === 'responsive_search_ad')).toHaveLength(1);
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(rows.map((r) => r.status).sort()).toEqual(['active', 'active']);
  });

  it('Zeitüberschreitung mit unklarem Ergebnis wird abgeglichen statt doppelt angelegt', async () => {
    const t = await setup();
    const id = await readyCampaign(t, ['google']);
    await addGoogleAd(t, id);
    const [gconn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'google_ads')));
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.update(integrationConnections).set({ settings: { sandboxScenario: { ambiguousTimeoutStep: 'ad_group' } } }).where(eq(integrationConnections.id, gconn!.id)));
    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
    await t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    // Erster Lauf: Timeout → Job wird zur Wiederholung eingeplant (Backoff) – für den Test sofort fällig machen
    await drain(t.tenantId, 1);
    await deps.db.system.update(jobs).set({ runAt: new Date() }).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.status, 'queued')));
    await drain(t.tenantId);
    expect(sandboxAdsWorld.createCalls.filter((c) => c.kind === 'ad_group')).toHaveLength(1);
    const [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('active');
  });

  it('Pausieren erst nach Plattformbestätigung; Kampagne pausiert, wenn alle Plattformen pausiert sind', async () => {
    const t = await setup();
    const id = await readyCampaign(t, ['google']);
    await addGoogleAd(t, id);
    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
    await t.run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    await drain(t.tenantId);
    const res = await t.run<{ platforms: string[] }>('campaign.setDelivery', { campaignId: id, state: 'paused' });
    expect(res.summary).toContain('Bestätigung der Plattform ausstehend');
    let [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('active');
    await drain(t.tenantId);
    [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('paused');
    const [c] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(c!.status).toBe('paused');
  });
});
