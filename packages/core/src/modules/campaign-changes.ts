/**
 * Änderungen an gestarteten Kampagnen (C08, C15, C16).
 *
 *  - Budget, Budgetverteilung je Plattform, Laufzeitende und Ausgabenobergrenze werden nicht direkt übernommen:
 *    `campaign.proposeChange` erstellt einen Änderungsvorschlag (Freigabeanfrage „budget_change“) mit alten/neuen
 *    Werten, Werbekosten (an die Plattformen, getrennt von OKUN-Gebühren) und Risiken. Growth AI darf vorschlagen.
 *  - `campaign.approveChange` gibt frei (nur Menschen mit `campaign:publish`) und beauftragt die Übertragung je
 *    Plattform im Worker. Bestätigt die Plattform, werden die Werte in OKUN übernommen; Teilfehler bleiben sichtbar und
 *    können wiederholt werden (`campaign.retryChange`). Die Budgetart (Tag/Gesamt) bleibt nach dem Start fest.
 *  - `campaign.addPlatform` legt für eine gestartete Kampagne einen internen Plattformentwurf an; live geht er nur
 *    über die Veröffentlichung mit Startprüfung und Freigabe.
 */
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  approvals,
  campaignChanges,
  campaignPlatforms,
  campaigns,
  integrationConnections,
  integrationResources,
  tenants,
  withTenant,
  type CampaignChangeResult,
  type CampaignChangeValues,
  type Tx,
} from '@okun/db';
import { ExternalServiceError } from '@okun/integrations';
import { formatCurrencyCents, formatDateDe, PLATFORMS, retargetingSplit, todayInTimezone, type Platform } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import { sha256Hex, stableStringify } from '../crypto.js';
import type { CoreDeps } from '../deps.js';
import { AppError, conflict, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { adsContext, publisherFor } from './publishing.js';

const NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };
/** Durchschnittliche Tage je Monat – nur zur Umrechnung eines Tagesbudgets in einen Monatswert (Anzeige). */
const DAYS_PER_MONTH = 30.4;

type CampaignRow = typeof campaigns.$inferSelect;

export interface ChangePlatform {
  platform: Platform;
  published: boolean;
  mode: 'live' | 'sandbox' | 'internal';
  beforeCents: number | null;
  afterCents: number | null;
}

export interface ChangeSnapshot {
  campaignId: string;
  campaignName: string;
  campaignRevision: number;
  budgetType: 'daily' | 'total';
  before: CampaignChangeValues;
  after: CampaignChangeValues;
  changedFields: ('budget' | 'split' | 'endDate' | 'hardSpendLimit')[];
  platforms: ChangePlatform[];
  costs: { label: string; beforeCents: number; afterCents: number; monthlyBeforeCents: number | null; monthlyAfterCents: number | null };
  risks: string[];
  sandbox: boolean;
}

function valuesOf(c: CampaignRow): CampaignChangeValues {
  return { amountCents: c.budgetAmountCents ?? 0, split: { ...c.budgetSplit }, endDate: c.endDate ?? null, hardSpendLimitCents: c.hardSpendLimitCents ?? null };
}

async function loadStarted(tx: Tx, campaignId: string) {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) throw notFound('Kampagne');
  if (c.status === 'draft' || !c.everPublished) throw precondition('Diese Kampagne ist noch ein Entwurf – Änderungen werden direkt im Assistenten gespeichert.');
  if (c.status === 'archived') throw precondition('Archivierte Kampagnen können nicht mehr geändert werden.');
  if (!c.budgetType || !c.budgetAmountCents) throw precondition('Für diese Kampagne ist kein Budget hinterlegt.');
  const rows = await tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, c.id));
  return { c, rows };
}

const changeInput = z.object({
  campaignId: z.uuid(),
  amountCents: z.number().int().min(100).max(100_000_000).optional(),
  split: z.partialRecord(z.enum(PLATFORMS), z.number().int().min(0)).optional(),
  endDate: z.union([z.iso.date(), z.null()]).optional(),
  hardSpendLimitCents: z.union([z.number().int().min(100).max(1_000_000_000), z.null()]).optional(),
});

