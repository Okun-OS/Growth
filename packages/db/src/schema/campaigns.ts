/**
 * Kampagnen als zentrales Marketingprojekt (K01–K15, C01–C30, E01–E24, P01–P04).
 * Plattformstatus und Budget werden getrennt von der OKUN-Projektstruktur gespeichert (C08-Hinweis).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, date } from 'drizzle-orm/pg-core';
import type {
  AutomationMode,
  CampaignGoal,
  CampaignStatus,
  ConversionPath,
  Platform,
  PlatformCampaignType,
  PlatformStatus,
  RetargetingAppliedState,
  RetargetingSettings,
  StepState,
  WizardStep,
} from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';
import { offers } from './company.js';

export interface CampaignAudience {
  regions: string[];
  industries: string[];
  decisionMakers: string[];
  companySizes: string[];
  problems: string[];
  motives: string[];
  notes: string;
  /** Technisch verfügbare Targeting-Optionen getrennt von der Wunschzielgruppe (E04, U21). */
  targeting: { platform: Platform; summary: string; confirmed: boolean }[];
}

export const campaigns = pgTable(
  'campaigns',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    shortDescription: text('short_description').notNull().default(''),
    status: text('status').$type<CampaignStatus>().notNull().default('draft'),
    goalType: text('goal_type').$type<CampaignGoal>(),
    goalTargetValue: integer('goal_target_value'),
    goalPeriodStart: date('goal_period_start'),
    goalPeriodEnd: date('goal_period_end'),
    offerId: uuid('offer_id').references(() => offers.id),
    offerVersion: integer('offer_version'),
    personaIds: jsonb('persona_ids').$type<string[]>().notNull().default([]),
    audience: jsonb('audience').$type<CampaignAudience>(),
    platforms: jsonb('platforms').$type<Platform[]>().notNull().default([]),
    budgetType: text('budget_type').$type<'daily' | 'total'>(),
    budgetAmountCents: integer('budget_amount_cents'),
    budgetSplit: jsonb('budget_split').$type<Partial<Record<Platform, number>>>().notNull().default({}),
    /** Harte interne Ausgabenobergrenze (E07) */
    hardSpendLimitCents: integer('hard_spend_limit_cents'),
    startDate: date('start_date'),
    endDate: date('end_date'),
    conversionPaths: jsonb('conversion_paths').$type<Partial<Record<Platform, { path: ConversionPath; ref?: string | null; url?: string | null; recommended?: ConversionPath; reason?: string }>>>().notNull().default({}),
    leadProcess: jsonb('lead_process')
      .$type<{ crmConnectionId: string | null; setterEnabled: boolean; trackingChecked: boolean; consentChecked: boolean }>()
      .notNull()
      .default({ crmConnectionId: null, setterEnabled: false, trackingChecked: false, consentChecked: false }),
    /** Retargeting auf Meta (eigene Anzeigengruppe mit Anteil am Meta-Budget); null = nie eingerichtet */
    retargeting: jsonb('retargeting').$type<RetargetingSettings>(),
    automationMode: text('automation_mode').$type<AutomationMode>().notNull().default('copilot'),
    creationMode: text('creation_mode').$type<'assistant' | 'ai'>().notNull().default('assistant'),
    wizardState: jsonb('wizard_state').$type<Partial<Record<WizardStep, StepState>>>().notNull().default({}),
    lastEditedStep: text('last_edited_step').$type<WizardStep>(),
    /** Optimistische Sperre für parallele Bearbeitung durch Assistent und Growth AI (E22, L28) */
    revision: integer('revision').notNull().default(1),
    coverAssetId: uuid('cover_asset_id'),
    duplicatedFromId: uuid('duplicated_from_id'),
    everPublished: boolean('ever_published').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [
    index('campaigns_tenant_status_idx').on(t.tenantId, t.status),
    check('campaigns_status_ck', sql`${t.status} in ('draft','active','paused','archived')`),
    check('campaigns_budget_ck', sql`${t.budgetAmountCents} is null or ${t.budgetAmountCents} > 0`),
  ],
);

/** Plattformbezogene Struktur je Kampagne mit eigenem, extern bestätigtem Status (C07, P30). */
export const campaignPlatforms = pgTable(
  'campaign_platforms',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    platform: text('platform').$type<Platform>().notNull(),
    connectionId: uuid('connection_id'),
    adAccountResourceId: uuid('ad_account_resource_id'),
    campaignType: text('campaign_type').$type<PlatformCampaignType>(),
    budgetCents: integer('budget_cents'),
    status: text('status').$type<PlatformStatus>().notNull().default('draft'),
    statusDetail: text('status_detail'),
    externalCampaignId: text('external_campaign_id'),
    externalIds: jsonb('external_ids').$type<Record<string, string>>().notNull().default({}),
    statusConfirmedAt: ts('status_confirmed_at'),
    lastSyncedAt: ts('last_synced_at'),
    lastError: jsonb('last_error').$type<{ code: string; message: string; at: string } | null>(),
    /** Bei der Plattform umgesetztes Retargeting (Budgetaufteilung, Zielgruppengröße laut Plattform) */
    retargetingState: jsonb('retargeting_state').$type<RetargetingAppliedState>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('campaign_platforms_uq').on(t.campaignId, t.platform)],
);

/**
 * Creative-Idee aus der Strategie: was auf dem Werbemittel zu sehen ist, welche Texte im Bild stehen und wie es
 * aufgebaut ist. Grundlage für die Generierung im Creative Studio.
 */
