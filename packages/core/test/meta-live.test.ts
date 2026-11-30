/**
 * Meta live (I02, I38, API01, API02, P29–P34) gegen einen lokalen Nachbau der Graph API – keine echten Zugänge:
 * signierter state, Kontenübernahme mit verschlüsselten Zugangsdaten, Auswahl je Art, Mandantentrennung,
 * echte Veröffentlichung nur mit Freischaltung (Feature-Flag), Status und Kennzahlen aus der Plattform,
 * Deautorisierung durch Meta.
 */
import { createHmac, randomInt } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { assets, campaignPlatforms, creatives, creativeVersions, featureFlagAssignments, featureFlags, inboundWebhookEvents, integrationConnections, integrationLogs, integrationResources, jobs, notifications, platformMetricsDaily, withTenant } from '@okun/db';
import { SandboxPayments } from '@okun/integrations';
import { buildJobHandlers, createCore, enqueueJob, handleMetaDeauthorization, JobWorker, loadConfig, readOauthState, receiveMetaLeadgenWebhook, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { FAKE_META, FAKE_SYSTEM_TOKEN, signedRequest, startFakeMetaGraph, type FakeMetaGraph } from '../../integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(
    loadConfig({
      ...process.env,
      META_APP_ID: FAKE_META.appId,
      META_APP_SECRET: FAKE_META.appSecret,
      META_GRAPH_VERSION: FAKE_META.version,
      META_LOGIN_CONFIG_ID: FAKE_META.configId,
      META_GRAPH_BASE_URL: fake.url,
      META_DIALOG_BASE_URL: 'https://www.facebook.test',
    }),
    { log: silentLogger },
  );
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor, tenantId = u.tenantId) => runAction<T>(deps, deps.registry, { tenantId, actor: a, name, input });
  return { ...u, actor, run };
}

async function drain(tenantId: string, rounds = 10) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test-meta', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < rounds; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
  }
}

const resourcesOf = (tenantId: string) => withTenant(deps.db.app, { tenantId }, (tx) => tx.select().from(integrationResources));

