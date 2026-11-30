/**
 * WhatsApp-Webhook und Setter-Endpunkte (WA28, WA38, WA40): Signaturprüfung, Verifizierung,
 * Deduplizierung eingehender Ereignisse, Statusmeldungen nur vorwärts, Mandantentrennung.
 */
import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { conversations, integrationConnections, integrationResources, messages, withTenant } from '@okun/db';
import { buildServer } from '../src/server.js';
import { createCore, loadConfig, silentLogger } from '../../../packages/core/src/index.js';
import { createUserWithTenant, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';

const SECRET = 'test-whatsapp-app-secret';
const deps = createCore(loadConfig({ ...process.env, META_APP_SECRET: SECRET, META_WEBHOOK_VERIFY_TOKEN: 'wa-verify-123' }), { log: silentLogger });
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  app = await buildServer(deps);
});

const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const cookieOf = (res: { headers: Record<string, unknown> }) => String(([] as unknown[]).concat(res.headers['set-cookie'])[0]).split(';')[0]!;

async function tenantWithLiveNumber() {
  const u = await createUserWithTenant(deps);
  const phoneNumberId = `10${Math.floor(Math.random() * 1e12)}`;
  await withTenant(deps.db.app, { tenantId: u.tenantId }, async (tx) => {
    const [conn] = await tx.insert(integrationConnections).values({ tenantId: u.tenantId, provider: 'whatsapp', mode: 'live', status: 'connected', accountLabel: 'WhatsApp (Test)', connectedAt: new Date() }).returning();
    await tx.insert(integrationResources).values({ tenantId: u.tenantId, connectionId: conn!.id, resourceType: 'wa_phone_number', externalId: phoneNumberId, name: 'Testnummer', selected: 1 });
  });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: u.email, password: TEST_PASSWORD } });
  return { ...u, phoneNumberId, cookie: cookieOf(login) };
}

const payload = (phoneNumberId: string, value: Record<string, unknown>) =>
  JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneNumberId, display_phone_number: '4930000000' }, ...value } }] }] });

describe('WhatsApp-Webhook (WA38, WA40)', () => {
  it('Verifizierung nur mit korrektem Token; ungültige Signatur wird abgewiesen', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=falsch&hub.challenge=123' })).statusCode).toBe(403);
    const ok = await app.inject({ method: 'GET', url: '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wa-verify-123&hub.challenge=4711' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('4711');
    const body = payload('1', { messages: [] });
    expect((await app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' }, payload: body })).statusCode).toBe(401);
  });

  it('eingehende Nachricht wird einmal gespeichert (Dedupe), Status nur vorwärts übernommen', async () => {
    const t = await tenantWithLiveNumber();
    const msgId = `wamid.${Math.random().toString(36).slice(2)}`;
    const body = payload(t.phoneNumberId, {
      contacts: [{ wa_id: '4915199990001', profile: { name: 'Lena Test' } }],
      messages: [{ id: msgId, from: '4915199990001', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hallo, ich habe eine Frage' } }],
    });
    const first = await app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, payload: body });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ messages: 1, duplicates: 0 });
    const again = await app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, payload: body });
    expect(again.json()).toMatchObject({ messages: 0, duplicates: 1 });

    const [conv] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(conversations));
    expect(conv).toMatchObject({ source: 'inbound_whatsapp', aiState: 'paused', unreadCount: 1 });
    const inbound = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(messages).where(eq(messages.conversationId, conv!.id)));
    expect(inbound).toHaveLength(1);

    // Ausgehende Nachricht mit Plattform-ID; Statusmeldungen in falscher Reihenfolge
    const outId = `wamid.out.${Math.random().toString(36).slice(2)}`;
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.insert(messages).values({ tenantId: t.tenantId, conversationId: conv!.id, direction: 'out', author: 'user', body: 'Antwort', status: 'sent', externalMessageId: outId, sentAt: new Date(), purpose: 'manual' }),
    );
    for (const status of ['read', 'delivered', 'sent']) {
      const s = payload(t.phoneNumberId, { statuses: [{ id: outId, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: '4915199990001' }] });
      await app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(s) }, payload: s });
    }
    const [out] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(messages).where(eq(messages.externalMessageId, outId)));
    expect(out!.status).toBe('read');
    expect(out!.readAt).toBeTruthy();

    // Setter-Endpunkte: eigener Chat lesbar, fremder nicht
    const list = await app.inject({ method: 'GET', url: '/api/setter/conversations', headers: { cookie: t.cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().rows[0]).toMatchObject({ firstName: 'Lena', source: 'inbound_whatsapp' });
    const detail = await app.inject({ method: 'GET', url: `/api/setter/conversations/${conv!.id}`, headers: { cookie: t.cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().window.open).toBe(true);
    const other = await tenantWithLiveNumber();
    expect((await app.inject({ method: 'GET', url: `/api/setter/conversations/${conv!.id}`, headers: { cookie: other.cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/actions/setter.takeOver', headers: { ...H, cookie: other.cookie }, payload: { conversationId: conv!.id } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/setter/overview' })).statusCode).toBe(401);
    const overview = await app.inject({ method: 'GET', url: '/api/setter/overview', headers: { cookie: t.cookie } });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().kpis.definitions.appointmentRate).toContain('qualifizierte Leads');
  });

  it('Rufnummer ohne aktive Live-Verbindung wird protokolliert, aber nicht zugeordnet', async () => {
    const body = payload('999000999', { messages: [{ id: `wamid.${Math.random().toString(36).slice(2)}`, from: '4915100000000', timestamp: '1700000000', type: 'text', text: { body: 'Hallo' } }] });
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/whatsapp', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, payload: body });
    expect(res.json()).toMatchObject({ messages: 0, ignored: 1 });
  });
});
