/**
 * Gehosteter Betrieb (Railway): Auslieferung der Web-App, Healthcheck, Testumgebung (gehärtet, nicht indexierbar,
 * ohne Entwicklungsrouten), Client-IP hinter dem Proxy, E-Mail-Postausgang nur für Mitarbeitende (SA31) und
 * Passwortwechsel im Superadmin (SA37).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { auditLog, sessions } from '@okun/db';
import { buildServer } from '../src/server.js';
import { adminOutbox, createCore, createStaffUser, loadConfig, outboxAvailable, resolveStaffSession, silentLogger } from '../../../packages/core/src/index.js';
import { totpCode } from '../../../packages/core/src/crypto.js';
import { createUserWithTenant, TEST_PASSWORD, testCore, uniqueEmail } from '../../../packages/core/test/helpers.js';

const H = { 'x-okun-request': '1', 'content-type': 'application/json' };
const web = mkdtempSync(path.join(os.tmpdir(), 'okun-web-'));
mkdirSync(path.join(web, 'assets'));
writeFileSync(path.join(web, 'index.html'), '<!doctype html><html lang="de"><body><div id="root"></div><script type="module" src="/assets/app-abc123.js"></script></body></html>');
writeFileSync(path.join(web, 'assets', 'app-abc123.js'), 'console.log("ok");');

const deps = createCore(loadConfig({ ...process.env, WEB_DIST_DIR: web }), { log: silentLogger });
const stagingDeps = createCore(
  loadConfig({
    ...process.env,
    NODE_ENV: 'production',
    APP_STAGE: 'staging',
    APP_BASE_URL: 'https://staging.example',
    API_BASE_URL: 'https://staging.example',
    WEB_DIST_DIR: web,
    OKUN_PROCESS: 'all',
    STORAGE_LOCAL_DIR: path.join(web, 'storage'),
    CLIENT_IP_HEADER: 'x-real-ip',
  }),
  { log: silentLogger },
);
let app: FastifyInstance;
let staging: FastifyInstance;

beforeAll(async () => {
  app = await buildServer(deps);
  staging = await buildServer(stagingDeps);
});
afterAll(async () => {
  await app.close();
  await staging.close();
});

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
};

async function staffWithMfa(server: FastifyInstance, roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[], password = 'Sehr-sicheres-Passwort-2026') {
  const email = `staff-${Math.random().toString(36).slice(2, 8)}@okun.test`;
  await createStaffUser(testCore(), { email, displayName: 'Hosting Test', roles, password });
  const cookie = cookieOf(await server.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email, password } }));
  const { secret } = (await server.inject({ method: 'POST', url: '/api/admin/auth/mfa/start', headers: { ...H, cookie } })).json() as { secret: string };
  expect((await server.inject({ method: 'POST', url: '/api/admin/auth/mfa/confirm', headers: { ...H, cookie }, payload: { code: totpCode(secret) } })).statusCode).toBe(200);
  return { email, password, cookie, secret };
}

describe('Web-App-Auslieferung und Healthcheck', () => {
  it('liefert index.html ohne Cache, Assets langlebig; App-Pfade → App, API-Pfade → JSON-404', async () => {
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toContain('text/html');
    expect(root.headers['cache-control']).toBe('no-cache');
    const csp = String(root.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(root.body).toContain('id="root"');
    const deep = await app.inject({ method: 'GET', url: '/campaigns/abc/setup?tab=1' });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('id="root"');
    const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');
    for (const [method, url] of [['GET', '/assets/fehlt.js'], ['GET', '/api/gibt-es-nicht'], ['POST', '/irgendwo']] as const) {
      const res = await app.inject({ method, url, headers: H, payload: method === 'POST' ? {} : undefined });
      expect(res.statusCode, url).toBe(404);
      expect(res.json().error.code).toBe('not_found');
    }
  });

  it('Healthcheck prüft die Datenbank und verrät keine Adapter; Umgebungsinfo für die Web-App', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, version: expect.any(String), stage: 'development' });
    expect((await app.inject({ method: 'GET', url: '/api/environment' })).json()).toEqual({ stage: 'development', emailDelivery: 'outbox', legalVersions: { agb: expect.stringContaining('entwurf'), datenschutz: expect.stringContaining('entwurf') } });
    expect((await app.inject({ method: 'GET', url: '/robots.txt' })).body).toContain('Disallow: /\n');
  });
});

describe('Testumgebung (APP_STAGE=staging)', () => {
  it('gehärtet: nicht indexierbar, keine Entwicklungs-Outbox, sichere Cookies', async () => {
    const root = await staging.inject({ method: 'GET', url: '/' });
    expect(root.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await staging.inject({ method: 'GET', url: '/api/health' })).headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await staging.inject({ method: 'GET', url: '/robots.txt' })).body).toBe('User-agent: *\nDisallow: /\n');
    expect((await staging.inject({ method: 'GET', url: '/api/dev/mail' })).statusCode).toBe(404);
    expect((await staging.inject({ method: 'GET', url: '/api/environment' })).json()).toMatchObject({ stage: 'staging', emailDelivery: 'outbox' });
    const u = await createUserWithTenant(deps);
    const login = await staging.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: u.email, password: TEST_PASSWORD } });
    expect(login.statusCode).toBe(200);
    expect(String(login.headers['set-cookie'])).toMatch(/HttpOnly/i);
    expect(String(login.headers['set-cookie'])).toMatch(/Secure/i);
    // Fremde Herkunft wird abgelehnt (CSRF)
    const foreign = await staging.inject({ method: 'POST', url: '/api/auth/login', headers: { ...H, origin: 'https://angreifer.example' }, payload: { email: u.email, password: TEST_PASSWORD } });
    expect(foreign.statusCode).toBe(403);
  });
});

describe('Client-IP hinter dem Proxy des Hosters', () => {
  const lastIpHash = async (userId: string) => (await deps.db.system.select({ ipHash: sessions.ipHash }).from(sessions).where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt)).limit(1))[0]?.ipHash;

  it('Railway: X-Real-IP des Hosters; gefälschtes X-Forwarded-For bleibt wirkungslos', async () => {
    const u = await createUserWithTenant(deps);
    const res = await staging.inject({ method: 'POST', url: '/api/auth/login', headers: { ...H, 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.99' }, payload: { email: u.email, password: TEST_PASSWORD } });
    expect(res.statusCode).toBe(200);
    expect(await lastIpHash(u.userId)).toBe(deps.crypto.pseudonymize('203.0.113.7'));
  });

  it('ohne Hoster-Header: nur eine Proxy-Stufe vertrauenswürdig (rechter X-Forwarded-For-Eintrag); X-Real-IP wird ignoriert', async () => {
    const u = await createUserWithTenant(deps);
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { ...H, 'x-forwarded-for': '198.51.100.1, 192.0.2.10', 'x-real-ip': '203.0.113.99' }, payload: { email: u.email, password: TEST_PASSWORD } });
    expect(res.statusCode).toBe(200);
    expect(await lastIpHash(u.userId)).toBe(deps.crypto.pseudonymize('192.0.2.10'));
  });

  it('Ratenbegrenzung zählt je Client-IP (nicht je gefälschtem Header)', async () => {
    const email = uniqueEmail('limit');
    const attempt = (realIp: string, spoof: string) => staging.inject({ method: 'POST', url: '/api/auth/login', headers: { ...H, 'x-real-ip': realIp, 'x-forwarded-for': spoof }, payload: { email, password: 'Falsches-Passwort-2026' } });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await attempt('203.0.113.50', `198.51.100.${i}`)).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    // Andere echte Client-IP ist nicht betroffen
    expect((await attempt('203.0.113.51', '198.51.100.1')).statusCode).toBe(401);
  });
});

describe('E-Mail-Postausgang der Testumgebung (SA31)', () => {
  it('nur angemeldete Mitarbeitende mit passender Rolle; jede Einsicht wird protokolliert', async () => {
    const reg = uniqueEmail('postausgang');
    expect((await staging.inject({ method: 'POST', url: '/api/auth/register', headers: H, payload: { email: reg, password: TEST_PASSWORD, displayName: 'Test Person', acceptTerms: true, acceptPrivacy: true } })).statusCode).toBe(200);
    expect((await staging.inject({ method: 'GET', url: '/api/admin/outbox' })).statusCode).toBe(401);

    const finance = await staffWithMfa(staging, ['finance']);
    expect((await staging.inject({ method: 'GET', url: '/api/admin/outbox', headers: { cookie: finance.cookie } })).statusCode).toBe(403);

    const support = await staffWithMfa(staging, ['support']);
    const me = (await staging.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie: support.cookie } })).json() as { environment: { stage: string; outbox: boolean } };
    expect(me.environment).toEqual({ stage: 'staging', outbox: true });
    const res = await staging.inject({ method: 'GET', url: '/api/admin/outbox', headers: { cookie: support.cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { mails: { to: string; text: string }[] };
    expect(body.mails.length).toBeLessThanOrEqual(50);
    expect(body.mails.find((m) => m.to === reg)?.text).toContain('https://staging.example/auth/verify?token=');
    const session = await resolveStaffSession(deps, decodeURIComponent(support.cookie.split('=')[1]!));
    const audits = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.action, 'staff.outbox_viewed'), eq(auditLog.actorId, session!.staffId)));
    expect(audits).toHaveLength(1);
  });

  it('im Livebetrieb oder mit echtem E-Mail-Versand nicht verfügbar', async () => {
    const support = await staffWithMfa(app, ['support']);
    const session = await resolveStaffSession(deps, decodeURIComponent(support.cookie.split('=')[1]!));
    expect(outboxAvailable(deps)).toBe(true);
    const live = { ...deps, config: { ...deps.config, stage: 'production' as const } };
    expect(outboxAvailable(live)).toBe(false);
    await expect(adminOutbox(live, session)).rejects.toMatchObject({ code: 'not_found' });
    expect(outboxAvailable({ ...deps, config: { ...deps.config, EMAIL_TRANSPORT: 'resend' as const, RESEND_API_KEY: 're_platzhalter' } })).toBe(false);
  });
});

describe('Passwortwechsel im Superadmin (SA37)', () => {
  it('prüft aktuelles Passwort und Regeln, beendet andere Sitzungen, altes Passwort ungültig', async () => {
    const a = await staffWithMfa(app, ['tech']);
    // zweite Sitzung desselben Kontos (z. B. anderes Gerät)
    const second = cookieOf(await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email: a.email, password: a.password } }));
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/mfa/verify', headers: { ...H, cookie: second }, payload: { code: totpCode(a.secret) } })).statusCode).toBe(200);
    // Ohne zweiten Faktor kein Passwortwechsel
    const unverified = cookieOf(await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email: a.email, password: a.password } }));
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/password', headers: { ...H, cookie: unverified }, payload: { currentPassword: a.password, newPassword: 'Eine-ganz-neue-Passphrase-2026' } })).statusCode).toBe(401);

    const change = (currentPassword: string, newPassword: string) => app.inject({ method: 'POST', url: '/api/admin/auth/password', headers: { ...H, cookie: a.cookie }, payload: { currentPassword, newPassword } });
    expect((await change('Falsches-Passwort-2026', 'Eine-ganz-neue-Passphrase-2026')).statusCode).toBe(422);
    expect((await change(a.password, 'zu-kurz')).statusCode).toBe(422);
    expect((await change(a.password, a.password)).statusCode).toBe(422);
    expect((await change(a.password, `${a.email.split('@')[0]}-mit-langem-Rest`)).statusCode).toBe(422);
    const ok = await change(a.password, 'Eine-ganz-neue-Passphrase-2026');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().endedSessions).toBe(2);

    expect((await app.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie: a.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie: second } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email: a.email, password: a.password } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email: a.email, password: 'Eine-ganz-neue-Passphrase-2026' } })).statusCode).toBe(200);

    const session = await resolveStaffSession(deps, decodeURIComponent(a.cookie.split('=')[1]!));
    const actions = (await deps.db.system.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.actorId, session!.staffId))).map((r) => r.action);
    expect(actions).toContain('staff.password_changed');
    expect(actions).toContain('staff.password_change_failed');
  });
});