/** Berechnet den Vorschlag (alt/neu, Kosten, Risiken) – ohne zu speichern. */
export async function buildChangeSnapshot(tx: Tx, input: z.infer<typeof changeInput>, timezone: string): Promise<ChangeSnapshot> {
  const { c, rows } = await loadStarted(tx, input.campaignId);
  const before = valuesOf(c);
  const amount = input.amountCents ?? before.amountCents;
  let split: Partial<Record<Platform, number>>;
  if (input.split) {
    split = Object.fromEntries(Object.entries(input.split).filter(([, v]) => v !== undefined)) as Partial<Record<Platform, number>>;
  } else if (input.amountCents !== undefined && input.amountCents !== before.amountCents) {
    // Bisherige Verteilung anteilig fortschreiben, Rundungsrest auf die erste Plattform
    const total = Object.values(before.split).reduce<number>((s, v) => s + (v ?? 0), 0) || 1;
    const ps = c.platforms;
    split = Object.fromEntries(ps.map((p) => [p, Math.floor(((before.split[p] ?? 0) / total) * amount)]));
    const rest = amount - Object.values(split).reduce<number>((s, v) => s + (v ?? 0), 0);
    if (ps[0]) split[ps[0]] = (split[ps[0]] ?? 0) + rest;
  } else {
    split = { ...before.split };
  }
  for (const p of Object.keys(split) as Platform[]) {
    if (!c.platforms.includes(p)) throw new AppError('validation', `${NAME[p]} gehört nicht zu dieser Kampagne.`);
  }
  if (c.platforms.length > 1 || input.split) {
    const sum = c.platforms.reduce((s, p) => s + (split[p] ?? 0), 0);
    if (sum !== amount) throw new AppError('validation', `Die Verteilung je Plattform (${formatCurrencyCents(sum)}) ergibt nicht das Gesamtbudget (${formatCurrencyCents(amount)}).`);
  } else if (c.platforms[0]) {
    split = { [c.platforms[0]]: amount };
  }
  for (const p of c.platforms) {
    const row = rows.find((r) => r.platform === p);
    if (row?.externalCampaignId && !(split[p] && split[p]! > 0)) throw new AppError('validation', `${NAME[p]} ist veröffentlicht und braucht ein Budget größer 0 – zum Beenden die Plattform pausieren.`);
  }
  const endDate = input.endDate !== undefined ? input.endDate : before.endDate;
  const today = todayInTimezone(timezone);
  if (input.endDate && input.endDate < today) throw new AppError('validation', 'Das Enddatum darf nicht in der Vergangenheit liegen.');
  if (endDate && c.startDate && endDate < c.startDate) throw new AppError('validation', 'Das Enddatum liegt vor dem Startdatum.');
  const hardSpendLimitCents = input.hardSpendLimitCents !== undefined ? input.hardSpendLimitCents : before.hardSpendLimitCents;
  const after: CampaignChangeValues = { amountCents: amount, split, endDate, hardSpendLimitCents };

  const changedFields: ChangeSnapshot['changedFields'] = [];
  if (after.amountCents !== before.amountCents) changedFields.push('budget');
  if (c.platforms.some((p) => (after.split[p] ?? 0) !== (before.split[p] ?? 0)) && !changedFields.includes('budget')) changedFields.push('split');
  if (after.endDate !== before.endDate) changedFields.push('endDate');
  if (after.hardSpendLimitCents !== before.hardSpendLimitCents) changedFields.push('hardSpendLimit');
  if (!changedFields.length) throw precondition('Es wurde nichts geändert.');

  const platforms: ChangePlatform[] = [];
  for (const p of c.platforms) {
    const row = rows.find((r) => r.platform === p);
    let mode: ChangePlatform['mode'] = 'internal';
    if (row?.externalCampaignId && row.connectionId) {
      const [conn] = await tx.select({ mode: integrationConnections.mode }).from(integrationConnections).where(eq(integrationConnections.id, row.connectionId));
      mode = conn?.mode === 'live' ? 'live' : 'sandbox';
    }
    platforms.push({ platform: p, published: Boolean(row?.externalCampaignId), mode, beforeCents: before.split[p] ?? null, afterCents: after.split[p] ?? null });
  }

  const daily = c.budgetType === 'daily';
  const costs = {
    label: daily ? 'Werbebudget pro Tag' : 'Werbebudget gesamt',
    beforeCents: before.amountCents,
    afterCents: after.amountCents,
    monthlyBeforeCents: daily ? Math.round(before.amountCents * DAYS_PER_MONTH) : null,
    monthlyAfterCents: daily ? Math.round(after.amountCents * DAYS_PER_MONTH) : null,
  };
  const risks: string[] = [];
  if (after.amountCents > before.amountCents) risks.push(`Die maximalen Werbeausgaben steigen um ${formatCurrencyCents(after.amountCents - before.amountCents)}${daily ? ' pro Tag' : ''}. Die Kosten fallen bei den Werbeplattformen an, nicht bei OKUN.`);
  if (after.amountCents < before.amountCents) risks.push('Ein geringeres Budget kann die Reichweite und damit die Zahl neuer Leads senken.');
  if (changedFields.includes('budget') || changedFields.includes('split')) risks.push('Budgetänderungen – vor allem deutliche – können bei der Plattform eine erneute Lernphase auslösen; Ergebnisse schwanken dann vorübergehend.');
  if (daily && (changedFields.includes('budget') || changedFields.includes('split'))) risks.push('Plattformen können ein Tagesbudget an einzelnen Tagen überschreiten und gleichen das im weiteren Verlauf aus.');
  if (changedFields.includes('endDate')) risks.push(after.endDate ? `Die Auslieferung endet am ${formatDateDe(after.endDate)}.` : 'Die Kampagne läuft ohne Enddatum weiter, bis sie pausiert wird.');
  if (after.hardSpendLimitCents !== null && !daily && after.hardSpendLimitCents < after.amountCents) risks.push('Die Ausgabenobergrenze liegt unter dem Gesamtbudget – die Auslieferung stoppt dann früher.');
  if (before.hardSpendLimitCents !== null && after.hardSpendLimitCents === null) risks.push('Ohne Ausgabenobergrenze gibt es keine zusätzliche Sicherung gegen höhere Gesamtausgaben.');
  const sandbox = platforms.filter((p) => p.published).every((p) => p.mode !== 'live');
  if (sandbox) risks.push('Testmodus: Die Änderung wird nur an die Testverbindung übertragen – es entstehen keine echten Kosten.');

  return { campaignId: c.id, campaignName: c.name, campaignRevision: c.revision, budgetType: c.budgetType!, before, after, changedFields, platforms, costs, risks, sandbox };
}

