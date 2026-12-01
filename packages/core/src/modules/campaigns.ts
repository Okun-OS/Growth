/**
 * Kampagnen (K01–K15, C01–C30, E01–E24, P01).
 * Assistent und Growth AI lesen/schreiben denselben persistierten Entwurf über dieselben Aktionen (E22).
 * Fortschritt wird aus bestätigten Daten abgeleitet, nicht aus Klicks (E23).
 */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  automationPolicies,
  brandProfiles,
  campaignPlatforms,
  campaignStrategies,
  campaignTasks,
  campaigns,
  companyProfiles,
  creatives,
  integrationConnections,
  leads,
  offers,
  personas,
  platformMetricsDaily,
  tenants,
  type CampaignAudience,
  type StrategyContent,
  type Tx,
} from '@okun/db';
import {
  AUTOMATION_MODES,
  CAMPAIGN_GOALS,
  CAMPAIGN_GOAL_LABEL,
  CONVERSION_PATHS,
  PLATFORMS,
  campaignDraftPatch,
  retargetingOf,
  type CampaignDraftPatch,
  type ConversionPath,
  type Platform,
  type StepState,
  type WizardStep,
} from '@okun/shared';
import { defineAction, type ActionContext } from '../actions/framework.js';
import { AppError, conflict, notFound, precondition } from '../errors.js';
import { aiJson } from '../ai/gateway.js';
import { roleSystemPrompt } from './ai-profiles.js';

// ---------------------------------------------------------------- Bewertung des Entwurfs (E18, E23)

export type CampaignRow = typeof campaigns.$inferSelect;

export interface DraftIssue {
  step: WizardStep;
  severity: 'blocker' | 'warning';
  message: string;
  /** Betrifft nur diese Plattform (Startprüfung filtert nach den zu veröffentlichenden Plattformen) */
  platform?: Platform;
}

const PATHS_BY_PLATFORM: Record<Platform, ConversionPath[]> = {
  meta: ['meta_instant_form', 'external_website', 'okun_landing_page', 'okun_form'],
  google: ['google_lead_form', 'external_website', 'okun_landing_page', 'okun_form'],
};

export function evaluateDraft(c: CampaignRow, extras: { hasAcceptedStrategy: boolean; selectedCreatives: number; offerActive: boolean }) {
  const steps: Record<WizardStep, StepState> = {
    goal: 'open',
    offer_audience: 'open',
    budget: 'open',
    strategy_creatives: 'open',
    lead_process: 'open',
    review: 'open',
  };
  const issues: DraftIssue[] = [];

  // E02 Ziel
  if (c.goalType) {
    steps.goal = 'complete';
    if (c.goalTargetValue && (!c.goalPeriodStart || !c.goalPeriodEnd)) {
      steps.goal = 'review_required';
      issues.push({ step: 'goal', severity: 'warning', message: 'Für den Zielwert fehlt der Zielzeitraum.' });
    }
  } else issues.push({ step: 'goal', severity: 'blocker', message: 'Ziel der Kampagne fehlt.' });

  // E03/E04 Angebot & Zielgruppe
  const a = c.audience;
  const hasAudience = Boolean(a && (a.decisionMakers.length || a.industries.length || a.regions.length || a.companySizes.length || a.problems.length)) || c.personaIds.length > 0;
  if (c.offerId && hasAudience) steps.offer_audience = extras.offerActive ? 'complete' : 'review_required';
  else if (c.offerId || hasAudience) steps.offer_audience = 'in_progress';
  if (!c.offerId) issues.push({ step: 'offer_audience', severity: 'blocker', message: 'Kein Angebot ausgewählt.' });
  else if (!extras.offerActive) issues.push({ step: 'offer_audience', severity: 'warning', message: 'Das Angebot ist noch ein unbestätigter Entwurf.' });
  if (!hasAudience) issues.push({ step: 'offer_audience', severity: 'blocker', message: 'Zielgruppe fehlt.' });

  // E05–E07 Plattformen, Budget, Laufzeit
  const budgetOk = Boolean(c.budgetType && c.budgetAmountCents && c.budgetAmountCents > 0);
  const platformsOk = c.platforms.length > 0;
  const splitSum = Object.values(c.budgetSplit).reduce<number>((s, v) => s + (v ?? 0), 0);
  const splitOk = !budgetOk || c.platforms.length <= 1 || splitSum === c.budgetAmountCents;
  if (budgetOk && platformsOk && c.startDate && splitOk) steps.budget = 'complete';
  else if (budgetOk || platformsOk) steps.budget = 'in_progress';
  if (!platformsOk) issues.push({ step: 'budget', severity: 'blocker', message: 'Keine Werbeplattform gewählt.' });
  if (!budgetOk) issues.push({ step: 'budget', severity: 'blocker', message: 'Budget fehlt.' });
  if (!c.startDate) issues.push({ step: 'budget', severity: 'blocker', message: 'Startdatum fehlt.' });
  if (!splitOk) {
    steps.budget = 'review_required';
    issues.push({ step: 'budget', severity: 'blocker', message: 'Die Budgetverteilung je Plattform ergibt nicht das Gesamtbudget.' });
  }
  if (c.endDate && c.startDate && c.endDate < c.startDate) {
    steps.budget = 'review_required';
    issues.push({ step: 'budget', severity: 'blocker', message: 'Das Enddatum liegt vor dem Startdatum.' });
  }

  // E09–E12 Strategie & Creatives
  // Bild-/Video-Creatives sind für Meta-Anzeigen Pflicht; Google-Suchanzeigen kommen ohne Bildmaterial aus.
  const creativesRequired = c.platforms.includes('meta');
  const creativesOk = extras.selectedCreatives > 0 || (!creativesRequired && c.platforms.length > 0);
  if (extras.hasAcceptedStrategy && creativesOk) steps.strategy_creatives = 'complete';
  else if (extras.hasAcceptedStrategy || extras.selectedCreatives > 0) steps.strategy_creatives = 'in_progress';
  if (!extras.hasAcceptedStrategy) issues.push({ step: 'strategy_creatives', severity: 'blocker', message: 'Strategie ist noch nicht übernommen.' });
  if (extras.selectedCreatives === 0 && creativesRequired) issues.push({ step: 'strategy_creatives', severity: 'blocker', message: 'Kein freigegebenes Creative ausgewählt (für Meta-Anzeigen erforderlich).', platform: 'meta' });
  else if (extras.selectedCreatives === 0 && c.platforms.length) issues.push({ step: 'strategy_creatives', severity: 'warning', message: 'Ohne Creatives sind auf Google nur Suchanzeigen möglich.' });

  // E13–E16 Leadprozess
  const cps = c.conversionPaths;
  const missingPath = c.platforms.filter((p) => !cps[p]?.path);
  const invalidPath = c.platforms.filter((p) => cps[p]?.path && !PATHS_BY_PLATFORM[p].includes(cps[p]!.path));
  const urlMissing = c.platforms.filter((p) => cps[p]?.path === 'external_website' && !cps[p]?.url);
  if (c.platforms.length && !missingPath.length && !invalidPath.length && !urlMissing.length && c.leadProcess.consentChecked) steps.lead_process = 'complete';
  else if (Object.keys(cps).length) steps.lead_process = 'in_progress';
  for (const p of missingPath) issues.push({ step: 'lead_process', severity: 'blocker', message: `Conversion-Weg für ${p === 'meta' ? 'Meta' : 'Google'} fehlt.`, platform: p });
  for (const p of invalidPath) issues.push({ step: 'lead_process', severity: 'blocker', message: `Der gewählte Conversion-Weg ist für ${p === 'meta' ? 'Meta' : 'Google'} nicht verfügbar.`, platform: p });
  for (const p of urlMissing) issues.push({ step: 'lead_process', severity: 'blocker', message: `Ziel-URL der Website für ${p === 'meta' ? 'Meta' : 'Google'} fehlt.`, platform: p });
  if (!c.leadProcess.consentChecked) issues.push({ step: 'lead_process', severity: 'blocker', message: 'Einwilligungen und Datenschutzhinweis sind noch nicht geprüft.' });

  const blockers = issues.filter((i) => i.severity === 'blocker');
  steps.review = c.status !== 'draft' ? 'complete' : blockers.length ? 'open' : 'review_required';
  const order: WizardStep[] = ['goal', 'offer_audience', 'budget', 'strategy_creatives', 'lead_process'];
  const completeCount = order.filter((s) => steps[s] === 'complete').length;
  return { steps, issues, readyForReview: blockers.length === 0, progressPercent: Math.round((completeCount / order.length) * 100) };
}

