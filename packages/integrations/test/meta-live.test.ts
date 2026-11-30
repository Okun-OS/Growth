/**
 * Meta-Live-Adapter gegen einen lokalen Nachbau der Graph API (keine echten Zugänge, keine Kosten):
 * Anmeldung (Facebook Login for Business), Kontenübernahme, Lead-Webhook-Abo, Veröffentlichung in Einzelschritten,
 * Abgleich nach Zeitüberschreitung, Status, Kennzahlen, Startprüfung und Fehlerabbildung.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ExternalServiceError, MetaAdsPublisher, MetaConnector, MetaGraph, MetaGraphLeadRetrieval, metaDeliveryStatus, metaLeadForm, parseSignedRequest, zonedIso, type AdsConnectionContext, type PublishStepSpec } from '../src/index.js';
import { FAKE_META, FAKE_SYSTEM_TOKEN, signedRequest, startFakeMetaGraph, type FakeMetaGraph } from './fake-meta-graph.js';

let fake: FakeMetaGraph;
let graph: MetaGraph;

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  graph = new MetaGraph({ appId: FAKE_META.appId, appSecret: FAKE_META.appSecret, version: FAKE_META.version, graphBase: fake.url, dialogBase: 'https://www.facebook.test' });
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const ctx = (over: Partial<AdsConnectionContext> = {}): AdsConnectionContext => ({
  connectionId: 'conn-1',
  mode: 'live',
  accessToken: FAKE_SYSTEM_TOKEN,
  adAccountId: 'act_111',
  pageId: '9001',
  instagramActorId: '17841400000000001',
  currency: 'EUR',
  timezone: 'Europe/Berlin',
  loadAsset: async (id) => (id === 'asset-1' ? { data: PNG, mimeType: 'image/png', filename: 'motiv.png' } : null),
  ...over,
});

const FORM = {
  steps: [
    { kind: 'questions', title: 'Fragen', questions: [{ id: 'q1', type: 'single_choice', label: 'Wie viele Mitarbeitende?', required: true, key: 'mitarbeitende', options: [{ id: 'o1', label: '1–10' }, { id: 'o2', label: '11–50' }] }] },
    { kind: 'contact', title: 'Kontakt', questions: [{ id: 'c1', type: 'contact', contactField: 'full_name', label: 'Name', key: 'name' }, { id: 'c2', type: 'contact', contactField: 'email', label: 'E-Mail', key: 'email' }] },
  ],
  rules: [],
  endings: [{ key: 'default', title: 'Danke!', text: 'Wir melden uns innerhalb eines Werktags.', ctaLabel: 'Zur Website', ctaUrl: 'https://sommer-solar.example/danke' }],
  settings: { privacyUrl: 'https://sommer-solar.example/datenschutz' },
};

function steps(destination: 'instant_form' | 'website' = 'instant_form'): PublishStepSpec[] {
  const L = (k: string) => `okun-abcd1234-meta-${k}`;
  const native = destination === 'instant_form';
  return [
    { key: 'campaign', kind: 'campaign', idempotencyLabel: L('campaign'), payload: { name: 'Solar Neukunden', objective: native ? 'OUTCOME_LEADS' : 'OUTCOME_TRAFFIC', specialAdCategories: [] }, dependsOn: [] },
    { key: 'adset', kind: 'adset', idempotencyLabel: L('adset'), payload: { name: 'Solar Neukunden – Zielgruppe', destination, budget: { type: 'daily', amountCents: 5000, start: '2099-01-10', end: null }, geo: ['Deutschland', 'Köln'], advertiserName: 'Sommer Solar GmbH' }, dependsOn: ['campaign'] },
    ...(native ? [{ key: 'lead_form', kind: 'lead_form' as const, idempotencyLabel: L('form-r1'), payload: { name: 'Solar-Check', definition: FORM }, dependsOn: [] }] : []),
    { key: 'image_asset:a1:r1', kind: 'image_asset', idempotencyLabel: L('img-a1-r1'), payload: { assetId: 'asset-1' }, dependsOn: [] },
    { key: 'creative:a1:r1', kind: 'creative', idempotencyLabel: L('cr-a1-r1'), payload: { name: 'Motiv A', content: { headlines: ['Solar ohne Risiko'], descriptions: ['Kostenloser Check'], primaryText: 'Jetzt Dach prüfen lassen.', cta: native ? 'SIGN_UP' : 'LEARN_MORE' }, destination: native ? 'meta_instant_form' : 'landing_page', destinationUrl: native ? null : 'https://seiten.example/solar?oa=a1', imageStep: 'image_asset:a1:r1' }, dependsOn: ['image_asset:a1:r1'] },
    { key: 'ad:a1:r1', kind: 'ad', idempotencyLabel: L('ad-a1-r1'), payload: { name: 'Motiv A', creativeStep: 'creative:a1:r1' }, dependsOn: ['adset', 'creative:a1:r1'] },
    { key: 'activate', kind: 'activate', idempotencyLabel: L('activate'), payload: {}, dependsOn: ['campaign'] },
  ];
}

async function publishAll(pub: MetaAdsPublisher, list: PublishStepSpec[], c = ctx()) {
  const refs: Record<string, string> = {};
  for (const s of list) refs[s.key] = (await pub.executeStep(c, s, refs)).externalId;
  return refs;
}

describe('Anmeldung mit Facebook Login for Business', () => {
  it('Anmeldeadresse enthält Konfigurations-ID, state und Rückleitung', () => {
    const url = new URL(new MetaConnector(graph, FAKE_META.configId).authorizeUrl({ redirectUri: 'https://okun-growth.com/api/integrations/meta_ads/callback', state: 'abc.123.sig' }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.test/v27.0/dialog/oauth');
    expect(url.searchParams.get('config_id')).toBe(FAKE_META.configId);
    expect(url.searchParams.get('client_id')).toBe(FAKE_META.appId);
    expect(url.searchParams.get('state')).toBe('abc.123.sig');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe('https://okun-growth.com/api/integrations/meta_ads/callback');
  });

  it('Code-Tausch, Konten, Seiten mit Instagram, Lead-Webhook-Abo per Seiten-Schlüssel; appsecret_proof bei jedem Aufruf', async () => {
    const r = await new MetaConnector(graph, FAKE_META.configId).complete({ code: 'gueltiger-code', redirectUri: 'https://okun-growth.com/api/integrations/meta_ads/callback' });
    expect(r.credentials).toEqual({ accessToken: FAKE_SYSTEM_TOKEN });
    expect(r.externalAccountId).toBe('su_100');
    expect(r.external).toEqual({ businessId: '880000111' });
    expect(r.warnings).toEqual([]);
    const byType = (t: string) => r.resources.filter((x) => x.resourceType === t);
    expect(byType('meta_ad_account').map((a) => [a.externalId, a.paymentStatus, a.permissionsOk])).toEqual([
      ['act_111', 'ok', true],
      ['act_222', 'failed', false],
    ]);
    expect(byType('meta_page')[0]).toMatchObject({ externalId: '9001', permissionsOk: true, capabilities: { leadgenSubscribed: true } });
    expect(byType('instagram_account')[0]).toMatchObject({ externalId: '17841400000000001', name: '@sommersolar', capabilities: { pageId: '9001' } });
    const sub = fake.calls.find((c) => c.path === '9001/subscribed_apps')!;
    expect(sub.params).toMatchObject({ subscribed_fields: 'leadgen', access_token: 'PAGE_TOKEN_TEST' });
    // Seiten-Schlüssel kommt direkt aus der Seitenliste (kein zusätzlicher Abruf nötig)
    expect(fake.calls.some((c) => c.path === '9001' && c.params.fields === 'access_token')).toBe(false);
    // Jeder Aufruf mit Nutzer-/Seiten-Token trägt einen gültigen appsecret_proof (sonst lehnt der Nachbau ab)
    expect(fake.calls.filter((c) => c.params.access_token && !c.params.access_token.includes('|')).every((c) => c.params.appsecret_proof?.length === 64)).toBe(true);
  });

  it('abgelaufener Code → verständlicher, nicht wiederholbarer Fehler', async () => {
    await expect(new MetaConnector(graph, FAKE_META.configId).complete({ code: 'abgelaufen', redirectUri: 'https://x.example/cb' })).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('expired') });
  });
});

describe('Veröffentlichung (Marketing API)', () => {
  it('Sofortformular-Kampagne: pausiert anlegen, DSA-Angaben, Orte, Formular über Seiten-Schlüssel, Bild-Upload, Creative, Anzeige, Aktivierung', async () => {
    const pub = new MetaAdsPublisher(graph);
    const refs = await publishAll(pub, steps());
    const call = (path: string) => fake.calls.find((c) => c.method === 'POST' && c.path === path)!.params;

    const campaign = call('act_111/campaigns');
    expect(campaign).toMatchObject({ objective: 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: '[]', is_adset_budget_sharing_enabled: 'false' });
    expect(campaign.name).toBe('Solar Neukunden [okun-abcd1234-meta-campaign]');

    const adset = call('act_111/adsets');
    expect(adset).toMatchObject({ campaign_id: refs.campaign, optimization_goal: 'LEAD_GENERATION', billing_event: 'IMPRESSIONS', destination_type: 'ON_AD', daily_budget: '5000', dsa_beneficiary: 'Sommer Solar GmbH', dsa_payor: 'Sommer Solar GmbH' });
    expect(JSON.parse(adset.promoted_object!)).toEqual({ page_id: '9001' });
    expect(adset.start_time).toBe('2099-01-10T00:00:00+01:00');
    expect(adset.end_time).toBeUndefined();
    expect(JSON.parse(adset.targeting!)).toEqual({ geo_locations: { countries: ['DE'], cities: [{ key: '531587', radius: 25, distance_unit: 'kilometer' }] }, age_min: 18, targeting_automation: { advantage_audience: 0 } });

    const form = call('9001/leadgen_forms');
    expect(form.access_token).toBe('PAGE_TOKEN_TEST');
    expect(JSON.parse(form.questions!)).toEqual([
      { type: 'CUSTOM', key: 'mitarbeitende', label: 'Wie viele Mitarbeitende?', options: [{ value: '1–10', key: 'mitarbeitende_1' }, { value: '11–50', key: 'mitarbeitende_2' }] },
      { type: 'FULL_NAME', key: 'name' },
      { type: 'EMAIL', key: 'email' },
    ]);
    expect(JSON.parse(form.privacy_policy!)).toEqual({ url: 'https://sommer-solar.example/datenschutz', link_text: 'Datenschutzerklärung' });
    expect(form.locale).toBe('DE_DE');
    expect(JSON.parse(form.thank_you_page!)).toEqual({ title: 'Danke!', body: 'Wir melden uns innerhalb eines Werktags.', button_type: 'VIEW_WEBSITE', button_text: 'Zur Website', website_url: 'https://sommer-solar.example/danke' });

    expect(call('act_111/adimages').bytes).toBe(PNG.toString('base64'));
    expect(refs['image_asset:a1:r1']).toBe('hash_7f3a');

    const creativeCall = call('act_111/adcreatives');
    const creative = JSON.parse(creativeCall.object_story_spec!);
    // Lead-Anzeigen: als Link ist laut Meta nur https://fb.me/ zulässig
    expect(creative).toMatchObject({ page_id: '9001', instagram_user_id: '17841400000000001', link_data: { image_hash: 'hash_7f3a', link: 'https://fb.me/', message: 'Jetzt Dach prüfen lassen.', name: 'Solar ohne Risiko', description: 'Kostenloser Check', call_to_action: { type: 'SIGN_UP', value: { lead_gen_form_id: refs.lead_form } } } });
    expect(JSON.parse(creativeCall.degrees_of_freedom_spec!).creative_features_spec.image_animation).toEqual({ enroll_status: 'OPT_OUT' });

    expect(call('act_111/ads')).toMatchObject({ adset_id: refs.adset, status: 'ACTIVE', creative: JSON.stringify({ creative_id: refs['creative:a1:r1'] }) });
    expect(fake.objects.get(refs.campaign!)!.status).toBe('ACTIVE');
    expect(refs.activate).toBe(refs.campaign);
  });

  it('Website-Ziel: Traffic-Kampagne mit Link-Klicks, ohne Seitenbindung im Ziel, Link im Creative', async () => {
    const pub = new MetaAdsPublisher(graph);
    await publishAll(pub, steps('website'));
    const adset = fake.calls.find((c) => c.path === 'act_111/adsets' && c.method === 'POST')!.params;
    expect(adset).toMatchObject({ optimization_goal: 'LINK_CLICKS', destination_type: 'WEBSITE' });
    expect(adset.promoted_object).toBeUndefined();
    const creative = JSON.parse(fake.calls.find((c) => c.path === 'act_111/adcreatives')!.params.object_story_spec!);
    expect(creative.link_data).toMatchObject({ link: 'https://seiten.example/solar?oa=a1', call_to_action: { type: 'LEARN_MORE', value: { link: 'https://seiten.example/solar?oa=a1' } } });
  });

  it('nach Zeitüberschreitung wird über die Kennung im Namen abgeglichen statt doppelt angelegt', async () => {
    const pub = new MetaAdsPublisher(graph);
    const list = steps();
    const refs = await publishAll(pub, list.slice(0, 2));
    expect(await pub.findExisting(ctx(), list[0]!)).toBe(refs.campaign);
    expect(await pub.findExisting(ctx(), list[1]!)).toBe(refs.adset);
    const formRef = (await pub.executeStep(ctx(), list[2]!, refs)).externalId;
    expect(await pub.findExisting(ctx(), list[2]!)).toBe(formRef);
    expect(await pub.findExisting(ctx(), { ...list[0]!, idempotencyLabel: 'okun-anders-meta-campaign' })).toBeNull();
    expect(await pub.findExisting(ctx(), list.find((s) => s.kind === 'image_asset')!)).toBeNull();
  });

  it('Status: in Prüfung → aktiv; Ablehnung mit Begründung; Kennzahlen in Cent je Anzeige', async () => {
    const pub = new MetaAdsPublisher(graph);
    const refs = await publishAll(pub, steps());
    const adId = refs['ad:a1:r1']!;
    let snap = await pub.fetchStatus(ctx(), refs.campaign!, [adId]);
    expect(snap.campaignStatus).toBe('in_review');
    expect(snap.ads[adId]!.status).toBe('in_review');
    fake.adStatus = 'ACTIVE';
    snap = await pub.fetchStatus(ctx(), refs.campaign!, [adId]);
    expect(snap.campaignStatus).toBe('active');
    fake.adStatus = 'DISAPPROVED';
    snap = await pub.fetchStatus(ctx(), refs.campaign!, [adId]);
    expect(snap).toMatchObject({ campaignStatus: 'rejected', ads: { [adId]: { status: 'rejected', reviewFeedback: 'Unzulässige Aussage' } } });
    const metrics = await pub.fetchMetrics(ctx(), refs.campaign!, '2026-11-22', '2026-11-29');
    expect(metrics).toEqual([{ date: '2026-11-28', externalAdId: adId, impressions: 1000, clicks: 25, spendCents: 1234, leads: 3 }]);
    const insights = fake.calls.find((c) => c.path.endsWith('/insights'))!.params;
    expect(JSON.parse(insights.time_range!)).toEqual({ since: '2026-11-22', until: '2026-11-29' });
    expect(insights).toMatchObject({ level: 'ad', time_increment: '1' });
  });

  it('Pausieren, Budget und Laufzeit ändern die Anzeigengruppe bzw. Kampagne', async () => {
    const pub = new MetaAdsPublisher(graph);
    const refs = await publishAll(pub, steps());
    await pub.setDelivery(ctx(), refs.campaign!, 'campaign', 'paused');
    expect(fake.objects.get(refs.campaign!)!.status).toBe('PAUSED');
    const target = { externalCampaignId: refs.campaign!, externalIds: { adset: refs.adset! } };
    await pub.updateBudget(ctx(), target, { type: 'daily', amountCents: 7500 });
    expect(fake.objects.get(refs.adset!)!.params.daily_budget).toBe('7500');
    await pub.updateSchedule(ctx(), target, { endDate: '2099-07-31' });
    expect(fake.objects.get(refs.adset!)!.params.end_time).toBe('2099-07-31T23:59:59+02:00');
    await expect(pub.updateBudget(ctx(), { externalCampaignId: refs.campaign!, externalIds: {} }, { type: 'daily', amountCents: 1 })).rejects.toMatchObject({ code: 'adset_missing', retryable: false });
  });

  it('Startprüfung: Kontostatus, Fremdwährung, unbekannte Region, fehlender Unternehmensname, Formularfunktionen', async () => {
    const pub = new MetaAdsPublisher(graph);
    expect((await pub.preflight(ctx(), steps())).filter((i) => i.severity === 'blocker')).toEqual([]);
    fake.account = { currency: 'CHF', account_status: 3 };
    const codes = (await pub.preflight(ctx(), steps())).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['meta_account_status', 'meta_currency']));
    fake.reset();
    const list = steps();
    (list[1]!.payload as Record<string, unknown>).geo = ['Atlantis'];
    (list[1]!.payload as Record<string, unknown>).advertiserName = ' ';
    const multi = structuredClone(FORM);
    multi.steps[0]!.questions[0]!.type = 'multi_choice';
    (list[2]!.payload as Record<string, unknown>).definition = multi;
    const issues = await pub.preflight(ctx(), list);
    expect(issues.find((i) => i.code === 'meta_geo')!.message).toContain('Atlantis');
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(['meta_dsa', 'meta_form_multi']));
    expect((await pub.preflight(ctx({ accessToken: null }), steps()))[0]).toMatchObject({ code: 'meta_token', severity: 'blocker' });
    // Website-Ziel: ehrlicher Hinweis auf Link-Klick-Optimierung
    expect((await pub.preflight(ctx(), steps('website'))).find((i) => i.code === 'meta_link_clicks')?.severity).toBe('warning');
  });

  it('Sofortformular-Anzeigen: unzulässiger Button wird vorab gemeldet; abgelehnte Creative-Abwahl blockiert nicht', async () => {
    const pub = new MetaAdsPublisher(graph);
    const list = steps();
    const cr = list.find((s) => s.kind === 'creative')!;
    (cr.payload as { content: { cta: string } }).content.cta = 'CONTACT_US';
    expect((await pub.preflight(ctx(), list)).find((i) => i.code === 'meta_cta')?.severity).toBe('blocker');
    await expect(pub.executeStep(ctx(), cr, { 'image_asset:a1:r1': 'hash_7f3a', lead_form: 'form_1' })).rejects.toMatchObject({ code: 'cta_not_allowed' });
    (cr.payload as { content: { cta: string } }).content.cta = 'SIGN_UP';
    fake.failNext('act_111/adcreatives', { code: 100, message: 'Invalid parameter: degrees_of_freedom_spec[creative_features_spec][product_extensions]' });
    const r = await pub.executeStep(ctx(), cr, { 'image_asset:a1:r1': 'hash_7f3a', lead_form: 'form_1' });
    expect(r.externalId).toMatch(/^adcreative_/);
    const sent = fake.calls.filter((c) => c.method === 'POST' && c.path === 'act_111/adcreatives');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.params.degrees_of_freedom_spec).toBeUndefined();
  });

  it('Fehlerabbildung: Drosselung wiederholbar, ungültiger Schlüssel nicht; nicht unterstütztes Bildformat', async () => {
    const pub = new MetaAdsPublisher(graph);
    fake.failNext('act_111/campaigns', { code: 17, message: 'User request limit reached' });
    const err = await pub.executeStep(ctx(), steps()[0]!, {}).catch((e) => e as ExternalServiceError);
    expect(err).toMatchObject({ code: 'rate_limited', retryable: true });
    const expired = await pub.executeStep(ctx({ accessToken: 'abgelaufen' }), steps()[0]!, {}).catch((e) => e as ExternalServiceError);
    expect(expired).toMatchObject({ code: 'token_invalid', retryable: false });
    const gif = ctx({ loadAsset: async () => ({ data: PNG, mimeType: 'image/gif', filename: 'x.gif' }) });
    await expect(pub.executeStep(gif, steps().find((s) => s.kind === 'image_asset')!, {})).rejects.toMatchObject({ code: 'creative_format', retryable: false });
  });
});

describe('Hilfsfunktionen', () => {
  it('Lieferstatus, Zeitzonen, Formularabbildung, signed_request', () => {
    expect(metaDeliveryStatus('PENDING_REVIEW')).toBe('in_review');
    expect(metaDeliveryStatus('CAMPAIGN_PAUSED')).toBe('paused');
    expect(metaDeliveryStatus('WITH_ISSUES')).toBe('error');
    expect(zonedIso('2026-01-15', '00:00:00', 'Europe/Berlin')).toBe('2026-01-15T00:00:00+01:00');
    expect(zonedIso('2026-07-15', '23:59:59', 'Europe/Berlin')).toBe('2026-07-15T23:59:59+02:00');
    expect(metaLeadForm(FORM, 'X').thank_you_page).toMatchObject({ button_type: 'VIEW_WEBSITE', website_url: 'https://sommer-solar.example/danke' });
    const sr = signedRequest({ user_id: '42' });
    expect(parseSignedRequest(sr, FAKE_META.appSecret)).toMatchObject({ user_id: '42' });
    expect(parseSignedRequest(sr, 'falsches-geheimnis')).toBeNull();
    expect(parseSignedRequest(`${sr}x`, FAKE_META.appSecret)).toBeNull();
  });

  it('Lead-Abruf über den Graph-Client (mit appsecret_proof)', async () => {
    const lead = await new MetaGraphLeadRetrieval(graph).fetchLead(FAKE_SYSTEM_TOKEN, '777000111');
    expect(lead).toMatchObject({ id: '777000111', adId: 'ad_x', isOrganic: false, fields: [{ name: 'full_name', values: ['Erika Beispiel'] }, { name: 'email', values: ['erika@example.test'] }] });
    expect(fake.calls.at(-1)!.params.appsecret_proof).toHaveLength(64);
  });
});
