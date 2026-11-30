/**
 * Growth Optimization Engine & Autopilot (A01–A12, D19/D20, C27–C30, E16, P38/P39).
 *
 *  - Monitoring je Kampagne (stündlich per Zeitplan) mit Datenaktualität und regelbasierten Signalen.
 *  - Empfehlungen mit Datengrundlage, Zeitraum, Annahmen, Unsicherheit, Nutzen und Risiken – nie erfunden.
 *  - Freigabe, Ablehnung, Zurückstellen; Ausführung ausschließlich über das Aktionsregister (Worker),
 *    Änderungsverlauf mit Vorher/Nachher und Rücknahme.
 *  - Autopilot nur bei ausdrücklich bestätigten Regeln, innerhalb Tageslimit und Abkühlzeit, nie bei
 *    veralteten/fehlerhaften Daten, globalem Not-Aus oder Kampagnen-Not-Aus.
 *  - Wirkungskontrolle nach 7 Tagen (echte Kennzahlen), bei negativer Wirkung Rücknahme vorschlagen bzw.
 *    innerhalb genehmigter Regeln ausführen; Erkenntnisse für spätere Kampagnen speichern.
 */
import { and, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  appointments,
  automationPolicies,
  campaignPlatforms,
  campaigns,
  changeLog,
  conversations,
  featureFlags,
  forms,
  funnelEvents,
  integrationConnections,
  leads,
  marketingLearnings,
  memberships,
  messages,
  monitorRuns,
  platformMetricsDaily,
  recommendations,
  tenants,
  withTenant,
  type Tx,
} from '@okun/db';
import { formatDateTimeDe } from '@okun/shared';
import { defineAction, runAction, type Actor } from '../actions/framework.js';
import type { CoreDeps } from '../deps.js';
import { notFound, precondition } from '../errors.js';
import { sha256Hex, stableStringify } from '../crypto.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { evaluateSignals, type CampaignSnapshot, type Signal, type WindowStats } from './optimization-rules.js';

const DAY = 86400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Umkehraktionen für die Rücknahme (A04, A11). */
function inverseOf(action: { actionName: string; input: Record<string, unknown> } | null): { actionName: string; input: Record<string, unknown> } | null {
  if (!action) return null;
  if (action.actionName === 'ad.setDelivery') return { actionName: 'ad.setDelivery', input: { ...action.input, state: action.input.state === 'paused' ? 'active' : 'paused' } };
  return null;
}

/** Welche Autopilot-Erlaubnis eine vorgeschlagene Aktion benötigt (E16: nur ausdrücklich erlaubte Aktionen). */
function allowanceFor(action: { actionName: string; input: Record<string, unknown> } | null): 'pause_ad' | 'resume_ad' | null {
  if (!action || action.actionName !== 'ad.setDelivery') return null;
  return action.input.state === 'paused' ? 'pause_ad' : 'resume_ad';
}

// ---------------------------------------------------------------- Datengrundlage (A01, A08)

async function windowStats(tx: Tx, campaignId: string, from: Date, to: Date): Promise<WindowStats> {
  const [m] = await tx
    .select({
      rows: sql<number>`count(*)::int`,
      spend: sql<number>`coalesce(sum(${platformMetricsDaily.spendCents}), 0)::bigint`,
      imp: sql<number>`coalesce(sum(${platformMetricsDaily.impressions}), 0)::bigint`,
      clicks: sql<number>`coalesce(sum(${platformMetricsDaily.clicks}), 0)::bigint`,
    })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), ne(platformMetricsDaily.source, 'sandbox'), sql`${platformMetricsDaily.adId} is null`, sql`${platformMetricsDaily.date} >= ${isoDay(from)}::date and ${platformMetricsDaily.date} < ${isoDay(to)}::date`));
  // Kampagnenebene fehlt? Dann Summe der Anzeigenebene verwenden
  let spend: number | null = m && m.rows > 0 ? Number(m.spend) : null;
  let imp: number | null = m && m.rows > 0 ? Number(m.imp) : null;
  let clicks: number | null = m && m.rows > 0 ? Number(m.clicks) : null;
  if (spend === null) {
    const [a] = await tx
      .select({ rows: sql<number>`count(*)::int`, spend: sql<number>`coalesce(sum(${platformMetricsDaily.spendCents}), 0)::bigint`, imp: sql<number>`coalesce(sum(${platformMetricsDaily.impressions}), 0)::bigint`, clicks: sql<number>`coalesce(sum(${platformMetricsDaily.clicks}), 0)::bigint` })
      .from(platformMetricsDaily)
      .where(and(eq(platformMetricsDaily.campaignId, campaignId), ne(platformMetricsDaily.source, 'sandbox'), isNotNull(platformMetricsDaily.adId), sql`${platformMetricsDaily.date} >= ${isoDay(from)}::date and ${platformMetricsDaily.date} < ${isoDay(to)}::date`));
    if (a && a.rows > 0) {
      spend = Number(a.spend);
      imp = Number(a.imp);
      clicks = Number(a.clicks);
    }
  }
  const [l] = await tx
    .select({ n: sql<number>`count(*)::int`, q: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'qualified')::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), eq(leads.isTest, false), sql`${leads.duplicateOfLeadId} is null`, gte(leads.receivedAt, from), lt(leads.receivedAt, to)));
  return { from: isoDay(from), to: isoDay(new Date(to.getTime() - 1)), spendCents: spend, impressions: imp, clicks, leads: l?.n ?? 0, qualified: l?.q ?? 0 };
}