async function loadExtras(tx: Tx, c: CampaignRow) {
  const [strategy] = await tx.select({ id: campaignStrategies.id }).from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, c.id), eq(campaignStrategies.status, 'accepted'))).limit(1);
  const [cre] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(creatives)
    .where(and(eq(creatives.campaignId, c.id), inArray(creatives.status, ['approved', 'active'])));
  let offerActive = false;
  if (c.offerId) {
    const [o] = await tx.select({ status: offers.status }).from(offers).where(eq(offers.id, c.offerId));
    offerActive = o?.status === 'active';
  }
  return { hasAcceptedStrategy: Boolean(strategy), selectedCreatives: cre?.n ?? 0, offerActive };
}

/** Bewertung eines Kampagnenentwurfs inkl. abhängiger Daten (Strategie, Creatives, Angebot). */
export async function evaluateCampaign(tx: Tx, c: CampaignRow) {
  return evaluateDraft(c, await loadExtras(tx, c));
}

async function loadCampaign(tx: Tx, id: string): Promise<CampaignRow> {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id));
  if (!c) throw notFound('Kampagne');
  return c;
}

async function refreshWizardState(tx: Tx, c: CampaignRow) {
  const evaluation = evaluateDraft(c, await loadExtras(tx, c));
  await tx.update(campaigns).set({ wizardState: evaluation.steps }).where(eq(campaigns.id, c.id));
  return evaluation;
}

// ---------------------------------------------------------------- Patch anwenden (gemeinsam für Assistent & KI)

const emptyAudience = (): CampaignAudience => ({ regions: [], industries: [], decisionMakers: [], companySizes: [], problems: [], motives: [], notes: '', targeting: [] });

/** Felder, die bei laufenden Kampagnen externe Wirkung hätten und daher eine Freigabe erfordern (C16). */
const EXTERNAL_FIELDS: (keyof CampaignDraftPatch)[] = ['budget', 'platforms', 'audience', 'conversionPaths', 'offerId', 'personaIds'];

