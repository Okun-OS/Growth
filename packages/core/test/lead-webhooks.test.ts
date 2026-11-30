import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { ads, billingLeadRecords, campaignPlatforms, campaigns, inboundWebhookEvents, integrationConnections, integrationResources, jobs, leads, withTenant } from '@okun/db';
import { SandboxPayments, type MetaLead } from '@okun/integrations';
import {
  buildJobHandlers,
  createCore,
  googleLeadWebhookKey,
  JobWorker,
  loadConfig,
  mapGoogleColumns,
  mapMetaFields,
  metaVerifyChallenge,
  receiveGoogleLeadWebhook,
  receiveMetaLeadgenWebhook,
  runAction,
  silentLogger,
  trackedDestination,
  type Actor,
} from '../src/index.js';
import { createUserWithTenant } from './helpers.js';

const META_SECRET = 'test-meta-app-secret';
const deps = createCore(loadConfig({ ...process.env, META_APP_SECRET: META_SECRET, META_WEBHOOK_VERIFY_TOKEN: 'verify-token-123', GOOGLE_LEAD_FORM_WEBHOOK_KEY: 'google-webhook-secret' }), { log: silentLogger });

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  await run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
  return { ...u, run };
}
type T = Awaited<ReturnType<typeof setup>>;

/** LIVE-Verbindung (Fixture ohne echte Zugangsdaten) mit Seite/Kundenkonto, veröffentlichter Kampagne und Anzeige. */
async function liveSetup(t: T, platform: 'meta' | 'google', mode: 'live' | 'sandbox' = 'live') {
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: `Webhook ${platform}`, goalType: 'leads' });
  const suffix = Math.random().toString(36).slice(2, 10);
  return withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
    await tx.update(campaigns).set({ status: 'active', everPublished: true, platforms: [platform] }).where(eq(campaigns.id, c.data.campaignId));
    const [conn] = await tx
      .insert(integrationConnections)
      .values({ tenantId: t.tenantId, provider: platform === 'meta' ? 'meta_ads' : 'google_ads', mode, status: 'connected', accountLabel: 'Fixture', connectedAt: new Date(), credentialsEncrypted: deps.crypto.encrypt(JSON.stringify({ accessToken: 'fixture-token' })) })
      .returning();
    const pageId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    if (platform === 'meta') await tx.insert(integrationResources).values({ tenantId: t.tenantId, connectionId: conn!.id, resourceType: 'meta_page', externalId: pageId, name: 'Seite', selected: 1 });
    const extCampaign = `ext_c_${suffix}`;
    await tx.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform, connectionId: conn!.id, status: 'active', externalCampaignId: extCampaign });
    const extAd = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const [ad] = await tx
      .insert(ads)
      .values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform, name: 'Anzeige', format: platform === 'meta' ? 'meta_single_image' : 'google_rsa', status: 'active', content: { headlines: ['A'], descriptions: [], primaryText: 'x', cta: 'LEARN_MORE', keywords: [], negativeKeywords: [] }, creativeVersionIds: [], destination: platform === 'meta' ? 'meta_instant_form' : 'google_lead_form', destinationUrl: null, publishedRevision: 1, externalIds: { ad: extAd } })
      .returning({ id: ads.id });
    return { campaignId: c.data.campaignId, connectionId: conn!.id, pageId, extCampaign, extAd, adId: ad!.id };
  });
}

function sign(body: string, secret = META_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function drain(tenantId: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
  for (const p of pending) {
    const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1 }).where(eq(jobs.id, p.id)).returning();
    await worker.process({ ...job!, id: Number(job!.id) } as never);
  }
}