export async function campaignSnapshot(tx: Tx, campaignId: string, now = new Date()): Promise<CampaignSnapshot | null> {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) return null;
  const [policy] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, campaignId));
  const plats = await tx
    .select({ status: campaignPlatforms.status, confirmed: campaignPlatforms.statusConfirmedAt, created: campaignPlatforms.createdAt, mode: integrationConnections.mode })
    .from(campaignPlatforms)
    .leftJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
    .where(and(eq(campaignPlatforms.campaignId, campaignId), isNotNull(campaignPlatforms.externalCampaignId)));
  const liveDates = plats.filter((p) => ['active', 'paused', 'in_review'].includes(p.status)).map((p) => (p.confirmed ?? p.created).getTime());
  const liveSince = liveDates.length ? new Date(Math.min(...liveDates)) : null;
  const sandboxOnly = plats.length > 0 && plats.every((p) => p.mode === 'sandbox');
  const [meta] = await tx
    .select({ synced: sql<Date | null>`max(${platformMetricsDaily.syncedAt})`, n: sql<number>`count(*)::int` })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), ne(platformMetricsDaily.source, 'sandbox')));
  const today0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(today0.getTime() + DAY);
  const cur7 = await windowStats(tx, campaignId, new Date(end.getTime() - 7 * DAY), end);
  const prev7 = await windowStats(tx, campaignId, new Date(end.getTime() - 14 * DAY), new Date(end.getTime() - 7 * DAY));
  const c3 = await windowStats(tx, campaignId, new Date(end.getTime() - 3 * DAY), end);
  const cur14 = await windowStats(tx, campaignId, new Date(end.getTime() - 14 * DAY), end);
  const prev14 = await windowStats(tx, campaignId, new Date(end.getTime() - 28 * DAY), new Date(end.getTime() - 14 * DAY));
  const adRows = await tx
    .select({ adId: platformMetricsDaily.adId, imp: sql<number>`sum(${platformMetricsDaily.impressions})::bigint`, clicks: sql<number>`sum(${platformMetricsDaily.clicks})::bigint`, spend: sql<number>`sum(${platformMetricsDaily.spendCents})::bigint` })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), ne(platformMetricsDaily.source, 'sandbox'), isNotNull(platformMetricsDaily.adId), sql`${platformMetricsDaily.date} >= ${isoDay(new Date(end.getTime() - 7 * DAY))}::date`))
    .groupBy(platformMetricsDaily.adId);
  const adMeta = adRows.length ? await tx.select({ id: ads.id, name: ads.name, status: ads.status }).from(ads).where(inArray(ads.id, adRows.map((r) => r.adId!))) : [];
  const formRows = await tx.select({ id: forms.id, name: forms.name, draft: forms.draft }).from(forms).where(and(eq(forms.campaignId, campaignId), eq(forms.channel, 'web'), ne(forms.status, 'archived')));
  const funnels: CampaignSnapshot['funnels'] = [];
  for (const f of formRows) {
    const views = await tx
      .select({ stepKey: funnelEvents.stepKey, n: sql<number>`count(distinct ${funnelEvents.sessionId})::int` })
      .from(funnelEvents)
      .where(and(eq(funnelEvents.formId, f.id), eq(funnelEvents.eventType, 'step_view'), eq(funnelEvents.isTest, false), gte(funnelEvents.occurredAt, new Date(now.getTime() - 14 * DAY))))
      .groupBy(funnelEvents.stepKey);
    const byKey = new Map(views.map((v) => [v.stepKey, v.n]));
    const steps = f.draft.steps.filter((st) => byKey.has(st.id)).map((st) => ({ key: st.title || st.id, sessions: byKey.get(st.id) ?? 0 }));
    if (steps.length >= 2) funnels.push({ formId: f.id, name: f.name, steps });
  }
  const since14 = new Date(now.getTime() - 14 * DAY);
  const convIds = (
    await tx
      .selectDistinct({ id: messages.conversationId })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(conversations.campaignId, campaignId), eq(messages.purpose, 'first_message'), inArray(messages.status, ['sent', 'delivered', 'read']), gte(messages.sentAt, since14)))
  ).map((r) => r.id);
  const [resp] = convIds.length ? await tx.select({ n: sql<number>`count(distinct ${messages.conversationId})::int` }).from(messages).where(and(inArray(messages.conversationId, convIds), eq(messages.direction, 'in'))) : [{ n: 0 }];
  const [appt] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(and(eq(appointments.campaignId, campaignId), inArray(appointments.status, ['confirmed', 'completed', 'no_show']), gte(appointments.bookedAt, since14)));
  return {
    campaignId,
    name: c.name,
    status: c.status,
    now,
    liveSince,
    sandboxOnly,
    policy: policy ? { minClicks: policy.minClicks, minLeads: policy.minLeads, learningPhaseDays: policy.learningPhaseDays } : null,
    metricsSyncedAt: meta?.synced ? new Date(meta.synced) : null,
    hasPlatformMetrics: (meta?.n ?? 0) > 0,
    cur7,
    prev7,
    cur3: { spendCents: c3.spendCents, clicks: c3.clicks, leads: c3.leads },
    cur14: { leads: cur14.leads, qualified: cur14.qualified },
    prev14: { leads: prev14.leads, qualified: prev14.qualified },
    ads: adRows.map((r) => {
      const a = adMeta.find((x) => x.id === r.adId);
      return { adId: r.adId!, name: a?.name ?? 'Anzeige', status: a?.status ?? 'unknown', impressions: Number(r.imp), clicks: Number(r.clicks), spendCents: Number(r.spend) };
    }),
    funnels,
    setter: { conversations: convIds.length, responded: resp?.n ?? 0 },
    appointments14: appt?.n ?? 0,
  };
}

