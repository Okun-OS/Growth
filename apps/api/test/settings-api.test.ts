import { describe, expect, it, beforeAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { emailOutbox } from '@okun/db';
import { buildServer } from '../src/server.js';
import { createUserWithTenant, latestMailLink, testCore, uniqueEmail, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';
import { registerUser, verifyEmail } from '../../../packages/core/src/index.js';

const deps = testCore();
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  app = await buildServer(deps);
});

async function loginCookie(email: string, password = TEST_PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

const action = (cookie: string, name: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as object });

describe('Team, Rollen und Leserechte (D06, O07)', () => {
  it('Einladung → Annahme mit passender E-Mail → Nur-lesen-Rolle sieht keine Abrechnung', async () => {
    const owner = await createUserWithTenant(deps);
    const ownerCookie = await loginCookie(owner.email);
    const inviteeEmail = uniqueEmail('viewer');

    let res = await action(ownerCookie, 'team.invite', { email: inviteeEmail, role: 'viewer' });
    expect(res.statusCode).toBe(200);
    const [mail] = await deps.db.system.select().from(emailOutbox).where(eq(emailOutbox.toEmail, inviteeEmail));
    const token = mail!.bodyText.match(/token=([A-Za-z0-9_-]+)/)![1]!;

    // Eingeladene Person registriert sich und nimmt an
    await registerUser(deps, { email: inviteeEmail, password: TEST_PASSWORD, displayName: 'Vera Viewer', acceptTerms: true, acceptPrivacy: true });
    await verifyEmail(deps, await latestMailLink(deps, inviteeEmail, '/auth/verify'));
    const viewerCookie = await loginCookie(inviteeEmail);
    res = await app.inject({ method: 'POST', url: '/api/invitations/accept', headers: { ...H, cookie: viewerCookie }, payload: { token } });
    expect(res.statusCode).toBe(200);

    // Leserechte gemäß Rollenmatrix
    res = await app.inject({ method: 'GET', url: '/api/campaigns', headers: { cookie: viewerCookie } });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: viewerCookie } });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'GET', url: '/api/team/invitations', headers: { cookie: viewerCookie } });
    expect(res.statusCode).toBe(403);
    // Schreibaktionen ohne Recht
    res = await action(viewerCookie, 'campaign.createDraft', { name: 'Darf nicht' });
    expect(res.statusCode).toBe(403);

    // Rolle ändern, dann entfernen – Zugriff endet sofort
    const team = (await app.inject({ method: 'GET', url: '/api/team', headers: { cookie: ownerCookie } })).json() as { id: string; email: string }[];
    const m = team.find((x) => x.email === inviteeEmail)!;
    res = await action(ownerCookie, 'team.changeRole', { membershipId: m.id, role: 'marketing' });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: viewerCookie } });
    expect(res.statusCode).toBe(200);
    res = await action(ownerCookie, 'team.remove', { membershipId: m.id });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: '/api/campaigns', headers: { cookie: viewerCookie } });
    expect(res.statusCode).toBe(412);
  });

  it('Inhaberrolle ist geschützt; eigene Rolle nicht selbst änderbar', async () => {
    const owner = await createUserWithTenant(deps);
    const cookie = await loginCookie(owner.email);
    const team = (await app.inject({ method: 'GET', url: '/api/team', headers: { cookie } })).json() as { id: string }[];
    const res = await action(cookie, 'team.changeRole', { membershipId: team[0]!.id, role: 'admin' });
    expect(res.statusCode).toBe(403);
    const inv = await action(cookie, 'team.invite', { email: uniqueEmail(), role: 'owner' });
    expect(inv.statusCode).toBe(422);
  });

  it('Abrechnungsregeln sind keine Kundenaktion', async () => {
    const owner = await createUserWithTenant(deps);
    const cookie = await loginCookie(owner.email);
    const res = await action(cookie, 'billing.updateRules', { duplicateWindowDays: 1 });
    expect(res.statusCode).toBe(404);
  });
});

