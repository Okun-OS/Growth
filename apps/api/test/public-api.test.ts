/**
 * API-Zugang und Webhooks (I33, I34, I37, I38): Schlüssel-Lebenszyklus, eingeschränkte Rechte,
 * Testschlüssel, Mandantentrennung, Idempotenz, signierte Zustellung, Wiederholung, Schutz vor internen Zielen.
 */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { actionExecutions, apiKeys, jobs, leadEvents, leads, webhookDeliveries, withTenant } from '@okun/db';
import { buildServer } from '../src/server.js';
import { buildJobHandlers, createCore, JobWorker, loadConfig, runAction, silentLogger, type Actor } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';

const deps = createCore(loadConfig({ ...process.env, OUTBOUND_PRIVATE_TARGETS: 'allowed' }), { log: silentLogger });
const strict = createCore(loadConfig({ ...process.env, OUTBOUND_PRIVATE_TARGETS: 'blocked' }), { log: silentLogger });
let app: FastifyInstance;
const received: { headers: IncomingMessage['headers']; body: string }[] = [];
let failNext = 0;
const receiver = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push({ headers: req.headers, body });
    if (failNext > 0) {
      failNext--;
      res.writeHead(500).end('kaputt');
    } else res.writeHead(204).end();
  });
});
let hookUrl = '';

beforeAll(async () => {
  app = await buildServer(deps);
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => r()));
  hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});
afterAll(() => receiver.close());

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const key = async (scopes: string[], test = false) => {
    const r = await run<{ keyId: string }>('apiKey.create', { name: `Schlüssel ${scopes.join(',')}`, scopes, test });
    return { id: r.data.keyId, key: (r as unknown as { ephemeral: { key: string } }).ephemeral.key, executionId: r.executionId };
  };
  return { ...u, run, key };
}

async function runQueue(tenantId: string, queue: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 20 });
  const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.queue, queue), eq(jobs.status, 'queued')));
  for (const j of pending) {
    const [claimed] = await deps.db.system.update(jobs).set({ status: 'running', attempts: j.attempts + 1 }).where(and(eq(jobs.id, j.id), eq(jobs.status, 'queued'))).returning();
    if (claimed) await worker.process({ ...claimed, id: Number(claimed.id) } as never);
  }
}

const auth = (key: string) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });

describe('API-Zugang (I33)', () => {
  it('Schlüssel wird nur einmal angezeigt, nur gehasht gespeichert; Widerruf und Ablauf greifen sofort', async () => {
    const t = await setup();
    const k = await t.key(['leads:read']);
    expect(k.key).toMatch(/^okg_live_[a-z0-9]+_[A-Za-z0-9]{20,}$/);
    const [exec] = await deps.db.system.select().from(actionExecutions).where(eq(actionExecutions.id, k.executionId!));
    expect(JSON.stringify(exec!.result)).not.toContain(k.key);
    const [stored] = await deps.db.system.select().from(apiKeys).where(eq(apiKeys.id, k.id));
    expect(stored!.keyHash).not.toContain(k.key);
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping', headers: auth(k.key) })).json()).toMatchObject({ ok: true, key: { mode: 'live' } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping', headers: auth(`${k.key}x`) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping' })).statusCode).toBe(401);
    await t.run('apiKey.revoke', { keyId: k.id });
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping', headers: auth(k.key) })).statusCode).toBe(401);
    const e = await t.key(['leads:read']);
    await deps.db.system.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKeys.id, e.id));
    expect((await app.inject({ method: 'GET', url: '/api/v1/ping', headers: auth(e.key) })).statusCode).toBe(401);
  });

  it('Rechte des Schlüssels, Idempotenz, Statusrückmeldung als Integration, Mandantentrennung', async () => {
    const t = await setup();
    const ro = await t.key(['leads:read']);
    const rw = await t.key(['leads:read', 'leads:write']);
    const body = { firstName: 'Ina', lastName: 'Beispiel', email: `ina-${Math.random().toString(36).slice(2, 7)}@example.test`, externalId: 'web-4711' };
    expect((await app.inject({ method: 'POST', url: '/api/v1/leads', headers: auth(ro.key), payload: body })).statusCode).toBe(403);
    const first = await app.inject({ method: 'POST', url: '/api/v1/leads', headers: { ...auth(rw.key), 'idempotency-key': 'req-0001-abc' }, payload: body });
    expect(first.statusCode).toBe(201);
    const lead = first.json().data;
    expect(lead).toMatchObject({ platform: 'external', isTest: false, contact: { firstName: 'Ina' } });
    const again = await app.inject({ method: 'POST', url: '/api/v1/leads', headers: { ...auth(rw.key), 'idempotency-key': 'req-0001-abc' }, payload: body });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.id).toBe(lead.id);
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/leads/${lead.id}`, headers: auth(rw.key), payload: { stage: 'customer', revenueCents: 250000 } });
    expect(patched.json().data).toMatchObject({ stage: 'customer', revenueCents: 250000 });
    const ev = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leadEvents).where(and(eq(leadEvents.leadId, lead.id), eq(leadEvents.type, 'stage_changed'))));
    expect(ev[0]!.actorType).toBe('integration');
    // Externe/kostenpflichtige Aktionen sind über die API grundsätzlich gesperrt
    await expect(runAction(deps, deps.registry, { tenantId: t.tenantId, actor: { type: 'integration', userId: null, role: null, apiPermissions: ['campaign:publish'] }, name: 'campaign.setDelivery', input: { campaignId: lead.id, state: 'paused' } })).rejects.toThrow(/nicht verfügbar/);
    // Fremder Mandant
    const other = await setup();
    const ok = await other.key(['leads:read', 'leads:write']);
    expect((await app.inject({ method: 'GET', url: `/api/v1/leads/${lead.id}`, headers: auth(ok.key) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/leads/${lead.id}`, headers: auth(ok.key), payload: { stage: 'lost', lostReason: 'x' } })).statusCode).toBe(404);
  });

  it('Testschlüssel: erzeugt und sieht nur Testleads (nie abrechenbar, kein Setter-Versand)', async () => {
    const t = await setup();
    const test = await t.key(['leads:read', 'leads:write'], true);
    const live = await t.key(['leads:read']);
    expect(test.key.startsWith('okg_test_')).toBe(true);
    const res = await app.inject({ method: 'POST', url: '/api/v1/leads', headers: auth(test.key), payload: { firstName: 'Tim', email: `tim-${Math.random().toString(36).slice(2, 7)}@example.test` } });
    expect(res.json().data.isTest).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/v1/leads', headers: auth(test.key) })).json().data).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/v1/leads', headers: auth(live.key) })).json().data).toHaveLength(0);
    const [row] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.id, res.json().data.id)));
    expect(row!.isTest).toBe(true);
  });
});

