/**
 * WhatsApp Embedded Signup (Tech Provider) gegen einen lokalen Nachbau der Graph API: Code-Tausch, Prüfung der
 * gemeldeten Kennungen gegen die Freigaben des Tokens, Webhook-Abo, Registrierung der Rufnummer.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MetaGraph, WhatsAppCloudApi, WhatsAppSignup } from '../src/index.js';
import { FAKE_META, FAKE_WA_TOKEN, FAKE_WABA, startFakeMetaGraph, type FakeMetaGraph } from './fake-meta-graph.js';

let fake: FakeMetaGraph;
let signup: WhatsAppSignup;

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  signup = new WhatsAppSignup(new MetaGraph({ appId: FAKE_META.appId, appSecret: FAKE_META.appSecret, version: FAKE_META.version, graphBase: fake.url }));
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

describe('WhatsApp Embedded Signup', () => {
  it('tauscht den Code, abonniert Webhooks und registriert die Rufnummer mit sechsstelliger PIN', async () => {
    const r = await signup.complete('wa-code-gueltig', { wabaId: FAKE_WABA.id, phoneNumberId: FAKE_WABA.phoneId });
    expect(r.accessToken).toBe(FAKE_WA_TOKEN);
    expect(r.waba).toMatchObject({ id: FAKE_WABA.id, name: 'Sommer Solar WhatsApp', verification: 'verified' });
    expect(r.phone).toMatchObject({ id: FAKE_WABA.phoneId, display: FAKE_WABA.phoneDisplay, status: 'CONNECTED' });
    expect(r.pin).toMatch(/^\d{6}$/);
    expect(fake.waSubscribed).toBe(true);
    const tokenExchange = fake.calls.find((c) => c.path === 'oauth/access_token')!;
    expect(tokenExchange.params.redirect_uri).toBeUndefined();
    const register = fake.calls.find((c) => c.path === `${FAKE_WABA.phoneId}/register`)!;
    expect(register.params).toMatchObject({ messaging_product: 'whatsapp', pin: r.pin });
    expect(r.warnings).toEqual([]);
  });

  it('fremde Kennungen aus dem Browser werden abgewiesen; ohne Angaben gilt das freigegebene Konto', async () => {
    await expect(signup.complete('wa-code-gueltig', { wabaId: '999999999' })).rejects.toMatchObject({ code: 'waba_mismatch' });
    await expect(signup.complete('wa-code-gueltig', { wabaId: FAKE_WABA.id, phoneNumberId: '1234567' })).rejects.toMatchObject({ code: 'phone_mismatch' });
    const r = await signup.complete('wa-code-gueltig', {});
    expect(r.waba.id).toBe(FAKE_WABA.id);
    expect(r.phone?.id).toBe(FAKE_WABA.phoneId);
  });

  it('bereits registrierte Nummer wird nicht neu registriert; fehlgeschlagene Registrierung ergibt einen Hinweis', async () => {
    fake.waPhoneStatus = 'CONNECTED';
    const done = await signup.complete('wa-code-gueltig', {});
    expect(done.pin).toBeNull();
    expect(fake.calls.some((c) => c.path.endsWith('/register'))).toBe(false);

    fake.reset();
    fake.failNext(`${FAKE_WABA.phoneId}/register`, { code: 133005, message: 'Two step verification PIN Mismatch' });
    const r = await signup.complete('wa-code-gueltig', {});
    expect(r.pin).toBeNull();
    expect(r.warnings.join(' ')).toContain('konnte nicht für die Cloud API registriert werden');
    expect(fake.waSubscribed).toBe(true);
  });

  it('abgelaufener Code und Abmeldung', async () => {
    await expect(signup.complete('abgelaufen', {})).rejects.toMatchObject({ code: 'graph_100' });
    await signup.complete('wa-code-gueltig', {});
    await signup.unsubscribe(FAKE_WA_TOKEN, FAKE_WABA.id);
    expect(fake.waSubscribed).toBe(false);
  });

  it('Cloud API sendet mit appsecret_proof', async () => {
    const api = new WhatsAppCloudApi(FAKE_META.version, { appSecret: FAKE_META.appSecret, graphBase: 'https://graph.example.test' });
    const urls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.TEST' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const r = await api.sendText({ connectionId: 'c', mode: 'live', accessToken: FAKE_WA_TOKEN, phoneNumberId: FAKE_WABA.phoneId, wabaId: FAKE_WABA.id }, { to: '+4915112345678', body: 'Hallo', idempotencyKey: 'k1' });
      expect(r.externalMessageId).toBe('wamid.TEST');
    } finally {
      globalThis.fetch = original;
    }
    const u = new URL(urls[0]!);
    expect(u.origin).toBe('https://graph.example.test');
    expect(u.pathname).toBe(`/${FAKE_META.version}/${FAKE_WABA.phoneId}/messages`);
    expect(u.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
  });
});
