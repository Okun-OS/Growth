/**
 * Meta live über HTTP: Rückleitung nach der Anmeldung (state an Sitzung gebunden, Abbruch, Fehler, Neuladen ohne
 * doppelte Einlösung), Deautorisierung und Datenlöschung per signed_request, keine Codes in Protokoll-URLs.
 * Gegen einen lokalen Nachbau der Graph API – keine echten Zugänge.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { integrationConnections, withTenant } from '@okun/db';
import { buildServer, logSafeUrl, SESSION_COOKIE } from '../src/server.js';
import { createCore, loadConfig, silentLogger, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';
import { FAKE_META, signedRequest, startFakeMetaGraph, type FakeMetaGraph } from '../../../packages/integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(
    loadConfig({ ...process.env, META_APP_ID: FAKE_META.appId, META_APP_SECRET: FAKE_META.appSecret, META_GRAPH_VERSION: FAKE_META.version, META_LOGIN_CONFIG_ID: FAKE_META.configId, META_GRAPH_BASE_URL: fake.url, META_DIALOG_BASE_URL: 'https://www.facebook.test' }),
    { log: silentLogger },
  );
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
  await fake.close();
});

async function user() {
  const u = await createUserWithTenant(deps);
  return { ...u, cookie: `${SESSION_COOKIE}=${u.sessionToken}` };
}

async function startState(cookie: string) {
  const res = await app.inject({ method: 'POST', url: '/api/actions/integration.startLiveConnect', headers: { ...H, cookie }, payload: { provider: 'meta_ads' } });
  expect(res.statusCode).toBe(200);
  return new URL((res.json() as { data: { url: string } }).data.url).searchParams.get('state')!;
}

const callback = (query: Record<string, string>, cookie?: string) =>
  app.inject({ method: 'GET', url: `/api/integrations/meta_ads/callback?${new URLSearchParams(query)}`, headers: cookie ? { cookie } : {} });

const target = (res: { headers: Record<string, unknown> }) => new URL(String(res.headers.location));

describe('Rückleitung nach der Meta-Anmeldung', () => {
  it('nur mit passender Sitzung und gültigem state; Abbruch und Fehler werden verständlich zurückgemeldet', async () => {
    const a = await user();
    const b = await user();
    const state = await startState(a.cookie);

    let res = await callback({ code: 'gueltiger-code', state });
    expect(res.statusCode).toBe(303);
    expect(target(res).pathname).toBe('/settings/integrations');
    expect(Object.fromEntries(target(res).searchParams)).toEqual({ provider: 'meta_ads', connect: 'failed', reason: 'session' });
    expect(res.headers['cache-control']).toBe('no-store');

    res = await callback({ code: 'gueltiger-code', state }, b.cookie); // fremde Sitzung mit A's state
    expect(target(res).searchParams.get('reason')).toBe('session');
    res = await callback({ code: 'gueltiger-code', state: `${state}x` }, a.cookie);
    expect(target(res).searchParams.get('reason')).toBe('state');
    res = await callback({ error: 'access_denied', error_reason: 'user_denied', state }, a.cookie);
    expect(target(res).searchParams.get('connect')).toBe('cancelled');
    res = await callback({ code: 'abgelaufen', state }, a.cookie);
    expect(target(res).searchParams.get('connect')).toBe('failed');

    const before = fake.calls.filter((c) => c.path === 'oauth/access_token').length;
    res = await callback({ code: 'gueltiger-code', state }, a.cookie);
    expect(target(res).searchParams.get('connect')).toBe('ok');
    // Neuladen derselben Rückleitung löst den Code nicht erneut ein
    res = await callback({ code: 'gueltiger-code', state }, a.cookie);
    expect(target(res).searchParams.get('connect')).toBe('ok');
    expect(fake.calls.filter((c) => c.path === 'oauth/access_token').length).toBe(before + 1);
    const conns = await withTenant(deps.db.app, { tenantId: a.tenantId }, (tx) => tx.select().from(integrationConnections));
    expect(conns).toHaveLength(1);
    expect(await withTenant(deps.db.app, { tenantId: b.tenantId }, (tx) => tx.select().from(integrationConnections))).toHaveLength(0);
  });

  it('Integrationscenter zeigt die Live-Verbindung mit Konten; Zugangsdaten werden nie ausgeliefert', async () => {
    const a = await user();
    const state = await startState(a.cookie);
    await callback({ code: 'gueltiger-code', state }, a.cookie);
    const res = await app.inject({ method: 'GET', url: '/api/integrations/center', headers: { cookie: a.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('SYSTEM_USER_TOKEN');
    expect(res.body).not.toContain('credentials');
    const meta = (res.json() as { library: { provider: string; liveAvailable: boolean; state: string; connections: { mode: string; resources: { type: string; selected: boolean }[] }[] }[] }).library.find((l) => l.provider === 'meta_ads')!;
    expect(meta).toMatchObject({ liveAvailable: true, state: 'connected' });
    expect(meta.connections[0]!.mode).toBe('live');
    expect(meta.connections[0]!.resources.filter((r) => r.selected).map((r) => r.type).sort()).toEqual(['instagram_account', 'meta_ad_account', 'meta_page']);
  });

  it('Protokoll-URLs enthalten keine Codes oder Tokens', () => {
    expect(logSafeUrl('/api/integrations/meta_ads/callback?code=geheim&state=x')).toBe('/api/integrations/meta_ads/callback?[entfernt]');
    expect(logSafeUrl('/api/health')).toBe('/api/health');
  });
});

describe('Deautorisierung und Datenlöschung (signed_request)', () => {
  it('formularkodierte Aufrufe von Meta: gültig → getrennt bzw. Bestätigungscode; ungültig → abgelehnt', async () => {
    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    let res = await app.inject({ method: 'POST', url: '/api/webhooks/meta/deauthorize', headers: form, payload: `signed_request=${encodeURIComponent(signedRequest({ user_id: 'niemand' }, 'falsch'))}` });
    expect(res.statusCode).toBe(401);
    res = await app.inject({ method: 'POST', url: '/api/webhooks/meta/deauthorize', headers: form, payload: `signed_request=${encodeURIComponent(signedRequest({ user_id: 'unbekannt_1' }))}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    res = await app.inject({ method: 'POST', url: '/api/webhooks/meta/data-deletion', headers: form, payload: `signed_request=${encodeURIComponent(signedRequest({ user_id: 'unbekannt_2' }))}` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { url: string; confirmation_code: string };
    expect(body.confirmation_code).toMatch(/^[a-f0-9]{16}$/);
    expect(body.url).toBe(`${deps.config.APP_BASE_URL.replace(/\/$/, '')}/legal/datenloeschung?code=${body.confirmation_code}`);
  });
});
