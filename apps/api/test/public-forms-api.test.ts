import { describe, expect, it, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { defaultFormDefinition } from '@okun/shared';
import { buildServer } from '../src/server.js';
import { createUserWithTenant, testCore, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';

const deps = testCore();
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  app = await buildServer(deps);
});

async function loginCookie(email: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: TEST_PASSWORD } });
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

const action = (cookie: string, name: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as object });

async function publishedForm(title = 'Kostenloser Check') {
  const u = await createUserWithTenant(deps);
  const cookie = await loginCookie(u.email);
  const c = (await action(cookie, 'campaign.createDraft', { name: 'Webformular', goalType: 'leads' })).json() as { data: { campaignId: string } };
  const f = (await action(cookie, 'form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Kontakt' })).json() as { data: { formId: string } };
  const def = defaultFormDefinition('contact', title, { privacyUrl: 'https://example.test/datenschutz' });
  let res = await action(cookie, 'form.save', { formId: f.data.formId, definition: def });
  expect(res.statusCode).toBe(200);
  res = await action(cookie, 'form.publishWeb', { formId: f.data.formId });
  expect(res.statusCode).toBe(200);
  return { ...u, cookie, formId: f.data.formId, campaignId: c.data.campaignId };
}

describe('Öffentliche Formularseite (F29, F36)', () => {
  it('liefert HTML mit Nonce-CSP, maskiertem Inhalt, eingebettetem Skript-Verweis und ohne Punkte', async () => {
    const t = await publishedForm('Check </script><script>alert(1)</script>');
    const res = await app.inject({ method: 'GET', url: `/p/f/${t.formId}` });
    expect(res.statusCode).toBe(200);
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain('frame-ancestors *');
    expect(csp).not.toContain('unsafe-inline');
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
    // Nutzertext nie als Markup: weder im Titel noch im eingebetteten JSON
    expect(res.body).not.toContain('<script>alert(1)</script>');
    expect(res.body).toContain('\\u003c/script\\u003e');
    const src = res.body.match(/<script src="([^"]+)"/)![1]!;
    const js = await app.inject({ method: 'GET', url: src });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.headers['cache-control']).toContain('immutable');
  });

  it('unbekannte oder offline genommene Formulare: 404-Seite, keine Daten', async () => {
    const res = await app.inject({ method: 'GET', url: `/p/f/${crypto.randomUUID()}` });
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('nicht (mehr) online');
    const bad = await app.inject({ method: 'GET', url: '/p/f/keine-uuid' });
    expect(bad.statusCode).toBe(404);
  });

  it('Absenden: fremde Herkunft abgewiesen, gültige Einreichung liefert Endseite; Ereignisse ohne Antwortdaten', async () => {
    const t = await publishedForm();
    const page = await app.inject({ method: 'GET', url: `/p/f/${t.formId}` });
    const cfg = JSON.parse(page.body.match(/<script type="application\/json" id="okun-form-config">([^<]*)<\/script>/)![1]!) as { renderToken: string; definition: { steps: { questions: { points?: number }[] }[] } };
    expect(JSON.stringify(cfg.definition)).not.toMatch(/"points":[1-9]/);
    // Sofortige Einreichung mit frischem Token wird angenommen, aber als „zu schnell“ zur Prüfung markiert (Kern-Test)
    const versionToken = cfg.renderToken;
    const body = (renderToken: string) => ({ renderToken, sessionId: `sess_${crypto.randomUUID().slice(0, 12)}`, answers: { full_name: 'Max Mustermann', email: 'max.mustermann@example.test' }, consent: { privacy: true } });
    let res = await app.inject({ method: 'POST', url: `/p/f/${t.formId}/submit`, headers: { 'content-type': 'application/json', origin: 'https://boese.example' }, payload: body(versionToken) });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'POST', url: `/p/f/${t.formId}/submit`, headers: { 'content-type': 'application/json' }, payload: { ...body(versionToken), consent: { privacy: false } } });
    expect(res.statusCode).toBe(422);
    res = await app.inject({ method: 'POST', url: `/p/f/${t.formId}/submit`, headers: { 'content-type': 'application/json', origin: new URL(deps.config.PAGES_BASE_URL).origin }, payload: body(versionToken) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, ending: { title: 'Vielen Dank!' } });
    res = await app.inject({ method: 'POST', url: `/p/f/${t.formId}/event`, headers: { 'content-type': 'application/json' }, payload: { sessionId: 'sess_abcdefgh', type: 'page_view', device: 'desktop' } });
    expect(res.statusCode).toBe(204);
  });

  it('Builder-Vorschau nur angemeldet, nicht einbettbar, mit Entwurf', async () => {
    const t = await publishedForm();
    let res = await app.inject({ method: 'GET', url: `/api/forms/${t.formId}/preview-frame` });
    expect(res.statusCode).toBe(401);
    res = await app.inject({ method: 'GET', url: `/api/forms/${t.formId}/preview-frame`, headers: { cookie: t.cookie } });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-security-policy'])).toContain("frame-ancestors 'self'");
    expect(res.body).toContain('"mode":"preview"');
    // Fremder Mandant sieht die Vorschau nicht
    const other = await createUserWithTenant(deps);
    const otherCookie = await loginCookie(other.email);
    res = await app.inject({ method: 'GET', url: `/api/forms/${t.formId}/preview-frame`, headers: { cookie: otherCookie } });
    expect(res.statusCode).toBe(404);
    res = await app.inject({ method: 'GET', url: `/api/forms/${t.formId}`, headers: { cookie: otherCookie } });
    expect(res.statusCode).toBe(404);
  });
});