async function tenantTimezone(tx: Tx) {
  const [t] = await tx.select({ timezone: tenants.timezone }).from(tenants).limit(1);
  return t?.timezone ?? 'Europe/Berlin';
}

export const proposeChange = defineAction({
  name: 'campaign.proposeChange',
  title: 'Änderungsvorschlag für laufende Kampagne',
  description: 'Bereitet eine Änderung von Budget, Budgetverteilung, Enddatum oder Ausgabenobergrenze einer gestarteten Kampagne vor (alt/neu, Kosten, Risiken). Überträgt nichts – die Freigabe erfolgt durch einen Menschen.',
  input: changeInput,
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const snapshot = await buildChangeSnapshot(ctx.tx, input, await tenantTimezone(ctx.tx));
    const snapshotHash = sha256Hex(stableStringify(snapshot));
    await ctx.tx.update(approvals).set({ decision: 'expired' }).where(and(eq(approvals.subjectId, input.campaignId), eq(approvals.kind, 'budget_change'), eq(approvals.decision, 'pending')));
    const [a] = await ctx.tx
      .insert(approvals)
      .values({ tenantId: ctx.tenantId, kind: 'budget_change', subjectType: 'campaign', subjectId: input.campaignId, snapshot: snapshot as unknown as Record<string, unknown>, snapshotHash, requestedBy: ctx.actor.userId, requestedByType: ctx.actor.type, expiresAt: new Date(Date.now() + 72 * 3600_000) })
      .returning({ id: approvals.id });
    if (ctx.actor.type === 'ai') {
      await notify(ctx.tx, { tenantId: ctx.tenantId, type: 'approval_required', title: `Freigabe erforderlich: Änderung an „${snapshot.campaignName}“`, body: 'Growth AI hat eine Budget- bzw. Laufzeitänderung vorbereitet. Bitte prüfen und freigeben.', linkPath: `/campaigns/${input.campaignId}/settings`, isApproval: true, dedupeKey: `approval:${a!.id}` });
    }
    return {
      data: { approvalId: a!.id, snapshotHash, snapshot },
      summary: `Änderungsvorschlag für „${snapshot.campaignName}“ erstellt – Freigabe ausstehend`,
      object: { type: 'approval', id: a!.id, linkPath: `/campaigns/${input.campaignId}/settings` },
    };
  },
});