async function applyPatch(ctx: ActionContext, c: CampaignRow, patch: CampaignDraftPatch): Promise<{ changed: string[] }> {
  const set: Partial<CampaignRow> = {};
  const changed: string[] = [];

  if (c.status !== 'draft') {
    const blocked = EXTERNAL_FIELDS.filter((f) => patch[f] !== undefined);
    if (blocked.length) {
      throw new AppError(
        'approval_required',
        'Änderungen an Budget, Plattformen, Zielgruppe, Angebot oder Conversion-Weg einer gestarteten Kampagne werden nicht direkt übernommen. Budget, Verteilung, Enddatum und Ausgabenobergrenze änderst du über einen Änderungsvorschlag (Einstellungen der Kampagne), neue Plattformen als eigenen Entwurf mit anschließender Freigabe. Zielgruppe, Angebot und Conversion-Weg einer laufenden Kampagne ändern sich über neue Anzeigen bzw. eine neue Kampagne.',
        { fields: blocked },
      );
    }
  }

  if (patch.name !== undefined) (set.name = patch.name), changed.push('Name');
  if (patch.shortDescription !== undefined) (set.shortDescription = patch.shortDescription), changed.push('Kurzbeschreibung');
  if (patch.goalType !== undefined) (set.goalType = patch.goalType), changed.push('Ziel');
  if (patch.goalTargetValue !== undefined) (set.goalTargetValue = patch.goalTargetValue), changed.push('Zielwert');
  if (patch.goalPeriodStart !== undefined) (set.goalPeriodStart = patch.goalPeriodStart), changed.push('Zielzeitraum');
  if (patch.goalPeriodEnd !== undefined) set.goalPeriodEnd = patch.goalPeriodEnd;

  if (patch.offerId !== undefined) {
    if (patch.offerId) {
      const [o] = await ctx.tx.select().from(offers).where(eq(offers.id, patch.offerId));
      if (!o) throw notFound('Angebot');
      set.offerId = o.id;
      set.offerVersion = o.version;
    } else {
      set.offerId = null;
      set.offerVersion = null;
    }
    changed.push('Angebot');
  } else if (patch.offerNote && !c.offerId) {
    // Freitext aus dem Gespräch als Angebotsentwurf speichern (E03: offene Angaben kennzeichnen)
    const [o] = await ctx.tx
      .insert(offers)
      .values({ tenantId: ctx.tenantId, name: patch.offerNote.slice(0, 120), description: patch.offerNote, status: 'draft', source: ctx.actor.type === 'ai' ? 'ai' : 'manual', createdBy: ctx.actor.userId })
      .returning();
    set.offerId = o!.id;
    set.offerVersion = o!.version;
    changed.push('Angebot (Entwurf angelegt)');
  }

  if (patch.personaIds !== undefined) {
    if (patch.personaIds.length) {
      const found = await ctx.tx.select({ id: personas.id }).from(personas).where(inArray(personas.id, patch.personaIds));
      if (found.length !== patch.personaIds.length) throw notFound('Zielgruppe');
    }
    set.personaIds = patch.personaIds;
    changed.push('Zielgruppen');
  }

  if (patch.audience !== undefined) {
    const base = c.audience ?? emptyAudience();
    const merged: CampaignAudience = { ...base };
    for (const key of ['regions', 'industries', 'decisionMakers', 'companySizes', 'problems', 'motives'] as const) {
      const v = patch.audience[key];
      if (v !== undefined) merged[key] = [...new Set(v.map((s) => s.trim()).filter(Boolean))];
    }
    if (patch.audience.notes !== undefined) merged.notes = patch.audience.notes;
    set.audience = merged;
    changed.push('Zielgruppe');
  }

  if (patch.platforms !== undefined) {
    set.platforms = [...new Set(patch.platforms)];
    changed.push('Plattformen');
  }

  if (patch.budget !== undefined) {
    const b = patch.budget;
    const platforms = (set.platforms ?? c.platforms) as Platform[];
    let split = b.split ?? {};
    if (!b.split && platforms.length) {
      // Startvorschlag: gleichmäßige Verteilung, Rest auf die erste Plattform
      const share = Math.floor(b.amountCents / platforms.length);
      split = Object.fromEntries(platforms.map((p, i) => [p, i === 0 ? b.amountCents - share * (platforms.length - 1) : share]));
    }
    set.budgetType = b.budgetType;
    set.budgetAmountCents = b.amountCents;
    set.budgetSplit = split;
    if (b.hardSpendLimitCents !== undefined) set.hardSpendLimitCents = b.hardSpendLimitCents;
    if (b.startDate !== undefined) set.startDate = b.startDate;
    if (b.endDate !== undefined) set.endDate = b.endDate;
    changed.push('Budget');
  } else if (patch.platforms !== undefined && c.budgetAmountCents) {
    const platforms = set.platforms as Platform[];
    const share = Math.floor(c.budgetAmountCents / Math.max(1, platforms.length));
    set.budgetSplit = Object.fromEntries(platforms.map((p, i) => [p, i === 0 ? c.budgetAmountCents! - share * (platforms.length - 1) : share]));
  }

  if (patch.conversionPaths !== undefined) {
    const next = { ...c.conversionPaths };
    for (const cp of patch.conversionPaths) {
      if (!PATHS_BY_PLATFORM[cp.platform].includes(cp.path)) {
        throw new AppError('validation', `„${cp.path}“ ist für ${cp.platform === 'meta' ? 'Meta' : 'Google'} nicht verfügbar.`);
      }
      next[cp.platform] = { ...next[cp.platform], path: cp.path, ref: cp.ref ?? null, url: cp.url ?? null };
    }
    set.conversionPaths = next;
    changed.push('Conversion-Weg');
  }

  if (patch.leadProcess !== undefined) {
    set.leadProcess = { ...c.leadProcess, ...Object.fromEntries(Object.entries(patch.leadProcess).filter(([, v]) => v !== undefined)) } as CampaignRow['leadProcess'];
    changed.push('Leadprozess');
  }

  if (patch.automationMode !== undefined) {
    set.automationMode = patch.automationMode;
    changed.push('Automatisierungsmodus');
  }

  if (patch.retargeting !== undefined) {
    // Wirkt erst mit der nächsten freigegebenen Veröffentlichung bei Meta (Zielgruppe, Anzeigengruppe, Budgetaufteilung)
    const next = retargetingOf(patch.retargeting);
    const platformsAfter = set.platforms ?? c.platforms;
    if (next.enabled && !platformsAfter.includes('meta')) throw new AppError('validation', 'Retargeting gibt es derzeit nur für Meta – bitte Meta als Plattform wählen.');
    set.retargeting = next;
    changed.push(next.enabled ? `Retargeting (${next.sharePercent} % des Meta-Budgets)` : 'Retargeting aus');
  }

  if (!changed.length) return { changed };
  await ctx.tx
    .update(campaigns)
    .set({ ...set, revision: c.revision + 1, updatedAt: new Date() })
    .where(eq(campaigns.id, c.id));
  // Plattformstrukturen getrennt von der OKUN-Projektstruktur pflegen (C08)
  const platforms = (set.platforms ?? c.platforms) as Platform[];
  if (set.platforms || set.budgetSplit) {
    const split = (set.budgetSplit ?? c.budgetSplit) as Partial<Record<Platform, number>>;
    for (const p of platforms) {
      await ctx.tx
        .insert(campaignPlatforms)
        .values({ tenantId: ctx.tenantId, campaignId: c.id, platform: p, budgetCents: split[p] ?? null, campaignType: p === 'meta' ? 'meta_leads' : 'google_search' })
        .onConflictDoUpdate({ target: [campaignPlatforms.campaignId, campaignPlatforms.platform], set: { budgetCents: split[p] ?? null, updatedAt: new Date() } });
    }
    if (c.status === 'draft') {
      const removed = c.platforms.filter((p) => !platforms.includes(p));
      if (removed.length) await ctx.tx.delete(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, c.id), inArray(campaignPlatforms.platform, removed), eq(campaignPlatforms.status, 'draft')));
    }
  }
  return { changed };
}

