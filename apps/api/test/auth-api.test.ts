import { describe, expect, it, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { testCore, uniqueEmail, latestMailLink, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';

const deps = testCore();
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  app = await buildServer(deps);
});

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : String(raw);
  return first.split(';')[0]!;
}

describe('Auth-API', () => {
  it('verweigert zustandsändernde Requests ohne Sicherheits-Header (CSRF)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@b.de', password: 'x' } });
    expect(res.statusCode).toBe(403);
  });

  it('verweigert fremde Origins', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { ...H, origin: 'https://evil.example' }, payload: { email: 'a@b.de', password: 'x' } });
    expect(res.statusCode).toBe(403);
  });

  it('kompletter Ablauf: Registrierung, Bestätigung, Login, Workspace, /me, Logout', async () => {
    const email = uniqueEmail('api');
    let res = await app.inject({ method: 'POST', url: '/api/auth/register', headers: H, payload: { email, password: TEST_PASSWORD, displayName: 'Api Test', acceptTerms: true, acceptPrivacy: true } });
    expect(res.statusCode).toBe(200);
    const token = await latestMailLink(deps, email, '/auth/verify');
    res = await app.inject({ method: 'POST', url: '/api/auth/verify', headers: H, payload: { token } });
    expect(res.json()).toEqual({ ok: true });

    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: TEST_PASSWORD } });
    expect(res.statusCode).toBe(200);
    const cookie = cookieFrom(res);
    expect(cookie).toMatch(/^okun_session=/);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly/i);

    // Ohne Workspace: Aktionen erfordern ein Unternehmen
    res = await app.inject({ method: 'POST', url: '/api/actions/campaign.createDraft', headers: { ...H, cookie }, payload: {} });
    expect(res.statusCode).toBe(412);
    expect(res.json().error.details.reason).toBe('no_tenant');

    res = await app.inject({ method: 'POST', url: '/api/workspaces', headers: { ...H, cookie }, payload: { name: 'API Test GmbH' } });
    expect(res.statusCode).toBe(200);

    res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    const me = res.json();
    expect(me.session.email).toBe(email);
    expect(me.role).toBe('owner');
    expect(me.session.memberships[0].tenantName).toBe('API Test GmbH');

    res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie } });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(res.json().session).toBeNull();
  });
});