// ---------------------------------------------------------------- Monitoring & Empfehlungen (A01–A03, A09, A10)

const PRIORITY = { critical: 90, warn: 60, info: 30 } as const;
const signalId = (s: Signal) => (s.subjectId ? `${s.key}:${s.subjectId}` : s.key);

/** Globaler Not-Aus (Superadmin) oder Not-Aus des Unternehmens für eigene Automatisierungen (A04, P39). */
async function globalStop(tx: Tx, tenantId?: string) {
  const [f] = await tx.select({ on: featureFlags.defaultEnabled }).from(featureFlags).where(eq(featureFlags.key, 'global_job_stop'));
  if (f?.on) return true;
  if (!tenantId) return false;
  const [t] = await tx.select({ stop: tenants.automationEmergencyStop }).from(tenants).where(eq(tenants.id, tenantId));
  return Boolean(t?.stop);
}

export async function monitorCampaign(deps: CoreDeps, tenantId: string, campaignId: string, now = new Date()) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const snap = await campaignSnapshot(tx, campaignId, now);
    if (!snap) return { skipped: 'not_found' };
    const ev = evaluateSignals(snap);
    const pauses = ev.signals.some((s) => s.pausesAutomation) || ev.status === 'stale_data';
    await tx.insert(monitorRuns).values({
      tenantId,
      campaignId,
      status: ev.status,
      dataFreshness: { metricsSyncedAt: snap.metricsSyncedAt?.toISOString() ?? null, liveSince: snap.liveSince?.toISOString() ?? null, notes: ev.notes.join(' ') || null },
      signals: ev.signals.map((s) => ({ key: signalId(s), severity: s.severity, detail: s.title })),
      autoActionsPaused: pauses,
      ranAt: now,
    });
    const existing = await tx.select().from(recommendations).where(and(eq(recommendations.campaignId, campaignId), gte(recommendations.createdAt, new Date(now.getTime() - 60 * DAY))));
    const created: string[] = [];
    const present = new Set(ev.signals.map(signalId));
    for (const s of ev.signals) {
      const sid = signalId(s);
      const hash = sha256Hex(stableStringify({ sid, metrics: s.metrics }));
      const same = existing.filter((r) => r.signal === sid);
      const active = same.find((r) => ['open', 'approved', 'executing'].includes(r.status));
      const rationale = {
        period: { from: snap.cur7.from, to: snap.cur7.to },
        dataBasis: s.dataBasis,
        metrics: s.metrics,
        hypotheses: s.hypotheses,
        assumptions: s.assumptions,
        uncertainty: s.uncertainty,
        alternatives: s.alternatives,
        dataFreshness: snap.metricsSyncedAt ? `Kennzahlen vom ${formatDateTimeDe(snap.metricsSyncedAt)} Uhr` : 'keine Plattformkennzahlen',
      };
      if (active) {
        if (active.status === 'open' && active.dataSnapshotHash !== hash) {
          await tx.update(recommendations).set({ summary: s.summary, rationale, dataSnapshotHash: hash, priority: PRIORITY[s.severity], validUntil: new Date(now.getTime() + 7 * DAY) }).where(eq(recommendations.id, active.id));
        }
        continue;
      }
      // Zurückgestellte, kürzlich abgelehnte oder gerade umgesetzte Empfehlungen nicht erneut vorlegen
      if (same.some((r) => r.status === 'snoozed' && r.snoozedUntil && r.snoozedUntil > now)) continue;
      if (same.some((r) => r.status === 'rejected' && r.decidedAt && now.getTime() - r.decidedAt.getTime() < 14 * DAY)) continue;
      if (same.some((r) => ['executed', 'rolled_back'].includes(r.status) && r.decidedAt && now.getTime() - r.decidedAt.getTime() < 7 * DAY)) continue;
      const [row] = await tx
        .insert(recommendations)
        .values({ tenantId, campaignId, category: s.category, signal: sid, title: s.title, summary: s.summary, rationale, proposedAction: s.proposedAction, expectedImpact: s.expectedImpact, risks: s.risks, priority: PRIORITY[s.severity], dataSnapshotHash: hash, validUntil: new Date(now.getTime() + 7 * DAY) })
        .returning({ id: recommendations.id });
      created.push(row!.id);
      if (s.severity !== 'info') {
        await notify(tx, { tenantId, type: s.category === 'tracking' || s.category === 'data_quality' ? 'integration_error' : 'ai_activity', title: `${snap.name}: ${s.title}`, body: s.summary, linkPath: `/campaigns/${campaignId}/automation`, dedupeKey: `rec:${campaignId}:${sid}:${isoDay(now)}` });
      }
    }
    // Nicht mehr zutreffende offene Empfehlungen als überholt markieren (keine veralteten Vorschläge)
    const stale = existing.filter((r) => r.status === 'open' && !present.has(r.signal) && !r.signal.startsWith('rollback'));
    if (stale.length) await tx.update(recommendations).set({ status: 'superseded' }).where(inArray(recommendations.id, stale.map((r) => r.id)));

    const auto = await autopilotPass(tx, tenantId, campaignId, pauses, now);
    return { status: ev.status, signals: ev.signals.map(signalId), created: created.length, superseded: stale.length, autopilot: auto };
  });
}

