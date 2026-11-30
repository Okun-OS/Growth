/**
 * Produktzugang nach Registrierung (Vorgabe OKUN): Neue Unternehmen sehen erst nach gebuchtem Tarif (sofort) oder
 * nach einer Demo (Freischaltung durch OKUN) den Kundenbereich. Serverseitig gesperrt; erlaubt sind nur Tarifbuchung,
 * Demo-Anfrage und Zugangsstatus. Bestehende bzw. von OKUN angelegte Unternehmen sind nicht betroffen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { demoRequests, notifications, tenants, withTenant } from '@okun/db';
import { buildServer, SESSION_COOKIE } from '../src/server.js';
import { createCore, createStaffUser, loadConfig, silentLogger } from '../../../packages/core/src/index.js';
import { totpCode } from '../../../packages/core/src/crypto.js';
import { latestMailLink, TEST_PASSWORD, testCore, uniqueEmail } from '../../../packages/core/test/helpers.js';

const H = { 'x-okun-request': '1', 'content-type': 'application/json' };
const deps = createCore(loadConfig({ ...process.env, ACCESS_GATE: 'demo_or_subscription' }), { log: silentLogger });
const openDeps = createCore(loadConfig({ ...process.env, ACCESS_GATE: 'off' }), { log: silentLogger });
let app: FastifyInstance;
let open: FastifyInstance;

beforeAll(async () => {
  app = await buildServer(deps);
  open = await buildServer(openDeps);
});
afterAll(async () => {
  await app.close();
  await open.close();
});

const cookieOf = (res: { headers: Record<string, unknown> }) => String(Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : res.headers['set-cookie']).split(';')[0]!;

/** Registrierung über die API wie in der Web-App: Konto, Bestätigung, Anmeldung, Unternehmen */
async function signup(server: FastifyInstance) {
  const email = uniqueEmail('zugang');
  expect((await server.inject({ method: 'POST', url: '/api/auth/register', headers: H, payload: { email, password: TEST_PASSWORD, displayName: 'Olivia Sommer', acceptTerms: true, acceptPrivacy: true } })).statusCode).toBe(200);
  const token = await latestMailLink(testCore(), email, '/auth/verify');
  expect((await server.inject({ method: 'POST', url: '/api/auth/verify', headers: H, payload: { token } })).statusCode).toBe(200);
  const login = await server.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: TEST_PASSWORD } });
  const cookie = cookieOf(login);
  const ws = await server.inject({ method: 'POST', url: '/api/workspaces', headers: { ...H, cookie }, payload: { name: `Zugang ${Date.now().toString(36)}` } });
  expect(ws.statusCode).toBe(200);
  const { tenantId, access } = ws.json() as { tenantId: string; access: string };
  const act = (name: string, payload: unknown) => server.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as Record<string, unknown> });
  return { email, cookie, tenantId, access, act };
}

async function staffCookie(roles: ('management' | 'support' | 'finance')[]) {
  const email = `staff-${Math.random().toString(36).slice(2, 8)}@okun.test`;
  const password = 'Sehr-sicheres-Passwort-2026';
  await createStaffUser(testCore(), { email, displayName: 'Zugang Test', roles, password });
  const cookie = cookieOf(await app.inject({ method: 'POST', url: '/api/admin/auth/login', headers: H, payload: { email, password } }));
  const { secret } = (await app.inject({ method: 'POST', url: '/api/admin/auth/mfa/start', headers: { ...H, cookie } })).json() as { secret: string };
  await app.inject({ method: 'POST', url: '/api/admin/auth/mfa/confirm', headers: { ...H, cookie }, payload: { code: totpCode(secret) } });
  return cookie;
}