describe('Konto-Sicherheit (O05, O08)', () => {
  it('Passwort ändern meldet andere Sitzungen ab; falsches aktuelles Passwort wird abgelehnt', async () => {
    const u = await createUserWithTenant(deps);
    const a = await loginCookie(u.email);
    const b = await loginCookie(u.email);
    let res = await app.inject({ method: 'POST', url: '/api/auth/password/change', headers: { ...H, cookie: a }, payload: { currentPassword: 'falsch-falsch-falsch', newPassword: 'Neues-Passwort-2026!' } });
    expect(res.statusCode).toBe(422);
    res = await app.inject({ method: 'POST', url: '/api/auth/password/change', headers: { ...H, cookie: a }, payload: { currentPassword: TEST_PASSWORD, newPassword: 'Neues-Passwort-2026!' } });
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: a } })).json().session).not.toBeNull();
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: b } })).json().session).toBeNull();
    await loginCookie(u.email, 'Neues-Passwort-2026!');
  });

  it('aktive MFA kann nicht ohne Code durch Neueinrichtung ausgehebelt werden', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = await loginCookie(u.email);
    const setup = (await app.inject({ method: 'POST', url: '/api/auth/mfa/setup', headers: { ...H, cookie } })).json() as { secret: string };
    const { totpCode } = await import('../../../packages/core/src/crypto.js');
    let res = await app.inject({ method: 'POST', url: '/api/auth/mfa/confirm', headers: { ...H, cookie }, payload: { code: totpCode(setup.secret) } });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'POST', url: '/api/auth/mfa/setup', headers: { ...H, cookie } });
    expect(res.statusCode).toBe(412);
    res = await app.inject({ method: 'POST', url: '/api/auth/mfa/disable', headers: { ...H, cookie }, payload: { code: '000000' } });
    expect(res.statusCode).toBe(422);
    res = await app.inject({ method: 'POST', url: '/api/auth/mfa/disable', headers: { ...H, cookie }, payload: { code: totpCode(setup.secret) } });
    expect(res.statusCode).toBe(200);
  });
});

describe('Integrationscenter & Onboarding (I12–I16, O15–O16)', () => {
  it('Testverbindung für Meta: gekennzeichnet, Werbekonto vorhanden, Onboarding-Schritt erfüllt; Live nicht konfiguriert', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = await loginCookie(u.email);
    let onboarding = (await app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).json() as { steps: { key: string; done: boolean; sandbox: boolean }[] };
    expect(onboarding.steps.find((s) => s.key === 'ad_accounts')!.done).toBe(false);

    let res = await action(cookie, 'integration.startLiveConnect', { provider: 'meta_ads' });
    expect(res.statusCode).toBe(501);
    res = await action(cookie, 'integration.connectSandbox', { provider: 'meta_ads' });
    expect(res.statusCode).toBe(200);
    const overview = (await app.inject({ method: 'GET', url: '/api/integrations', headers: { cookie } })).json() as { library: { provider: string; state: string; connections: { mode: string; resources: { type: string }[] }[] }[] };
    const meta = overview.library.find((l) => l.provider === 'meta_ads')!;
    expect(meta.state).toBe('connected');
    expect(meta.connections[0]!.mode).toBe('sandbox');
    expect(meta.connections[0]!.resources.some((r) => r.type === 'meta_ad_account')).toBe(true);

    onboarding = (await app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).json();
    const step = onboarding.steps.find((s) => s.key === 'ad_accounts')!;
    expect(step.done).toBe(true);
    expect(step.sandbox).toBe(true);

    // Pflichtschritte können nicht übersprungen werden, optionale schon
    res = await action(cookie, 'onboarding.skipStep', { step: 'tariff', skip: true });
    expect(res.statusCode).toBe(412);
    res = await action(cookie, 'onboarding.skipStep', { step: 'whatsapp', skip: true });
    expect(res.statusCode).toBe(200);
  });
});