/** Autopilot: nur bestätigte Regeln, erlaubte Aktionen, Tageslimit, Abkühlzeit, frische Daten (A03, E16). */
async function autopilotPass(tx: Tx, tenantId: string, campaignId: string, paused: boolean, now: Date) {
  const [c] = await tx.select({ mode: campaigns.automationMode }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (c?.mode !== 'autopilot') return { executed: 0, reason: 'not_autopilot' };
  const [p] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, campaignId));
  if (!p?.confirmedAt) return { executed: 0, reason: 'rules_not_confirmed' };
  if (p.emergencyStop) return { executed: 0, reason: 'emergency_stop' };
  if (paused) return { executed: 0, reason: 'data_not_reliable' };
  if (await globalStop(tx, tenantId)) return { executed: 0, reason: 'global_stop' };
  const [today] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(changeLog)
    .where(and(eq(changeLog.campaignId, campaignId), eq(changeLog.actorType, 'ai_autopilot'), gte(changeLog.createdAt, new Date(now.getTime() - DAY))));
  let budget = p.maxActionsPerDay - (today?.n ?? 0);
  if (budget <= 0) return { executed: 0, reason: 'daily_limit' };
  const open = await tx.select().from(recommendations).where(and(eq(recommendations.campaignId, campaignId), eq(recommendations.status, 'open'))).orderBy(desc(recommendations.priority));
  let executed = 0;
  for (const r of open) {
    if (budget <= 0) break;
    const allowance = allowanceFor(r.proposedAction);
    if (!allowance || !p.allowedActions.includes(allowance)) continue;
    const subject = String(r.proposedAction?.input.adId ?? '');
    const [recent] = await tx
      .select({ id: changeLog.id })
      .from(changeLog)
      .where(and(eq(changeLog.campaignId, campaignId), gte(changeLog.createdAt, new Date(now.getTime() - p.cooldownHours * 3600_000)), sql`${changeLog.after} ->> 'subject' = ${subject}`))
      .limit(1);
    if (recent) continue; // Abkühlzeit für dasselbe Objekt
    await tx.update(recommendations).set({ status: 'approved', decidedAt: now, decisionNote: 'Autopilot – innerhalb bestätigter Regeln' }).where(eq(recommendations.id, r.id));
    await enqueueJob(tx, 'optimization.execute', { tenantId, payload: { recommendationId: r.id, autopilot: true }, singletonKey: `rec-exec:${r.id}` });
    budget--;
    executed++;
  }
  return { executed };
}

// ---------------------------------------------------------------- Ausführung, Wirkungskontrolle, Rücknahme (A04, A10, A11)

