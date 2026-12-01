/**
 * Lead Center (LC01–LC40): Kontakt (Identität) und Anfrage (Lead) getrennt (LC34),
 * Pipeline-Stufen disjunkt (LC16), Einwilligungen und Kontaktsperren (LC39, WA39).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { LeadPlatform, LeadSource, PipelineStage, QualificationStatus, ConversionPath } from '@okun/shared';
import { citext, createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';
import { campaigns } from './campaigns.js';

export const contacts = pgTable(
  'contacts',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    firstName: text('first_name').notNull().default(''),
    lastName: text('last_name').notNull().default(''),
    company: text('company').notNull().default(''),
    jobTitle: text('job_title').notNull().default(''),
    email: citext('email'),
    /** Normalisiert (klein, getrimmt, Gmail-Punkte NICHT entfernt) für Dublettenprüfung */
    emailNormalized: text('email_normalized'),
    phone: text('phone'),
    /** E.164 */
    phoneNormalized: text('phone_normalized'),
    city: text('city').notNull().default(''),
    country: text('country').notNull().default(''),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    mergedIntoId: uuid('merged_into_id'),
    /** Zeitpunkt der Löschung (Anonymisierung) personenbezogener Daten (LC25, LC39, SA39) */
    erasedAt: ts('erased_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('contacts_email_idx').on(t.tenantId, t.emailNormalized),
    index('contacts_phone_idx').on(t.tenantId, t.phoneNormalized),
  ],
);

export interface LeadConsent {
  privacy?: { accepted: boolean; textVersion: string; at: string };
  whatsapp?: { granted: boolean; at: string; source: string; scope: string; text: string };
  /** Werbe-Einwilligung (Kundenlisten bei Meta/Google); Widerruf setzt granted=false und revokedAt */
  marketing?: { granted: boolean; at: string; source: string; text?: string; revokedAt?: string };
  /** Einwilligung im Cookie-Banner der OKUN-Seite zum Zeitpunkt der Anfrage (Statistik, Marketing inkl. Conversions API) */
  tracking?: { statistics: boolean; marketing: boolean; version: number; at: string; source: string };
}

export interface LeadAnswer {
  questionId?: string;
  key: string;
  label: string;
  value: string | string[] | number | null;
  points?: number;
}

/** Eine Anfrage (Eintragung). Ein Kontakt kann mehrere legitime Anfragen haben (LC34, Abnahme 01). */
export const leads = pgTable(
  'leads',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    contactId: uuid('contact_id').notNull().references(() => contacts.id),
    campaignId: uuid('campaign_id').references(() => campaigns.id),
    adId: uuid('ad_id'),
    platform: text('platform').$type<LeadPlatform>().notNull(),
    source: text('source').$type<LeadSource>().notNull(),
    conversionPath: text('conversion_path').$type<ConversionPath>(),
    formId: uuid('form_id'),
    formVersionId: uuid('form_version_id'),
    pageId: uuid('page_id'),
    pageVersionId: uuid('page_version_id'),
    externalLeadId: text('external_lead_id'),
    externalEventId: text('external_event_id'),
    externalAdId: text('external_ad_id'),
    answers: jsonb('answers').$type<LeadAnswer[]>().notNull().default([]),
    consent: jsonb('consent').$type<LeadConsent>().notNull().default({}),
    submittedAt: ts('submitted_at').notNull(),
    receivedAt: ts('received_at').notNull().defaultNow(),
    isTest: boolean('is_test').notNull().default(false),
    utm: jsonb('utm').$type<Record<string, string>>().notNull().default({}),
    clickIds: jsonb('click_ids').$type<{ fbclid?: string; gclid?: string; wbraid?: string; gbraid?: string }>().notNull().default({}),
    pipelineStage: text('pipeline_stage').$type<PipelineStage>().notNull().default('new'),
    /** Qualifizierung ist strikt getrennt vom Abrechnungsstatus (S. 99–101) */
    qualificationStatus: text('qualification_status').$type<QualificationStatus>().notNull().default('unknown'),
    score: integer('score'),
    scoreDetails: jsonb('score_details').$type<{ criterion: string; points: number; source: 'form' | 'ai' | 'manual' | 'setter'; hypothesis?: boolean }[]>().notNull().default([]),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id),
    favorite: boolean('favorite').notNull().default(false),
    nextStep: jsonb('next_step').$type<{ title: string; dueAt?: string; ownerUserId?: string } | null>(),
    revenueCents: integer('revenue_cents'),
    revenueCurrency: text('revenue_currency'),
    revenueSource: text('revenue_source').$type<'crm' | 'manual'>(),
    wonAt: ts('won_at'),
    lostReason: text('lost_reason'),
    contactStop: boolean('contact_stop').notNull().default(false),
    crmSyncStatus: text('crm_sync_status').$type<'not_connected' | 'pending' | 'synced' | 'error' | 'conflict'>().notNull().default('not_connected'),
    duplicateOfLeadId: uuid('duplicate_of_lead_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
    /** Personenbezogene Inhalte gelöscht; Abrechnungsnachweis bleibt ohne Personenbezug erhalten */
    erasedAt: ts('erased_at'),
  },
  (t) => [
    uniqueIndex('leads_external_uq').on(t.tenantId, t.platform, t.externalLeadId).where(sql`${t.externalLeadId} is not null`),
    uniqueIndex('leads_event_uq').on(t.tenantId, t.externalEventId).where(sql`${t.externalEventId} is not null`),
    index('leads_tenant_received_idx').on(t.tenantId, t.receivedAt),
    index('leads_campaign_idx').on(t.tenantId, t.campaignId),
    index('leads_stage_idx').on(t.tenantId, t.pipelineStage),
    check('leads_stage_ck', sql`${t.pipelineStage} in ('new','qualifying','qualified','appointment','offer','customer','lost')`),
  ],
);

