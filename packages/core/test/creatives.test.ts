import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ads, creativeGenerationJobs, creatives, creativeVersions, jobs, withTenant } from '@okun/db';
import { buildJobHandlers, JobWorker, runAction, validateAd, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const offer = await run<{ id: string }>('offer.create', { name: 'Vertriebsberatung', description: 'Beratung für den Mittelstand', activate: true });
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Creative-Test', goalType: 'leads' });
  await run('campaign.updateDraft', { campaignId: c.data.campaignId, offerId: offer.data.id, platforms: ['meta'], conversionPaths: [{ platform: 'meta', path: 'external_website', url: 'https://example.com/angebot' }] });
  return { ...u, run, ai, campaignId: c.data.campaignId };
}

async function drain(tenantId: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < 6; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1, runAt: new Date() }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
    await deps.db.system.update(jobs).set({ runAt: new Date() }).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
  }
}

describe('Creative Studio (S01–S40)', () => {
  it('Growth AI startet Generierung (Testmodus); Ergebnisse als Entwurf mit Prüfhinweisen; Freigabe nur durch Menschen', async () => {
    const t = await setup();
    const res = await t.run<{ generationJobId: string; sandbox: boolean }>('creative.generate', { campaignId: t.campaignId, approaches: ['provocative', 'problem', 'result'], variants: 3 }, t.ai);
    expect(res.data.sandbox).toBe(true);
    expect(res.summary).toContain('Testmodus');
    await drain(t.tenantId);
    const list = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    expect(list).toHaveLength(3);
    expect(list.every((c) => c.status === 'ready')).toBe(true);
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, list[0]!.currentVersionId!)));
    expect(v!.checks.find((c) => c.key === 'rights')!.status).toBe('warn');
    expect(v!.layers.some((l) => l.role === 'headline')).toBe(true);
    // Freigabe nur durch Menschen
    await expect(t.run('creative.approve', { creativeId: list[0]!.id, acknowledgeChecks: true }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('Teilfehler: bereits erstellte Varianten bleiben, Wiederholung erzeugt keine Duplikate', async () => {
    const t = await setup();
    const sandbox = deps.ai.images.sandbox;
    const original = sandbox.generate.bind(sandbox);
    let calls = 0;
    sandbox.generate = async (req) => {
      calls++;
      if (calls === 2) throw new Error('Bildanbieter vorübergehend nicht erreichbar');
      return original(req);
    };
    try {
      const res = await t.run<{ generationJobId: string }>('creative.generate', { campaignId: t.campaignId, variants: 3 });
      await drain(t.tenantId);
      const [job] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
      expect(job!.status).toBe('completed');
      expect(job!.creativeIds).toHaveLength(3);
      expect(new Set(job!.creativeIds).size).toBe(3);
      expect(calls).toBe(4); // 1 ok, 1 Fehler, dann 2 weitere – keine erneute Erzeugung der ersten Variante
    } finally {
      sandbox.generate = original;
    }
  });

  it('Version speichern verlangt neue Freigabe; freigegebene Creatives werden zu gültigen Meta-Anzeigenentwürfen', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1 });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    // Nicht freigegeben → keine Übernahme
    await expect(t.run('creative.assignToAds', { campaignId: t.campaignId, creativeIds: [cr!.id] })).rejects.toMatchObject({ code: 'precondition_failed' });
    await t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });
    const saved = await t.run<{ versionNo: number }>('creative.saveVersion', { creativeId: cr!.id, copy: { headline: 'Vertrieb ohne Zettelchaos', primaryText: 'Klare Prozesse für dein Team.', description: '', cta: 'Mehr erfahren' }, note: 'Text angepasst' });
    expect(saved.data.versionNo).toBe(2);
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.id, cr!.id)));
    expect(after!.status).toBe('ready');
    await t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });
    const assigned = await t.run<{ adIds: string[] }>('creative.assignToAds', { campaignId: t.campaignId, creativeIds: [cr!.id] });
    const [ad] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(ads).where(eq(ads.id, assigned.data.adIds[0]!)));
    expect(ad!.creativeVersionIds).toEqual([after!.currentVersionId]);
    expect(ad!.content.headlines).toEqual(['Vertrieb ohne Zettelchaos']);
    expect(validateAd(ad!).filter((i) => i.severity === 'blocker')).toEqual([]);
  });

  it('Formatvariante übernimmt Inhalte und markiert das Layout zur Prüfung', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, format: '1:1' });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const dup = await t.run<{ creativeId: string }>('creative.duplicate', { creativeId: cr!.id, format: '9:16' });
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
      const [c2] = await tx.select().from(creatives).where(eq(creatives.id, dup.data.creativeId));
      expect(c2!.format).toBe('9:16');
      expect(c2!.masterCreativeId).toBe(cr!.id);
      return tx.select().from(creativeVersions).where(eq(creativeVersions.id, c2!.currentVersionId!));
    });
    expect(v!.checks.filter((c) => c.key === 'safe_area').length).toBeGreaterThan(0);
  });
});