describe('Meta-Anmeldung (Facebook Login for Business)', () => {
  it('signierter, befristeter state; Konten werden übernommen, Zugangsdaten verschlüsselt, je Art eine Auswahl', async () => {
    const t = await setup();
    const start = await t.run<{ url: string }>('integration.startLiveConnect', { provider: 'meta_ads' });
    const url = new URL(start.data.url);
    expect(url.searchParams.get('config_id')).toBe(FAKE_META.configId);
    expect(url.searchParams.get('redirect_uri')).toBe(`${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/integrations/meta_ads/callback`);
    const state = url.searchParams.get('state')!;
    expect(readOauthState(deps, state)).toEqual({ tenantId: t.tenantId, userId: t.userId, provider: 'meta_ads' });
    // Manipuliert bzw. abgelaufen → ungültig
    expect(readOauthState(deps, state.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')))).toBeNull();
    const payload = state.split('.')[0]!;
    expect(readOauthState(deps, `${payload}.${deps.crypto.sign(`oauth:${payload}`, Math.floor(Date.now() / 1000) - 1)}`)).toBeNull();

    const r = await t.run<{ ok: boolean; adAccounts: number; pages: number; instagram: number }>('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    expect(r.data).toMatchObject({ ok: true, adAccounts: 2, pages: 1, instagram: 1 });
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'meta_ads')));
    expect(conn).toMatchObject({ mode: 'live', status: 'connected', externalAccountId: 'su_100', connectedBy: t.userId });
    expect(conn!.credentialsEncrypted).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(JSON.parse(deps.crypto.decrypt(conn!.credentialsEncrypted!))).toEqual({ accessToken: FAKE_SYSTEM_TOKEN });
    const res = await resourcesOf(t.tenantId);
    const sel = (type: string) => res.filter((x) => x.resourceType === type && x.selected).map((x) => x.externalId);
    expect(sel('meta_ad_account')).toEqual(['act_111']); // erstes nutzbares Konto, nicht das deaktivierte
    expect(sel('meta_page')).toEqual(['9001']);
    expect(sel('instagram_account')).toEqual(['17841400000000001']);

    // Erneut anmelden: dieselbe Verbindung, keine Duplikate, eigene Auswahl bleibt
    const alt = res.find((x) => x.externalId === 'act_222')!;
    await t.run('integration.selectResource', { resourceId: alt.id });
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    const conns = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'meta_ads')));
    expect(conns).toHaveLength(1);
    const after = await resourcesOf(t.tenantId);
    expect(after).toHaveLength(4);
    expect(after.filter((x) => x.resourceType === 'meta_ad_account' && x.selected).map((x) => x.externalId)).toEqual(['act_222']);
  });

  it('Ablehnung durch Meta wird protokolliert statt verschluckt; keine Verbindung entsteht', async () => {
    const t = await setup();
    const r = await t.run<{ ok: boolean; message: string }>('integration.completeLiveConnect', { provider: 'meta_ads', code: 'abgelaufen' });
    expect(r.data.ok).toBe(false);
    expect(r.data.message).toContain('expired');
    const logs = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationLogs).where(eq(integrationLogs.provider, 'meta_ads')));
    expect(logs.find((l) => l.action === 'connect')).toMatchObject({ status: 'failure', level: 'error' });
    expect(await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections))).toHaveLength(0);
  });

  it('Mandantentrennung: fremde Konten sind weder sichtbar noch auswählbar; Growth AI darf nicht verbinden', async () => {
    const a = await setup();
    const b = await setup();
    await a.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    const foreign = (await resourcesOf(a.tenantId))[0]!;
    expect(await resourcesOf(b.tenantId)).toHaveLength(0);
    await expect(b.run('integration.selectResource', { resourceId: foreign.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(a.run('integration.startLiveConnect', { provider: 'meta_ads' }, { type: 'ai', userId: a.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(a.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' }, { type: 'user', userId: a.userId, role: 'viewer' })).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('Live-Veröffentlichung bei Meta', () => {
  it('nur mit Freischaltung; Sofortformular-Kampagne wird angelegt, geprüft, Status und Kennzahlen kommen von Meta', async () => {
    const t = await setup();
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    // Tarif (Testmodus-Zahlung) und Kampagne mit Sofortformular
    await t.run('billing.saveDetails', { companyName: 'Sommer Solar GmbH', street: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' });
    const tariff = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
    (deps.external.payments as SandboxPayments).completeSandboxSession(tariff.data.sessionId);
    await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: tariff.data.sessionId });
    const offer = await t.run<{ id: string }>('offer.create', { name: 'Solar-Check', description: 'Kostenloser Dach-Check', activate: true });
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Solar Neukunden', goalType: 'leads' });
    const id = c.data.campaignId;
    await t.run('campaign.updateDraft', {
      campaignId: id,
      offerId: offer.data.id,
      audience: { decisionMakers: ['Hausbesitzer'], regions: ['Deutschland'] },
      platforms: ['meta'],
      budget: { budgetType: 'daily', amountCents: 5000, startDate: '2099-01-10' },
      conversionPaths: [{ platform: 'meta', path: 'meta_instant_form' }],
      leadProcess: { consentChecked: true },
    });
    await t.run('campaign.generateStrategy', { campaignId: id });
    const [s] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
    await t.run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
    await t.run('form.saveNative', { campaignId: id, headline: 'Solar-Check', contactFields: ['full_name', 'email', 'phone'], questions: [{ label: 'Wem gehört das Dach?', options: ['Mir', 'Vermieter'] }], privacyUrl: 'https://sommer-solar.example/datenschutz' });
    // Freigegebenes Creative mit echter Bilddatei
    const versionId = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
      const key = `tenants/${t.tenantId}/test/motiv.png`;
      await deps.storage.put(key, PNG, 'image/png');
      const [a] = await tx.insert(assets).values({ tenantId: t.tenantId, kind: 'render', storageKey: key, mimeType: 'image/png', sizeBytes: PNG.length, sha256: 'test', source: 'render', scanStatus: 'clean' }).returning();
      const [cr] = await tx.insert(creatives).values({ tenantId: t.tenantId, campaignId: id, name: 'Motiv A', type: 'image', format: '1:1', status: 'approved', platforms: ['meta'] }).returning();
      const [v] = await tx.insert(creativeVersions).values({ tenantId: t.tenantId, creativeId: cr!.id, versionNo: 1, renderAssetId: a!.id, copy: { headline: 'Motiv A', primaryText: '', description: '', cta: '' } as never }).returning();
      await tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
      return v!.id;
    });
    await t.run('ad.createDraft', { campaignId: id, platform: 'meta', name: 'Dach-Check', content: { headlines: ['Solar ohne Risiko'], primaryText: 'Jetzt Dach kostenlos prüfen lassen.', cta: 'SIGN_UP' }, creativeVersionIds: [versionId] });

    // Ohne Freischaltung (SA29) keine echte Veröffentlichung
    await expect(t.run('campaign.requestPublish', { campaignId: id, platforms: ['meta'] })).rejects.toMatchObject({ code: 'precondition_failed' });
    await deps.db.system.insert(featureFlags).values({ key: 'live_publishing_meta', description: 'Echte Veröffentlichung über die Meta Marketing API', defaultEnabled: false }).onConflictDoNothing();
    await deps.db.system.insert(featureFlagAssignments).values({ flagKey: 'live_publishing_meta', tenantId: t.tenantId, enabled: true });

    const req = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.requestPublish', { campaignId: id, platforms: ['meta'] });
    const pub = await t.run<{ jobIds: string[]; sandbox: boolean }>('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    expect(pub.data.sandbox).toBe(false);
    await drain(t.tenantId);

    const posted = fake.calls.filter((x) => x.method === 'POST').map((x) => x.path);
    expect(posted).toEqual(expect.arrayContaining(['act_111/campaigns', 'act_111/adsets', '9001/leadgen_forms', 'act_111/adimages', 'act_111/adcreatives', 'act_111/ads']));
    const adset = fake.calls.find((x) => x.method === 'POST' && x.path === 'act_111/adsets')!.params;
    expect(adset.dsa_beneficiary).toMatch(/^Testfirma /); // ohne rechtlichen Namen im Profil: Kontoname des Unternehmens
    expect(JSON.parse(adset.targeting!).geo_locations).toEqual({ countries: ['DE'] });
    const form = JSON.parse(fake.calls.find((x) => x.path === '9001/leadgen_forms')!.params.questions!);
    expect(form.map((q: { type: string }) => q.type)).toEqual(['CUSTOM', 'FULL_NAME', 'EMAIL', 'PHONE']);
    expect(fake.calls.find((x) => x.path === 'act_111/adimages')!.params.bytes).toBe(PNG.toString('base64'));

    // Status nur aus Plattformbestätigung: Anzeige in Prüfung → „in Prüfung“, danach aktiv
    let [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row).toMatchObject({ status: 'in_review' });
    expect(row!.externalIds.adset).toBeTruthy();
    fake.adStatus = 'ACTIVE';
    await t.run('campaign.syncStatus', { campaignId: id });
    await drain(t.tenantId);
    [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, id)));
    expect(row!.status).toBe('active');
    const metrics = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(platformMetricsDaily).where(eq(platformMetricsDaily.campaignId, id)));
    expect(metrics[0]).toMatchObject({ impressions: 1000, clicks: 25, spendCents: 1234, platformLeads: 3, source: 'api' });
  });
});

/** Eindeutige Meta-Kennungen je Test (Webhooks treffen sonst Verbindungen paralleler Testdateien) */
const uniqueDigits = () => `${Date.now()}${randomInt(100000, 999999)}`;

describe('Deautorisierung und Datenlöschung durch Meta', () => {
  it('gültige signed_request trennt die Verbindung und löscht die Zugangsdaten; ungültige wird abgelehnt', async () => {
    const t = await setup();
    fake.systemUserId = `su_${uniqueDigits()}`;
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    await expect(handleMetaDeauthorization(deps, signedRequest({ user_id: fake.systemUserId }, 'falsch'), 'deauthorize')).rejects.toMatchObject({ code: 'unauthenticated' });
    const r = await handleMetaDeauthorization(deps, signedRequest({ user_id: fake.systemUserId }), 'data_deletion');
    expect(r.connections).toBe(1);
    expect(r.statusUrl).toContain('/legal/datenloeschung?code=');
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'meta_ads')));
    expect(conn).toMatchObject({ status: 'disconnected', credentialsEncrypted: null });
    const notes = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(notifications).where(eq(notifications.type, 'integration_error')));
    expect(notes.map((n) => n.title)).toContain('Meta-Verbindung getrennt');
  });
});

