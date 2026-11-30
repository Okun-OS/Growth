/**
 * Google Ads live (I02, I38, API01, API04, P29–P34) gegen einen lokalen Nachbau von Google OAuth und der Google Ads
 * API – keine echten Zugänge: Anmeldung mit Offline-Zugriff, Konten inkl. Verwaltungskonto, Veröffentlichung nur mit
 * Freischaltung, Lead-Formular-Lead mit Zuordnung zu Kampagne und Anzeige, Trennen mit Widerruf.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { campaignPlatforms, featureFlagAssignments, featureFlags, integrationConnections, integrationResources, jobs, leads, withTenant } from '@okun/db';
import { SandboxPayments } from '@okun/integrations';
import { buildJobHandlers, createCore, googleLeadWebhookKey, JobWorker, loadConfig, readOauthState, receiveGoogleLeadWebhook, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { FAKE_GOOGLE, startFakeGoogleAds, type FakeGoogleAds } from '../../integrations/test/fake-google-ads.js';

let fake: FakeGoogleAds;
let deps: CoreDeps;

beforeAll(async () => {
  fake = await startFakeGoogleAds();
  deps = createCore(
    loadConfig({
      ...process.env,
      GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE.clientId,
      GOOGLE_OAUTH_CLIENT_SECRET: FAKE_GOOGLE.clientSecret,
      GOOGLE_ADS_API_VERSION: FAKE_GOOGLE.version,
      GOOGLE_ADS_API_BASE_URL: fake.url,
      GOOGLE_OAUTH_AUTH_URL: 'https://accounts.google.test/o/oauth2/v2/auth',
      GOOGLE_OAUTH_TOKEN_URL: `${fake.url}/token`,
    }),
    { log: silentLogger },
  );
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  return { ...u, actor, run };
}

async function drain(tenantId: string, rounds = 10) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test-google', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < rounds; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
  }
}

describe('Google-Ads-Anmeldung', () => {
  it('state an Unternehmen und Person gebunden; Konten mit Verwaltungskonto; Zugangsdaten verschlüsselt', async () => {
    const t = await setup();
    const start = await t.run<{ url: string }>('integration.startLiveConnect', { provider: 'google_ads' });
    const url = new URL(start.data.url);
    expect(url.origin).toBe('https://accounts.google.test');
    expect(url.searchParams.get('redirect_uri')).toBe(`${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/integrations/google_ads/callback`);
    expect(readOauthState(deps, url.searchParams.get('state')!)).toEqual({ tenantId: t.tenantId, userId: t.userId, provider: 'google_ads' });

    const r = await t.run<{ ok: boolean; adAccounts: number; warnings: string[] }>('integration.completeLiveConnect', { provider: 'google_ads', code: 'gueltiger-code' });
    expect(r.data).toMatchObject({ ok: true, adAccounts: 2 });
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(conn).toMatchObject({ provider: 'google_ads', mode: 'live', status: 'connected' });
    expect(conn!.credentialsEncrypted).not.toContain(FAKE_GOOGLE.refreshToken);
    expect(JSON.parse(deps.crypto.decrypt(conn!.credentialsEncrypted!))).toEqual({ refreshToken: FAKE_GOOGLE.refreshToken });
    const res = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationResources));
    expect(res.find((x) => x.selected)!.externalId).toBe('1112223333');
    expect(res.find((x) => x.externalId === '4445556666')!.capabilities).toMatchObject({ loginCustomerId: '9998887777' });

    const fail = await t.run<{ ok: boolean; reason: string }>('integration.completeLiveConnect', { provider: 'google_ads', code: 'ohne-refresh' });
    expect(fail.data).toMatchObject({ ok: false, reason: 'refresh_token_missing' });
  });
});

describe('Live-Veröffentlichung bei Google', () => {
  it('Suchkampagne mit Lead-Formular; eingehender Lead wird Kampagne und Anzeige zugeordnet; Trennen widerruft den Zugriff', async () => {
    const t = await setup();
    await t.run('integration.completeLiveConnect', { provider: 'google_ads', code: 'gueltiger-code' });
    await t.run('billing.saveDetails', { companyName: 'Sommer Solar GmbH', street: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' });
    const tariff = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
    (deps.external.payments as SandboxPayments).completeSandboxSession(tariff.data.sessionId);
    await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: tariff.data.sessionId });
    const offer = await t.run<{ id: string }>('offer.create', { name: 'Solar-Check', description: 'Kostenloser Dach-Check', activate: true });
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Solar Suche', goalType: 'leads' });
    const id = c.data.campaignId;
    await t.run('campaign.updateDraft', {
      campaignId: id,
      offerId: offer.data.id,
      audience: { decisionMakers: ['Hausbesitzer'], regions: ['Köln'] },
      platforms: ['google'],
      budget: { budgetType: 'daily', amountCents: 4000, startDate: '2099-01-10' },
      conversionPaths: [{ platform: 'google', path: 'google_lead_form' }],
      leadProcess: { consentChecked: true },
    });
    await t.run('campaign.generateStrategy', { campaignId: id });
    const [s] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
    await t.run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
    await t.run('form.saveNative', { campaignId: id, headline: 'Solar-Check', intro: 'Kostenlos prüfen, ob dein Dach passt.', contactFields: ['full_name', 'email'], questions: [{ label: 'Wem gehört das Dach?', options: ['Mir', 'Vermieter'] }], privacyUrl: 'https://sommer-solar.example/datenschutz' });
    await t.run('ad.createDraft', {
      campaignId: id,
      platform: 'google',
      name: 'Suche Solar',
      content: { headlines: ['Solar ohne Risiko', 'Kostenloser Dach-Check', 'Jetzt Angebot sichern'], descriptions: ['Wir prüfen dein Dach kostenlos.', 'Angebot in 48 Stunden.'], keywords: [{ text: 'solaranlage kosten', match: 'phrase' }], cta: 'GET_QUOTE' },
      destinationUrl: 'https://sommer-solar.example/solar',
    });

    // Ohne Freischaltung (SA29) keine echte Veröffentlichung
    await expect(t.run('campaign.requestPublish', { campaignId: id, platforms: ['google'] })).rejects.toMatchObject({ code: 'precondition_failed' });
    await deps.db.system.insert(featureFlags).values({ key: 'live_publishing_google', description: 'Echte Veröffentlichung über die Google Ads API', defaultEnabled: false }).onConflictDoNothing();
    await deps.db.system.insert(featureFlagAssignments).values({ flagKey: 'live_publishing_google', tenantId: t.tenantId, enabled: true });

    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['google'] });
    const pub = await t.run<{ sandbox: boolean }>('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    expect(pub.data.sandbox).toBe(false);
    await drain(t.tenantId);

    const ops = fake.calls.find((x) => x.path.endsWith('googleAds:mutate'))!.body.mutateOperations;
    expect(ops[0].campaignBudgetOperation.create.amountMicros).toBe('40000000');
    expect(ops[2].campaignCriterionOperation.create.location.geoTargetConstant).toBe('geoTargetConstants/1004234');
    const asset = fake.calls.find((x) => x.path.endsWith('assets:mutate'))!.body.operations[0].create.leadFormAsset;
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(asset.deliveryMethods[0].webhook).toEqual({ advertiserWebhookUrl: `${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/webhooks/google-leads/${conn!.id}`, googleSecret: googleLeadWebhookKey(deps, conn!.id), payloadSchemaVersion: '3' });
    expect(asset.businessName).toMatch(/^Testfirma /);

    const [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('in_review');
    expect(row!.externalCampaignId).toMatch(/^customers\/1112223333\/campaigns\/\d+$/);

    // Lead über das Google-Lead-Formular: numerische IDs werden Kampagne und Anzeige zugeordnet
    const adRn = [...fake.objects.values()].find((o) => o.kind === 'ad')!.resourceName;
    const campaignNumeric = row!.externalCampaignId!.split('/').pop()!;
    const res = await receiveGoogleLeadWebhook(deps, conn!.id, {
      lead_id: `lead-${Date.now()}`,
      campaign_id: Number(campaignNumeric),
      creative_id: Number(adRn.split('~').pop()),
      google_key: googleLeadWebhookKey(deps, conn!.id),
      user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Erika Beispiel' }, { column_id: 'EMAIL', string_value: 'erika@example.test' }],
    });
    expect(res).toMatchObject({ duplicate: false });
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.campaignId, id)));
    expect(lead).toBeTruthy();
    expect(lead!.adId).not.toBeNull();

    fake.state.adApproval = 'APPROVED';
    await t.run('campaign.syncStatus', { campaignId: id });
    await drain(t.tenantId);
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(after!.status).toBe('active');

    await t.run('integration.disconnect', { connectionId: conn!.id, confirm: true });
    expect(fake.state.revoked).toEqual([FAKE_GOOGLE.refreshToken]);
  });
});