export async function executeRecommendation(deps: CoreDeps, tenantId: string, recommendationId: string, opts: { userId?: string | null; autopilot?: boolean; rollback?: boolean }) {
  const prep = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [r] = await tx.select().from(recommendations).where(eq(recommendations.id, recommendationId)).for('update');
    if (!r) return { skip: 'not_found' as const };
    const action = opts.rollback ? inverseOf(r.proposedAction) : r.proposedAction;
    if (!action) return { skip: 'no_action' as const };
    if (!opts.rollback && r.status !== 'approved') return { skip: r.status };
    if (opts.rollback && r.status !== 'executed') return { skip: r.status };
    if (opts.autopilot) {
      // Erneute Prüfung direkt vor der Ausführung (Not-Aus kann inzwischen gesetzt sein)
      const [p] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, r.campaignId!));
      if (!p?.confirmedAt || p.emergencyStop || (await globalStop(tx, tenantId))) {
        await tx.update(recommendations).set({ status: 'open', decidedAt: null, decisionNote: 'Autopilot gestoppt – erneut zur Freigabe vorgelegt' }).where(eq(recommendations.id, r.id));
        return { skip: 'stopped' as const };
      }
    }
    if (!opts.rollback) await tx.update(recommendations).set({ status: 'executing' }).where(eq(recommendations.id, r.id));
    let role: Actor['role'] = null;
    if (opts.userId) {
      const [m] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.userId, opts.userId), eq(memberships.status, 'active')));
      role = m?.role ?? null;
    }
    return { r, action, role };
  });
  if ('skip' in prep) return { skipped: prep.skip };
  const { r, action, role } = prep;
  const actor: Actor = opts.autopilot || !opts.userId ? { type: 'system', userId: null, role: null } : { type: 'user', userId: opts.userId, role };
  let summary: string;
  let ok = true;
  try {
    const res = await runAction(deps, deps.registry, { tenantId, actor, name: action.actionName, input: action.input, idempotencyKey: `${opts.rollback ? 'rec-rollback' : 'rec'}:${r.id}` });
    summary = res.summary;
  } catch (err) {
    ok = false;
    summary = err instanceof Error ? err.message : 'Ausführung fehlgeschlagen';
  }
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const subject = String(action.input.adId ?? action.input.campaignId ?? '');
    const before = opts.rollback ? (r.proposedAction?.proposedState ?? {}) : (r.proposedAction?.currentState ?? {});
    const after = opts.rollback ? (r.proposedAction?.currentState ?? {}) : (r.proposedAction?.proposedState ?? {});
    const [orig] = opts.rollback && r.changeLogId ? await tx.select().from(changeLog).where(eq(changeLog.id, r.changeLogId)) : [];
    const [log] = await tx
      .insert(changeLog)
      .values({
        tenantId,
        campaignId: r.campaignId,
        recommendationId: r.id,
        actorType: opts.autopilot ? 'ai_autopilot' : 'user',
        actorId: opts.userId ?? null,
        actionName: action.actionName,
        summary: `${opts.rollback ? 'Rücknahme: ' : ''}${summary}`,
        before: { ...before, subject },
        after: { ...after, subject },
        status: ok ? 'applied' : 'failed',
        rollbackPossible: ok && !opts.rollback && Boolean(inverseOf(r.proposedAction)),
        rollbackOfId: orig?.id ?? null,
      })
      .returning({ id: changeLog.id });
    if (opts.rollback) {
      if (ok) {
        await tx.update(recommendations).set({ status: 'rolled_back' }).where(eq(recommendations.id, r.id));
        if (orig) await tx.update(changeLog).set({ status: 'rolled_back', rollbackPossible: false }).where(eq(changeLog.id, orig.id));
      }
      return { rolledBack: ok, summary };
    }
    await tx
      .update(recommendations)
      .set({ status: ok ? 'executed' : 'failed', changeLogId: log!.id, decidedAt: r.decidedAt ?? new Date(), decisionNote: ok ? r.decisionNote : `Fehlgeschlagen: ${summary}` })
      .where(eq(recommendations.id, r.id));
    if (ok) await enqueueJob(tx, 'optimization.evaluate', { tenantId, payload: { recommendationId: r.id }, runAt: new Date(Date.now() + 7 * DAY), singletonKey: `rec-eval:${r.id}` });
    if (opts.autopilot) {
      await notify(tx, { tenantId, type: 'ai_activity', title: ok ? `Autopilot: ${r.title}` : `Autopilot-Aktion fehlgeschlagen: ${r.title}`, body: summary, linkPath: `/campaigns/${r.campaignId}/automation`, dedupeKey: `autopilot:${r.id}` });
    }
    return { executed: ok, summary };
  });
}

