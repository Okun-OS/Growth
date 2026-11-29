/**
 * Growth Optimization Engine & Autopilot (A01–A12, D19/D20, C27–C30, E16, P38/P39, LC37).
 */
import { boolean, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { AutomationMode } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaigns } from './campaigns.js';

export type AllowedAutoAction = 'pause_ad' | 'resume_ad' | 'shift_budget' | 'prepare_creative_variants' | 'pause_setter_followups';

/**
 * Ausdrücklich bestätigte Autopilot-Regeln je Kampagne. Die bloße Moduswahl ist keine implizite
 * Freigabe (E16): Ohne bestätigte Regeln führt der Autopilot nichts aus.
 */
export const automationPolicies = pgTable(
  'automation_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    mode: text('mode').$type<AutomationMode>().notNull(),
    allowedActions: jsonb('allowed_actions').$type<AllowedAutoAction[]>().notNull().default([]),
    maxBudgetShiftPercent: integer('max_budget_shift_percent').notNull().default(0),
    maxDailyChangeCents: integer('max_daily_change_cents').notNull().default(0),
    cooldownHours: integer('cooldown_hours').notNull().default(24),
    minClicks: integer('min_clicks').notNull().default(100),
    minLeads: integer('min_leads').notNull().default(10),
    learningPhaseDays: integer('learning_phase_days').notNull().default(7),
    maxActionsPerDay: integer('max_actions_per_day').notNull().default(3),
    emergencyStop: boolean('emergency_stop').notNull().default(false),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: ts('confirmed_at'),
    updatedAt: updatedAt(),
  },
  (t) => [index('automation_policies_campaign_idx').on(t.tenantId, t.campaignId)],
);

export interface RecommendationRationale {
  period: { from: string; to: string };
  dataBasis: string[];
  metrics: { name: string; current: number | null; previous: number | null; unit: string }[];
  hypotheses: string[];
  assumptions: string[];
  uncertainty: string;
  alternatives: string[];
  dataFreshness: string;
}

/** Nachvollziehbare Empfehlungen aus echten Daten – nie erfunden (D19, D20, A02, A09, A10). */
export const recommendations = pgTable(
  'recommendations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    category: text('category')
      .$type<'budget' | 'creative' | 'audience' | 'conversion_path' | 'form' | 'landing_page' | 'tracking' | 'setter' | 'sales' | 'data_quality'>()
      .notNull(),
    signal: text('signal').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    rationale: jsonb('rationale').$type<RecommendationRationale>().notNull(),
    proposedAction: jsonb('proposed_action').$type<{ actionName: string; input: Record<string, unknown>; currentState: Record<string, unknown>; proposedState: Record<string, unknown> } | null>(),
    expectedImpact: text('expected_impact').notNull(),
    costImpactCents: integer('cost_impact_cents'),
    risks: jsonb('risks').$type<string[]>().notNull().default([]),
    priority: integer('priority').notNull().default(50),
    status: text('status').$type<'open' | 'snoozed' | 'rejected' | 'approved' | 'executing' | 'executed' | 'failed' | 'superseded' | 'rolled_back'>().notNull().default('open'),
    dataSnapshotHash: text('data_snapshot_hash').notNull(),
    snoozedUntil: ts('snoozed_until'),
    validUntil: ts('valid_until'),
    decidedBy: uuid('decided_by'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    changeLogId: uuid('change_log_id'),
    evaluation: jsonb('evaluation').$type<{ before: Record<string, number | null>; after: Record<string, number | null>; verdict: 'positive' | 'neutral' | 'negative' | 'insufficient_data'; evaluatedAt: string } | null>(),
    createdAt: createdAt(),
  },
  (t) => [index('recommendations_tenant_status_idx').on(t.tenantId, t.status), index('recommendations_campaign_idx').on(t.campaignId)],
);

/** Änderungsverlauf mit Vorher/Nachher und Rücknahme (A04, A11, P39). */
export const changeLog = pgTable(
  'change_log',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    recommendationId: uuid('recommendation_id'),
    actorType: text('actor_type').$type<'user' | 'ai_copilot' | 'ai_autopilot' | 'system'>().notNull(),
    actorId: uuid('actor_id'),
    actionName: text('action_name').notNull(),
    summary: text('summary').notNull(),
    before: jsonb('before').$type<Record<string, unknown>>().notNull(),
    after: jsonb('after').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<'applied' | 'confirmed' | 'failed' | 'rolled_back'>().notNull(),
    externalConfirmedAt: ts('external_confirmed_at'),
    rollbackPossible: boolean('rollback_possible').notNull().default(false),
    rollbackOfId: uuid('rollback_of_id'),
    createdAt: createdAt(),
  },
  (t) => [index('change_log_campaign_idx').on(t.tenantId, t.campaignId, t.createdAt)],
);

/** Monitoring-Läufe mit Datenaktualität und erkannten Signalen (A01, A08). */
export const monitorRuns = pgTable(
  'monitor_runs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    status: text('status').$type<'ok' | 'insufficient_data' | 'stale_data' | 'error'>().notNull(),
    dataFreshness: jsonb('data_freshness').$type<Record<string, string | null>>().notNull().default({}),
    signals: jsonb('signals').$type<{ key: string; severity: 'info' | 'warn' | 'critical'; detail: string }[]>().notNull().default([]),
    autoActionsPaused: boolean('auto_actions_paused').notNull().default(false),
    ranAt: ts('ran_at').notNull().defaultNow(),
  },
  (t) => [index('monitor_runs_tenant_idx').on(t.tenantId, t.ranAt)],
);
