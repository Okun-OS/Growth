/**
 * KI-WhatsApp-Setter (WA01–WA40): unternehmensweiter Standard mit kampagnenspezifischen Überschreibungen,
 * Vorlagen mit Freigabestatus, Gespräche mit atomarer menschlicher Übernahme, isolierte Simulation.
 */
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { MessagePurpose, MessageStatus, SetterAiState, SetterDefinition, Slot, WaTemplatePurpose, WaTemplateStatus } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';
import { campaigns } from './campaigns.js';
import { contacts, leads } from './leads.js';

export type { SetterDefinition };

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
    purpose: text('purpose').$type<WaTemplatePurpose>().notNull(),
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

export interface HandoverSummary {
  reason: string;
  createdAt: string;
  collected: { key: string; label: string; value: string }[];
  open: { key: string; label: string; required: boolean }[];
  qualification: { status: string; score: number | null };
  appointment: { id: string; startsAt: string; status: string } | null;
  lastMessages: { from: 'lead' | 'setter' | 'mitarbeiter'; text: string; at: string }[];
}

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
    /** Auslöser/Quelle des Gesprächs (Filter WA27) */
    source: text('source').$type<'meta' | 'google' | 'okun' | 'crm' | 'inbound_whatsapp' | 'manual'>().notNull().default('manual'),
    /** Tatsächlich angebotene, frei geprüfte Termine – nur daraus darf gebucht werden (WA24) */
    offeredSlots: jsonb('offered_slots').$type<(Slot & { id: string; label?: string })[]>().notNull().default([]),
    /** Beginn der unbeantworteten Phase (Bezugspunkt der Follow-ups, WA20) */
    awaitingReplySince: ts('awaiting_reply_since'),
    lastOutboundAt: ts('last_outbound_at'),
    handoverReason: text('handover_reason'),
    /** Strukturierte Übergabe-Zusammenfassung (WA26) – deterministisch aus Gesprächsdaten erzeugt */
    handoverSummary: jsonb('handover_summary').$type<HandoverSummary | null>(),
    /** Phasenverlauf mit Zeitpunkten für den Gesprächs-Funnel (WA34) */
    phaseHistory: jsonb('phase_history').$type<{ phase: string; at: string }[]>().notNull().default([]),
    /** Offener Umbuchungswunsch: bisheriger Termin bleibt bis zur neuen Buchung bestehen (WA25) */
    rescheduleAppointmentId: uuid('reschedule_appointment_id'),
    /** Hot Lead seit: qualifiziert, aber noch ohne bestätigten Termin – Vertrieb priorisiert */
    hotSince: ts('hot_since'),
    hotReason: text('hot_reason'),
    isSimulation: boolean('is_simulation').notNull().default(false),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('conversations_tenant_last_idx').on(t.tenantId, t.lastMessageAt),
    // Ein WhatsApp-Chat je Rufnummer: höchstens ein offenes Gespräch je Kontakt
    uniqueIndex('conversations_open_contact_uq').on(t.tenantId, t.contactId).where(sql`${t.status} = 'open' and ${t.isSimulation} = false`),
  ],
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
    purpose: text('purpose').$type<MessagePurpose>().notNull().default('reply'),
    /** Zusatzinformationen (Phase, Absicht, Modell, Testmodus, Entwurf bei Übergabe) */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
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

/**
 * Reaktivierung von Bestandsleads (wie „Termine aus dem Bestand“): ausgewählte Leads mit gültigem WhatsApp-Opt-in
 * erhalten eine genehmigte Vorlage; Antworten führt der Setter weiter. Jeder Lauf ist nachvollziehbar protokolliert.
 */
export const setterReactivations = pgTable(
  'setter_reactivations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    segment: text('segment').$type<'not_reached' | 'no_appointment' | 'no_show'>().notNull(),
    minAgeDays: integer('min_age_days').notNull(),
    templateId: uuid('template_id').notNull(),
    status: text('status').$type<'running' | 'completed' | 'cancelled'>().notNull().default('running'),
    selected: integer('selected').notNull().default(0),
    queued: integer('queued').notNull().default(0),
    skipped: jsonb('skipped').$type<Record<string, number>>().notNull().default({}),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('setter_reactivations_tenant_idx').on(t.tenantId, t.createdAt)],
);