describe('Meta leadgen-Webhook (API02, F31)', () => {
  it('Abo-Bestätigung nur mit korrektem Token', () => {
    expect(metaVerifyChallenge(deps, { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-token-123', 'hub.challenge': '4711' })).toBe('4711');
    expect(metaVerifyChallenge(deps, { 'hub.mode': 'subscribe', 'hub.verify_token': 'falsch', 'hub.challenge': '4711' })).toBeNull();
  });

  it('Signatur, Zuordnung über die Seite, Abruf im Worker, Abrechnung nur mit Anzeigenbezug; Replay ohne Duplikat', async () => {
    const t = await setup();
    const fx = await liveSetup(t, 'meta');
    const leadgenId = `${Date.now()}${Math.floor(Math.random() * 1e5)}`;
    const body = JSON.stringify({ object: 'page', entry: [{ id: fx.pageId, time: 1, changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: fx.pageId, form_id: '999', ad_id: fx.extAd, created_time: 1 } }] }] });
    await expect(receiveMetaLeadgenWebhook(deps, body, sign(body, 'falsches-secret'))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await receiveMetaLeadgenWebhook(deps, body, sign(body))).toEqual({ accepted: 1, duplicates: 0, ignored: 0 });
    expect(await receiveMetaLeadgenWebhook(deps, body, sign(body))).toEqual({ accepted: 0, duplicates: 1, ignored: 0 });

    const fetched: string[] = [];
    deps.external.metaLeads = {
      mode: 'live',
      fetchLead: async (token: string, id: string): Promise<MetaLead> => {
        fetched.push(`${token}:${id}`);
        return { id, createdTime: new Date().toISOString(), adId: fx.extAd, formId: '999', campaignId: fx.extCampaign, isOrganic: false, fields: [{ name: 'full_name', values: ['Erika Beispiel'] }, { name: 'email', values: ['erika.beispiel@example.test'] }, { name: 'q1', values: ['Sofort'] }] };
      },
    };
    await drain(t.tenantId);
    expect(fetched).toEqual([`fixture-token:${leadgenId}`]);
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.externalLeadId, leadgenId)));
    expect(lead).toMatchObject({ platform: 'meta', source: 'meta_form', campaignId: fx.campaignId, adId: fx.adId, isTest: false });
    expect(lead!.answers).toEqual([expect.objectContaining({ label: 'q1', value: 'Sofort' })]);
    const [rec] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, lead!.id)));
    expect(rec).toMatchObject({ status: 'billable' });
    const [ev] = await deps.db.system.select().from(inboundWebhookEvents).where(and(eq(inboundWebhookEvents.provider, 'meta_leadgen'), eq(inboundWebhookEvents.externalEventId, leadgenId)));
    expect(ev).toMatchObject({ status: 'processed', tenantId: t.tenantId });
    expect(JSON.stringify(ev!.payloadRedacted)).not.toContain('erika');
  });

  it('unbekannte Seite: Ereignis wird protokolliert, aber keinem Mandanten zugeordnet', async () => {
    const body = JSON.stringify({ object: 'page', entry: [{ id: '123', changes: [{ field: 'leadgen', value: { leadgen_id: `${Date.now()}77`, page_id: '000000000' } }] }] });
    expect(await receiveMetaLeadgenWebhook(deps, body, sign(body))).toEqual({ accepted: 0, duplicates: 0, ignored: 1 });
  });

  it('Organische Leads (ohne Anzeige) werden übernommen, aber nie abgerechnet', async () => {
    const t = await setup();
    const fx = await liveSetup(t, 'meta');
    const leadgenId = `${Date.now()}${Math.floor(Math.random() * 1e5)}`;
    const body = JSON.stringify({ object: 'page', entry: [{ id: fx.pageId, changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: fx.pageId } }] }] });
    await receiveMetaLeadgenWebhook(deps, body, sign(body));
    deps.external.metaLeads = { mode: 'live', fetchLead: async (_t: string, id: string) => ({ id, createdTime: new Date().toISOString(), adId: null, formId: '1', campaignId: null, isOrganic: true, fields: [{ name: 'full_name', values: ['Otto Organisch'] }, { name: 'email', values: ['otto@example.test'] }] }) };
    await drain(t.tenantId);
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.externalLeadId, leadgenId)));
    expect(lead!.campaignId).toBeNull();
    const [rec] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, lead!.id)));
    expect(rec).toMatchObject({ status: 'excluded', exclusionReason: 'not_attributable' });
  });
});

