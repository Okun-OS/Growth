import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { campaigns, externalRefs, integrationConnections, jobs, leadEvents, leads, withTenant } from '@okun/db';
import { buildJobHandlers, ingestLead, JobWorker, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  return { ...u, run };
}

/** Verarbeitet ausschließlich die Jobs dieses Mandanten (Tests laufen parallel zu anderen Daten). */
async function drainTenant(tenantId: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  // Fremde Jobs zurückstellen, damit nur die eigenen verarbeitet werden
  for (let i = 0; i < 10; i++) {
    const pending = await deps.db.system.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) break;
    await deps.db.system.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: 1 }).where(eq(jobs.id, p.id)).returning();
      if (job) await worker.process({ ...job, id: Number(job.id) } as never);
    }
  }
}

describe('Folgeprozesse nach Lead-Eingang (LC33, LC35)', () => {
  it('ohne CRM: Status „nicht verbunden“, kein Fehler; Setter ohne Opt-in startet nicht und protokolliert den Grund', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Setter-Test', goalType: 'leads' });
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.update(campaigns).set({ leadProcess: { crmConnectionId: null, setterEnabled: true, trackingChecked: false, consentChecked: true } }).where(eq(campaigns.id, c.data.campaignId)),
    );
    const res = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'okun', source: 'okun_form', campaignId: c.data.campaignId, submittedAt: new Date(), contact: { firstName: 'Mia', lastName: 'Beispiel', email: 'mia@example.test' } }),
    );
    await drainTenant(t.tenantId);
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.id, res.leadId)));
    expect(lead!.crmSyncStatus).toBe('not_connected');
    const events = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leadEvents).where(and(eq(leadEvents.leadId, res.leadId), eq(leadEvents.type, 'message'))));
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ reason: 'no_opt_in' });
    const failed = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.status, 'dead')));
    expect(failed).toHaveLength(0);
  });

  it('mit CRM-Testverbindung: Kontakt und Deal werden einmal übertragen, unveränderte Daten nicht erneut', async () => {
    const t = await setup();
    const [conn] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'hubspot', mode: 'sandbox', status: 'connected', accountLabel: 'Test-CRM', connectedAt: new Date() }).returning(),
    );
    const res = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'manual', source: 'manual', campaignId: null, submittedAt: new Date(), contact: { firstName: 'Jan', lastName: 'Test', email: 'jan@example.test', company: 'Beispiel GmbH' } }),
    );
    await drainTenant(t.tenantId);
    const refs = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(externalRefs).where(eq(externalRefs.connectionId, conn!.id)));
    expect(refs.map((r) => r.objectType).sort()).toEqual(['contact', 'deal']);
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.id, res.leadId)));
    expect(lead!.crmSyncStatus).toBe('synced');
    const sandbox = deps.external.crm.sandbox;
    const before = sandbox.contacts.size;

    // Statuswechsel → nur der Deal ändert sich; Kontakt-Hash unverändert → kein erneuter Kontakt-Upsert
    await t.run('lead.setStage', { leadId: res.leadId, stage: 'qualifying' });
    await drainTenant(t.tenantId);
    expect(sandbox.contacts.size).toBe(before);
    const dealRef = (await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(externalRefs).where(and(eq(externalRefs.connectionId, conn!.id), eq(externalRefs.objectType, 'deal')))))[0]!;
    expect(sandbox.deals.get(dealRef.externalId)).toMatchObject({ stage: 'qualifying' });
  });

  it('vorübergehender CRM-Fehler: Status „Fehler“, Job wird wiederholt statt verworfen', async () => {
    const t = await setup();
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'pipedrive', mode: 'sandbox', status: 'connected', accountLabel: 'Test-CRM', connectedAt: new Date() }),
    );
    deps.external.crm.sandbox.failNext = 1;
    const res = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'manual', source: 'manual', campaignId: null, submittedAt: new Date(), contact: { firstName: 'Eva', lastName: 'Fehler', email: 'eva@example.test' } }),
    );
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
    const [job] = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'crm.syncLead')));
    const [claimed] = await deps.db.system.update(jobs).set({ status: 'running', attempts: 1 }).where(eq(jobs.id, job!.id)).returning();
    await worker.process({ ...claimed!, id: Number(claimed!.id) } as never);
    const [after] = await deps.db.system.select().from(jobs).where(eq(jobs.id, job!.id));
    expect(after!.status).toBe('queued');
    expect(after!.lastError).toContain('nicht erreichbar');
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.id, res.leadId)));
    expect(lead!.crmSyncStatus).toBe('error');
  });
});