export const approveChange = defineAction({
  name: 'campaign.approveChange',
  title: 'Kampagnenänderung freigeben',
  description: 'Gibt einen Änderungsvorschlag frei und überträgt ihn an die Werbeplattformen. Nur durch berechtigte Menschen, nie durch Growth AI.',
  input: z.object({ approvalId: z.uuid(), snapshotHash: z.string().length(64), confirm: z.literal(true) }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const [ap] = await ctx.tx.select().from(approvals).where(eq(approvals.id, input.approvalId));
    if (!ap || ap.kind !== 'budget_change') throw notFound('Änderungsvorschlag');
    if (ap.decision !== 'pending') throw precondition('Dieser Vorschlag ist nicht mehr offen.');
    if (ap.expiresAt && ap.expiresAt < new Date()) throw precondition('Der Vorschlag ist abgelaufen. Bitte erneut erstellen.');
    if (ap.snapshotHash !== input.snapshotHash) throw conflict('Die Freigabe bezieht sich auf eine andere Fassung.');
    const snap = ap.snapshot as unknown as ChangeSnapshot;
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, snap.campaignId));
    if (!c) throw notFound('Kampagne');
    if (c.revision !== snap.campaignRevision) throw conflict('Die Kampagne wurde seit dem Vorschlag geändert. Bitte den Vorschlag neu erstellen.');
    if (c.status === 'archived') throw precondition('Archivierte Kampagnen können nicht mehr geändert werden.');
    await ctx.tx.update(approvals).set({ decision: 'approved', decidedBy: ctx.actor.userId, decidedAt: new Date() }).where(eq(approvals.id, ap.id));
    const results: Partial<Record<Platform, CampaignChangeResult>> = Object.fromEntries(snap.platforms.map((p) => [p.platform, { status: 'pending', mode: p.mode }]));
    const [row] = await ctx.tx
      .insert(campaignChanges)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, approvalId: ap.id, budgetType: snap.budgetType, before: snap.before, after: snap.after, results, requestedBy: ap.requestedBy, approvedBy: ctx.actor.userId })
      .returning({ id: campaignChanges.id });
    await enqueueJob(ctx.tx, 'campaign.applyChange', { tenantId: ctx.tenantId, payload: { changeId: row!.id }, singletonKey: `campaign-change:${row!.id}` });
    const external = snap.platforms.filter((p) => p.published).map((p) => NAME[p.platform]);
    return {
      data: { changeId: row!.id, sandbox: snap.sandbox },
      summary: external.length ? `Änderung freigegeben – wird an ${external.join(' und ')} übertragen${snap.sandbox ? ' (Testmodus – keine echte Änderung)' : ''}` : 'Änderung freigegeben',
      object: { type: 'campaign_change', id: row!.id, linkPath: `/campaigns/${c.id}/settings` },
    };
  },
});

