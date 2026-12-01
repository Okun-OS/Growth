/**
 * Retargeting auf Meta (Stufe 1) gegen einen lokalen Nachbau der Graph API – keine echten Zugänge, keine Kosten:
 * Interaktionszielgruppe (Formular geöffnet ohne Absenden, Seite, Instagram; Absender ausgeschlossen), eigene
 * Retargeting-Anzeigengruppe mit Budgetanteil (Summe = Meta-Budget), Retargeting-Variante je Anzeige, Kennzahlen
 * getrennt nach Segment, Zielgruppengröße laut Meta, Anteil ändern, Budgetänderung, Ausschalten.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { assets, campaignPlatforms, creatives, creativeVersions, featureFlagAssignments, featureFlags, jobs, landingPages, platformMetricsDaily, ads as adsTable, withTenant } from '@okun/db';
import { SandboxPayments } from '@okun/integrations';
import { resolvePeriod } from '@okun/shared';
import { buildJobHandlers, campaignRetargeting, createCore, JobWorker, loadConfig, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { FAKE_META, startFakeMetaGraph, type FakeMetaGraph } from '../../integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(
    loadConfig({ ...process.env, META_APP_ID: FAKE_META.appId, META_APP_SECRET: FAKE_META.appSecret, META_GRAPH_VERSION: FAKE_META.version, META_LOGIN_CONFIG_ID: FAKE_META.configId, META_GRAPH_BASE_URL: fake.url, META_DIALOG_BASE_URL: 'https://www.facebook.test' }),
    { log: silentLogger },
  );
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function drain(tenantId: string, rounds = 10) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test-rt', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < rounds; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
  }
}

/** Live verbundenes Meta-Konto, Tarif, Kampagne mit Sofortformular und einer Anzeige (noch nicht veröffentlicht) */
async function liveCampaign(opts: { budgetCents?: number; path?: 'meta_instant_form' | 'external_website' } = {}) {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  await run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
  await run('billing.saveDetails', { companyName: 'Sommer Solar GmbH', street: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const tariff = await run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(tariff.data.sessionId);
  await run('billing.confirmTariff', { tariff: 'performance', sessionId: tariff.data.sessionId });
  await deps.db.system.insert(featureFlags).values({ key: 'live_publishing_meta', description: 'Echte Veröffentlichung über die Meta Marketing API', defaultEnabled: false }).onConflictDoNothing();
  await deps.db.system.insert(featureFlagAssignments).values({ flagKey: 'live_publishing_meta', tenantId: u.tenantId, enabled: true });
  const offer = await run<{ id: string }>('offer.create', { name: 'Solar-Check', description: 'Kostenloser Dach-Check', activate: true });
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Solar Retargeting', goalType: 'leads' });
  const id = c.data.campaignId;
  const path = opts.path ?? 'meta_instant_form';
  await run('campaign.updateDraft', {
    campaignId: id,
    offerId: offer.data.id,
    audience: { decisionMakers: ['Hausbesitzer'], regions: ['Deutschland'] },
    platforms: ['meta'],
    budget: { budgetType: 'daily', amountCents: opts.budgetCents ?? 5000, startDate: '2099-01-10' },
    conversionPaths: [{ platform: 'meta', path, ...(path === 'external_website' ? { url: 'https://sommer-solar.example/check' } : {}) }],
    leadProcess: { consentChecked: true },
  });
  await run('campaign.generateStrategy', { campaignId: id });
  const [s] = await tx((x) => x.query.campaignStrategies.findMany({ where: (cs, { eq: e }) => e(cs.campaignId, id) }));
  await run('campaign.acceptStrategy', { campaignId: id, strategyId: s!.id });
  if (path === 'meta_instant_form') await run('form.saveNative', { campaignId: id, headline: 'Solar-Check', contactFields: ['full_name', 'email', 'phone'], questions: [{ label: 'Wem gehört das Dach?', options: ['Mir', 'Vermieter'] }], privacyUrl: 'https://sommer-solar.example/datenschutz' });
  const versionId = await tx(async (x) => {
    const key = `tenants/${u.tenantId}/test/motiv.png`;
    await deps.storage.put(key, PNG, 'image/png');
    const [a] = await x.insert(assets).values({ tenantId: u.tenantId, kind: 'render', storageKey: key, mimeType: 'image/png', sizeBytes: PNG.length, sha256: 'test', source: 'render', scanStatus: 'clean' }).returning();
    const [cr] = await x.insert(creatives).values({ tenantId: u.tenantId, campaignId: id, name: 'Motiv A', type: 'image', format: '1:1', status: 'approved', platforms: ['meta'] }).returning();
    const [v] = await x.insert(creativeVersions).values({ tenantId: u.tenantId, creativeId: cr!.id, versionNo: 1, renderAssetId: a!.id, copy: { headline: 'Motiv A', primaryText: '', description: '', cta: '' } as never }).returning();
    await x.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
    return v!.id;
  });
  await run('ad.createDraft', { campaignId: id, platform: 'meta', name: 'Dach-Check', content: { headlines: ['Solar ohne Risiko'], primaryText: 'Jetzt Dach kostenlos prüfen lassen.', cta: path === 'meta_instant_form' ? 'SIGN_UP' : 'LEARN_MORE' }, ...(path === 'external_website' ? { destinationUrl: 'https://sommer-solar.example/check' } : {}), creativeVersionIds: [versionId] });
  const publish = async () => {
    const req = await run<{ approvalId: string; snapshotHash: string; snapshot: any }>('campaign.requestPublish', { campaignId: id, platforms: ['meta'] });
    await run('campaign.publish', { approvalId: req.data.approvalId, snapshotHash: req.data.snapshotHash, confirm: true });
    await drain(u.tenantId);
    return req.data.snapshot;
  };
  const row = async () => (await tx((x) => x.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, id), eq(campaignPlatforms.platform, 'meta')))))[0]!;
  return { ...u, id, run, tx, publish, row };
}

