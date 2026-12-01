/**
 * Kundenlisten bei Meta (Retargeting Stufe 3) gegen einen Nachbau der Graph API – keine echten Daten: nur Leads mit
 * ausdrücklicher Werbe-Einwilligung (keine Testleads), nur gehashte E-Mail/Telefon, Widerruf und Löschung entfernen
 * die Person, Liste löschen entfernt alles; Testverbindung nur simuliert.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { customerListMembers, customerLists, jobs, leads, withTenant } from '@okun/db';
import { buildJobHandlers, createCore, ingestLead, JobWorker, loadConfig, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { FAKE_META, startFakeMetaGraph, type FakeMetaGraph } from '../../integrations/test/fake-meta-graph.js';

let fake: FakeMetaGraph;
let deps: CoreDeps;

beforeAll(async () => {
  fake = await startFakeMetaGraph();
  deps = createCore(
    loadConfig({ ...process.env, META_APP_ID: FAKE_META.appId, META_APP_SECRET: FAKE_META.appSecret, META_GRAPH_VERSION: FAKE_META.version, META_LOGIN_CONFIG_ID: FAKE_META.configId, META_GRAPH_BASE_URL: fake.url, META_DIALOG_BASE_URL: 'https://www.facebook.test' }),
    { log: silentLogger },
  );
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

async function setup(opts: { sandbox?: boolean } = {}) {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  if (opts.sandbox) await run('integration.connectSandbox', { provider: 'meta_ads' });
  else await run('integration.completeLiveConnect', { provider: 'meta_ads', code: 'gueltiger-code' });
  let n = 0;
  const lead = async (o: { ads?: boolean; test?: boolean; email?: string; phone?: string }) => {
    n++;
    const now = new Date();
    const r = await tx((t) =>
      ingestLead(t, u.tenantId, {
        platform: 'okun',
        source: 'okun_form',
        submittedAt: now,
        isTest: o.test,
        contact: { firstName: 'Kim', lastName: `Beispiel${n}`, email: o.email ?? `kim${n}-${Math.random().toString(36).slice(2, 6)}@Example.test`, phone: o.phone ?? null },
        consent: { privacy: { accepted: true, textVersion: 'test', at: now.toISOString() }, ...(o.ads ? { marketing: { granted: true, at: now.toISOString(), source: 'okun_form:test', text: 'Werbe-Einwilligung (Test)' } } : {}) },
      }),
    );
    return r.leadId;
  };
  const drain = async () => {
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test-clist', pollIntervalMs: 10, batchSize: 20 });
    for (let i = 0; i < 5; i++) {
      const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, u.tenantId), eq(jobs.status, 'queued'), eq(jobs.queue, 'customerLists.sync')));
      if (!pending.length) return;
      for (const j of pending) {
        const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: j.attempts + 1 }).where(eq(jobs.id, j.id)).returning();
        await worker.process({ ...job!, id: Number(job!.id) } as never);
      }
    }
  };
  return { ...u, run, tx, lead, drain };
}

describe('Kundenliste bei Meta', () => {
  it('nur Leads mit Werbe-Einwilligung, gehasht; Widerruf und Löschung entfernen die Person; Liste löschen', async () => {
    const t = await setup();
    const withConsent = await t.lead({ ads: true, email: 'Anna.Muster@Example.TEST', phone: '+49 151 23456789' });
    await t.lead({ ads: false });
    await t.lead({ ads: true, test: true });
    const second = await t.lead({ ads: true });

    const r = await t.run<{ listId: string; mode: string }>('customerList.enable', { platform: 'meta' });
    expect(r.data.mode).toBe('live');
    const create = fake.calls.find((c) => c.method === 'POST' && c.path === 'act_111/customaudiences')!;
    expect(create.params).toMatchObject({ subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY' });
    await t.drain();
    const audienceId = [...fake.objects.values()].find((o) => o.edge === 'act_111/customaudiences')!.id;
    const members = fake.audienceMembers.get(audienceId)!;
    expect(members.size).toBe(2);
    // Meta-Normalisierung: E-Mail klein, Telefon nur Ziffern mit Ländervorwahl
    expect(members.has(`${sha('anna.muster@example.test')}|${sha('4915123456789')}`)).toBe(true);
    expect(JSON.stringify(fake.calls.filter((c) => c.path.endsWith('/users')))).not.toMatch(/anna|example\.test/i);
    let [list] = await t.tx((x) => x.select().from(customerLists));
    expect(list).toMatchObject({ memberCount: 2, status: 'active' });

    // Erneuter Abgleich ohne Änderung: nichts zu übertragen
    fake.calls.length = 0;
    await t.run('customerList.syncNow', {});
    await t.drain();
    expect(fake.calls.filter((c) => c.path.endsWith('/users'))).toHaveLength(0);

    // Widerruf → entfernt (für alle Anfragen der Person)
    const rev = await t.run<{ leads: number }>('lead.revokeAdConsent', { leadId: withConsent });
    expect(rev.data.leads).toBe(1);
    await t.drain();
    expect(members.size).toBe(1);
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === `${audienceId}/users`)).toBe(true);
    const [revoked] = await t.tx((x) => x.select().from(leads).where(eq(leads.id, withConsent)));
    expect(revoked!.consent.marketing).toMatchObject({ granted: false, revokedAt: expect.any(String) });

    // Löschung der Kontaktdaten → mit gespeichertem Hash weiterhin entfernbar
    await t.run('privacy.eraseContact', { leadId: second, reason: 'subject_request', confirm: true });
    await t.run('customerList.syncNow', {});
    await t.drain();
    expect(members.size).toBe(0);
    expect(await t.tx((x) => x.select().from(customerListMembers))).toHaveLength(0);
    [list] = await t.tx((x) => x.select().from(customerLists));
    expect(list!.memberCount).toBe(0);

    // Liste löschen: beim Anbieter gelöscht, keine Hashes mehr bei OKUN
    await t.run('customerList.disable', { listId: list!.id, confirm: true });
    expect(fake.objects.has(audienceId)).toBe(false);
    [list] = await t.tx((x) => x.select().from(customerLists));
    expect(list).toMatchObject({ status: 'disabled', externalId: null });
  });

  it('Testverbindung: nur simuliert; ohne Meta-Verbindung klare Meldung; Growth AI darf nicht einrichten', async () => {
    const none = await createUserWithTenant(deps);
    await expect(runAction(deps, deps.registry, { tenantId: none.tenantId, actor: { type: 'user', userId: none.userId, role: 'owner' }, name: 'customerList.enable', input: { platform: 'meta' } })).rejects.toThrow(/Meta im Integrationscenter verbinden/);
    const t = await setup({ sandbox: true });
    await t.lead({ ads: true });
    await expect(runAction(deps, deps.registry, { tenantId: t.tenantId, actor: { type: 'ai', userId: t.userId, role: 'owner' }, name: 'customerList.enable', input: { platform: 'meta' } })).rejects.toMatchObject({ code: 'forbidden' });
    const r = await t.run<{ mode: string }>('customerList.enable', { platform: 'meta' });
    expect(r.data.mode).toBe('sandbox');
    await t.drain();
    expect(fake.calls.filter((c) => c.path.includes('customaudience'))).toHaveLength(0);
    const [list] = await t.tx((x) => x.select().from(customerLists));
    expect(list).toMatchObject({ mode: 'sandbox', memberCount: 1 });
  });
});