/** Wirkungskontrolle mit echten Kennzahlen (A11) – keine Garantie, bei zu wenig Daten „nicht bewertbar“. */
export async function evaluateRecommendationEffect(deps: CoreDeps, tenantId: string, recommendationId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [r] = await tx.select().from(recommendations).where(eq(recommendations.id, recommendationId));
    if (!r || r.status !== 'executed' || !r.campaignId) return { skipped: 'not_executed' };
    const at = r.decidedAt ?? r.createdAt;
    const before = await windowStats(tx, r.campaignId, new Date(at.getTime() - 7 * DAY), at);
    const after = await windowStats(tx, r.campaignId, at, new Date(at.getTime() + 7 * DAY));
    const ctr = (w: WindowStats) => (w.clicks !== null && w.impressions ? w.clicks / w.impressions : null);
    const cpl = (w: WindowStats) => (w.spendCents !== null && w.leads > 0 ? w.spendCents / w.leads : null);
    const values = { ctrBefore: ctr(before), ctrAfter: ctr(after), cplBefore: cpl(before), cplAfter: cpl(after), leadsBefore: before.leads, leadsAfter: after.leads, qualifiedBefore: before.qualified, qualifiedAfter: after.qualified };
    let verdict: 'positive' | 'neutral' | 'negative' | 'insufficient_data' = 'insufficient_data';
    if (values.cplBefore !== null && values.cplAfter !== null && before.leads >= 5 && after.leads >= 5) {
      const change = values.cplAfter / values.cplBefore - 1;
      verdict = change <= -0.1 ? 'positive' : change >= 0.15 ? 'negative' : 'neutral';
    } else if (values.ctrBefore !== null && values.ctrAfter !== null && (before.impressions ?? 0) >= 1000 && (after.impressions ?? 0) >= 1000) {
      const change = values.ctrAfter / values.ctrBefore - 1;
      verdict = change >= 0.1 ? 'positive' : change <= -0.15 ? 'negative' : 'neutral';
    }
    await tx
      .update(recommendations)
      .set({ evaluation: { before: { ctr: values.ctrBefore, cpl: values.cplBefore, leads: values.leadsBefore, qualified: values.qualifiedBefore }, after: { ctr: values.ctrAfter, cpl: values.cplAfter, leads: values.leadsAfter, qualified: values.qualifiedAfter }, verdict, evaluatedAt: new Date().toISOString() } })
      .where(eq(recommendations.id, r.id));
    if (verdict !== 'insufficient_data') {
      await tx.insert(marketingLearnings).values({
        tenantId,
        campaignId: r.campaignId,
        dimension: r.category === 'creative' ? 'creative' : r.category === 'form' ? 'form' : r.category === 'landing_page' ? 'landing_page' : r.category === 'setter' ? 'setter' : 'platform',
        observation: `${r.title}: Wirkung ${verdict === 'positive' ? 'positiv' : verdict === 'negative' ? 'negativ' : 'neutral'} (7 Tage vorher/nachher)`,
        metric: values.cplBefore !== null && values.cplAfter !== null ? 'CPL' : 'CTR',
        sampleSize: before.leads + after.leads,
        periodStart: new Date(at.getTime() - 7 * DAY),
        periodEnd: new Date(at.getTime() + 7 * DAY),
        dataQuality: before.leads + after.leads >= 40 ? 'high' : before.leads + after.leads >= 15 ? 'medium' : 'low',
      });
    }
    // Negative Wirkung → Rücknahme vorschlagen bzw. im Autopilot innerhalb der Regeln ausführen
    const inverse = inverseOf(r.proposedAction);
    if (verdict === 'negative' && inverse) {
      const [p] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, r.campaignId));
      const [c] = await tx.select({ mode: campaigns.automationMode }).from(campaigns).where(eq(campaigns.id, r.campaignId));
      const allowed = allowanceFor(inverse);
      if (c?.mode === 'autopilot' && p?.confirmedAt && !p.emergencyStop && allowed && p.allowedActions.includes(allowed)) {
        await enqueueJob(tx, 'optimization.execute', { tenantId, payload: { recommendationId: r.id, autopilot: true, rollback: true }, singletonKey: `rec-rollback:${r.id}` });
      } else {
        await notify(tx, { tenantId, type: 'approval_required', title: `Rücknahme empfohlen: ${r.title}`, body: 'Die Wirkungskontrolle zeigt eine negative Entwicklung nach der Änderung.', linkPath: `/campaigns/${r.campaignId}/automation`, isApproval: true, dedupeKey: `rec-rollback:${r.id}` });
      }
    }
    return { verdict };
  });
}

// ---------------------------------------------------------------- Aktionen (A10, A12)

async function loadRec(tx: Tx, id: string) {
  const [r] = await tx.select().from(recommendations).where(eq(recommendations.id, id)).for('update');
  if (!r) throw notFound('Die Empfehlung');
  return r;
}

export const approveRecommendation = defineAction({
  name: 'recommendation.approve',
  title: 'Empfehlung freigeben und ausführen',
  description: 'Gibt eine Empfehlung frei; die vorgeschlagene Aktion wird im Hintergrund über das Aktionsregister ausgeführt und im Änderungsverlauf dokumentiert.',
  input: z.object({ recommendationId: z.uuid(), note: z.string().trim().max(500).optional() }),
  permission: 'campaign:write',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const r = await loadRec(ctx.tx, input.recommendationId);
    if (!['open', 'snoozed'].includes(r.status)) throw precondition('Diese Empfehlung ist bereits entschieden.');
    if (!r.proposedAction) throw precondition('Diese Empfehlung enthält keine automatisch ausführbare Aktion. Setze sie manuell um und markiere sie als umgesetzt.');
    if (r.validUntil && r.validUntil < new Date()) throw precondition('Die Datengrundlage ist veraltet. Bitte Analyse aktualisieren.');
    await ctx.tx.update(recommendations).set({ status: 'approved', decidedBy: ctx.actor.userId, decidedAt: new Date(), decisionNote: input.note ?? null }).where(eq(recommendations.id, r.id));
    await enqueueJob(ctx.tx, 'optimization.execute', { tenantId: ctx.tenantId, payload: { recommendationId: r.id, userId: ctx.actor.userId }, singletonKey: `rec-exec:${r.id}` });
    return { data: { recommendationId: r.id }, summary: `„${r.title}“ freigegeben – Ausführung läuft`, object: { type: 'recommendation', id: r.id, linkPath: `/campaigns/${r.campaignId}/automation` } };
  },
});

