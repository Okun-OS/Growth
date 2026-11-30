import { describe, expect, it, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { createStaffUser } from '../../../packages/core/src/index.js';
import { totpCode } from '../../../packages/core/src/crypto.js';
import { createUserWithTenant, testCore, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';

const deps = testCore();
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  app = await buildServer(deps);
});

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
};

describe('Superadmin-API (SA01, SA37)', () => {
  it('getrennte Anmeldung: Kundensitzung öffnet keinen Admin-Bereich; ohne MFA kein Zugriff; CSRF-Header Pflicht', async () => {
    const u = await createUserWithTenant(deps);
    const customer = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: u.email, password: TEST_PASSWORD } }));
    expect((await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: customer } })).statusCode).toBe(401);

    const email = `staff-${Math.random().toString(36).slice(2, 8)}@okun.test`;
    await createStaffUser(deps, { email, displayName: 'API Test', roles: ['finance'], password: 'Sehr-sicheres-Passwort-2026' });
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: { 'content-type': 'application/json' }, payload: { email, password: 'Sehr-sicheres-Passwort-2026' } })).statusCode).toBe(403);
    const login = await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email, password: 'Sehr-sicheres-Passwort-2026' } });
    expect(login.statusCode).toBe(200);
    expect(String(login.headers['set-cookie'])).toContain('Path=/api/admin');
    expect(String(login.headers['set-cookie'])).toContain('SameSite=Strict');
    const staff = cookieOf(login);
    const blocked = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: staff } });
    expect(blocked.statusCode).toBe(401);
    expect(blocked.json().error.details.reason).toBe('mfa_required');
    const { secret } = (await app.inject({ method: 'POST', url: '/api/admin/auth/mfa/start', headers: { ...H, cookie: staff } })).json() as { secret: string };
    expect((await app.inject({ method: 'POST', url: '/api/admin/auth/mfa/confirm', headers: { ...H, cookie: staff }, payload: { code: totpCode(secret) } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: staff } })).statusCode).toBe(200);
    // Finance darf keine Systemjobs wiederholen und keinen globalen Stopp setzen
    expect((await app.inject({ method: 'POST', url: '/api/admin/system/global-stop', headers: { ...H, cookie: staff }, payload: { stopped: true, reason: 'Darf nicht' } })).statusCode).toBe(403);
    // Admin-Sitzung öffnet keine Kunden-API
    expect((await app.inject({ method: 'GET', url: '/api/campaigns', headers: { cookie: staff } })).statusCode).toBe(401);
  });
});