// ---------------------------------------------------------------- Aktionen

export const createCampaignDraft = defineAction({
  name: 'campaign.createDraft',
  title: 'Kampagnenentwurf anlegen',
  description:
    'Legt einen neuen Kampagnenentwurf mit eindeutiger ID an (noch keine Veröffentlichung, keine Kosten). Bekannte Angaben aus dem Gespräch direkt mitgeben; fehlende Angaben später über campaign.updateDraft ergänzen.',
  input: campaignDraftPatch.extend({ creationMode: z.enum(['assistant', 'ai']).default('assistant') }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { creationMode, ...patch } = input;
    const [tenant] = await ctx.tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId));
    const [c] = await ctx.tx
      .insert(campaigns)
      .values({
        tenantId: ctx.tenantId,
        name: patch.name ?? 'Neue Kampagne',
        creationMode,
        automationMode: tenant?.automationModeDefault ?? 'copilot',
        createdBy: ctx.actor.userId,
      })
      .returning();
    const { changed } = await applyPatch(ctx, c!, { ...patch, name: undefined });
    const fresh = await loadCampaign(ctx.tx, c!.id);
    const evaluation = await refreshWizardState(ctx.tx, fresh);
    return {
      data: { campaignId: fresh.id, revision: fresh.revision, steps: evaluation.steps },
      summary: `Kampagnenentwurf „${fresh.name}“ angelegt${changed.length ? ` (${changed.join(', ')} gespeichert)` : ''}`,
      object: { type: 'campaign', id: fresh.id, linkPath: `/campaigns/${fresh.id}/setup` },
    };
  },
});

