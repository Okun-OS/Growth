/**
 * Google-Ads-Live-Adapter gegen einen lokalen Nachbau von Google OAuth und der Google Ads API (REST v26):
 * Anmeldung mit Offline-Zugriff, Konten inkl. Verwaltungskonto, Suchkampagne atomar mit Budget und Orten,
 * Anzeigengruppe, Keywords, responsive Suchanzeige, Lead-Formular mit Webhook, Abgleich, Status, Kennzahlen.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GOOGLE_ADS_SCOPE, GoogleAdsApi, GoogleAdsPublisher, GoogleConnector, googleLeadFormAsset, type AdsConnectionContext, type PublishStepSpec } from '../src/index.js';
import { FAKE_GOOGLE, fakeGoogleOptions, startFakeGoogleAds, type FakeGoogleAds } from './fake-google-ads.js';

let fake: FakeGoogleAds;
let api: GoogleAdsApi;

beforeAll(async () => {
  fake = await startFakeGoogleAds();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.reset();
  api = new GoogleAdsApi(fakeGoogleOptions(fake)); // frischer Token-Speicher je Test
});

const ctx = (over: Partial<AdsConnectionContext> = {}): AdsConnectionContext => ({
  connectionId: 'conn-g',
  mode: 'live',
  accessToken: null,
  refreshToken: FAKE_GOOGLE.refreshToken,
  adAccountId: '1112223333',
  loginCustomerId: null,
  currency: 'EUR',
  timezone: 'Europe/Berlin',
  leadWebhook: { url: 'https://okun-growth.com/api/webhooks/google-leads/conn-g', secret: 'google-key-test' },
  ...over,
});

const FORM = {
  steps: [
    { kind: 'intro', title: 'Solar-Check', description: 'Kostenlos prüfen, ob dein Dach passt.', questions: [] },
    { kind: 'questions', title: 'Fragen', questions: [{ type: 'single_choice', label: 'Wem gehört das Dach?', options: [{ label: 'Mir' }, { label: 'Vermieter' }] }] },
    { kind: 'contact', title: 'Kontakt', questions: [{ type: 'contact', label: 'Name', contactField: 'full_name' }, { type: 'contact', label: 'E-Mail', contactField: 'email' }, { type: 'contact', label: 'Telefon', contactField: 'phone' }] },
  ],
  endings: [{ key: 'default', title: 'Danke!', text: 'Wir melden uns innerhalb eines Werktags.' }],
  settings: { privacyUrl: 'https://sommer-solar.example/datenschutz' },
};

function steps(destination: 'lead_form' | 'website' = 'lead_form'): PublishStepSpec[] {
  const L = (k: string) => `okun-abcd1234-google-${k}`;
  return [
    { key: 'campaign', kind: 'campaign', idempotencyLabel: L('campaign'), payload: { name: 'Solar Neukunden', destination, budget: { type: 'daily', amountCents: 5000, start: '2099-01-10', end: null }, geo: ['Deutschland', 'Köln'] }, dependsOn: [] },
    { key: 'ad_group', kind: 'ad_group', idempotencyLabel: L('adgroup'), payload: { name: 'Solar Neukunden – Anzeigengruppe' }, dependsOn: ['campaign'] },
    ...(destination === 'lead_form' ? [{ key: 'lead_form', kind: 'lead_form_asset' as const, idempotencyLabel: L('form-r1'), payload: { name: 'Solar-Check', definition: FORM, advertiserName: 'Sommer Solar GmbH', cta: 'GET_QUOTE' }, dependsOn: ['campaign'] }] : []),
    { key: 'keywords:a1:r1', kind: 'keywords', idempotencyLabel: L('kw-a1-r1'), payload: { keywords: [{ text: 'solaranlage kosten', match: 'phrase' }, { text: 'photovoltaik angebot', match: 'exact' }], negativeKeywords: ['gebraucht'] }, dependsOn: ['ad_group'] },
    { key: 'ad:a1:r1', kind: 'responsive_search_ad', idempotencyLabel: L('rsa-a1-r1'), payload: { headlines: ['Solar ohne Risiko', 'Kostenloser Dach-Check', 'Jetzt Angebot sichern'], descriptions: ['Wir prüfen dein Dach kostenlos.', 'Angebot in 48 Stunden.'], finalUrl: 'https://sommer-solar.example/solar?oa=a1' }, dependsOn: ['ad_group'] },
    { key: 'activate', kind: 'activate', idempotencyLabel: L('activate'), payload: {}, dependsOn: ['campaign'] },
  ];
}

async function publishAll(pub: GoogleAdsPublisher, list: PublishStepSpec[], c = ctx()) {
  const refs: Record<string, string> = {};
  for (const s of list) refs[s.key] = (await pub.executeStep(c, s, refs)).externalId;
  return refs;
}

const adsCalls = (suffix: string) => fake.calls.filter((c) => c.method === 'POST' && c.path.endsWith(suffix));

describe('Google-Anmeldung', () => {
  it('Anmeldeadresse mit Ads-Berechtigung und Offline-Zugriff; kein Developer Token mehr', async () => {
    const url = new URL(new GoogleConnector(api).authorizeUrl({ redirectUri: 'https://okun-growth.com/api/integrations/google_ads/callback', state: 's.1.sig' }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: FAKE_GOOGLE.clientId, scope: GOOGLE_ADS_SCOPE, access_type: 'offline', prompt: 'consent', response_type: 'code', state: 's.1.sig', redirect_uri: 'https://okun-growth.com/api/integrations/google_ads/callback' });
    await new GoogleConnector(api).complete({ code: 'gueltiger-code', redirectUri: 'https://x.example/cb' });
    expect(fake.calls.every((c) => !c.headers['developer-token'])).toBe(true);
  });

  it('Konten: direkt zugängliche und Kundenkonten unter dem Verwaltungskonto (login-customer-id); Verwaltungskonto selbst nicht auswählbar', async () => {
    const r = await new GoogleConnector(api).complete({ code: 'gueltiger-code', redirectUri: 'https://okun-growth.com/api/integrations/google_ads/callback' });
    expect(r.credentials).toEqual({ refreshToken: FAKE_GOOGLE.refreshToken });
    expect(r.resources.map((x) => [x.externalId, x.paymentStatus, x.capabilities.loginCustomerId ?? null])).toEqual([
      ['1112223333', 'ok', null],
      ['4445556666', 'missing', '9998887777'],
    ]);
    expect(r.warnings.join(' ')).toContain('keine bestätigte Zahlungsmethode');
    const viaMcc = fake.calls.filter((c) => c.path.startsWith('/v26/customers/4445556666/'));
    expect(viaMcc.every((c) => c.headers['login-customer-id'] === '9998887777')).toBe(true);
    const token = fake.calls.find((c) => c.path === '/token')!.body;
    expect(token).toMatchObject({ grant_type: 'authorization_code', code: 'gueltiger-code', redirect_uri: 'https://okun-growth.com/api/integrations/google_ads/callback' });
  });

  it('ohne Refresh-Token bzw. mit abgelaufenem Code: verständlicher, nicht wiederholbarer Fehler; Widerruf beim Trennen', async () => {
    const g = new GoogleConnector(api);
    await expect(g.complete({ code: 'ohne-refresh', redirectUri: 'https://x.example/cb' })).rejects.toMatchObject({ code: 'refresh_token_missing', retryable: false });
    await expect(g.complete({ code: 'abgelaufen', redirectUri: 'https://x.example/cb' })).rejects.toMatchObject({ code: 'token_invalid', retryable: false });
    await g.revoke({ refreshToken: FAKE_GOOGLE.refreshToken });
    expect(fake.state.revoked).toEqual([FAKE_GOOGLE.refreshToken]);
    await expect(g.refresh({ refreshToken: FAKE_GOOGLE.refreshToken })).rejects.toMatchObject({ code: 'token_invalid' });
  });
});

describe('Veröffentlichung (Google Ads API)', () => {
  it('Kampagne atomar mit Budget, Orten und EU-Angabe; Anzeigengruppe, Lead-Formular mit Webhook, Keywords, Suchanzeige, Aktivierung', async () => {
    const pub = new GoogleAdsPublisher(api);
    const refs = await publishAll(pub, steps());
    const ops = adsCalls('googleAds:mutate')[0]!.body.mutateOperations;
    expect(ops[0].campaignBudgetOperation.create).toMatchObject({ amountMicros: '50000000', period: 'DAILY', explicitlyShared: false, deliveryMethod: 'STANDARD' });
    expect(ops[1].campaignOperation.create).toMatchObject({
      name: 'Solar Neukunden [okun-abcd1234-google-campaign]',
      advertisingChannelType: 'SEARCH',
      status: 'PAUSED',
      campaignBudget: 'customers/1112223333/campaignBudgets/-1',
      maximizeConversions: {},
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      startDateTime: '2099-01-10 00:00:00',
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: true, targetContentNetwork: false, targetPartnerSearchNetwork: false },
    });
    expect(ops.slice(2).map((o: any) => o.campaignCriterionOperation.create.location.geoTargetConstant)).toEqual(['geoTargetConstants/2276', 'geoTargetConstants/1004234']);
    expect(refs.campaign).toMatch(/^customers\/1112223333\/campaigns\/\d+$/);

    expect(adsCalls('adGroups:mutate')[0]!.body.operations[0].create).toMatchObject({ campaign: refs.campaign, type: 'SEARCH_STANDARD', status: 'ENABLED' });

    const asset = adsCalls('assets:mutate')[0]!.body.operations[0].create.leadFormAsset;
    expect(asset).toMatchObject({
      businessName: 'Sommer Solar GmbH',
      callToActionType: 'GET_QUOTE',
      headline: 'Solar-Check',
      description: 'Kostenlos prüfen, ob dein Dach passt.',
      privacyPolicyUrl: 'https://sommer-solar.example/datenschutz',
      fields: [{ inputType: 'FULL_NAME' }, { inputType: 'EMAIL' }, { inputType: 'PHONE_NUMBER' }],
      customQuestionFields: [{ customQuestionText: 'Wem gehört das Dach?', singleChoiceAnswers: { answers: ['Mir', 'Vermieter'] } }],
      postSubmitHeadline: 'Danke!',
      deliveryMethods: [{ webhook: { advertiserWebhookUrl: 'https://okun-growth.com/api/webhooks/google-leads/conn-g', googleSecret: 'google-key-test', payloadSchemaVersion: '3' } }],
    });
    expect(adsCalls('campaignAssets:mutate')[0]!.body.operations[0].create).toEqual({ campaign: refs.campaign, asset: refs.lead_form, fieldType: 'LEAD_FORM' });

    const kw = adsCalls('adGroupCriteria:mutate')[0]!.body;
    expect(kw.partialFailure).toBe(true);
    expect(kw.operations.map((o: any) => [o.create.keyword.text, o.create.keyword.matchType, Boolean(o.create.negative)])).toEqual([
      ['solaranlage kosten', 'PHRASE', false],
      ['photovoltaik angebot', 'EXACT', false],
      ['gebraucht', 'BROAD', true],
    ]);
    const ad = adsCalls('adGroupAds:mutate')[0]!.body.operations[0].create;
    expect(ad.ad).toEqual({ finalUrls: ['https://sommer-solar.example/solar?oa=a1'], responsiveSearchAd: { headlines: [{ text: 'Solar ohne Risiko' }, { text: 'Kostenloser Dach-Check' }, { text: 'Jetzt Angebot sichern' }], descriptions: [{ text: 'Wir prüfen dein Dach kostenlos.' }, { text: 'Angebot in 48 Stunden.' }] } });
    expect(refs['ad:a1:r1']).toMatch(/^customers\/1112223333\/adGroupAds\/\d+~\d+$/);

    expect(adsCalls('campaigns:mutate').at(-1)!.body.operations[0]).toEqual({ update: { resourceName: refs.campaign, status: 'ENABLED' }, updateMask: 'status' });
    expect(fake.objects.get(refs.campaign!)!.data.status).toBe('ENABLED');
  });

  it('Website-Ziel ohne Conversion-Tracking: „Klicks maximieren“; mit Tracking: „Conversions maximieren“', async () => {
    const pub = new GoogleAdsPublisher(api);
    await pub.executeStep(ctx(), steps('website')[0]!, {});
    expect(adsCalls('googleAds:mutate')[0]!.body.mutateOperations[1].campaignOperation.create.targetSpend).toEqual({});
    fake.reset();
    fake.state.conversions = true;
    await new GoogleAdsPublisher(api).executeStep(ctx(), steps('website')[0]!, {});
    expect(adsCalls('googleAds:mutate')[0]!.body.mutateOperations[1].campaignOperation.create.maximizeConversions).toEqual({});
  });

  it('Wiederholung: Abgleich über die Kennung im Namen bzw. die Anzeigentitel; doppelte Keywords sind kein Fehler', async () => {
    const pub = new GoogleAdsPublisher(api);
    const list = steps();
    const refs = await publishAll(pub, list);
    expect(await pub.findExisting(ctx(), list[0]!)).toBe(refs.campaign);
    expect(await pub.findExisting(ctx(), list[1]!)).toBe(refs.ad_group);
    expect(await pub.findExisting(ctx(), list[2]!)).toBe(refs.lead_form);
    expect(await pub.findExisting(ctx(), list.find((s) => s.kind === 'responsive_search_ad')!)).toBe(refs['ad:a1:r1']);
    expect(await pub.findExisting(ctx(), { ...list[0]!, idempotencyLabel: 'okun-anders00-google-campaign' })).toBeNull();
    const again = await pub.executeStep(ctx(), list.find((s) => s.kind === 'keywords')!, refs);
    expect(again.externalId).toContain('/keywords');
  });

  it('Status: Prüfung → aktiv → abgelehnt mit Richtlinie; Kennzahlen in Cent; Budget und Laufzeit per updateMask', async () => {
    const pub = new GoogleAdsPublisher(api);
    const refs = await publishAll(pub, steps());
    const adId = refs['ad:a1:r1']!;
    expect((await pub.fetchStatus(ctx(), refs.campaign!, [adId])).campaignStatus).toBe('in_review');
    fake.state.adApproval = 'APPROVED';
    expect((await pub.fetchStatus(ctx(), refs.campaign!, [adId])).campaignStatus).toBe('active');
    fake.state.adApproval = 'DISAPPROVED';
    const snap = await pub.fetchStatus(ctx(), refs.campaign!, [adId]);
    expect(snap).toMatchObject({ campaignStatus: 'rejected', ads: { [adId]: { status: 'rejected', reviewFeedback: 'Richtlinien: MISLEADING_CONTENT' } } });
    expect(await pub.fetchMetrics(ctx(), refs.campaign!, '2026-11-22', '2026-11-29')).toEqual([{ date: '2026-11-28', externalAdId: adId, impressions: 500, clicks: 40, spendCents: 2345, leads: 2 }]);
    const target = { externalCampaignId: refs.campaign!, externalIds: {} };
    await pub.updateBudget(ctx(), target, { type: 'daily', amountCents: 7500 });
    const budget = [...fake.objects.values()].find((o) => o.kind === 'budget')!;
    expect(budget.data.amountMicros).toBe('75000000');
    await pub.updateSchedule(ctx(), target, { endDate: '2099-07-31' });
    expect(fake.objects.get(refs.campaign!)!.data.endDateTime).toBe('2099-07-31 23:59:59');
    await pub.updateSchedule(ctx(), target, { endDate: null });
    expect(fake.objects.get(refs.campaign!)!.data.endDateTime).toBeUndefined();
    await pub.setDelivery(ctx(), refs.campaign!, 'campaign', 'paused');
    expect(fake.objects.get(refs.campaign!)!.data.status).toBe('PAUSED');
  });

  it('Startprüfung: Fremdwährung, Kampagnen ohne EU-Angabe, unbekannte Region, fehlende Ziel-URL und Formularangaben', async () => {
    const pub = new GoogleAdsPublisher(api);
    const ok = await pub.preflight(ctx(), steps());
    expect(ok.filter((i) => i.severity === 'blocker')).toEqual([]);
    expect(ok.map((i) => i.code)).toContain('google_eu_political');
    fake.state.currency = 'CHF';
    fake.state.undeclared = true;
    const list = steps();
    (list[0]!.payload as Record<string, unknown>).geo = ['Atlantis'];
    (list.find((s) => s.kind === 'responsive_search_ad')!.payload as Record<string, unknown>).finalUrl = null;
    const noIntro = structuredClone(FORM);
    noIntro.steps[0]!.description = '';
    (list[2]!.payload as Record<string, unknown>).definition = noIntro;
    const codes = (await pub.preflight(ctx({ leadWebhook: null }), list)).filter((i) => i.severity === 'blocker').map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['google_currency', 'google_eu_declaration', 'google_geo', 'google_final_url', 'google_lead_webhook', 'google_form_intro']));
    expect((await pub.preflight(ctx({ refreshToken: null }), steps()))[0]).toMatchObject({ code: 'google_token', severity: 'blocker' });
  });

  it('Fehlerabbildung: Lead-Formular-Bedingungen nicht akzeptiert; abgelaufener Zugriffs-Token wird erneuert; widerrufener Zugriff', async () => {
    const pub = new GoogleAdsPublisher(api);
    const list = steps();
    const refs = await publishAll(pub, list.slice(0, 2));
    fake.state.leadTermsMissing = true;
    await expect(pub.executeStep(ctx(), list[2]!, refs)).rejects.toMatchObject({ code: 'lead_form_terms', retryable: false, message: expect.stringContaining('Lead-Formulare') });
    fake.state.expireNextAccess = true;
    expect(await pub.findExisting(ctx(), list[0]!)).toBe(refs.campaign); // 401 → neuer Token → Erfolg
    fake.state.revoked.push(FAKE_GOOGLE.refreshToken);
    const fresh = new GoogleAdsPublisher(new GoogleAdsApi(fakeGoogleOptions(fake)));
    await expect(fresh.findExisting(ctx(), list[0]!)).rejects.toMatchObject({ code: 'token_invalid', retryable: false });
  });

  it('Lead-Formular-Abbildung kürzt auf Google-Grenzen und übernimmt nur Texte aus dem Formular', () => {
    const a = googleLeadFormAsset(FORM, { businessName: 'Ein sehr langer Unternehmensname GmbH & Co. KG', cta: 'CONTACT_US', webhook: { url: 'https://x.example/w', secret: 's' } });
    expect(a.businessName).toHaveLength(25);
    expect(a.callToActionType).toBe('CONTACT_US');
    expect(a.postSubmitDescription).toBe('Wir melden uns innerhalb eines Werktags.');
  });
});
