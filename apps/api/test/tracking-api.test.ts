/**
 * Tracking auf OKUN-Seiten (L04, L33, I22, API02) über HTTP – gegen einen Nachbau der Graph API, keine echten Daten:
 * Einstellungen ohne Schlüssel in der Ausgabe, CSP-Freigaben und Banner nur bei aktivem Tracking, eingebettete
 * Formulare laden keine Dienste, Conversions API nur mit Marketing-Einwilligung (gehasht, gemeinsame Ereignis-ID).
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { formPublications, jobs, leads, tenants, trackingSettings, withTenant } from '@okun/db';
import { defaultFormDefinition } from '@okun/shared';
import { buildServer } from '../src/server.js';
import { buildJobHandlers, createCore, JobWorker, loadConfig, silentLogger, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';
import { FAKE_CAPI_TOKEN, startFakeMetaGraph, type FakeMetaGraph } from '../../../packages/integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };
const PIXEL = '123456789012345';

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(loadConfig({ ...process.env, META_GRAPH_BASE_URL: fake.url, META_GRAPH_VERSION: 'v27.0' }), { log: silentLogger });
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
  await fake.close();
});
beforeEach(() => fake.reset());

async function loginCookie(email: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: TEST_PASSWORD } });
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

async function setup() {
  const u = await createUserWithTenant(deps);
  const cookie = await loginCookie(u.email);
  const action = (name: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as object });
  const [tn] = await deps.db.system.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, u.tenantId));
  const c = (await action('campaign.createDraft', { name: 'Tracking', goalType: 'leads' })).json() as { data: { campaignId: string } };
  const f = (await action('form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Kontakt' })).json() as { data: { formId: string } };
  await action('form.save', { formId: f.data.formId, definition: defaultFormDefinition('contact', 'Kontakt', { privacyUrl: 'https://example.test/datenschutz' }) });
  await action('form.publishWeb', { formId: f.data.formId });
  const p = (await action('page.create', { campaignId: c.data.campaignId, pageType: 'landing', name: 'Angebot' })).json() as { data: { pageId: string; slug: string } };
  const detail = (await app.inject({ method: 'GET', url: `/api/pages/${p.data.pageId}`, headers: { cookie } })).json() as { page: { draft: any } };
  const doc = detail.page.draft;
  doc.legal = { imprintUrl: 'https://example.test/impressum', privacyUrl: 'https://example.test/datenschutz' };
  await action('page.save', { pageId: p.data.pageId, document: doc });
  expect((await action('page.publish', { pageId: p.data.pageId })).statusCode).toBe(200);
  const [pub] = await deps.db.system.select({ versionId: formPublications.formVersionId }).from(formPublications).where(and(eq(formPublications.formId, f.data.formId), eq(formPublications.target, 'okun_web')));
  // Render-Token mit älterem Ausstellungszeitpunkt (sonst gilt die Einreichung als „zu schnell“)
  const token = () => {
    const issued = Math.floor(Date.now() / 1000) - 30;
    return `${issued}.${deps.crypto.sign(`form:${pub!.versionId}:${issued}`, issued + 3600)}`;
  };
  const submit = (tracking: unknown, email = `erika-${crypto.randomUUID().slice(0, 6)}@example.test`) =>
    app.inject({
      method: 'POST',
      url: `/p/f/${f.data.formId}/submit`,
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Testbrowser' },
      payload: { renderToken: token(), sessionId: `sess_${crypto.randomUUID().slice(0, 12)}`, answers: { full_name: 'Erika Beispiel', email }, consent: { privacy: true }, ...(tracking ? { tracking } : {}) },
    });
  const drain = async () => {
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test-tracking', pollIntervalMs: 10, batchSize: 20 });
    for (let i = 0; i < 5; i++) {
      const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, u.tenantId), eq(jobs.status, 'queued'), eq(jobs.queue, 'tracking.metaCapi')));
      if (!pending.length) return;
      for (const j of pending) {
        const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: j.attempts + 1 }).where(eq(jobs.id, j.id)).returning();
        await worker.process({ ...job!, id: Number(job!.id) } as never).catch(() => undefined);
      }
    }
  };
  return { ...u, cookie, action, tenantSlug: tn!.slug, pageSlug: p.data.slug, formId: f.data.formId, submit, drain };
}

const pageConfig = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="okun-page-config">([^<]*)<\/script>/)![1]!);
const formConfig = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="okun-form-config">([^<]*)<\/script>/)![1]!);
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

describe('Tracking auf OKUN-Seiten', () => {
  it('ohne Einrichtung: strenge CSP, kein Banner, keine Dienste', async () => {
    const t = await setup();
    const page = await app.inject({ method: 'GET', url: `/p/${t.tenantSlug}/${t.pageSlug}` });
    expect(String(page.headers['content-security-policy'])).not.toMatch(/facebook|google/);
    expect(pageConfig(page.body).tracking).toBeNull();
    expect(page.body).not.toContain('.okc{');
  });

  it('Einstellungen: Schlüssel nur verschlüsselt und nie in der Ausgabe; neue Dienste → Einwilligung neu einholen', async () => {
    const t = await setup();
    let res = await t.action('tracking.save', { enabled: true, metaPixelId: null, googleTagId: null });
    expect(res.statusCode).toBe(422);
    res = await t.action('tracking.save', { enabled: true, metaPixelId: PIXEL, metaCapiToken: FAKE_CAPI_TOKEN, googleTagId: null });
    expect(res.statusCode).toBe(200);
    const view = (await app.inject({ method: 'GET', url: '/api/tracking/settings', headers: { cookie: t.cookie } })).json();
    expect(view).toMatchObject({ enabled: true, metaPixelId: PIXEL, hasCapiToken: true, consentVersion: 1 });
    expect(JSON.stringify(view)).not.toContain(FAKE_CAPI_TOKEN);
    const [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(trackingSettings));
    expect(row!.metaCapiTokenEncrypted).not.toContain(FAKE_CAPI_TOKEN);
    // Nur Test-Code geändert → gleiche Dienste, gleiche Einwilligung; Google dazu → erneut fragen
    await t.action('tracking.save', { enabled: true, metaPixelId: PIXEL, metaTestEventCode: 'TEST4242', googleTagId: null });
    expect((await app.inject({ method: 'GET', url: '/api/tracking/settings', headers: { cookie: t.cookie } })).json()).toMatchObject({ consentVersion: 1, hasCapiToken: true, metaTestEventCode: 'TEST4242' });
    await t.action('tracking.save', { enabled: true, metaPixelId: PIXEL, googleTagId: 'G-ABC123DEF4', googleAdsSendTo: 'AW-123456789/AbC-D_efG' });
    expect((await app.inject({ method: 'GET', url: '/api/tracking/settings', headers: { cookie: t.cookie } })).json()).toMatchObject({ consentVersion: 2 });

    // Seite: Banner-Konfiguration ohne Geheimnisse, CSP erlaubt nur die eingerichteten Dienste
    const page = await app.inject({ method: 'GET', url: `/p/${t.tenantSlug}/${t.pageSlug}` });
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain('https://connect.facebook.net');
    expect(csp).toContain('https://www.googletagmanager.com');
    expect(csp).not.toContain('unsafe-inline');
    const cfg = pageConfig(page.body);
    expect(cfg.tracking).toMatchObject({ version: 2, meta: { pixelId: PIXEL }, google: { tagId: 'G-ABC123DEF4', adsSendTo: 'AW-123456789/AbC-D_efG' }, privacyUrl: 'https://example.test/datenschutz' });
    expect(cfg.tracking.key).toMatch(/^[0-9a-f]{16}$/);
    expect(page.body).not.toContain(FAKE_CAPI_TOKEN);
    expect(page.body).not.toContain(t.tenantId);
    expect(page.body).toContain('.okc{');

    // Eigenständiges Formular: Banner und Dienste; eingebettet: keine Dienste (die Seite fragt und misst)
    const standalone = await app.inject({ method: 'GET', url: `/p/f/${t.formId}` });
    expect(String(standalone.headers['content-security-policy'])).toContain('https://connect.facebook.net');
    expect(standalone.body).toContain('.okc{');
    const embedded = await app.inject({ method: 'GET', url: `/p/f/${t.formId}?embed=1` });
    expect(String(embedded.headers['content-security-policy'])).not.toMatch(/facebook|google/);
    expect(embedded.body).not.toContain('.okc{');
    expect(formConfig(embedded.body).tracking).toMatchObject({ meta: { pixelId: PIXEL } });
  });

  it('Conversions API nur mit Marketing-Einwilligung: gehashte Daten, gemeinsame Ereignis-ID, ohne appsecret_proof', async () => {
    const t = await setup();
    await t.action('tracking.save', { enabled: true, metaPixelId: PIXEL, metaCapiToken: FAKE_CAPI_TOKEN, metaTestEventCode: 'TEST4242', googleTagId: null });
    const eventId = `ev_${crypto.randomUUID().replace(/-/g, '')}`;
    const res = await t.submit({ eventId, statistics: false, marketing: true, version: 1, fbp: 'fb.1.1700000000000.1234567890', url: `https://pages.example.test/p/${t.tenantSlug}/${t.pageSlug}?fbclid=abc` }, 'Erika.Beispiel@Example.TEST');
    expect(res.statusCode).toBe(200);
    await t.drain();
    expect(fake.capi).toHaveLength(1);
    const sent = fake.capi[0]!;
    expect(sent.pixelId).toBe(PIXEL);
    expect(sent.body.test_event_code).toBe('TEST4242');
    const ev = sent.body.data[0];
    expect(ev).toMatchObject({ event_name: 'Lead', event_id: eventId, action_source: 'website', event_source_url: expect.stringContaining(`/p/${t.tenantSlug}/`) });
    expect(ev.user_data.em).toEqual([sha('erika.beispiel@example.test')]);
    expect(ev.user_data.fn).toEqual([sha('erika')]);
    expect(ev.user_data).toMatchObject({ client_ip_address: '127.0.0.1', client_user_agent: 'Mozilla/5.0 Testbrowser', fbp: 'fb.1.1700000000000.1234567890' });
    expect(JSON.stringify(ev)).not.toContain('Erika');
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).orderBy(leads.createdAt));
    expect(lead!.consent.tracking).toMatchObject({ marketing: true, statistics: false, version: 1, source: 'okun_consent_banner' });
    expect((await app.inject({ method: 'GET', url: '/api/tracking/settings', headers: { cookie: t.cookie } })).json().lastCapiAt).toBeTruthy();

    // Nur Statistik-Einwilligung → keine Übermittlung an Meta; ohne Einwilligung kein Eintrag
    await t.submit({ eventId: `ev_${crypto.randomUUID().replace(/-/g, '')}`, statistics: true, marketing: false, version: 1 });
    await t.submit(null);
    // Veralteter Banner-Stand (Dienste inzwischen geändert) → zählt nicht als Einwilligung
    await t.submit({ eventId: `ev_${crypto.randomUUID().replace(/-/g, '')}`, statistics: true, marketing: true, version: 7 });
    await t.drain();
    expect(fake.capi).toHaveLength(1);
    const all = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).orderBy(leads.createdAt));
    expect(all.map((l) => l.consent.tracking?.marketing ?? null)).toEqual([true, false, null, null]);
  });

  it('Werbe-Einwilligung im Formular: freiwillig, mit Wortlaut am Lead gespeichert', async () => {
    const t = await setup();
    const detail = (await app.inject({ method: 'GET', url: `/api/forms/${t.formId}`, headers: { cookie: t.cookie } })).json() as { form: { draft: any } };
    const def = { ...detail.form.draft, settings: { ...detail.form.draft.settings, adConsentEnabled: true, adConsentText: 'Ich willige in Werbung über Meta/Google ein (Test).' } };
    expect((await t.action('form.save', { formId: t.formId, definition: def })).statusCode).toBe(200);
    expect((await t.action('form.publishWeb', { formId: t.formId })).statusCode).toBe(200);
    const page = await app.inject({ method: 'GET', url: `/p/f/${t.formId}` });
    expect(formConfig(page.body).definition.settings).toMatchObject({ adConsentEnabled: true, adConsentText: 'Ich willige in Werbung über Meta/Google ein (Test).' });
    // Neue Version veröffentlicht → frisches Token aus der Seite (älter machen über die Versionskennung)
    const pub = await deps.db.system.select({ versionId: formPublications.formVersionId }).from(formPublications).where(and(eq(formPublications.formId, t.formId), eq(formPublications.target, 'okun_web')));
    const latest = pub.at(-1)!.versionId;
    const issued = Math.floor(Date.now() / 1000) - 30;
    const token = `${issued}.${deps.crypto.sign(`form:${latest}:${issued}`, issued + 3600)}`;
    const send = (ads: boolean) => app.inject({ method: 'POST', url: `/p/f/${t.formId}/submit`, headers: { 'content-type': 'application/json' }, payload: { renderToken: token, sessionId: `sess_${crypto.randomUUID().slice(0, 12)}`, answers: { full_name: 'Ida Test', email: `ida-${crypto.randomUUID().slice(0, 6)}@example.test` }, consent: { privacy: true, ads } } });
    expect((await send(true)).statusCode).toBe(200);
    expect((await send(false)).statusCode).toBe(200);
    const all = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).orderBy(leads.createdAt));
    expect(all[0]!.consent.marketing).toMatchObject({ granted: true, source: `okun_form:${t.formId}`, text: 'Ich willige in Werbung über Meta/Google ein (Test).' });
    expect(all[1]!.consent.marketing).toBeUndefined();
  });

  it('ungültiger Schlüssel: Fehler sichtbar in den Einstellungen, keine endlosen Wiederholungen', async () => {
    const t = await setup();
    await t.action('tracking.save', { enabled: true, metaPixelId: PIXEL, metaCapiToken: 'abgelaufener-schluessel-1234567890', googleTagId: null });
    await t.submit({ eventId: `ev_${crypto.randomUUID().replace(/-/g, '')}`, statistics: false, marketing: true, version: 1 });
    await t.drain();
    expect(fake.capi).toHaveLength(1);
    const view = (await app.inject({ method: 'GET', url: '/api/tracking/settings', headers: { cookie: t.cookie } })).json();
    expect(view.lastCapiError.message).toMatch(/ungültig oder abgelaufen/);
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'tracking.metaCapi'), eq(jobs.status, 'queued')));
    expect(pending).toHaveLength(0);
  });
});
