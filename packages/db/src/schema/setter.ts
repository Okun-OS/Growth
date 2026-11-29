/**
 * KI-WhatsApp-Setter (WA01–WA40): unternehmensweiter Standard mit kampagnenspezifischen Überschreibungen,
 * Vorlagen mit Freigabestatus, Gespräche mit atomarer menschlicher Übernahme, isolierte Simulation.
 */
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { MessageStatus, SetterAiState, WaTemplateStatus } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';
import { campaigns } from './campaigns.js';
import { contacts, leads } from './leads.js';

export interface SetterDefinition {
  identity: { name: string; role: string; address: 'du' | 'sie'; language: string; emoji: 'none' | 'sparse' | 'normal'; maxLength: number; style: string; discloseAi: true };
  firstMessage: { mode: 'fixed' | 'personalized' | 'ai'; templateId: string | null; text: string; fallbacks: Record<string, string> };
  timing: { mode: 'immediate' | 'delay'; delayMinutes: number; businessHours: { days: number[]; from: string; to: string }; timezone: string; dailyLimit: number };
  triggers: { sources: ('meta' | 'google' | 'okun' | 'crm' | 'inbound_whatsapp')[] };
  phases: { key: string; label: string; goal: string; enabled: boolean }[];
  rules: { mustAsk: string[]; allowed: string[]; forbidden: string[]; priceLimits: string; abortConditions: string[]; escalation: string[] };
  qualification: { questions: { key: string; label: string; required: boolean; weight: number }[]; qualifiedThreshold: number };
  objections: { objection: string; response: string }[];
  followups: { afterHours: number; templateId: string | null; text: string }[];
  booking: { enabled: boolean; connectionId: string | null; durationMinutes: number; bufferMinutes: number; leadTimeHours: number; businessHours: { days: number[]; from: string; to: string }; requireQualified: boolean; staffUserId: string | null };
}

export const setterConfigs = pgTable(
  'setter_configs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    /** null = unternehmensweiter Standard-Setter */
    campaignId: uuid('campaign_id').references(() => campaigns.id),
    status: text('status').$type<'draft' | 'active' | 'paused'>().notNull().default('draft'),
    draft: jsonb('draft').$type<SetterDefinition>().notNull(),
    publishedVersionNo: integer('published_version_no'),
    revision: integer('revision').notNull().default(1),
    updatedBy: uuid('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('setter_configs_scope_uq').on(t.tenantId, t.campaignId).nullsNotDistinct()],
);

export const setterConfigVersions = pgTable(
  'setter_config_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    setterConfigId: uuid('setter_config_id').notNull().references(() => setterConfigs.id),
    versionNo: integer('version_no').notNull(),
    definition: jsonb('definition').$type<SetterDefinition>().notNull(),
    publishedBy: uuid('published_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('setter_config_versions_uq').on(t.setterConfigId, t.versionNo)],
);

/** WhatsApp-Nachrichtenvorlagen mit Plattform-Freigabestatus (WA12). Abgelehnte/pausierte blockieren. */
export const waTemplates = pgTable(
  'wa_templates',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id'),
    name: text('name').notNull(),
    language: text('language').notNull().default('de'),
    category: text('category').$type<'marketing' | 'utility' | 'authentication'>().notNull(),
    purpose: text('purpose').$type<'first_message' | 'followup' | 'reminder' | 'booking_confirmation'>().notNull(),
    body: text('body').notNull(),
    variables: jsonb('variables').$type<string[]>().notNull().default([]),
    status: text('status').$type<WaTemplateStatus>().notNull().default('draft'),
    externalId: text('external_id'),
    rejectionReason: text('rejection_reason'),
    version: integer('version').notNull().default(1),
    syncedAt: ts('synced_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('wa_templates_name_uq').on(t.tenantId, t.name, t.language, t.version)],
);

export const conversations = pgTable(
  'conversations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').references(() => leads.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    campaignId: uuid('campaign_id'),
    channel: text('channel').$type<'whatsapp'>().notNull().default('whatsapp'),
    connectionId: uuid('connection_id'),
    setterConfigId: uuid('setter_config_id'),
    setterVersionNo: integer('setter_version_no'),
    aiState: text('ai_state').$type<SetterAiState>().notNull().default('active'),
    phase: text('phase').notNull().default('greeting'),
    humanOwnerUserId: uuid('human_owner_user_id').references(() => users.id),
    takenOverAt: ts('taken_over_at'),
    /** Letzte eingehende Nachricht – bestimmt das 24-Stunden-Servicefenster (WA-Regeln) */
    lastInboundAt: ts('last_inbound_at'),
    lastMessageAt: ts('last_message_at'),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    unreadCount: integer('unread_count').notNull().default(0),
    optOutAt: ts('opt_out_at'),
    followupStep: integer('followup_step').notNull().default(0),
    collected: jsonb('collected').$type<Record<string, string>>().notNull().default({}),
    isSimulation: boolean('is_simulation').notNull().default(false),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('conversations_tenant_last_idx').on(t.tenantId, t.lastMessageAt)],
);

export const messages = pgTable(
  'messages',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id),
    direction: text('direction').$type<'in' | 'out'>().notNull(),
    author: text('author').$type<'lead' | 'ai' | 'user' | 'system'>().notNull(),
    authorUserId: uuid('author_user_id'),
    body: text('body').notNull(),
    templateId: uuid('template_id'),
    templateParams: jsonb('template_params').$type<string[]>(),
    kind: text('kind').$type<'text' | 'template' | 'media' | 'booking'>().notNull().default('text'),
    status: text('status').$type<MessageStatus>().notNull(),
    blockReason: text('block_reason'),
    externalMessageId: text('external_message_id'),
    idempotencyKey: text('idempotency_key'),
    scheduledFor: ts('scheduled_for'),
    sentAt: ts('sent_at'),
    deliveredAt: ts('delivered_at'),
    readAt: ts('read_at'),
    error: text('error'),
    isSimulation: boolean('is_simulation').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('messages_conversation_idx').on(t.conversationId, t.createdAt),
    uniqueIndex('messages_external_uq').on(t.externalMessageId).where(sql`${t.externalMessageId} is not null`),
    uniqueIndex('messages_idem_uq').on(t.tenantId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Simulation & Training – vollständig isoliert, keine externen Aktionen (WA31, WA32). */
export const simulationRuns = pgTable('simulation_runs', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  setterConfigId: uuid('setter_config_id').notNull().references(() => setterConfigs.id),
  scenario: text('scenario').$type<'interested' | 'skeptical' | 'not_qualified' | 'price_question' | 'opt_out' | 'no_slot' | 'custom'>().notNull(),
  transcript: jsonb('transcript').$type<{ role: 'lead' | 'setter' | 'system'; text: string; at: string; meta?: Record<string, unknown> }[]>().notNull().default([]),
  outcome: jsonb('outcome').$type<Record<string, unknown>>().notNull().default({}),
  rating: integer('rating'),
  corrections: jsonb('corrections').$type<{ turn: number; better: string }[]>().notNull().default([]),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});