export const updateCampaignDraft = defineAction({
  name: 'campaign.updateDraft',
  title: 'Kampagnenentwurf aktualisieren',
  description:
    'Speichert Angaben im Kampagnenentwurf: Ziel, Angebot, Zielgruppe, Plattformen, Budget, Laufzeit, Conversion-Weg, Leadprozess. Nur Felder mitgeben, die sich ändern. Budget in Cent.',
  input: campaignDraftPatch.extend({ campaignId: z.string().uuid(), expectedRevision: z.number().int().positive().optional() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { campaignId, expectedRevision, ...patch } = input;
    const c = await loadCampaign(ctx.tx, campaignId);
    if (c.status === 'archived') throw precondition('Archivierte Kampagnen können nicht bearbeitet werden.');
    if (expectedRevision !== undefined && expectedRevision !== c.revision) {
      throw conflict('Der Entwurf wurde inzwischen an anderer Stelle geändert (z. B. durch Growth AI). Bitte lade die aktuelle Fassung.', { currentRevision: c.revision });
    }
    const { changed } = await applyPatch(ctx, c, patch);
    const fresh = await loadCampaign(ctx.tx, campaignId);
    const evaluation = await refreshWizardState(ctx.tx, fresh);
    if (changed.length) await ctx.tx.update(campaigns).set({ lastEditedStep: null }).where(eq(campaigns.id, campaignId));
    return {
      data: { campaignId, revision: fresh.revision, steps: evaluation.steps, issues: evaluation.issues },
      summary: changed.length ? `Gespeichert: ${changed.join(', ')}` : 'Keine Änderungen',
      object: { type: 'campaign', id: campaignId, linkPath: `/campaigns/${campaignId}${fresh.status === 'draft' ? '/setup' : ''}` },
    };
  },
});

export const duplicateCampaign = defineAction({
  name: 'campaign.duplicate',
  title: 'Kampagne duplizieren',
  description: 'Erstellt eine Kopie als neuen Entwurf – ohne Leads, historische Ausgaben oder Statistiken; Strategie und Einstellungen werden übernommen.',
  input: z.object({ campaignId: z.string().uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const src = await loadCampaign(ctx.tx, input.campaignId);
    const [copy] = await ctx.tx
      .insert(campaigns)
      .values({
        tenantId: ctx.tenantId,
        name: `${src.name} (Kopie)`.slice(0, 120),
        shortDescription: src.shortDescription,
        goalType: src.goalType,
        goalTargetValue: src.goalTargetValue,
        offerId: src.offerId,
        offerVersion: src.offerVersion,
        personaIds: src.personaIds,
        audience: src.audience,
        platforms: src.platforms,
        budgetType: src.budgetType,
        budgetAmountCents: src.budgetAmountCents,
        budgetSplit: src.budgetSplit,
        hardSpendLimitCents: src.hardSpendLimitCents,
        conversionPaths: src.conversionPaths,
        leadProcess: src.leadProcess,
        retargeting: src.retargeting,
        automationMode: src.automationMode,
        creationMode: src.creationMode,
        duplicatedFromId: src.id,
        createdBy: ctx.actor.userId,
      })
      .returning();
    const [strategy] = await ctx.tx.select().from(campaignStrategies).where(eq(campaignStrategies.campaignId, src.id)).orderBy(desc(campaignStrategies.version)).limit(1);
    if (strategy) {
      await ctx.tx.insert(campaignStrategies).values({ tenantId: ctx.tenantId, campaignId: copy!.id, version: 1, content: strategy.content, source: strategy.source, status: 'draft', createdBy: ctx.actor.userId });
    }
    for (const p of src.platforms) {
      await ctx.tx.insert(campaignPlatforms).values({ tenantId: ctx.tenantId, campaignId: copy!.id, platform: p, budgetCents: src.budgetSplit[p] ?? null });
    }
    await refreshWizardState(ctx.tx, copy!);
    return { data: { campaignId: copy!.id }, summary: `Kopie „${copy!.name}“ als Entwurf angelegt`, object: { type: 'campaign', id: copy!.id, linkPath: `/campaigns/${copy!.id}/setup` } };
  },
});

export const archiveCampaign = defineAction({
  name: 'campaign.archive',
  title: 'Kampagne archivieren',
  description: 'Archiviert eine pausierte Kampagne oder einen Entwurf. Aktive Kampagnen müssen zuerst pausiert werden. Historische Daten bleiben erhalten.',
  input: z.object({ campaignId: z.string().uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    if (c.status === 'active') throw precondition('Geschaltete Kampagnen müssen zuerst pausiert werden, bevor sie archiviert werden.');
    if (c.status === 'archived') return { data: { campaignId: c.id, previousStatus: c.status as string }, summary: 'Kampagne ist bereits archiviert' };
    await ctx.tx.update(campaigns).set({ status: 'archived', archivedAt: new Date(), updatedAt: new Date(), revision: c.revision + 1 }).where(eq(campaigns.id, c.id));
    return { data: { campaignId: c.id, previousStatus: c.status as string }, summary: `Kampagne „${c.name}“ archiviert`, object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}` } };
  },
});

export const restoreCampaign = defineAction({
  name: 'campaign.restore',
  title: 'Kampagne wiederherstellen',
  description: 'Holt eine archivierte Kampagne zurück (als Entwurf bzw. pausiert).',
  input: z.object({ campaignId: z.string().uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    if (c.status !== 'archived') throw precondition('Nur archivierte Kampagnen können wiederhergestellt werden.');
    const next = c.everPublished ? 'paused' : 'draft';
    await ctx.tx.update(campaigns).set({ status: next, archivedAt: null, updatedAt: new Date(), revision: c.revision + 1 }).where(eq(campaigns.id, c.id));
    return { data: { campaignId: c.id, status: next }, summary: `Kampagne „${c.name}“ wiederhergestellt (${next === 'draft' ? 'Entwurf' : 'pausiert'})`, object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}` } };
  },
});

export const deleteCampaignDraft = defineAction({
  name: 'campaign.deleteDraft',
  title: 'Ungenutzten Entwurf löschen',
  description: 'Löscht einen nie veröffentlichten Entwurf ohne Leads endgültig. Nur nach ausdrücklicher Bestätigung durch den Nutzer verwenden.',
  input: z.object({ campaignId: z.string().uuid(), confirm: z.literal(true) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    if (c.status !== 'draft' || c.everPublished) throw precondition('Nur ungenutzte Entwürfe können endgültig gelöscht werden. Geschaltete Kampagnen werden archiviert.');
    const [leadCount] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(leads).where(eq(leads.campaignId, c.id));
    if ((leadCount?.n ?? 0) > 0) throw precondition('Der Entwurf hat zugeordnete Leads und kann nur archiviert werden.');
    const [adCount] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(ads).where(and(eq(ads.campaignId, c.id), ne(ads.status, 'draft')));
    if ((adCount?.n ?? 0) > 0) throw precondition('Der Entwurf enthält bereits übermittelte Anzeigen und kann nur archiviert werden.');
    await ctx.tx.delete(campaignTasks).where(eq(campaignTasks.campaignId, c.id));
    await ctx.tx.delete(campaignStrategies).where(eq(campaignStrategies.campaignId, c.id));
    await ctx.tx.delete(campaignPlatforms).where(eq(campaignPlatforms.campaignId, c.id));
    await ctx.tx.delete(automationPolicies).where(eq(automationPolicies.campaignId, c.id));
    await ctx.tx.delete(ads).where(eq(ads.campaignId, c.id));
    await ctx.tx.delete(campaigns).where(eq(campaigns.id, c.id));
    return { data: { campaignId: c.id }, summary: `Entwurf „${c.name}“ gelöscht` };
  },
});

// ---------------------------------------------------------------- Strategie (E09, E10)

/** Creative-Idee: Motiv, Texte im Bild und Aufbau – Grundlage für das Creative Studio */
export const creativeIdeaSchema = z.object({
  title: z.string().max(80).describe('Kurzer Name der Idee, z. B. „Feierabend statt Papierkram“'),
  angle: z.string().max(120).describe('Werbeansatz bzw. Botschaft, auf die sich die Idee bezieht'),
  visual: z.string().max(600).describe('Was auf dem Bild zu sehen ist: Motiv, Personen, Situation, Umgebung, Stimmung, Bildstil'),
  headline: z.string().max(80).describe('Überschrift im Bild, höchstens 40 Zeichen'),
  subline: z.string().max(160).describe('Unterzeile im Bild, höchstens 90 Zeichen; leer, wenn nicht nötig'),
  cta: z.string().max(30).describe('Button-Text im Bild, höchstens 20 Zeichen'),
  layout: z.string().max(400).describe('Aufbau: wo Headline, Unterzeile, Motiv, Logo und Button stehen'),
  formats: z.array(z.enum(['1:1', '4:5', '9:16', '16:9', '1.91:1'])).max(5),
  platforms: z.array(z.enum(PLATFORMS)).max(2),
});

export const strategySchema = z.object({
  positioning: z.string().max(1500),
  messages: z
    .array(z.object({ angle: z.string().max(120), headline: z.string().max(200), text: z.string().max(800), platforms: z.array(z.enum(PLATFORMS)).max(2) }))
    .min(1)
    .max(8),
  creativeIdeas: z.array(creativeIdeaSchema).max(6).default([]),
  channelMix: z.array(z.object({ platform: z.enum(PLATFORMS), share: z.number().min(0).max(100), rationale: z.string().max(500) })).max(2),
  testPlan: z.array(z.object({ hypothesis: z.string().max(500), variants: z.number().int().min(1).max(10), kpi: z.string().max(120) })).max(6),
  kpis: z.array(z.object({ name: z.string().max(120), target: z.string().max(120).nullable() })).max(10),
  assumptions: z.array(z.string().max(400)).max(12),
  leadOffer: z.string().max(300),
  conversionRecommendation: z
    .array(z.object({ platform: z.enum(PLATFORMS), path: z.enum(CONVERSION_PATHS), reasons: z.array(z.string().max(300)).max(6), risks: z.array(z.string().max(300)).max(6), uncertainty: z.string().max(300) }))
    .max(2),
});

const STRATEGY_SYSTEM = `Du bist der Strategie-Assistent von OKUN Growth für Performance-Marketing (Meta, Google).
Regeln: Keine erfundenen Zahlen, Referenzen, Kundenzahlen, Garantien oder Prognosen. Unbekannte Zielwerte bleiben null.
Native Meta-Leadformulare nicht pauschal für Google voraussetzen. Für Google sind nur google_lead_form, external_website, okun_landing_page oder okun_form zulässig;
für Meta meta_instant_form, external_website, okun_landing_page oder okun_form. Empfiehl native Formulare, wenn die Reibung voraussichtlich geringer ist,
und benenne Gründe, Risiken und Unsicherheit.
Creative-Ideen: Leite aus den Botschaften 3 bis 5 konkrete Ideen für Bild-Werbemittel ab. Je Idee: was auf dem Bild zu sehen ist (konkretes Motiv statt
Stockfoto-Floskeln), Headline im Bild (max. 40 Zeichen), Unterzeile (max. 90 Zeichen, optional), Button-Text (max. 20 Zeichen) und der Aufbau
(Anordnung von Headline, Motiv, Logo und Button) sowie passende Formate. Keine erfundenen Zahlen, Siegel, Bewertungen oder Kundenstimmen im Bild.
Sprache: Deutsch, Du-Ansprache gegenüber dem Kunden.`;

export const generateStrategy = defineAction({
  name: 'campaign.generateStrategy',
  title: 'Kampagnenstrategie erstellen',
  description:
    'Erstellt mit der KI eine Strategie (Positionierung, Botschaften, Kanalmix, Testplan, KPIs, Annahmen, Conversion-Empfehlung je Plattform) aus bestätigten Kampagnen-, Angebots- und Markendaten. Speichert als neue Version (Entwurf).',
  input: z.object({ campaignId: z.string().uuid(), guidance: z.string().max(1000).optional() }),
  permission: 'campaign:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    const [profile] = await ctx.tx.select().from(companyProfiles).where(eq(companyProfiles.tenantId, ctx.tenantId));
    const [offer] = c.offerId ? await ctx.tx.select().from(offers).where(eq(offers.id, c.offerId)) : [];
    const ps = c.personaIds.length ? await ctx.tx.select().from(personas).where(inArray(personas.id, c.personaIds)) : [];
    const [brand] = await ctx.tx.select().from(brandProfiles).limit(1);
    if (!c.goalType || (!offer && !c.audience)) throw precondition('Für eine Strategie werden mindestens Ziel und Angebot oder Zielgruppe benötigt.');
    const result = await aiJson<z.infer<typeof strategySchema>>(ctx.deps, { tenantId: ctx.tenantId, campaignId: c.id, actionName: 'campaign.generateStrategy' }, 'strategy', {
      schemaName: 'campaign_strategy',
      schema: z.toJSONSchema(strategySchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: await roleSystemPrompt(ctx.tx, 'strategy', STRATEGY_SYSTEM),
      instructions: `Erstelle eine konkret nutzbare Kampagnenstrategie inklusive Creative-Ideen (Motiv, Texte im Bild, Aufbau).${input.guidance ? ` Zusätzliche Vorgabe des Nutzers: ${input.guidance}` : ''}`,
      input: {
        goal: c.goalType ? CAMPAIGN_GOAL_LABEL[c.goalType] : null,
        goalTarget: c.goalTargetValue,
        offer: offer ? `${offer.name}: ${offer.description}`.slice(0, 2000) : null,
        offerPrice: offer?.priceText ?? null,
        audience: c.audience ? [c.audience.decisionMakers, c.audience.industries, c.audience.companySizes, c.audience.regions].flat().join(', ') : ps.map((p) => `${p.name} (${p.role}, ${p.industry})`).join('; '),
        problems: c.audience?.problems ?? [],
        platforms: c.platforms,
        dailyBudgetCents: c.budgetType === 'daily' ? c.budgetAmountCents : null,
        company: profile ? { name: profile.legalName, industry: profile.industry, description: profile.description.slice(0, 1500), usps: profile.usps.filter((u) => u.confirmed).map((u) => u.title) } : null,
        brand: brand ? { tone: brand.tone, colors: brand.colors.map((x) => `${x.name || x.role} ${x.hex}`) } : null,
      },
    });
    const parsed = strategySchema.safeParse(result.data);
    if (!parsed.success) throw new AppError('external_error', 'Die KI-Antwort hatte nicht das erwartete Format. Bitte erneut versuchen.');
    // Plattformregeln deterministisch absichern
    const content: StrategyContent = {
      ...parsed.data,
      conversionRecommendation: parsed.data.conversionRecommendation.filter((r) => PATHS_BY_PLATFORM[r.platform].includes(r.path)),
    };
    const [last] = await ctx.tx.select({ v: campaignStrategies.version }).from(campaignStrategies).where(eq(campaignStrategies.campaignId, c.id)).orderBy(desc(campaignStrategies.version)).limit(1);
    const version = (last?.v ?? 0) + 1;
    const [row] = await ctx.tx
      .insert(campaignStrategies)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, version, content, source: 'ai', status: 'draft', aiModel: result.isSandbox ? 'okun-testmodus' : result.model, createdBy: ctx.actor.userId })
      .returning();
    // Empfehlung des Conversion-Wegs am Entwurf vermerken (Auswahl bleibt beim Nutzer, F06)
    const cps = { ...c.conversionPaths };
    for (const r of content.conversionRecommendation) cps[r.platform] = { ...(cps[r.platform] ?? { path: r.path }), recommended: r.path, reason: r.reasons.join(' ') };
    await ctx.tx.update(campaigns).set({ conversionPaths: cps, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
    return {
      data: { strategyId: row!.id, version, isSandbox: result.isSandbox },
      summary: `Strategie-Version ${version} erstellt${result.isSandbox ? ' (Testmodus ohne echtes Sprachmodell – Platzhalterinhalte)' : ''}`,
      object: { type: 'campaign_strategy', id: row!.id, linkPath: `/campaigns/${c.id}/strategy` },
    };
  },
});

export const saveStrategy = defineAction({
  name: 'campaign.saveStrategy',
  title: 'Strategie bearbeiten',
  description: 'Speichert eine manuell oder im Gespräch überarbeitete Strategie als neue Version.',
  input: z.object({ campaignId: z.string().uuid(), content: strategySchema }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    await loadCampaign(ctx.tx, input.campaignId);
    const [last] = await ctx.tx.select({ v: campaignStrategies.version }).from(campaignStrategies).where(eq(campaignStrategies.campaignId, input.campaignId)).orderBy(desc(campaignStrategies.version)).limit(1);
    const version = (last?.v ?? 0) + 1;
    const [row] = await ctx.tx
      .insert(campaignStrategies)
      .values({ tenantId: ctx.tenantId, campaignId: input.campaignId, version, content: input.content, source: ctx.actor.type === 'ai' ? 'ai' : 'manual', status: 'draft', createdBy: ctx.actor.userId })
      .returning();
    return { data: { strategyId: row!.id, version }, summary: `Strategie als Version ${version} gespeichert`, object: { type: 'campaign_strategy', id: row!.id, linkPath: `/campaigns/${input.campaignId}/strategy` } };
  },
});

export const acceptStrategy = defineAction({
  name: 'campaign.acceptStrategy',
  title: 'Strategie übernehmen',
  description: 'Übernimmt eine Strategie-Version für die Kampagne. Abhängige Creatives/Anzeigen werden als zu prüfen markiert.',
  input: z.object({ campaignId: z.string().uuid(), strategyId: z.string().uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    const [s] = await ctx.tx.select().from(campaignStrategies).where(and(eq(campaignStrategies.id, input.strategyId), eq(campaignStrategies.campaignId, c.id)));
    if (!s) throw notFound('Strategie');
    await ctx.tx.update(campaignStrategies).set({ status: 'superseded' }).where(and(eq(campaignStrategies.campaignId, c.id), eq(campaignStrategies.status, 'accepted')));
    await ctx.tx.update(campaignStrategies).set({ status: 'accepted' }).where(eq(campaignStrategies.id, s.id));
    const [hasCreatives] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(creatives).where(eq(creatives.campaignId, c.id));
    if ((hasCreatives?.n ?? 0) > 0) {
      await ctx.tx.insert(campaignTasks).values({ tenantId: ctx.tenantId, campaignId: c.id, title: 'Creatives an neue Strategie-Version anpassen prüfen', kind: 'system', linkPath: `/campaigns/${c.id}/creatives` });
    }
    await refreshWizardState(ctx.tx, c);
    return { data: { strategyId: s.id, version: s.version }, summary: `Strategie-Version ${s.version} übernommen`, object: { type: 'campaign_strategy', id: s.id, linkPath: `/campaigns/${c.id}/strategy` } };
  },
});

// ---------------------------------------------------------------- Automatisierung (E16)

export const setAutomation = defineAction({
  name: 'campaign.setAutomation',
  title: 'Automatisierungsmodus festlegen',
  description: 'Setzt Manuell, Copilot oder Autopilot und die ausdrücklich bestätigten Regeln (erlaubte Aktionen, Grenzen, Abkühlzeit, Mindestdaten). Die Moduswahl allein ist keine Freigabe.',
  input: z.object({
    campaignId: z.string().uuid(),
    mode: z.enum(AUTOMATION_MODES),
    allowedActions: z.array(z.enum(['pause_ad', 'resume_ad', 'shift_budget', 'prepare_creative_variants', 'pause_setter_followups'])).max(5).default([]),
    maxBudgetShiftPercent: z.number().int().min(0).max(50).default(0),
    maxDailyChangeCents: z.number().int().min(0).max(10_000_000).default(0),
    cooldownHours: z.number().int().min(1).max(336).default(24),
    minClicks: z.number().int().min(0).max(100_000).default(100),
    minLeads: z.number().int().min(0).max(10_000).default(10),
    learningPhaseDays: z.number().int().min(0).max(60).default(7),
    maxActionsPerDay: z.number().int().min(0).max(50).default(3),
    confirmRules: z.boolean().default(false),
  }),
  permission: 'automation:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCampaign(ctx.tx, input.campaignId);
    if (input.mode === 'autopilot' && !input.confirmRules) {
      throw precondition('Der Autopilot benötigt ausdrücklich bestätigte Regeln und Grenzen.');
    }
    const { campaignId, confirmRules, ...policy } = input;
    const [existing] = await ctx.tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, campaignId));
    const values = { ...policy, confirmedBy: confirmRules ? ctx.actor.userId : null, confirmedAt: confirmRules ? new Date() : null, updatedAt: new Date() };
    if (existing) await ctx.tx.update(automationPolicies).set(values).where(eq(automationPolicies.id, existing.id));
    else await ctx.tx.insert(automationPolicies).values({ tenantId: ctx.tenantId, campaignId, ...values });
    await ctx.tx.update(campaigns).set({ automationMode: input.mode, revision: c.revision + 1, updatedAt: new Date() }).where(eq(campaigns.id, campaignId));
    return { data: { mode: input.mode }, summary: `Automatisierungsmodus „${input.mode}“ gespeichert${confirmRules ? ' (Regeln bestätigt)' : ''}`, object: { type: 'campaign', id: campaignId, linkPath: `/campaigns/${campaignId}/automation` } };
  },
});