export interface CreativeIdea {
  title: string;
  angle: string;
  /** Motiv: was auf dem Bild zu sehen ist */
  visual: string;
  headline: string;
  subline: string;
  cta: string;
  /** Aufbau: Anordnung von Headline, Motiv, Logo und Button */
  layout: string;
  formats: ('1:1' | '4:5' | '9:16' | '16:9' | '1.91:1')[];
  platforms: Platform[];
}

export interface StrategyContent {
  positioning: string;
  messages: { angle: string; headline: string; text: string; platforms: Platform[] }[];
  /** Ab Strategie-Version mit Creative-Ideen; ältere Versionen haben keine */
  creativeIdeas?: CreativeIdea[];
  channelMix: { platform: Platform; share: number; rationale: string }[];
  testPlan: { hypothesis: string; variants: number; kpi: string }[];
  kpis: { name: string; target: string | null }[];
  assumptions: string[];
  leadOffer: string;
  conversionRecommendation: { platform: Platform; path: ConversionPath; reasons: string[]; risks: string[]; uncertainty: string }[];
}

/** Versionierte Kampagnenstrategie (E09, E10). */
export const campaignStrategies = pgTable(
  'campaign_strategies',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    version: integer('version').notNull(),
    content: jsonb('content').$type<StrategyContent>().notNull(),
    source: text('source').$type<'ai' | 'manual'>().notNull(),
    status: text('status').$type<'draft' | 'accepted' | 'superseded'>().notNull().default('draft'),
    aiModel: text('ai_model'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('campaign_strategies_uq').on(t.campaignId, t.version)],
);

/** Aufgaben aus KI-Vorschlägen, Nutzereingaben und Systemereignissen (C29, C30). */
export const campaignTasks = pgTable(
  'campaign_tasks',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    title: text('title').notNull(),
    kind: text('kind').$type<'manual' | 'system' | 'ai'>().notNull(),
    status: text('status').$type<'open' | 'done' | 'dismissed'>().notNull().default('open'),
    linkPath: text('link_path'),
    /** Systemaufgaben werden nur durch tatsächliche Entscheidung abgeschlossen (C30) */
    systemRef: jsonb('system_ref').$type<{ type: 'approval' | 'recommendation' | 'creative_review' | 'publish_error'; id: string } | null>(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    completedAt: ts('completed_at'),
    completedBy: uuid('completed_by'),
  },
  (t) => [index('campaign_tasks_campaign_idx').on(t.campaignId, t.status)],
);

/**
 * Gemeinsame Testverwaltung für Anzeigen, Creatives, Formulare, Landingpages, Conversion-Wege
 * und Setter-Nachrichten (P13, P37, S34, F34, L35, WA35) – keine doppelte Testlogik.
 */
export const experiments = pgTable(
  'experiments',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').references(() => campaigns.id),
    subjectType: text('subject_type').$type<'ad' | 'creative' | 'form' | 'landing_page' | 'conversion_path' | 'setter_message'>().notNull(),
    name: text('name').notNull(),
    hypothesis: text('hypothesis').notNull(),
    changedElement: text('changed_element').notNull(),
    targetKpi: text('target_kpi').notNull(),
    variants: jsonb('variants').$type<{ key: string; refId: string; label: string; trafficShare: number }[]>().notNull(),
    budgetCents: integer('budget_cents'),
    durationDays: integer('duration_days'),
    minSamplePerVariant: integer('min_sample_per_variant').notNull().default(100),
    design: text('design').$type<'platform_experiment' | 'randomized_split' | 'non_randomized'>().notNull(),
    status: text('status').$type<'draft' | 'awaiting_approval' | 'running' | 'completed' | 'stopped'>().notNull().default('draft'),
    result: jsonb('result').$type<{ winner: string | null; confidence: string; notes: string } | null>(),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('experiments_campaign_idx').on(t.campaignId)],
);

export interface CampaignChangeValues {
  amountCents: number;
  split: Partial<Record<Platform, number>>;
  endDate: string | null;
  hardSpendLimitCents: number | null;
}

export interface CampaignChangeResult {
  status: 'pending' | 'applied' | 'failed';
  /** live/sandbox: über den Plattform-Adapter; internal: Plattform noch nicht veröffentlicht */
  mode: 'live' | 'sandbox' | 'internal';
  error?: string | null;
  at?: string | null;
}

/**
 * Freigegebene Änderungen an gestarteten Kampagnen (C15, C16): Budget, Verteilung, Enddatum, Ausgabenobergrenze.
 * Der Vorschlag selbst ist eine Freigabeanfrage (approvals, kind „budget_change“); diese Tabelle hält die Übertragung
 * je Plattform fest, damit Teilfehler sichtbar bleiben und gezielt wiederholt werden können.
 */
export const campaignChanges = pgTable(
  'campaign_changes',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    approvalId: uuid('approval_id').notNull(),
    status: text('status').$type<'queued' | 'applying' | 'applied' | 'partially_applied' | 'failed'>().notNull().default('queued'),
    budgetType: text('budget_type').$type<'daily' | 'total'>().notNull(),
    before: jsonb('before').$type<CampaignChangeValues>().notNull(),
    after: jsonb('after').$type<CampaignChangeValues>().notNull(),
    results: jsonb('results').$type<Partial<Record<Platform, CampaignChangeResult>>>().notNull().default({}),
    requestedBy: uuid('requested_by'),
    approvedBy: uuid('approved_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('campaign_changes_approval_uq').on(t.approvalId), index('campaign_changes_campaign_idx').on(t.tenantId, t.campaignId, t.createdAt)],
);
