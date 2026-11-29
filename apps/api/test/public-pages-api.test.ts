import { describe, expect, it, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { tenants } from '@okun/db';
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
const action = (cookie: string, name: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as object });

describe('Öffentliche Landingpage (L30–L33)', () => {
  it('Seite mit CSP, maskierten Inhalten, eingebettetem Formular inkl. Seitenversion und durchgereichtem oa; Vorschau nur angemeldet', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = await loginCookie(u.email);
    const [tn] = await deps.db.system.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, u.tenantId));
    const c = (await action(cookie, 'campaign.createDraft', { name: 'Seiten-API', goalType: 'leads' })).json() as { data: { campaignId: string } };
    const f = (await action(cookie, 'form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Kontakt' })).json() as { data: { formId: string } };
    await action(cookie, 'form.save', { formId: f.data.formId, definition: defaultFormDefinition('contact', 'Kontakt', { privacyUrl: 'https://example.test/datenschutz' }) });
    await action(cookie, 'form.publishWeb', { formId: f.data.formId });
    const p = (await action(cookie, 'page.create', { campaignId: c.data.campaignId, pageType: 'landing', name: 'Angebot' })).json() as { data: { pageId: string; slug: string } };
    const detail = (await app.inject({ method: 'GET', url: `/api/pages/${p.data.pageId}`, headers: { cookie } })).json() as { page: { draft: any; revision: number } };
    const doc = detail.page.draft;
    doc.legal = { imprintUrl: 'https://example.test/impressum', privacyUrl: 'https://example.test/datenschutz' };
    doc.sections[0].props.headline = 'Angebot </style><script>alert(1)</script>';
    let res = await action(cookie, 'page.save', { pageId: p.data.pageId, document: doc });
    expect(res.statusCode).toBe(200);
    res = await action(cookie, 'page.publish', { pageId: p.data.pageId });
    expect(res.statusCode).toBe(200);

    const page = await app.inject({ method: 'GET', url: `/p/${tn!.slug}/${p.data.slug}?oa=ad-123&utm_source=meta&evil=1` });
    expect(page.statusCode).toBe(200);
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(page.body).not.toContain('<script>alert(1)</script>');
    const iframe = page.body.match(/<iframe class="embed-form" src="([^"]+)"/)![1]!.replace(/&amp;/g, '&');
    expect(iframe).toContain(`/p/f/${f.data.formId}?embed=1&pg=`);
    expect(iframe).toContain('oa=ad-123');
    expect(iframe).not.toContain('evil');
    expect(page.headers['x-robots-tag']).toBe('noindex, nofollow');

    // Asset nur, wenn von der Seite referenziert; unbekannte Seiten → 404
    expect((await app.inject({ method: 'GET', url: `/p/${tn!.slug}/${p.data.slug}/a/${crypto.randomUUID()}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/p/${tn!.slug}/gibt-es-nicht` })).statusCode).toBe(404);

    // Vorschau: nur angemeldet, fremder Mandant sieht nichts
    expect((await app.inject({ method: 'GET', url: `/api/pages/${p.data.pageId}/preview` })).statusCode).toBe(401);
    const prev = await app.inject({ method: 'GET', url: `/api/pages/${p.data.pageId}/preview`, headers: { cookie } });
    expect(prev.statusCode).toBe(200);
    expect(prev.body).toContain('okun_test=');
    const other = await createUserWithTenant(deps);
    const otherCookie = await loginCookie(other.email);
    expect((await app.inject({ method: 'GET', url: `/api/pages/${p.data.pageId}/preview`, headers: { cookie: otherCookie } })).statusCode).toBe(404);
  });
});