// ---------------------------------------------------------------- Aufgaben (C29, C30)

export const createTask = defineAction({
  name: 'campaignTask.create',
  title: 'Aufgabe anlegen',
  description: 'Legt eine manuelle Aufgabe in der Kampagne an.',
  input: z.object({ campaignId: z.string().uuid(), title: z.string().trim().min(2).max(200) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    await loadCampaign(ctx.tx, input.campaignId);
    const [t] = await ctx.tx.insert(campaignTasks).values({ tenantId: ctx.tenantId, campaignId: input.campaignId, title: input.title, kind: ctx.actor.type === 'ai' ? 'ai' : 'manual', createdBy: ctx.actor.userId }).returning();
    return { data: t!, summary: `Aufgabe „${t!.title}“ angelegt`, object: { type: 'campaign_task', id: t!.id, linkPath: `/campaigns/${input.campaignId}` } };
  },
});

export const toggleTask = defineAction({
  name: 'campaignTask.toggle',
  title: 'Aufgabe erledigen / wieder öffnen',
  description: 'Markiert eine manuelle Aufgabe als erledigt oder öffnet sie erneut. Systemaufgaben (Freigaben) werden nur durch die tatsächliche Entscheidung abgeschlossen.',
  input: z.object({ taskId: z.string().uuid(), done: z.boolean() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [t] = await ctx.tx.select().from(campaignTasks).where(eq(campaignTasks.id, input.taskId));
    if (!t) throw notFound('Aufgabe');
    if (t.kind === 'system' && t.systemRef) throw precondition('Diese Aufgabe wird durch die zugehörige Entscheidung abgeschlossen, nicht per Checkbox.');
    await ctx.tx.update(campaignTasks).set({ status: input.done ? 'done' : 'open', completedAt: input.done ? new Date() : null, completedBy: input.done ? ctx.actor.userId : null }).where(eq(campaignTasks.id, t.id));
    return { data: { taskId: t.id, done: input.done }, summary: input.done ? `Aufgabe „${t.title}“ erledigt` : `Aufgabe „${t.title}“ wieder geöffnet` };
  },
});

// ---------------------------------------------------------------- Abfragen

export async function getCampaignDetail(tx: Tx, id: string) {
  const c = await loadCampaign(tx, id);
  const platforms = (
    await tx
      .select({ row: campaignPlatforms, mode: integrationConnections.mode })
      .from(campaignPlatforms)
      .leftJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
      .where(eq(campaignPlatforms.campaignId, id))
      .orderBy(asc(campaignPlatforms.platform))
  ).map((r) => ({ ...r.row, mode: r.mode }));
  const strategies = await tx.select().from(campaignStrategies).where(eq(campaignStrategies.campaignId, id)).orderBy(desc(campaignStrategies.version)).limit(10);
  const tasks = await tx.select().from(campaignTasks).where(and(eq(campaignTasks.campaignId, id), ne(campaignTasks.status, 'dismissed'))).orderBy(asc(campaignTasks.status), desc(campaignTasks.createdAt));
  const [offer] = c.offerId ? await tx.select().from(offers).where(eq(offers.id, c.offerId)) : [];
  const ps = c.personaIds.length ? await tx.select().from(personas).where(inArray(personas.id, c.personaIds)) : [];
  const [policy] = await tx.select().from(automationPolicies).where(eq(automationPolicies.campaignId, id));
  const evaluation = evaluateDraft(c, await loadExtras(tx, c));
  return { campaign: c, platforms, strategies, tasks, offer: offer ?? null, personas: ps, automationPolicy: policy ?? null, evaluation };
}

/** Gesamtstatus inkl. gemischtem Plattformstatus (K11): Teilaktiv/Handlungsbedarf. */
export function overallStatus(c: CampaignRow, platforms: { platform: string; status: string; mode?: string | null }[]) {
  const attention = platforms.some((p) => ['error', 'rejected'].includes(p.status));
  const active = platforms.filter((p) => p.status === 'active').length;
  const partial = c.status === 'active' && active > 0 && active < platforms.length;
  // Übermittelt, aber noch von keiner Plattform als aktiv bestätigt (P30) – nicht als „Aktiv“ darstellen
  const pending = c.status === 'active' && active === 0 && platforms.some((p) => ['submitting', 'in_review', 'unknown'].includes(p.status));
  // Über Testverbindungen veröffentlicht → nie als echter Live-Status darstellen
  const sandbox = platforms.some((p) => p.mode === 'sandbox' && p.status !== 'draft');
  return { status: c.status, attention, partial, pending, sandbox };
}

export async function listCampaignRows(tx: Tx) {
  const rows = await tx.select().from(campaigns).orderBy(desc(campaigns.createdAt));
  const ids = rows.map((r) => r.id);
  const plats = ids.length
    ? await tx
        .select({ campaignId: campaignPlatforms.campaignId, platform: campaignPlatforms.platform, status: campaignPlatforms.status, mode: integrationConnections.mode })
        .from(campaignPlatforms)
        .leftJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
        .where(inArray(campaignPlatforms.campaignId, ids))
    : [];
  return rows.map((c) => {
    const p = plats.filter((x) => x.campaignId === c.id);
    return { ...c, platformStatuses: p, overall: overallStatus(c, p) };
  });
}

export async function campaignOptions(tx: Tx) {
  return tx.select({ id: campaigns.id, name: campaigns.name, status: campaigns.status }).from(campaigns).where(isNull(campaigns.archivedAt)).orderBy(desc(campaigns.updatedAt));
}

export { platformMetricsDaily, CAMPAIGN_GOALS };

export const campaignActions = [
  createCampaignDraft,
  updateCampaignDraft,
  duplicateCampaign,
  archiveCampaign,
  restoreCampaign,
  deleteCampaignDraft,
  generateStrategy,
  saveStrategy,
  acceptStrategy,
  setAutomation,
  createTask,
  toggleTask,
];