describe('Webhooks (I34)', () => {
  it('signierte Zustellung, Wiederholung nach Fehler, Testereignis, Nutzdaten danach entfernt', async () => {
    const t = await setup();
    const created = await t.run<{ endpointId: string }>('webhook.create', { name: 'CRM-Brücke', url: hookUrl, events: ['lead.created', 'lead.updated'] });
    const secret = (created as unknown as { ephemeral: { secret: string } }).ephemeral.secret;
    const k = await t.key(['leads:write', 'leads:read']);
    received.length = 0;
    failNext = 1;
    await app.inject({ method: 'POST', url: '/api/v1/leads', headers: auth(k.key), payload: { firstName: 'Ole', email: `ole-${Math.random().toString(36).slice(2, 7)}@example.test` } });
    await runQueue(t.tenantId, 'webhooks.deliver');
    const [pending] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, created.data.endpointId)));
    expect(pending).toMatchObject({ status: 'pending', attempts: 1, lastError: 'HTTP 500' });
    await deps.db.system.update(jobs).set({ runAt: new Date() }).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'webhooks.deliver'), eq(jobs.status, 'queued')));
    await runQueue(t.tenantId, 'webhooks.deliver');
    const [done] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, created.data.endpointId)));
    expect(done).toMatchObject({ status: 'delivered', responseCode: 204, payload: null });
    const last = received.at(-1)!;
    const ts = String(last.headers['x-okun-timestamp']);
    const expected = `v1=${createHmac('sha256', secret).update(`${ts}.${last.body}`).digest('hex')}`;
    expect(last.headers['x-okun-signature']).toBe(expected);
    expect(last.headers['x-okun-event']).toBe('lead.created');
    expect(JSON.parse(last.body)).toMatchObject({ type: 'lead.created', data: { contact: { firstName: 'Ole' } } });
    // Beide Zustellversuche tragen dieselbe Ereignis-ID (Empfänger erkennt Dubletten)
    expect(received[0]!.headers['x-okun-delivery']).toBe(last.headers['x-okun-delivery']);
    // Testereignis
    await t.run('webhook.sendTest', { endpointId: created.data.endpointId });
    await runQueue(t.tenantId, 'webhooks.deliver');
    expect(received.at(-1)!.headers['x-okun-event']).toBe('webhook.test');
  });

  it('keine Zustellung an interne oder unverschlüsselte Ziele (Produktionsregel)', async () => {
    const u = await createUserWithTenant(strict);
    const run = (name: string, input: unknown) => runAction(strict, strict.registry, { tenantId: u.tenantId, actor: { type: 'user', userId: u.userId, role: 'owner' }, name, input });
    await expect(run('webhook.create', { url: 'http://example.com/hook', events: ['lead.created'] })).rejects.toThrow(/HTTPS/);
    await expect(run('webhook.create', { url: 'https://127.0.0.1/hook', events: ['lead.created'] })).rejects.toThrow(/private/);
    await expect(run('webhook.create', { url: 'https://10.1.2.3/hook', events: ['lead.created'] })).rejects.toThrow(/private/);
    await expect(run('webhook.create', { url: 'https://[::1]/hook', events: ['lead.created'] })).rejects.toThrow(/private/);
    await expect(run('webhook.create', { url: 'https://user:pw@example.com/hook', events: ['lead.created'] })).rejects.toThrow(/Zugangsdaten/);
  });
});
