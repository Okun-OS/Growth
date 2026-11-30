/**
 * Growth Optimization Engine – Abnahmefälle A12: steigender CPL, Funnel-Abbruch, fehlende Trackingdaten,
 * sinkende Leadqualität, Freigabe und Rücknahme; dazu Autopilot-Grenzen, Not-Aus und Testmodus.
 * Kennzahlen werden als Testdaten mit Quelle „api“ in der Testdatenbank angelegt (keine echten Konten).
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  ads,
  automationPolicies,
  campaignPlatforms,
  campaigns,
  changeLog,
  forms,
  funnelEvents,
  integrationConnections,
  jobs,
  leads,
  monitorRuns,
  notifications,
  platformMetricsDaily,
  recommendations,
  withTenant,
} from '@okun/db';
import { buildJobHandlers, evaluateRecommendationEffect, ingestLead, JobWorker, monitorCampaign, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const DAY = 86400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function runJobs(tenantId: string, queues: string[]) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < 10; i++) {
    const due = await deps.db.system.select({ id: jobs.id, queue: jobs.queue }).from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    const mine = due.filter((d) => queues.includes(d.queue));
    if (!mine.length) return;
    for (const p of mine) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: 1 }).where(and(eq(jobs.id, p.id), eq(jobs.status, 'queued'))).returning();
      if (job) await worker.process({ ...job, id: Number(job.id) } as never);
    }
  }
}

async function setup(opts: { sandbox?: boolean; liveDays?: number } = {}) {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Optimierung Testkampagne', goalType: 'leads' });
  const campaignId = c.data.campaignId;
  const [conn] = await tx((x) => x.insert(integrationConnections).values({ tenantId: u.tenantId, provider: 'meta_ads', mode: opts.sandbox ? 'sandbox' : 'live', status: 'connected', accountLabel: 'Werbekonto (Testdaten)', connectedAt: new Date() }).returning());
  await tx(async (x) => {
    await x.update(campaigns).set({ status: 'active' }).where(eq(campaigns.id, campaignId));
    await x.insert(campaignPlatforms).values({ tenantId: u.tenantId, campaignId, platform: 'meta', connectionId: conn!.id, status: 'active', externalCampaignId: 'ext-campaign-1', statusConfirmedAt: new Date(Date.now() - (opts.liveDays ?? 20) * DAY) });
  });
  const adIds: string[] = [];
  for (const name of ['Anzeige A', 'Anzeige B']) {
    const [a] = await tx((x) =>
      x
        .insert(ads)
        .values({ tenantId: u.tenantId, campaignId, platform: 'meta', name, format: 'meta_single_image', status: 'active', content: { headlines: ['Test'], descriptions: [], primaryText: 'Test', cta: 'LEARN_MORE', keywords: [], negativeKeywords: [] }, externalIds: { ad: `ext-${name}` }, publishedRevision: 1 })
        .returning({ id: ads.id }),
    );
    adIds.push(a!.id);
  }
  const metric = (daysAgo: number, v: { impressions: number; clicks: number; spendCents: number; adId?: string | null }, syncedAt = new Date()) =>
    tx((x) =>
      x.insert(platformMetricsDaily).values({ tenantId: u.tenantId, campaignId, platform: 'meta', adId: v.adId ?? null, date: iso(new Date(Date.now() - daysAgo * DAY)), impressions: v.impressions, clicks: v.clicks, spendCents: v.spendCents, source: 'api', syncedAt }),
    );
  let n = 0;
  const addLeads = async (count: number, daysAgo: number, qualifiedCount = 0) => {
    for (let i = 0; i < count; i++) {
      n++;
      const r = await tx((x) => ingestLead(x, u.tenantId, { platform: 'meta', source: 'meta_form', campaignId, submittedAt: new Date(), contact: { firstName: `Test${n}`, lastName: 'Lead', email: `opt-${n}-${Math.random().toString(36).slice(2, 7)}@example.test` } }));
      await tx((x) => x.update(leads).set({ receivedAt: new Date(Date.now() - daysAgo * DAY - i * 60_000), qualificationStatus: i < qualifiedCount ? 'qualified' : 'unknown' }).where(eq(leads.id, r.leadId)));
    }
  };
  const recs = () => tx((x) => x.select().from(recommendations).where(eq(recommendations.campaignId, campaignId)));
  return { ...u, run, tx, campaignId, adIds, metric, addLeads, recs };
}

describe('Growth Optimization Engine (A01–A12)', () => {
  it('steigender CPL und schwache Anzeige erzeugen begründete Empfehlungen mit Datengrundlage', async () => {
    const t = await setup();
    for (let d = 0; d < 14; d++) await t.metric(d, { impressions: 2000, clicks: 60, spendCents: 10_000 });
    for (let d = 0; d < 7; d++) {
      await t.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: t.adIds[0] });
      await t.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: t.adIds[1] });
    }
    await t.addLeads(20, 9); // Vorwoche: 70.000 Cent / 20 = 35 € CPL
    await t.addLeads(10, 2); // aktuelle Woche: 70.000 Cent / 10 = 70 € CPL
    const res = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(res.status).toBe('ok');
    const recs = await t.recs();
    const cplRec = recs.find((r) => r.signal === 'cpl_rising');
    expect(cplRec).toBeTruthy();
    expect(cplRec!.rationale.metrics.find((m) => m.name === 'CPL')).toMatchObject({ current: 7000, previous: 3500 });
    expect(cplRec!.rationale.dataBasis.join(' ')).toContain('Plattformkennzahlen');
    expect(cplRec!.rationale.uncertainty).toBeTruthy();
    expect(cplRec!.expectedImpact).toContain('keine Garantie');
    const adRec = recs.find((r) => r.signal === `ad_underperforming:${t.adIds[1]}`);
    expect(adRec?.proposedAction).toMatchObject({ actionName: 'ad.setDelivery', input: { adId: t.adIds[1], state: 'paused' } });
    // Erneuter Lauf mit gleicher Datenlage: keine Dubletten
    await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect((await t.recs()).filter((r) => r.signal === 'cpl_rising')).toHaveLength(1);
  });

  it('fehlende Trackingdaten: kritische Warnung, automatische Änderungen ausgesetzt, Autopilot handelt nicht', async () => {
    const t = await setup();
    await t.tx((x) => x.insert(automationPolicies).values({ tenantId: t.tenantId, campaignId: t.campaignId, mode: 'autopilot', allowedActions: ['pause_ad'], maxActionsPerDay: 3, confirmedBy: t.userId, confirmedAt: new Date() }));
    await t.tx((x) => x.update(campaigns).set({ automationMode: 'autopilot' }).where(eq(campaigns.id, t.campaignId)));
    const old = new Date(Date.now() - 4 * DAY);
    for (let d = 4; d < 11; d++) {
      await t.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: t.adIds[0] }, old);
      await t.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: t.adIds[1] }, old);
    }
    const res = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(res.status).toBe('stale_data');
    expect(res.signals).toContain('tracking_stale');
    expect(res.autopilot).toMatchObject({ executed: 0, reason: 'data_not_reliable' });
    const [run] = await t.tx((x) => x.select().from(monitorRuns).where(eq(monitorRuns.campaignId, t.campaignId)));
    expect(run!.autoActionsPaused).toBe(true);
    const note = await t.tx((x) => x.select().from(notifications).where(eq(notifications.type, 'integration_error')));
    expect(note.some((n) => n.title.includes('Kennzahlen'))).toBe(true);
  });

  it('sinkende Leadqualität und Funnel-Abbruch werden erkannt', async () => {
    const t = await setup();
    for (let d = 0; d < 14; d++) await t.metric(d, { impressions: 1000, clicks: 40, spendCents: 8000 });
    await t.addLeads(20, 20, 10); // vorherige 14 Tage: 50 % qualifiziert
    await t.addLeads(20, 3, 4); // aktuelle 14 Tage: 20 % qualifiziert
    const [form] = await t.tx((x) =>
      x
        .insert(forms)
        .values({ tenantId: t.tenantId, campaignId: t.campaignId, name: 'Quiz Test', type: 'quiz', channel: 'web', draft: { steps: [{ id: 's1', kind: 'questions', title: 'Frage 1', questions: [] }, { id: 's2', kind: 'questions', title: 'Frage 2', questions: [] }, { id: 's3', kind: 'contact', title: 'Kontakt', questions: [] }] } as never })
        .returning({ id: forms.id }),
    );
    const ev = (session: number, step: string) => ({ tenantId: t.tenantId, campaignId: t.campaignId, formId: form!.id, eventId: `e-${step}-${session}-${Math.random().toString(36).slice(2, 8)}`, sessionId: `sess-${session}`, eventType: 'step_view' as const, stepKey: step, occurredAt: new Date(Date.now() - DAY) });
    const rows = [...Array.from({ length: 100 }, (_, i) => ev(i, 's1')), ...Array.from({ length: 90 }, (_, i) => ev(i, 's2')), ...Array.from({ length: 30 }, (_, i) => ev(i, 's3'))];
    await t.tx((x) => x.insert(funnelEvents).values(rows));
    const res = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(res.signals).toContain('lead_quality_drop');
    expect((res.signals ?? []).some((s) => s.startsWith('funnel_drop'))).toBe(true);
    const funnel = (await t.recs()).find((r) => r.signal.startsWith('funnel_drop'));
    expect(funnel!.summary).toContain('Frage 2');
    expect(funnel!.summary).toContain('Kontakt');
  });

  it('Freigabe führt über das Aktionsregister aus, Änderungsverlauf mit Vorher/Nachher, Rücknahme möglich', async () => {
    const t = await setup();
    for (let d = 0; d < 7; d++) {
      await t.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: t.adIds[0] });
      await t.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: t.adIds[1] });
    }
    await monitorCampaign(deps, t.tenantId, t.campaignId);
    const rec = (await t.recs()).find((r) => r.signal === `ad_underperforming:${t.adIds[1]}`)!;
    await t.run('recommendation.approve', { recommendationId: rec.id });
    await runJobs(t.tenantId, ['optimization.execute']);
    const [after] = await t.tx((x) => x.select().from(recommendations).where(eq(recommendations.id, rec.id)));
    expect(after!.status).toBe('executed');
    const [log] = await t.tx((x) => x.select().from(changeLog).where(eq(changeLog.recommendationId, rec.id)));
    expect(log).toMatchObject({ actorType: 'user', actionName: 'ad.setDelivery', status: 'applied', rollbackPossible: true });
    expect(log!.before).toMatchObject({ status: 'active' });
    expect(log!.after).toMatchObject({ status: 'paused' });
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'publishing.setAdDelivery')));
    expect(pending).toHaveLength(1);
    // Plattform bestätigt die Pausierung (Statusabgleich), danach Rücknahme
    await t.tx((x) => x.update(ads).set({ status: 'paused' }).where(eq(ads.id, t.adIds[1]!)));
    await t.run('recommendation.rollback', { recommendationId: rec.id });
    await runJobs(t.tenantId, ['optimization.execute']);
    const [rolled] = await t.tx((x) => x.select().from(recommendations).where(eq(recommendations.id, rec.id)));
    expect(rolled!.status).toBe('rolled_back');
    const logs = await t.tx((x) => x.select().from(changeLog).where(eq(changeLog.recommendationId, rec.id)));
    expect(logs.find((l) => l.summary.startsWith('Rücknahme'))?.rollbackOfId).toBe(log!.id);
    // Manuelle Empfehlungen ohne Aktion können nicht „ausgeführt“, nur als umgesetzt markiert werden
    await t.addLeads(20, 9);
    await t.addLeads(10, 2);
    for (let d = 0; d < 14; d++) await t.metric(d, { impressions: 2000, clicks: 60, spendCents: 10_000 });
    await monitorCampaign(deps, t.tenantId, t.campaignId);
    const manual = (await t.recs()).find((r) => r.signal === 'cpl_rising');
    if (manual) await expect(t.run('recommendation.approve', { recommendationId: manual.id })).rejects.toThrow(/manuell/);
  });

  it('Autopilot: nur erlaubte Aktionen, Tageslimit und Abkühlzeit; Not-Aus stoppt wartende Ausführungen', async () => {
    const t = await setup();
    await t.run('campaign.setAutomation', { campaignId: t.campaignId, mode: 'autopilot', allowedActions: ['pause_ad'], maxActionsPerDay: 1, cooldownHours: 24, confirmRules: true });
    for (let d = 0; d < 7; d++) {
      await t.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: t.adIds[0] });
      await t.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: t.adIds[1] });
    }
    const first = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(first.autopilot).toMatchObject({ executed: 1 });
    // Not-Aus vor der Ausführung: wartende Autopilot-Aktion wird nicht ausgeführt
    await t.run('automation.emergencyStop', { campaignId: t.campaignId, stopped: true });
    await runJobs(t.tenantId, ['optimization.execute']);
    expect(await t.tx((x) => x.select().from(changeLog).where(eq(changeLog.campaignId, t.campaignId)))).toHaveLength(0);
    const blocked = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(blocked.autopilot).toMatchObject({ executed: 0, reason: 'emergency_stop' });
    // Not-Aus aufheben → Ausführung innerhalb der Regeln
    await t.run('automation.emergencyStop', { campaignId: t.campaignId, stopped: false });
    await monitorCampaign(deps, t.tenantId, t.campaignId);
    await runJobs(t.tenantId, ['optimization.execute']);
    const logs = await t.tx((x) => x.select().from(changeLog).where(eq(changeLog.campaignId, t.campaignId)));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorType: 'ai_autopilot', actionName: 'ad.setDelivery' });
    // Tageslimit erreicht → keine weitere automatische Aktion
    const again = await monitorCampaign(deps, t.tenantId, t.campaignId);
    expect(again.autopilot).toMatchObject({ executed: 0 });
  });

  it('Wirkungskontrolle: negative Wirkung führt im Copilot-Modus zu einer Rücknahme-Empfehlung', async () => {
    const t = await setup();
    for (let d = 0; d < 7; d++) {
      await t.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: t.adIds[0] });
      await t.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: t.adIds[1] });
    }
    await monitorCampaign(deps, t.tenantId, t.campaignId);
    const rec = (await t.recs()).find((r) => r.signal === `ad_underperforming:${t.adIds[1]}`)!;
    await t.run('recommendation.approve', { recommendationId: rec.id });
    await runJobs(t.tenantId, ['optimization.execute']);
    // Ausführung vor 7 Tagen; vorher CPL 35 €, nachher 70 €
    await t.tx((x) => x.update(recommendations).set({ decidedAt: new Date(Date.now() - 7 * DAY) }).where(eq(recommendations.id, rec.id)));
    for (let d = 7; d < 14; d++) await t.metric(d, { impressions: 2000, clicks: 60, spendCents: 10_000 });
    for (let d = 0; d < 7; d++) await t.metric(d, { impressions: 2000, clicks: 60, spendCents: 10_000 });
    await t.addLeads(20, 10);
    await t.addLeads(10, 3);
    const res = await evaluateRecommendationEffect(deps, t.tenantId, rec.id);
    expect(res).toMatchObject({ verdict: 'negative' });
    const approvals = await t.tx((x) => x.select().from(notifications).where(eq(notifications.isApproval, true)));
    expect(approvals.some((n) => n.title.startsWith('Rücknahme empfohlen'))).toBe(true);
  });

  it('Testmodus und Lernphase: keine Empfehlungen ohne belastbare Daten', async () => {
    const sb = await setup({ sandbox: true });
    const r1 = await monitorCampaign(deps, sb.tenantId, sb.campaignId);
    expect(r1.status).toBe('insufficient_data');
    expect(await sb.recs()).toHaveLength(0);
    const young = await setup({ liveDays: 2 });
    for (let d = 0; d < 2; d++) await young.metric(d, { impressions: 2000, clicks: 60, spendCents: 10_000 });
    await young.addLeads(12, 1);
    const r2 = await monitorCampaign(deps, young.tenantId, young.campaignId);
    expect((r2.signals ?? []).filter((s) => !s.startsWith('tracking'))).toHaveLength(0);
    // Mandantentrennung: fremde Empfehlung nicht freigebbar
    const other = await setup();
    for (let d = 0; d < 7; d++) {
      await other.metric(d, { impressions: 800, clicks: 30, spendCents: 5000, adId: other.adIds[0] });
      await other.metric(d, { impressions: 800, clicks: 3, spendCents: 5000, adId: other.adIds[1] });
    }
    await monitorCampaign(deps, other.tenantId, other.campaignId);
    const foreign = (await other.recs())[0]!;
    await expect(sb.run('recommendation.approve', { recommendationId: foreign.id })).rejects.toThrow(/nicht gefunden/);
  });
});