/** Chronologische Aktivitäten mit Quelle und Akteur (LC27). */
export const leadEvents = pgTable(
  'lead_events',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').notNull().references(() => leads.id),
    type: text('type')
      .$type<'received' | 'duplicate_detected' | 'stage_changed' | 'qualification_changed' | 'note' | 'message' | 'appointment' | 'crm_sync' | 'ai_action' | 'assignment' | 'billing' | 'contact_stop' | 'edited' | 'file' | 'privacy'>()
      .notNull(),
    actorType: text('actor_type').$type<'user' | 'ai' | 'system' | 'integration'>().notNull(),
    actorId: uuid('actor_id'),
    summary: text('summary').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
  },
  (t) => [index('lead_events_lead_idx').on(t.leadId, t.occurredAt)],
);

export const leadNotes = pgTable(
  'lead_notes',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').notNull().references(() => leads.id),
    body: text('body').notNull(),
    authorId: uuid('author_id'),
    authorType: text('author_type').$type<'user' | 'ai'>().notNull().default('user'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('lead_notes_lead_idx').on(t.leadId)],
);

export const leadAttachments = pgTable('lead_attachments', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  assetId: uuid('asset_id').notNull(),
  uploadedBy: uuid('uploaded_by'),
  createdAt: createdAt(),
});

