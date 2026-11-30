/**
 * WhatsApp live verbinden (Embedded Signup) über HTTP gegen einen Nachbau der Graph API: Start mit signiertem Status,
 * eigene Anmeldeseite mit enger CSP, Abschluss nur in der passenden Sitzung, Live-Verbindung für den KI-Setter,
 * Abmeldung beim Trennen. Keine echten Zugänge.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { integrationConnections, integrationResources, withTenant } from '@okun/db';
import { buildServer, SESSION_COOKIE } from '../src/server.js';
import { createCore, loadConfig, silentLogger, waConnection, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';
import { FAKE_META, FAKE_WA_TOKEN, FAKE_WABA, startFakeMetaGraph, type FakeMetaGraph } from '../../../packages/integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(
    loadConfig({
      ...process.env,
      META_APP_ID: FAKE_META.appId,
      META_APP_SECRET: FAKE_META.appSecret,
      META_GRAPH_VERSION: FAKE_META.version,
      META_GRAPH_BASE_URL: fake.url,
      WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: '777000222',
    }),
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

async function start(cookie: string) {
  const res = await app.inject({ method: 'POST', url: '/api/actions/integration.startLiveConnect', headers: { ...H, cookie }, payload: { provider: 'whatsapp' } });
  expect(res.statusCode).toBe(200);
  const url = (res.json() as { data: { url: string } }).data.url;
  expect(url.startsWith('/api/integrations/whatsapp/signup?state=')).toBe(true);
  return { url, state: new URL(url, 'http://x').searchParams.get('state')! };
}

describe('WhatsApp live verbinden (Embedded Signup)', () => {
  it('Anmeldeseite nur mit passender Sitzung; enge CSP, Meta-SDK nur hier', async () => {
    const a = await user();
    const b = await user();
    const { url, state } = await start(a.cookie);

    const page = await app.inject({ method: 'GET', url, headers: { cookie: a.cookie } });
    expect(page.statusCode).toBe(200);
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain('https://connect.facebook.net');
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+' https:\/\/connect\.facebook\.net/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(page.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(page.body).toContain('"configId":"777000222"');
    expect(page.body).toContain('WA_EMBEDDED_SIGNUP');
    expect(page.body).not.toContain(FAKE_META.appSecret);

    // Fremde Sitzung bzw. manipulierter Status → zurück ins Integrationscenter
    const foreign = await app.inject({ method: 'GET', url, headers: { cookie: b.cookie } });
    expect(foreign.statusCode).toBe(303);
    expect(new URL(String(foreign.headers.location)).searchParams.get('reason')).toBe('session');
    const forged = await app.inject({ method: 'GET', url: `/api/integrations/whatsapp/signup?state=${encodeURIComponent(state.slice(0, -4))}abcd`, headers: { cookie: a.cookie } });
    expect(new URL(String(forged.headers.location)).searchParams.get('reason')).toBe('state');

    // Abschluss in fremder Sitzung scheitert
    const steal = await app.inject({ method: 'POST', url: '/api/integrations/whatsapp/signup', headers: { ...H, cookie: b.cookie }, payload: { code: 'wa-code-xxxxxxx', state } });
    expect(steal.statusCode).toBe(412);
  });

  it('Abschluss legt die Live-Verbindung an, die der KI-Setter nutzt; Trennen beendet das Webhook-Abo', async () => {
    fake.reset();
    const a = await user();
    const { state } = await start(a.cookie);
    const res = await app.inject({ method: 'POST', url: '/api/integrations/whatsapp/signup', headers: { ...H, cookie: a.cookie }, payload: { code: 'wa-code-gueltig', state, wabaId: FAKE_WABA.id, phoneNumberId: FAKE_WABA.phoneId } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; redirect: string; message: string };
    expect(body).toMatchObject({ ok: true, redirect: '/settings/integrations?provider=whatsapp&connect=ok' });
    expect(body.message).toContain(FAKE_WABA.phoneDisplay);
    expect(fake.waSubscribed).toBe(true);

    const conn = await withTenant(deps.db.app, { tenantId: a.tenantId }, async (tx) => {
      const [c] = await tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'whatsapp'));
      const res = await tx.select().from(integrationResources).where(eq(integrationResources.connectionId, c!.id));
      const wa = await waConnection(deps, tx);
      return { c: c!, res, wa };
    });
    expect(conn.c).toMatchObject({ mode: 'live', status: 'connected', externalAccountId: FAKE_WABA.id });
    expect(conn.c.credentialsEncrypted).not.toContain(FAKE_WA_TOKEN);
    expect(JSON.parse(deps.crypto.decrypt(conn.c.credentialsEncrypted!))).toMatchObject({ accessToken: FAKE_WA_TOKEN, pin: expect.stringMatching(/^\d{6}$/) });
    expect(conn.res.find((r) => r.resourceType === 'wa_phone_number')).toMatchObject({ externalId: FAKE_WABA.phoneId, selected: 1 });
    expect(conn.wa).toMatchObject({ mode: 'live', ctx: { phoneNumberId: FAKE_WABA.phoneId, wabaId: FAKE_WABA.id, accessToken: FAKE_WA_TOKEN } });
    expect(conn.wa!.provider).toBeTruthy();

    // Derselbe Code ein zweites Mal (Neuladen) wird nicht erneut eingelöst
    const again = await app.inject({ method: 'POST', url: '/api/integrations/whatsapp/signup', headers: { ...H, cookie: a.cookie }, payload: { code: 'wa-code-gueltig', state, wabaId: FAKE_WABA.id, phoneNumberId: FAKE_WABA.phoneId } });
    expect(again.statusCode).toBe(200);
    expect(fake.calls.filter((c) => c.path === 'oauth/access_token')).toHaveLength(1);

    const disc = await app.inject({ method: 'POST', url: '/api/actions/integration.disconnect', headers: { ...H, cookie: a.cookie, 'idempotency-key': crypto.randomUUID() }, payload: { connectionId: conn.c.id, confirm: true } });
    expect(disc.statusCode).toBe(200);
    expect(fake.waSubscribed).toBe(false);
  });

  it('Fehler bei Meta werden verständlich zurückgemeldet', async () => {
    const a = await user();
    const { state } = await start(a.cookie);
    const res = await app.inject({ method: 'POST', url: '/api/integrations/whatsapp/signup', headers: { ...H, cookie: a.cookie }, payload: { code: 'abgelaufen-code', state } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false, redirect: expect.stringContaining('connect=failed') });
  });
});