export const dismissRecommendation = defineAction({
  name: 'recommendation.dismiss',
  title: 'Empfehlung ablehnen',
  description: 'Lehnt eine Empfehlung mit optionaler Begründung ab. Sie wird 14 Tage nicht erneut vorgelegt.',
  input: z.object({ recommendationId: z.uuid(), note: z.string().trim().max(500).optional() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const r = await loadRec(ctx.tx, input.recommendationId);
    if (!['open', 'snoozed'].includes(r.status)) throw precondition('Diese Empfehlung ist bereits entschieden.');
    await ctx.tx.update(recommendations).set({ status: 'rejected', decidedBy: ctx.actor.userId, decidedAt: new Date(), decisionNote: input.note ?? null }).where(eq(recommendations.id, r.id));
    return { data: input, summary: `„${r.title}“ abgelehnt` };
  },
});

export const snoozeRecommendation = defineAction({
  name: 'recommendation.snooze',
  title: 'Empfehlung zurückstellen',
  description: 'Stellt eine Empfehlung für einige Tage zurück.',
  input: z.object({ recommendationId: z.uuid(), days: z.number().int().min(1).max(30).default(7) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const r = await loadRec(ctx.tx, input.recommendationId);
    if (r.status !== 'open') throw precondition('Nur offene Empfehlungen können zurückgestellt werden.');
    const until = new Date(Date.now() + input.days * DAY);
    await ctx.tx.update(recommendations).set({ status: 'snoozed', snoozedUntil: until }).where(eq(recommendations.id, r.id));
    return { data: { until: until.toISOString() }, summary: `„${r.title}“ für ${input.days} Tage zurückgestellt` };
  },
});

export const markRecommendationDone = defineAction({
  name: 'recommendation.markDone',
  title: 'Empfehlung als umgesetzt markieren',
  description: 'Markiert eine manuell umgesetzte Empfehlung als erledigt; die Wirkung wird nach 7 Tagen anhand echter Kennzahlen geprüft.',
  input: z.object({ recommendationId: z.uuid(), note: z.string().trim().max(500).optional() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const r = await loadRec(ctx.tx, input.recommendationId);
    if (!['open', 'snoozed'].includes(r.status)) throw precondition('Diese Empfehlung ist bereits entschieden.');
    const [log] = await ctx.tx
      .insert(changeLog)
      .values({ tenantId: ctx.tenantId, campaignId: r.campaignId, recommendationId: r.id, actorType: 'user', actorId: ctx.actor.userId, actionName: 'manual', summary: `Manuell umgesetzt: ${r.title}${input.note ? ` – ${input.note}` : ''}`, before: {}, after: {}, status: 'applied', rollbackPossible: false })
      .returning({ id: changeLog.id });
    await ctx.tx.update(recommendations).set({ status: 'executed', decidedBy: ctx.actor.userId, decidedAt: new Date(), decisionNote: input.note ?? null, changeLogId: log!.id }).where(eq(recommendations.id, r.id));
    await enqueueJob(ctx.tx, 'optimization.evaluate', { tenantId: ctx.tenantId, payload: { recommendationId: r.id }, runAt: new Date(Date.now() + 7 * DAY), singletonKey: `rec-eval:${r.id}` });
    return { data: input, summary: `„${r.title}“ als umgesetzt markiert – Wirkungskontrolle in 7 Tagen` };
  },
});

export const rollbackRecommendation = defineAction({
  name: 'recommendation.rollback',
  title: 'Änderung zurücknehmen',
  description: 'Nimmt eine ausgeführte Änderung zurück, soweit möglich (z. B. pausierte Anzeige wieder fortsetzen).',
  input: z.object({ recommendationId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const r = await loadRec(ctx.tx, input.recommendationId);
    if (r.status !== 'executed') throw precondition('Nur ausgeführte Änderungen können zurückgenommen werden.');
    const [log] = r.changeLogId ? await ctx.tx.select().from(changeLog).where(eq(changeLog.id, r.changeLogId)) : [];
    if (!log?.rollbackPossible || !inverseOf(r.proposedAction)) throw precondition('Für diese Änderung ist keine automatische Rücknahme möglich.');
    await enqueueJob(ctx.tx, 'optimization.execute', { tenantId: ctx.tenantId, payload: { recommendationId: r.id, userId: ctx.actor.userId, rollback: true }, singletonKey: `rec-rollback:${r.id}` });
    return { data: input, summary: `Rücknahme von „${r.title}“ beauftragt` };
  },
});

export const setEmergencyStop = defineAction({
  name: 'automation.emergencyStop',
  title: 'Not-Aus für automatische Änderungen',
  description: 'Stoppt (oder erlaubt wieder) alle automatischen Änderungen des Autopiloten für eine Kampagne. Wartende Autopilot-Ausführungen werden vor dem Start erneut geprüft und nicht ausgeführt.',
  input: z.object({ campaignId: z.uuid(), stopped: z.boolean() }),
  permission: 'automation:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [p] = await ctx.tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, input.campaignId)).for('update');
    if (!p) {
      const [c] = await ctx.tx.select({ id: campaigns.id, mode: campaigns.automationMode }).from(campaigns).where(eq(campaigns.id, input.campaignId));
      if (!c) throw notFound('Die Kampagne');
      await ctx.tx.insert(automationPolicies).values({ tenantId: ctx.tenantId, campaignId: c.id, mode: c.mode, emergencyStop: input.stopped });
    } else {
      await ctx.tx.update(automationPolicies).set({ emergencyStop: input.stopped, updatedAt: new Date() }).where(eq(automationPolicies.id, p.id));
    }
    if (input.stopped) {
      await ctx.tx
        .update(recommendations)
        .set({ status: 'open', decidedAt: null, decisionNote: 'Not-Aus – erneut zur Freigabe vorgelegt' })
        .where(and(eq(recommendations.campaignId, input.campaignId), eq(recommendations.status, 'approved'), sql`${recommendations.decidedBy} is null`));
    }
    return { data: input, summary: input.stopped ? 'Not-Aus aktiv – der Autopilot führt keine Änderungen aus' : 'Not-Aus aufgehoben – der Autopilot handelt wieder innerhalb der bestätigten Regeln' };
  },
});

export const runMonitoringNow = defineAction({
  name: 'automation.analyzeNow',
  title: 'Kampagne jetzt analysieren',
  description: 'Startet sofort eine Analyse der Kampagne (Datenaktualität, Signale, Empfehlungen). Ändert nichts an Anzeigen oder Budgets.',
  input: z.object({ campaignId: z.uuid() }),
  permission: 'campaign:read',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Die Kampagne');
    await enqueueJob(ctx.tx, 'optimization.monitorCampaign', { tenantId: ctx.tenantId, payload: { campaignId: c.id }, singletonKey: `monitor:${c.id}` });
    return { data: input, summary: 'Analyse gestartet – Ergebnisse erscheinen in wenigen Sekunden' };
  },
});

export const optimizationActions = [approveRecommendation, dismissRecommendation, snoozeRecommendation, markRecommendationDone, rollbackRecommendation, setEmergencyStop, runMonitoringNow];

// ---------------------------------------------------------------- Abfragen (A12)

export async function campaignOptimization(tx: Tx, campaignId: string) {
  const [lastRun] = await tx.select().from(monitorRuns).where(eq(monitorRuns.campaignId, campaignId)).orderBy(desc(monitorRuns.ranAt)).limit(1);
  const recs = await tx
    .select()
    .from(recommendations)
    .where(and(eq(recommendations.campaignId, campaignId), gte(recommendations.createdAt, new Date(Date.now() - 90 * DAY))))
    .orderBy(desc(recommendations.priority), desc(recommendations.createdAt))
    .limit(100);
  const log = await tx.select().from(changeLog).where(eq(changeLog.campaignId, campaignId)).orderBy(desc(changeLog.createdAt)).limit(50);
  const [policy] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, campaignId));
  return { lastRun: lastRun ?? null, recommendations: recs, changeLog: log, policy: policy ?? null };
}

