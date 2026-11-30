/**
 * Google Ads live über HTTP: Rückleitung nach der Google-Anmeldung (Erfolg, Abbruch), Anzeige im Integrationscenter
 * ohne Zugangsdaten. Gegen einen lokalen Nachbau von Google OAuth und der Google Ads API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer, SESSION_COOKIE } from '../src/server.js';
import { createCore, loadConfig, silentLogger, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';
import { FAKE_GOOGLE, startFakeGoogleAds, type FakeGoogleAds } from '../../../packages/integrations/test/fake-google-ads.js';

let fake: FakeGoogleAds;
let deps: CoreDeps;
let app: FastifyInstance;

beforeAll(async () => {
  fake = await startFakeGoogleAds();
  deps = createCore(
    loadConfig({ ...process.env, GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE.clientId, GOOGLE_OAUTH_CLIENT_SECRET: FAKE_GOOGLE.clientSecret, GOOGLE_ADS_API_BASE_URL: fake.url, GOOGLE_OAUTH_TOKEN_URL: `${fake.url}/token` }),
    { log: silentLogger },
  );
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
  await fake.close();
});

describe('Rückleitung nach der Google-Anmeldung', () => {
  it('Abbruch wird gemeldet; Erfolg verbindet die Konten; Zugangsdaten werden nie ausgeliefert', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = `${SESSION_COOKIE}=${u.sessionToken}`;
    const start = await app.inject({ method: 'POST', url: '/api/actions/integration.startLiveConnect', headers: { 'x-okun-request': '1', 'content-type': 'application/json', cookie }, payload: { provider: 'google_ads' } });
    const state = new URL((start.json() as { data: { url: string } }).data.url).searchParams.get('state')!;
    const go = (q: Record<string, string>) => app.inject({ method: 'GET', url: `/api/integrations/google_ads/callback?${new URLSearchParams(q)}`, headers: { cookie } });

    let res = await go({ error: 'access_denied', state });
    expect(new URL(String(res.headers.location)).searchParams.get('connect')).toBe('cancelled');
    res = await go({ code: 'gueltiger-code', scope: 'https://www.googleapis.com/auth/adwords', state });
    expect(Object.fromEntries(new URL(String(res.headers.location)).searchParams)).toEqual({ provider: 'google_ads', connect: 'ok' });

    const center = await app.inject({ method: 'GET', url: '/api/integrations/center', headers: { cookie } });
    expect(center.body).not.toContain(FAKE_GOOGLE.refreshToken);
    const google = (center.json() as { library: { provider: string; state: string; connections: { mode: string; resources: { externalId: string }[] }[] }[] }).library.find((l) => l.provider === 'google_ads')!;
    expect(google.state).toBe('connected');
    expect(google.connections[0]!.resources.map((r) => r.externalId).sort()).toEqual(['1112223333', '4445556666']);
  });
});