export const rejectChange = defineAction({
  name: 'campaign.rejectChange',
  title: 'Änderungsvorschlag verwerfen',
  description: 'Verwirft einen offenen Änderungsvorschlag. Es wird nichts übertragen.',
  input: z.object({ approvalId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [ap] = await ctx.tx.select().from(approvals).where(and(eq(approvals.id, input.approvalId), eq(approvals.kind, 'budget_change')));
    if (!ap) throw notFound('Änderungsvorschlag');
    if (ap.decision !== 'pending') throw precondition('Dieser Vorschlag ist nicht mehr offen.');
    await ctx.tx.update(approvals).set({ decision: 'rejected', decidedBy: ctx.actor.userId, decidedAt: new Date() }).where(eq(approvals.id, ap.id));
    return { data: { approvalId: ap.id }, summary: 'Änderungsvorschlag verworfen', object: { type: 'campaign', id: ap.subjectId, linkPath: `/campaigns/${ap.subjectId}/settings` } };
  },
});

export const retryChange = defineAction({
  name: 'campaign.retryChange',
  title: 'Kampagnenänderung erneut übertragen',
  description: 'Überträgt eine freigegebene Änderung erneut an die Plattformen, bei denen sie fehlgeschlagen ist.',
  input: z.object({ changeId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const [ch] = await ctx.tx.select().from(campaignChanges).where(eq(campaignChanges.id, input.changeId));
    if (!ch) throw notFound('Änderung');
    if (!['failed', 'partially_applied'].includes(ch.status)) throw precondition('Diese Änderung ist nicht fehlgeschlagen.');
    const [c] = await ctx.tx.select({ revision: campaigns.revision, status: campaigns.status }).from(campaigns).where(eq(campaigns.id, ch.campaignId));
    if (c?.status === 'archived') throw precondition('Archivierte Kampagnen können nicht mehr geändert werden.');
    const newer = await ctx.tx.select({ id: campaignChanges.id }).from(campaignChanges).where(and(eq(campaignChanges.campaignId, ch.campaignId))).orderBy(desc(campaignChanges.createdAt)).limit(1);
    if (newer[0]?.id !== ch.id) throw precondition('Inzwischen gibt es eine neuere Änderung dieser Kampagne – bitte dort fortfahren.');
    await ctx.tx.update(campaignChanges).set({ status: 'queued', finishedAt: null }).where(eq(campaignChanges.id, ch.id));
    await enqueueJob(ctx.tx, 'campaign.applyChange', { tenantId: ctx.tenantId, payload: { changeId: ch.id }, singletonKey: `campaign-change:${ch.id}:${Date.now()}` });
    return { data: { changeId: ch.id }, summary: 'Übertragung erneut beauftragt', object: { type: 'campaign_change', id: ch.id, linkPath: `/campaigns/${ch.campaignId}/settings` } };
  },
});

export const addPlatform = defineAction({
  name: 'campaign.addPlatform',
  title: 'Plattform zur laufenden Kampagne hinzufügen',
  description: 'Legt für eine gestartete Kampagne einen internen Plattformentwurf mit eigenem Budget an. Live geht er nur über die Veröffentlichung mit Startprüfung und Freigabe.',
  input: z.object({ campaignId: z.uuid(), platform: z.enum(PLATFORMS), budgetCents: z.number().int().min(100).max(100_000_000) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { c } = await loadStarted(ctx.tx, input.campaignId);
    if (c.platforms.includes(input.platform)) throw precondition(`${NAME[input.platform]} gehört bereits zu dieser Kampagne.`);
    const split = { ...c.budgetSplit, [input.platform]: input.budgetCents };
    await ctx.tx
      .update(campaigns)
      .set({ platforms: [...c.platforms, input.platform], budgetSplit: split, budgetAmountCents: (c.budgetAmountCents ?? 0) + input.budgetCents, revision: c.revision + 1, updatedAt: new Date() })
      .where(eq(campaigns.id, c.id));
    await ctx.tx
      .insert(campaignPlatforms)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, platform: input.platform, budgetCents: input.budgetCents, campaignType: input.platform === 'meta' ? 'meta_leads' : 'google_search' })
      .onConflictDoUpdate({ target: [campaignPlatforms.campaignId, campaignPlatforms.platform], set: { budgetCents: input.budgetCents, updatedAt: new Date() } });
    return {
      data: { campaignId: c.id, platform: input.platform },
      summary: `${NAME[input.platform]} als Entwurf hinzugefügt (${formatCurrencyCents(input.budgetCents)}${c.budgetType === 'daily' ? ' pro Tag' : ' gesamt'}) – live erst nach Startprüfung und Freigabe`,
      object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}/ads` },
    };
  },
});

export const campaignChangeActions = [proposeChange, approveChange, rejectChange, retryChange, addPlatform];

/** Offene Vorschläge und Verlauf der Änderungen einer Kampagne. */
export async function campaignChangeOverview(tx: Tx, campaignId: string) {
  const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) throw notFound('Kampagne');
  const [pending] = await tx
    .select({ id: approvals.id, snapshot: approvals.snapshot, snapshotHash: approvals.snapshotHash, requestedByType: approvals.requestedByType, createdAt: approvals.createdAt, expiresAt: approvals.expiresAt })
    .from(approvals)
    .where(and(eq(approvals.subjectId, campaignId), eq(approvals.kind, 'budget_change'), eq(approvals.decision, 'pending')))
    .orderBy(desc(approvals.createdAt))
    .limit(1);
  const history = await tx.select().from(campaignChanges).where(eq(campaignChanges.campaignId, campaignId)).orderBy(desc(campaignChanges.createdAt)).limit(10);
  const open = pending && (!pending.expiresAt || pending.expiresAt > new Date()) ? { ...pending, snapshot: pending.snapshot as unknown as ChangeSnapshot } : null;
  return { pending: open, history };
}

// ---------------------------------------------------------------- Übertragung (Worker)

export async function applyCampaignChange(deps: CoreDeps, tenantId: string, changeId: string) {
  const scope = { tenantId, userId: null };
  const data = await withTenant(deps.db.app, scope, async (tx) => {
    const [ch] = await tx.select().from(campaignChanges).where(eq(campaignChanges.id, changeId));
    if (!ch || ch.status === 'applied') return null;
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, ch.campaignId));
    const rows = await tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, ch.campaignId));
    const contexts: Partial<Record<Platform, { conn: typeof integrationConnections.$inferSelect; res: typeof integrationResources.$inferSelect; pageExternalId: string | null }>> = {};
    for (const r of rows) {
      if (!r.externalCampaignId || !r.connectionId || !r.adAccountResourceId) continue;
      const [conn] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, r.connectionId));
      const [res] = await tx.select().from(integrationResources).where(eq(integrationResources.id, r.adAccountResourceId));
      if (conn && res) contexts[r.platform] = { conn, res, pageExternalId: null };
    }
    await tx.update(campaignChanges).set({ status: 'applying' }).where(eq(campaignChanges.id, ch.id));
    return { ch, c: c!, rows, contexts };
  });
  if (!data) return { skipped: true };
  const { ch, c, rows, contexts } = data;
  const results: Partial<Record<Platform, CampaignChangeResult>> = { ...ch.results };
  const budgetChanged = (p: Platform) => (ch.after.split[p] ?? null) !== (ch.before.split[p] ?? null);
  const endChanged = ch.after.endDate !== ch.before.endDate;

  for (const p of Object.keys(results) as Platform[]) {
    if (results[p]?.status === 'applied') continue;
    const row = rows.find((r) => r.platform === p);
    const at = new Date().toISOString();
    if (!row?.externalCampaignId) {
      results[p] = { status: 'applied', mode: 'internal', at };
      continue;
    }
    const acc = contexts[p];
    if (!acc || acc.conn.status !== 'connected') {
      results[p] = { status: 'failed', mode: results[p]?.mode ?? 'sandbox', error: `${NAME[p]}: Werbekonto nicht verbunden – bitte im Integrationscenter erneut verbinden.`, at };
      continue;
    }
    const publisher = publisherFor(deps, p, acc.conn.mode);
    if (!publisher) {
      results[p] = { status: 'failed', mode: acc.conn.mode, error: `${NAME[p]}: Live-Änderungen sind in diesem Entwicklungsstand noch nicht freigeschaltet.`, at };
      continue;
    }
    // Retargeting aktiv: Budget im festen Verhältnis auf beide Meta-Anzeigengruppen verteilen
    const target = { externalCampaignId: row.externalCampaignId, externalIds: row.externalIds, retargetingSharePercent: row.retargetingState?.enabled ? row.retargetingState.sharePercent : null };
    try {
      const ctx = adsContext(acc, deps);
      if (budgetChanged(p) && ch.after.split[p]) await publisher.updateBudget(ctx, target, { type: ch.budgetType, amountCents: ch.after.split[p]! });
      if (endChanged) await publisher.updateSchedule(ctx, target, { endDate: ch.after.endDate });
      results[p] = { status: 'applied', mode: acc.conn.mode, at };
    } catch (err) {
      const msg = err instanceof ExternalServiceError || err instanceof Error ? err.message : 'Unbekannter Fehler';
      results[p] = { status: 'failed', mode: acc.conn.mode, error: `${NAME[p]}: ${msg}`, at };
    }
  }

  const all = Object.values(results);
  const ok = all.filter((r) => r?.status === 'applied').length;
  const status = ok === all.length ? 'applied' : ok ? 'partially_applied' : 'failed';
  await withTenant(deps.db.app, scope, async (tx) => {
    // Plattformwerte nur übernehmen, wo die Plattform bestätigt hat; Kampagnenwerte erst bei vollständigem Erfolg
    for (const p of Object.keys(results) as Platform[]) {
      if (results[p]?.status === 'applied' && budgetChanged(p)) {
        const row = rows.find((r) => r.platform === p);
        const cents = ch.after.split[p] ?? null;
        // Umgesetzte Retargeting-Aufteilung mitführen (sonst gälte sie bei der nächsten Veröffentlichung als offen)
        const rtState = row?.retargetingState?.enabled && cents ? { ...row.retargetingState, ...retargetingSplit(cents, row.retargetingState.sharePercent), appliedAt: new Date().toISOString() } : row?.retargetingState?.enabled === false && cents ? { ...row.retargetingState, mainCents: cents } : undefined;
        await tx.update(campaignPlatforms).set({ budgetCents: cents, ...(rtState ? { retargetingState: rtState } : {}), updatedAt: new Date() }).where(and(eq(campaignPlatforms.campaignId, c.id), eq(campaignPlatforms.platform, p)));
      }
    }
    if (status === 'applied') {
      await tx
        .update(campaigns)
        .set({ budgetAmountCents: ch.after.amountCents, budgetSplit: ch.after.split, endDate: ch.after.endDate, hardSpendLimitCents: ch.after.hardSpendLimitCents, revision: c.revision + 1, updatedAt: new Date() })
        .where(eq(campaigns.id, c.id));
    }
    await tx.update(campaignChanges).set({ status, results, finishedAt: new Date() }).where(eq(campaignChanges.id, ch.id));
    await writeAudit(tx, { tenantId, actorType: 'system', action: 'campaign.change_applied', targetType: 'campaign', targetId: c.id, changes: { changeId: ch.id, status, results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v?.status])) } });
    if (status !== 'applied') {
      await notify(tx, {
        tenantId,
        type: 'publish_status',
        title: `Änderung an „${c.name}“ ${status === 'failed' ? 'fehlgeschlagen' : 'nur teilweise übertragen'}`,
        body: Object.values(results).filter((r) => r?.status === 'failed').map((r) => r!.error).join(' · '),
        linkPath: `/campaigns/${c.id}/settings`,
        dedupeKey: `campaign-change:${ch.id}:${status}`,
      });
    }
  });
  return { status, results };
}

registerJobHandlers((deps) => ({
  'campaign.applyChange': async (job, h) => {
    if (!job.tenantId) h.fatal('Änderung ohne Mandant');
    return applyCampaignChange(deps, job.tenantId!, String(job.payload.changeId ?? ''));
  },
}));