describe('Zugang erst nach Tarif oder Demo', () => {
  it('neues Unternehmen: Kundenbereich gesperrt, Tarifbuchung schaltet sofort frei', async () => {
    const u = await signup(app);
    expect(u.access).toBe('pending');
    const session = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: u.cookie } })).json() as { session: { memberships: { tenantAccess: string }[] } };
    expect(session.session.memberships[0]!.tenantAccess).toBe('pending');

    // Kundenbereich und schreibende Aktionen gesperrt (auch per direktem API-Aufruf)
    const dash = await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: u.cookie } });
    expect(dash.statusCode).toBe(412);
    expect(dash.json()).toMatchObject({ error: { details: { reason: 'access_pending' } } });
    expect((await u.act('campaign.createDraft', { name: 'Gesperrt', goalType: 'leads' })).statusCode).toBe(412);
    expect((await app.inject({ method: 'GET', url: '/api/campaigns', headers: { cookie: u.cookie } })).statusCode).toBe(412);

    // Erlaubt: Zugangsstatus, Abrechnung lesen, Tarif buchen
    const access = (await app.inject({ method: 'GET', url: '/api/access', headers: { cookie: u.cookie } })).json() as { access: string };
    expect(access.access).toBe('pending');
    expect((await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: u.cookie } })).statusCode).toBe(200);
    expect((await u.act('billing.saveDetails', { companyName: 'Sommer Solar GmbH', street: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' })).statusCode).toBe(200);
    const start = (await u.act('billing.startTariffSelection', { tariff: 'subscription', acceptTerms: true, returnPath: '/access' })).json() as { data: { sessionId: string; url: string } };
    expect(start.data.url).toContain('return=%2Faccess');
    expect((await app.inject({ method: 'POST', url: '/api/sandbox/payments/complete', headers: { ...H, cookie: u.cookie }, payload: { sessionId: start.data.sessionId } })).statusCode).toBe(200);
    expect((await u.act('billing.confirmTariff', { tariff: 'subscription', sessionId: start.data.sessionId })).statusCode).toBe(200);

    expect((await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: u.cookie } })).statusCode).toBe(200);
    const [t] = await testCore().db.system.select().from(tenants).where(eq(tenants.id, u.tenantId));
    expect(t).toMatchObject({ access: 'granted', accessGrantedVia: 'subscription' });
  });

  it('Demo: Anfrage ohne Duplikate, Termin durch OKUN, Freischaltung nach der Demo mit Benachrichtigung', async () => {
    const u = await signup(app);
    let res = await u.act('access.requestDemo', { contactName: 'Olivia Sommer', phone: '+49 30 1234567', preferredTimes: 'Di vormittags', message: 'Wir möchten Solaranlagen bewerben.' });
    expect(res.statusCode).toBe(200);
    res = await u.act('access.requestDemo', { contactName: 'Olivia Sommer', preferredTimes: 'Do nachmittags' });
    expect(res.json()).toMatchObject({ summary: 'Demo-Anfrage aktualisiert' });
    expect((await u.act('access.requestDemo', { contactName: 'X', phone: 'abc' })).statusCode).toBe(422);
    const rows = await withTenant(testCore().db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(demoRequests));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ preferredTimes: 'Do nachmittags', status: 'requested' });

    // Superadmin: Finanzrolle darf nicht freischalten; Support hält Termin fest und schaltet frei
    const finance = await staffCookie(['finance']);
    expect((await app.inject({ method: 'POST', url: `/api/admin/tenants/${u.tenantId}/access`, headers: { ...H, cookie: finance }, payload: { via: 'demo', reason: 'Demo durchgeführt' } })).statusCode).toBe(403);
    const support = await staffCookie(['support']);
    const queue = (await app.inject({ method: 'GET', url: '/api/admin/access', headers: { cookie: support } })).json() as { items: { tenantId: string; demo: { id: string; contactName: string } | null }[] };
    const item = queue.items.find((i) => i.tenantId === u.tenantId)!;
    expect(item.demo).toMatchObject({ contactName: 'Olivia Sommer' });
    expect((await app.inject({ method: 'POST', url: `/api/admin/demo-requests/${item.demo!.id}`, headers: { ...H, cookie: support }, payload: { status: 'scheduled' } })).statusCode).toBe(422);
    const when = new Date(Date.now() + 2 * 86400_000).toISOString();
    expect((await app.inject({ method: 'POST', url: `/api/admin/demo-requests/${item.demo!.id}`, headers: { ...H, cookie: support }, payload: { status: 'scheduled', scheduledFor: when, staffNote: 'Telefonisch bestätigt' } })).statusCode).toBe(200);
    const status = (await app.inject({ method: 'GET', url: '/api/access', headers: { cookie: u.cookie } })).json() as { demoRequests: { status: string; scheduledFor: string }[] };
    expect(status.demoRequests[0]).toMatchObject({ status: 'scheduled' });
    expect((await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: u.cookie } })).statusCode).toBe(412);

    expect((await app.inject({ method: 'POST', url: `/api/admin/tenants/${u.tenantId}/access`, headers: { ...H, cookie: support }, payload: { via: 'demo', reason: 'Demo am Dienstag durchgeführt' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: u.cookie } })).statusCode).toBe(200);
    const [t] = await testCore().db.system.select().from(tenants).where(eq(tenants.id, u.tenantId));
    expect(t).toMatchObject({ access: 'granted', accessGrantedVia: 'demo' });
    const notes = await withTenant(testCore().db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(notifications));
    expect(notes.map((n) => n.title)).toEqual(expect.arrayContaining(['Dein Demo-Termin steht', 'Dein Zugang zu OKUN Growth ist freigeschaltet']));
    const [demo] = await withTenant(testCore().db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(demoRequests));
    expect(demo!.status).toBe('completed');
    // Nach der Freischaltung keine weitere Anfrage nötig
    expect((await u.act('access.requestDemo', { contactName: 'Olivia Sommer' })).statusCode).toBe(412);
  });

  it('Demo-Anfragen sind mandantengetrennt; mit ACCESS_GATE=off sind neue Unternehmen sofort freigeschaltet', async () => {
    const a = await signup(app);
    const b = await signup(app);
    await a.act('access.requestDemo', { contactName: 'Anna A.' });
    expect(await withTenant(testCore().db.app, { tenantId: b.tenantId }, (tx) => tx.select().from(demoRequests))).toHaveLength(0);
    const own = (await app.inject({ method: 'GET', url: '/api/access', headers: { cookie: b.cookie } })).json() as { demoRequests: unknown[] };
    expect(own.demoRequests).toHaveLength(0);

    const u = await signup(open);
    expect(u.access).toBe('granted');
    expect((await open.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: u.cookie } })).statusCode).toBe(200);
  });
});
