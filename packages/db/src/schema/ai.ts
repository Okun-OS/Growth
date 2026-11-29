/**
 * KI-Gateway (AI01–AI05): Modellregister, Aufgabenrouting, Gespräche, Verbrauch, Kostenlimits.
 */
import { bigint, boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AiTask } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';

/** Modellregister – Referenzstand laut PDF; Verfügbarkeit/Preise vor Produktivbetrieb verifizieren (AI01). */
export const aiModels = pgTable(
  'ai_models',
  {
    id: pk(),
    provider: text('provider').$type<'openai' | 'anthropic' | 'google_vertex' | 'sandbox'>().notNull(),
    modelId: text('model_id').notNull(),
    displayName: text('display_name').notNull(),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
    /** Preise in USD-Mikro-Einheiten (1 USD = 1_000_000) */
    priceInputPerMtokMicros: bigint('price_input_per_mtok_micros', { mode: 'number' }),
    priceOutputPerMtokMicros: bigint('price_output_per_mtok_micros', { mode: 'number' }),
    priceImageMicros: bigint('price_image_micros', { mode: 'number' }),
    pricePerSecondMicros: bigint('price_per_second_micros', { mode: 'number' }),
    pricePerMinuteMicros: bigint('price_per_minute_micros', { mode: 'number' }),
    verification: text('verification').$type<'reference_pdf' | 'verified_docs' | 'verified_live'>().notNull().default('reference_pdf'),
    status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
    notes: text('notes').notNull().default(''),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ai_models_uq').on(t.provider, t.modelId)],
);

export const aiTaskRoutes = pgTable('ai_task_routes', {
  task: text('task').$type<AiTask>().primaryKey(),
  primaryModelId: uuid('primary_model_id').notNull().references(() => aiModels.id),
  fallbackModelId: uuid('fallback_model_id').references(() => aiModels.id),
  params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    contextType: text('context_type')
      .$type<'global' | 'campaign' | 'campaign_creation' | 'lead_center' | 'setter' | 'profile' | 'onboarding' | 'studio' | 'forms' | 'pages' | 'ads' | 'billing' | 'integrations'>()
      .notNull(),
    contextId: uuid('context_id'),
    title: text('title').notNull().default('Neues Gespräch'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('ai_conversations_user_idx').on(t.tenantId, t.userId, t.updatedAt)],
);

export interface AiActionRef {
  executionId: string | null;
  action: string;
  status: 'succeeded' | 'failed' | 'pending_approval' | 'rejected';
  summary: string;
  objectType?: string;
  objectId?: string;
  linkPath?: string;
}

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    conversationId: uuid('conversation_id').notNull().references(() => aiConversations.id),
    role: text('role').$type<'user' | 'assistant' | 'tool'>().notNull(),
    content: text('content').notNull().default(''),
    /** Anbieter-native Blöcke für die korrekte Wiedergabe im nächsten Turn */
    providerBlocks: jsonb('provider_blocks').$type<unknown>(),
    actionRefs: jsonb('action_refs').$type<AiActionRef[]>().notNull().default([]),
    attachments: jsonb('attachments').$type<{ assetId: string; name: string; mimeType: string }[]>().notNull().default([]),
    transcribed: boolean('transcribed').notNull().default(false),
    status: text('status').$type<'complete' | 'error' | 'cancelled'>().notNull().default('complete'),
    error: text('error'),
    provider: text('provider'),
    model: text('model'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

/** Verbrauch pro Kunde, Kampagne, Aktion und Modell (AI03, SA05, SA22). */
export const aiUsageEvents = pgTable(
  'ai_usage_events',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    conversationId: uuid('conversation_id'),
    actionName: text('action_name'),
    task: text('task').$type<AiTask>().notNull(),
    provider: text('provider').notNull(),
    modelId: text('model_id').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
    images: integer('images').notNull().default(0),
    seconds: integer('seconds').notNull().default(0),
    costUsdMicros: bigint('cost_usd_micros', { mode: 'number' }),
    costKnown: boolean('cost_known').notNull().default(true),
    status: text('status').$type<'succeeded' | 'failed' | 'refused' | 'cancelled'>().notNull(),
    isSandbox: boolean('is_sandbox').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('ai_usage_tenant_idx').on(t.tenantId, t.createdAt)],
);

/** Reservierung vor kostenpflichtiger Generierung (AI03: Limits vor Generierung reservieren). */
export const costReservations = pgTable(
  'cost_reservations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    purpose: text('purpose').notNull(),
    amountUsdMicros: bigint('amount_usd_micros', { mode: 'number' }).notNull(),
    status: text('status').$type<'reserved' | 'committed' | 'released'>().notNull().default('reserved'),
    createdAt: createdAt(),
    settledAt: ts('settled_at'),
  },
  (t) => [index('cost_reservations_tenant_idx').on(t.tenantId, t.status)],
);

/** Transkriptionen – Audio nur zweckgebunden, mit Löschzeitpunkt (D07.4). */
export const transcriptions = pgTable('transcriptions', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  durationMs: integer('duration_ms'),
  text: text('text'),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  status: text('status').$type<'succeeded' | 'failed'>().notNull(),
  error: text('error'),
  isSandbox: boolean('is_sandbox').notNull().default(false),
  createdAt: createdAt(),
});