const posts = (path: string) => fake.calls.filter((c) => c.method === 'POST' && c.path === path);
const RT = { enabled: true, sharePercent: 20, windowDays: 30, sources: ['lead_form', 'facebook_page', 'instagram'] as const };

describe('Retargeting auf Meta', () => {
  it('eigene Anzeigengruppe mit 20 % des Budgets, Zielgruppe aus Interaktionen ohne Absender, Retargeting-Variante der Anzeige', async () => {
    const t = await liveCampaign();
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: RT });
    const snapshot = await t.publish();
    expect(snapshot.retargeting).toMatchObject({ enabled: true, sharePercent: 20 });

    // Zielgruppe: Formular geöffnet ohne Absenden, Seite, Instagram – wer abgeschickt hat, ist ausgeschlossen
    const [aud] = posts('act_111/customaudiences');
    const rule = JSON.parse(aud!.params.rule!);
    const formId = posts('9001/leadgen_forms')[0] ? [...fake.objects.values()].find((o) => o.edge === '9001/leadgen_forms')!.id : null;
    expect(rule.inclusions.rules.map((r: any) => [r.event_sources[0].type, r.filter.filters[0].value, r.retention_seconds])).toEqual([
      ['lead', 'lead_generation_dropoff', 30 * 86400],
      ['page', 'page_engaged', 30 * 86400],
      ['ig_business', 'ig_business_profile_engaged', 30 * 86400],
    ]);
    expect(rule.inclusions.rules[0].event_sources[0].id).toBe(formId);
    expect(rule.exclusions.rules[0]).toMatchObject({ event_sources: [{ id: formId, type: 'lead' }], filter: { filters: [{ value: 'lead_generation_submitted' }] } });
    expect(aud!.params.prefill).toBe('1');
    expect(aud!.params.subtype).toBeUndefined();

    // Zwei Anzeigengruppen: 40 € neue Interessenten + 10 € Retargeting = 50 € Meta-Budget
    const adsets = posts('act_111/adsets');
    expect(adsets).toHaveLength(2);
    const [main, rt] = [adsets.find((a) => !a.params.name!.includes('– Retargeting ['))!, adsets.find((a) => a.params.name!.includes('– Retargeting ['))!];
    expect([Number(main.params.daily_budget), Number(rt.params.daily_budget)]).toEqual([4000, 1000]);
    const audienceId = [...fake.objects.values()].find((o) => o.edge === 'act_111/customaudiences')!.id;
    expect(JSON.parse(rt.params.targeting!)).toMatchObject({ custom_audiences: [{ id: audienceId }], geo_locations: { countries: ['DE'] }, targeting_automation: { advantage_audience: 0 } });
    expect(JSON.parse(main.params.targeting!).custom_audiences).toBeUndefined();

    // Je Anzeige eine Retargeting-Variante mit demselben Creative
    const adPosts = posts('act_111/ads');
    expect(adPosts).toHaveLength(2);
    expect(new Set(adPosts.map((a) => JSON.parse(a.params.creative!).creative_id)).size).toBe(1);
    const row = await t.row();
    expect(row.externalIds).toMatchObject({ audience_rt: audienceId });
    expect(row.externalIds.adset_rt).toBeTruthy();
    expect(row.retargetingState).toMatchObject({ enabled: true, sharePercent: 20, mainCents: 4000, retargetingCents: 1000 });
    const [ad] = await t.tx((x) => x.select().from(adsTable).where(eq(adsTable.campaignId, t.id)));
    expect(ad!.externalIds.ad_rt).toBeTruthy();
    expect(ad!.externalIds.ad_rt).not.toBe(ad!.externalIds.ad);

    // Abgleich: Kennzahlen getrennt nach Segment, Zielgruppengröße laut Meta
    fake.adStatus = 'ACTIVE';
    await t.run('campaign.syncStatus', { campaignId: t.id });
    await drain(t.tenantId);
    const metrics = await t.tx((x) => x.select().from(platformMetricsDaily).where(eq(platformMetricsDaily.campaignId, t.id)));
    expect(metrics.map((m) => [m.segment, m.adId, m.spendCents]).sort()).toEqual([
      ['prospecting', ad!.id, 1234],
      ['retargeting', ad!.id, 1234],
    ]);
    const after = await t.row();
    expect(after.retargetingState!.audience).toMatchObject({ sizeLower: 1200, sizeUpper: 1400, status: 'ready' });
    const period = resolvePeriod('custom', 'Europe/Berlin', { from: '2026-11-01', to: '2026-11-30' });
    const summary = await t.tx((x) => campaignRetargeting(x, t.id, period));
    expect(summary).toMatchObject({ available: true, pending: false, metrics: { spendCents: 1234, impressions: 1000, clicks: 25, platformLeads: 3 } });
  });

  it('Anteil ändern ohne neue Anzeigen: nur Budgets angepasst; Budgetänderung teilt auf; Ausschalten pausiert und gibt volles Budget zurück', async () => {
    const t = await liveCampaign();
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: RT });
    await t.publish();
    const before = await t.row();
    const audienceCreates = posts('act_111/customaudiences').length;

    // 30 % statt 20 %: nur Budget-Updates, keine neue Zielgruppe/Anzeigengruppe/Anzeige
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: { ...RT, sharePercent: 30 } });
    fake.calls.length = 0;
    const snap = await t.publish();
    expect(snap.platforms[0].ads).toHaveLength(0);
    expect(posts('act_111/customaudiences')).toHaveLength(0);
    expect(posts('act_111/adsets')).toHaveLength(0);
    expect(posts('act_111/ads')).toHaveLength(0);
    expect(posts(before.externalIds.adset!)[0]!.params.daily_budget).toBe('3500');
    expect(posts(before.externalIds.adset_rt!)[0]!.params).toMatchObject({ daily_budget: '1500', status: 'ACTIVE' });
    expect((await t.row()).retargetingState).toMatchObject({ sharePercent: 30, mainCents: 3500, retargetingCents: 1500 });
    expect(audienceCreates).toBe(1);

    // Zeitfenster ändern: bestehende Zielgruppe erhält die neue Regel (keine zweite Zielgruppe)
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: { ...RT, sharePercent: 30, windowDays: 90, sources: ['facebook_page'] } });
    fake.calls.length = 0;
    await t.publish();
    expect(posts('act_111/customaudiences')).toHaveLength(0);
    const ruleUpdate = posts(before.externalIds.audience_rt!)[0]!;
    expect(JSON.parse(ruleUpdate.params.rule!).inclusions.rules.map((r: any) => [r.event_sources[0].type, r.retention_seconds])).toEqual([['page', 90 * 86400]]);

    // Budgetänderung (Änderungsvorschlag): Meta-Budget 80 € → 56 € + 24 €
    const p = await t.run<{ approvalId: string; snapshotHash: string }>('campaign.proposeChange', { campaignId: t.id, amountCents: 8000 });
    fake.calls.length = 0;
    await t.run('campaign.approveChange', { approvalId: p.data.approvalId, snapshotHash: p.data.snapshotHash, confirm: true });
    await drain(t.tenantId);
    expect(posts(before.externalIds.adset!)[0]!.params.daily_budget).toBe('5600');
    expect(posts(before.externalIds.adset_rt!)[0]!.params.daily_budget).toBe('2400');
    expect((await t.row()).retargetingState).toMatchObject({ mainCents: 5600, retargetingCents: 2400 });

    // Ausschalten: Retargeting-Anzeigengruppe pausiert, volles Budget an die Neukunden-Anzeigengruppe, Kampagne nicht neu aktiviert
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: { ...RT, enabled: false } });
    fake.calls.length = 0;
    await t.publish();
    expect(posts(before.externalIds.adset_rt!)[0]!.params.status).toBe('PAUSED');
    expect(posts(before.externalIds.adset!)[0]!.params.daily_budget).toBe('8000');
    expect(posts(before.externalIds.campaign!)).toHaveLength(0);
    expect((await t.row()).retargetingState).toMatchObject({ enabled: false });
    await expect(t.run('campaign.requestPublish', { campaignId: t.id, platforms: ['meta'] })).rejects.toThrow(/Keine neuen oder geänderten Anzeigen/);
  });

  it('Retargeting nachträglich für laufende Kampagne: bestehende Anzeige erhält eine Variante mit ihrem Creative', async () => {
    const t = await liveCampaign();
    await t.publish();
    expect(posts('act_111/adsets')).toHaveLength(1);
    const before = await t.row();
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: RT });
    fake.calls.length = 0;
    await t.publish();
    expect(posts('act_111/customaudiences')).toHaveLength(1);
    expect(posts('act_111/adsets')).toHaveLength(1);
    expect(posts(before.externalIds.adset!)[0]!.params.daily_budget).toBe('4000');
    const [ad] = await t.tx((x) => x.select().from(adsTable).where(eq(adsTable.campaignId, t.id)));
    const rtAd = posts('act_111/ads')[0]!;
    // Creative der laufenden Anzeige übernommen
    const sourceCreative = JSON.parse(fake.objects.get(ad!.externalIds.ad!)!.params.creative!).creative_id;
    expect(JSON.parse(rtAd.params.creative!).creative_id).toBe(sourceCreative);
    expect(ad!.externalIds.ad_rt).toBeTruthy();
  });

  it('Startprüfung: zu kleiner Anteil blockiert; fehlende Nutzungsbedingungen blockieren mit Link; ohne Sofortformular kein Ausschluss möglich', async () => {
    const t = await liveCampaign({ budgetCents: 800 });
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: { ...RT, sharePercent: 10 } });
    await expect(t.run('campaign.requestPublish', { campaignId: t.id, platforms: ['meta'] })).rejects.toThrow(/mindestens 1,00 €/);

    const w = await liveCampaign({ path: 'external_website' });
    fake.customAudienceTos = false;
    await w.run('campaign.updateDraft', { campaignId: w.id, retargeting: RT });
    const err = await w.run('campaign.requestPublish', { campaignId: w.id, platforms: ['meta'] }).catch((e) => e);
    expect(err.message).toMatch(/Nutzungsbedingungen für Custom Audiences/);
    expect(err.message).toContain('customaudiences/tos/?act=111');
    fake.customAudienceTos = true;
    const req = await w.run<{ warnings: { code: string; message: string }[] }>('campaign.requestPublish', { campaignId: w.id, platforms: ['meta'] });
    expect(req.data.warnings.map((x) => x.code)).toEqual(expect.arrayContaining(['meta_rt_form', 'rt_info']));
  });

  it('Website-Besucher: mit Meta-Pixel fließen Besucher der Landingpage ein, Anfragen per Pixel ausgeschlossen', async () => {
    const t = await liveCampaign();
    await t.run('tracking.save', { enabled: true, metaPixelId: '123456789012345', googleTagId: null });
    const p = await t.run<{ pageId: string; slug: string }>('page.create', { campaignId: t.id, pageType: 'landing', name: 'Solar-Check Seite' });
    // Als veröffentlicht markieren (die Veröffentlichung selbst testen die Seiten-Tests)
    await t.tx((x) => x.update(landingPages).set({ status: 'published' }).where(eq(landingPages.id, p.data.pageId)));
    const [tenant] = await t.tx((x) => x.query.tenants.findMany());
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: { ...RT, sources: ['website', 'facebook_page'] } });
    await t.publish();
    const rule = JSON.parse(posts('act_111/customaudiences')[0]!.params.rule!);
    const pixelRule = rule.inclusions.rules.find((r: any) => r.event_sources[0].type === 'pixel');
    expect(pixelRule.event_sources[0].id).toBe('123456789012345');
    expect(pixelRule.filter.filters.map((f: any) => f.value)).toContain(`/p/${tenant!.slug}/${p.data.slug}`);
    expect(rule.exclusions.rules.map((r: any) => [r.event_sources[0].type, r.filter.filters[0].value])).toEqual(expect.arrayContaining([['pixel', 'Lead'], ['lead', 'lead_generation_submitted']]));
  });

  it('Kundenliste (Werbe-Einwilligung) wird von neuen Anzeigengruppen ausgeschlossen – abschaltbar', async () => {
    const t = await liveCampaign();
    const list = await t.run<{ listId: string }>('customerList.enable', { platform: 'meta' });
    const listAudience = [...fake.objects.values()].find((o) => o.edge === 'act_111/customaudiences')!.id;
    await t.run('campaign.updateDraft', { campaignId: t.id, retargeting: RT });
    const req = await t.run<{ warnings: { code: string }[] }>('campaign.requestPublish', { campaignId: t.id, platforms: ['meta'] });
    expect(req.data.warnings.map((w) => w.code)).toContain('customer_list_exclusion');
    await t.publish();
    for (const a of posts('act_111/adsets')) expect(JSON.parse(a.params.targeting!).excluded_custom_audiences).toEqual([{ id: listAudience }]);

    // Ausgeschaltet: neue Anzeigengruppen ohne Ausschluss
    const t2 = await liveCampaign();
    const list2 = await t2.run<{ listId: string }>('customerList.enable', { platform: 'meta' });
    await t2.run('customerList.update', { listId: list2.data.listId, excludeFromAds: false });
    fake.calls.length = 0;
    await t2.publish();
    expect(JSON.parse(posts('act_111/adsets')[0]!.params.targeting!).excluded_custom_audiences).toBeUndefined();
    expect(list.data.listId).not.toBe(list2.data.listId);
  });

  it('Retargeting nur mit Meta; Kopie übernimmt die Einstellung', async () => {
    const u = await createUserWithTenant(deps);
    const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: { type: 'user', userId: u.userId, role: 'owner' }, name, input });
    const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Nur Google', goalType: 'leads', platforms: ['google'] });
    await expect(run('campaign.updateDraft', { campaignId: c.data.campaignId, retargeting: RT })).rejects.toMatchObject({ code: 'validation' });
    await run('campaign.updateDraft', { campaignId: c.data.campaignId, platforms: ['meta'], retargeting: RT });
    const copy = await run<{ campaignId: string }>('campaign.duplicate', { campaignId: c.data.campaignId });
    const rows = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.query.campaigns.findMany());
    expect(rows.find((r) => r.id === copy.data.campaignId)!.retargeting).toMatchObject({ enabled: true, sharePercent: 20 });
  });
});