// ---------------------------------------------------------------- Jobs

/** Zeitplan: Mandanten mit laufenden Kampagnen verteilen (Systemrolle nur für den Fan-out). */
async function fanOutMonitoring(deps: CoreDeps) {
  const rows = await deps.db.system.selectDistinct({ tenantId: campaigns.tenantId }).from(campaigns).where(eq(campaigns.status, 'active'));
  for (const r of rows) await enqueueJob(deps.db.system, 'optimization.monitorTenant', { tenantId: r.tenantId, payload: {}, singletonKey: `monitor-tenant:${r.tenantId}` });
  return { tenants: rows.length };
}

async function monitorTenant(deps: CoreDeps, tenantId: string) {
  const ids = await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.status, 'active')));
  const results: Record<string, unknown> = {};
  for (const { id } of ids) results[id] = await monitorCampaign(deps, tenantId, id);
  return { campaigns: ids.length };
}

registerJobHandlers((deps) => ({
  'optimization.monitor': async () => fanOutMonitoring(deps),
  'optimization.monitorTenant': async (job) => monitorTenant(deps, String(job.tenantId)),
  'optimization.monitorCampaign': async (job) => monitorCampaign(deps, String(job.tenantId), String(job.payload.campaignId)),
  'optimization.execute': async (job) =>
    executeRecommendation(deps, String(job.tenantId), String(job.payload.recommendationId), { userId: (job.payload.userId as string | undefined) ?? null, autopilot: job.payload.autopilot === true, rollback: job.payload.rollback === true }),
  'optimization.evaluate': async (job) => evaluateRecommendationEffect(deps, String(job.tenantId), String(job.payload.recommendationId)),
}));

/**
 * Marketingerfahrungen (U35): Ergebnisse der Wirkungskontrolle mit Stichprobe, Zeitraum und Datenqualität –
 * kontextabhängig (Kampagne, Bereich), keine allgemeinen Regeln.
 */
export async function marketingExperiences(tx: Tx, limit = 20) {
  return tx
    .select({
      id: marketingLearnings.id,
      dimension: marketingLearnings.dimension,
      observation: marketingLearnings.observation,
      metric: marketingLearnings.metric,
      sampleSize: marketingLearnings.sampleSize,
      periodStart: marketingLearnings.periodStart,
      periodEnd: marketingLearnings.periodEnd,
      dataQuality: marketingLearnings.dataQuality,
      campaignId: marketingLearnings.campaignId,
      campaignName: campaigns.name,
      createdAt: marketingLearnings.createdAt,
    })
    .from(marketingLearnings)
    .leftJoin(campaigns, eq(campaigns.id, marketingLearnings.campaignId))
    .orderBy(desc(marketingLearnings.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
}