/** Termine – nur bestätigte Buchungen zählen als gebucht (D14, WA24, LC03). */
export const appointments = pgTable(
  'appointments',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').notNull().references(() => leads.id),
    campaignId: uuid('campaign_id'),
    connectionId: uuid('connection_id'),
    provider: text('provider').$type<'google_calendar' | 'microsoft_calendar' | 'calcom' | 'manual' | 'sandbox'>().notNull(),
    externalEventId: text('external_event_id'),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    timezone: text('timezone').notNull(),
    status: text('status').$type<'confirmed' | 'cancelled' | 'rescheduled' | 'no_show' | 'completed'>().notNull(),
    qualified: boolean('qualified').notNull().default(false),
    bookedBy: text('booked_by').$type<'setter' | 'user' | 'page' | 'import'>().notNull(),
    bookedAt: ts('booked_at').notNull().defaultNow(),
    cancelledAt: ts('cancelled_at'),
    rescheduledFromId: uuid('rescheduled_from_id'),
    idempotencyKey: text('idempotency_key'),
    createdAt: createdAt(),
  },
  (t) => [
    index('appointments_tenant_booked_idx').on(t.tenantId, t.bookedAt),
    uniqueIndex('appointments_idem_uq').on(t.tenantId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Kanal-Einwilligungen mit Quelle, Zeitpunkt, Umfang und Widerruf (WA39, LC39). */
export const contactConsents = pgTable(
  'contact_consents',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    contactId: uuid('contact_id').notNull().references(() => contacts.id),
    channel: text('channel').$type<'whatsapp' | 'email' | 'phone' | 'sms'>().notNull(),
    status: text('status').$type<'granted' | 'revoked'>().notNull(),
    source: text('source').notNull(),
    scope: text('scope').notNull().default(''),
    textVersion: text('text_version').notNull().default(''),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    grantedAt: ts('granted_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('contact_consents_contact_idx').on(t.contactId, t.channel)],
);

/** Sperrliste: nach Widerruf/Opt-out keine erneute Kontaktaufnahme (WA21). */
export const suppressionList = pgTable(
  'suppression_list',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    channel: text('channel').$type<'whatsapp' | 'email' | 'phone' | 'sms'>().notNull(),
    valueNormalized: text('value_normalized').notNull(),
    reason: text('reason').$type<'opt_out' | 'manual' | 'complaint' | 'legal'>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('suppression_list_uq').on(t.tenantId, t.channel, t.valueNormalized)],
);

/**
 * Lead-Center-Einstellungen je Unternehmen (LC12, LC13): automatische Zuweisung neuer Leads im Rundlauf.
 * Der Zeiger wird unter Zeilensperre weitergesetzt (keine Doppelzuweisung bei gleichzeitigen Leads).
 */
export const leadCenterSettings = pgTable('lead_center_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  assignment: jsonb('assignment').$type<{ enabled: boolean; userIds: string[]; cursor: number; onlyCampaignLeads: boolean }>().notNull().default({ enabled: false, userIds: [], cursor: 0, onlyCampaignLeads: false }),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * Aufbewahrungsfristen je Unternehmen (SA39, WA39, U39). Der Kunde legt sie als Verantwortlicher fest;
 * `null` = nicht festgelegt → keine automatische Löschung.
 */
export const privacySettings = pgTable(
  'privacy_settings',
  {
    tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
    /** Kontakte ohne Aktivität nach N Monaten anonymisieren */
    leadRetentionMonths: integer('lead_retention_months'),
    /** Kontakte mit Abschluss (Phase „Kunde“) ausnehmen */
    excludeCustomers: boolean('exclude_customers').notNull().default(true),
    /** Inhalte von WhatsApp-Nachrichten nach N Monaten entfernen (Zeitpunkte und Status bleiben) */
    messageRetentionMonths: integer('message_retention_months'),
    /** Rohtexte und Originaldateien archivierter Importquellen nach N Monaten endgültig löschen */
    importRetentionMonths: integer('import_retention_months'),
    lastRunAt: ts('last_run_at'),
    lastRunResult: jsonb('last_run_result').$type<Record<string, number>>(),
    updatedBy: uuid('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('privacy_settings_months_ck', sql`coalesce(${t.leadRetentionMonths}, 1) > 0 and coalesce(${t.messageRetentionMonths}, 1) > 0 and coalesce(${t.importRetentionMonths}, 1) > 0`),
  ],
);

/** Register der Betroffenenanfragen und Löschläufe (Nachweis, ohne Kopie der Daten). */
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    kind: text('kind').$type<'access' | 'erasure'>().notNull(),
    trigger: text('trigger').$type<'manual' | 'retention'>().notNull().default('manual'),
    contactId: uuid('contact_id').references(() => contacts.id),
    /** Stark gekürzter Hinweis zur Wiedererkennung (z. B. „m***@e***.de“) */
    subjectHint: text('subject_hint').notNull().default(''),
    reason: text('reason').$type<'subject_request' | 'objection' | 'no_longer_needed' | 'retention' | 'other'>(),
    status: text('status').$type<'completed' | 'failed'>().notNull().default('completed'),
    result: jsonb('result').$type<{ counts?: Record<string, number>; manualFollowUps?: { system: string; detail: string }[] }>().notNull().default({}),
    requestedBy: uuid('requested_by'),
    createdAt: createdAt(),
  },
  (t) => [index('privacy_requests_tenant_idx').on(t.tenantId, t.createdAt)],
);