describe('Business-Integrations-Webhooks (Facebook Login for Business)', () => {
  const hook = (field: string, businessId: string, time: number) => {
    const body = JSON.stringify({ object: 'application', entry: [{ id: FAKE_META.appId, time, changes: [{ field, value: { business_manager_id: businessId } }] }] });
    return { body, sig: `sha256=${createHmac('sha256', FAKE_META.appSecret).update(body).digest('hex')}` };
  };

  it('geänderte Freigaben aktualisieren die Konten; Deinstallation trennt die Verbindung', async () => {
    const t = await setup();
    fake.businessId = uniqueDigits();
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect((conn!.settings as { external?: { businessId?: string } }).external?.businessId).toBe(fake.businessId);

    // Unsignierte Anfrage wird abgelehnt
    const upd = hook('business_integration_update', fake.businessId, 1);
    await expect(receiveMetaLeadgenWebhook(deps, upd.body, 'sha256=00')).rejects.toMatchObject({ code: 'unauthenticated' });
    // Freigabe geändert: Konto bei Meta inzwischen gesperrt → Aktualisierung übernimmt den Status
    fake.account = { currency: 'EUR', account_status: 3 };
    expect(await receiveMetaLeadgenWebhook(deps, upd.body, upd.sig)).toMatchObject({ refreshed: 1 });
    expect(await receiveMetaLeadgenWebhook(deps, upd.body, upd.sig)).toMatchObject({ refreshed: 0, ignored: 1 }); // doppelt zugestellt
    await drain(t.tenantId);
    const acc = (await resourcesOf(t.tenantId)).find((r) => r.externalId === 'act_111')!;
    expect(acc).toMatchObject({ paymentStatus: 'failed', permissionsOk: 0 });
    const logs = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationLogs).where(eq(integrationLogs.action, 'sync')));
    expect(logs[0]!.message).toContain('Konten aktualisiert');

    const un = hook('business_integration_uninstall', fake.businessId, 2);
    expect(await receiveMetaLeadgenWebhook(deps, un.body, un.sig)).toMatchObject({ uninstalled: 1 });
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(after).toMatchObject({ status: 'disconnected', credentialsEncrypted: null });
  });
});