describe('Google Lead-Formular-Webhook (API03, F31)', () => {
  it('Schlüssel je Verbindung, Testdaten nie abrechenbar, Replay ohne Duplikat, kein Zugriff auf fremde Verbindungen', async () => {
    const t = await setup();
    const fx = await liveSetup(t, 'google');
    const other = await setup();
    const fxOther = await liveSetup(other, 'google');
    const key = googleLeadWebhookKey(deps, fx.connectionId)!;
    const payload = (leadId: string, over: Record<string, unknown> = {}) => ({
      lead_id: leadId,
      api_version: '1.0',
      form_id: 42,
      campaign_id: fx.extCampaign,
      creative_id: fx.extAd,
      gcl_id: 'gclid-test',
      google_key: key,
      user_column_data: [
        { column_id: 'FULL_NAME', column_name: 'Full Name', string_value: 'Gustav Google' },
        { column_id: 'EMAIL', column_name: 'User Email', string_value: 'gustav@example.test' },
        { column_id: 'budget', column_name: 'Wie hoch ist dein Budget?', string_value: '5.000 €' },
      ],
      ...over,
    });
    // Schlüssel einer Verbindung öffnet keine andere (auch nicht die eines fremden Mandanten)
    await expect(receiveGoogleLeadWebhook(deps, fxOther.connectionId, payload('L-x'))).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(receiveGoogleLeadWebhook(deps, fx.connectionId, payload('L-y', { google_key: 'falsch' }))).rejects.toMatchObject({ code: 'unauthenticated' });

    const leadId = `L-${Date.now()}`;
    const r1 = await receiveGoogleLeadWebhook(deps, fx.connectionId, payload(leadId));
    const r2 = await receiveGoogleLeadWebhook(deps, fx.connectionId, payload(leadId));
    expect(r1.duplicate).toBe(false);
    expect(r2.duplicate).toBe(true);
    await receiveGoogleLeadWebhook(deps, fx.connectionId, payload(`T-${Date.now()}`, { is_test: true, user_column_data: [{ column_id: 'EMAIL', string_value: 'test@example.test' }, { column_id: 'FULL_NAME', string_value: 'Test' }] }));
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.select({ externalLeadId: leads.externalLeadId, isTest: leads.isTest, campaignId: leads.campaignId, adId: leads.adId, answers: leads.answers, status: billingLeadRecords.status, reason: billingLeadRecords.exclusionReason }).from(leads).innerJoin(billingLeadRecords, eq(billingLeadRecords.leadId, leads.id)),
    );
    expect(rows).toHaveLength(2);
    const real = rows.find((r) => r.externalLeadId === leadId)!;
    expect(real).toMatchObject({ isTest: false, campaignId: fx.campaignId, adId: fx.adId, status: 'billable' });
    expect(real.answers).toEqual([expect.objectContaining({ label: 'Wie hoch ist dein Budget?', value: '5.000 €' })]);
    expect(rows.find((r) => r.externalLeadId !== leadId)).toMatchObject({ isTest: true, status: 'excluded', reason: 'test' });
    // Mandant B hat nichts erhalten
    const otherLeads = await withTenant(deps.db.app, { tenantId: other.tenantId }, (tx) => tx.select().from(leads));
    expect(otherLeads).toHaveLength(0);
  });
});

describe('Testmodus und Zuordnungsparameter', () => {
  it('Simulation nur für Testveröffentlichungen; Ergebnis immer Testlead mit Kampagnen- und Anzeigenbezug', async () => {
    const t = await setup();
    const live = await liveSetup(t, 'meta', 'live');
    await expect(t.run('lead.simulatePlatformLead', { campaignId: live.campaignId, platform: 'meta' })).rejects.toMatchObject({ code: 'precondition_failed' });
    const sbx = await liveSetup(t, 'google', 'sandbox');
    const r = await t.run<{ leadId: string }>('lead.simulatePlatformLead', { campaignId: sbx.campaignId, platform: 'google' });
    expect(r.summary).toContain('Testmodus');
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.id, r.data.leadId)));
    expect(lead).toMatchObject({ isTest: true, platform: 'google', campaignId: sbx.campaignId, adId: sbx.adId });
  });

  it('Ziel-URL: nur OKUN-gehostete Adressen erhalten Anzeigen-ID und Kampagnenkennung', () => {
    const opts = { pagesBaseUrl: 'https://seiten.example.test/p', platform: 'meta' as const, campaignId: '1234abcd-0000-4000-8000-000000000000', adId: '9999aaaa-0000-4000-8000-000000000000' };
    const okun = new URL(trackedDestination('https://seiten.example.test/p/f/abc?utm_source=eigene', opts)!);
    expect(okun.searchParams.get('oa')).toBe(opts.adId);
    expect(okun.searchParams.get('utm_campaign')).toBe('okun-1234abcd-meta');
    expect(okun.searchParams.get('utm_source')).toBe('eigene'); // vorhandene Werte bleiben
    expect(trackedDestination('https://kunde.example.test/angebot', opts)).toBe('https://kunde.example.test/angebot');
  });

  it('Feldzuordnung Meta/Google', () => {
    expect(mapMetaFields([{ name: 'first_name', values: ['A'] }, { name: 'phone_number', values: ['+4930123'] }, { name: 'frage', values: ['x', 'y'] }])).toEqual({ contact: { firstName: 'A', phone: '+4930123' }, answers: [{ questionId: undefined, key: 'frage', label: 'frage', value: ['x', 'y'] }] });
    expect(mapGoogleColumns([{ column_id: 'WORK_EMAIL', string_value: 'b@example.test' }]).contact).toEqual({ email: 'b@example.test' });
  });
});