describe('Abgelaufene Meta-Anmeldung', () => {
  it('Fehler 190 beim Lead-Abruf markiert die Verbindung als abgelaufen und benachrichtigt einmalig – ohne endlose Wiederholung', async () => {
    const t = await setup();
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.update(integrationConnections).set({ credentialsEncrypted: deps.crypto.encrypt(JSON.stringify({ accessToken: 'abgelaufen' })) }).where(eq(integrationConnections.id, conn!.id)));
    for (const n of [1, 2]) {
      const [ev] = await deps.db.system.insert(inboundWebhookEvents).values({ provider: 'meta_leadgen', externalEventId: `test-${uniqueDigits()}-${n}`, tenantId: t.tenantId, eventType: 'leadgen', signatureValid: true, status: 'received', payloadRedacted: {} }).returning();
      await enqueueJob(deps.db.system, 'leads.fetchMeta', { tenantId: t.tenantId, payload: { eventId: ev!.id, leadgenId: '777000111', connectionId: conn!.id } });
      await drain(t.tenantId);
    }
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(after).toMatchObject({ status: 'expired', lastError: { code: 'token_invalid' } });
    const notes = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(notifications).where(eq(notifications.type, 'integration_error')));
    expect(notes.filter((n) => n.title === 'Meta: Anmeldung abgelaufen')).toHaveLength(1);
    const failed = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'leads.fetchMeta')));
    expect(failed.every((j) => j.status === 'failed')).toBe(true);
    // Erneut anmelden stellt die Verbindung wieder her
    await t.run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
    const [again] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(again).toMatchObject({ id: conn!.id, status: 'connected', lastError: null });
  });
});
