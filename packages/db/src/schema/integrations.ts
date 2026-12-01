/**
 * Integrationscenter (I01–I40): Verbindungen über offizielle Autorisierung, verschlüsselte Tokens,
 * Ressourcen (Werbekonten, Seiten, Rufnummern, Kalender), Sync-Läufe, Protokoll, Feldzuordnung,
 * externe IDs gegen Dubletten/Sync-Schleifen, API-Schlüssel und ausgehende Webhooks.
 */
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ConnectionMode, ConnectionStatus, IntegrationProvider } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';

export const integrationConnections = pgTable(
  'integration_connections',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    provider: text('provider').$type<IntegrationProvider>().notNull(),
    mode: text('mode').$type<ConnectionMode>().notNull(),
    status: text('status').$type<ConnectionStatus>().notNull().default('pending'),
    accountLabel: text('account_label').notNull().default(''),
    externalAccountId: text('external_account_id'),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    /** AES-256-GCM verschlüsselt (Schlüssel-ID-Präfix für Rotation); nie im Klartext, nie im Chat (I38) */
    credentialsEncrypted: text('credentials_encrypted'),
    tokenExpiresAt: ts('token_expires_at'),
    connectedBy: uuid('connected_by'),
    connectedAt: ts('connected_at'),
    lastSuccessAt: ts('last_success_at'),
    lastError: jsonb('last_error').$type<{ code: string; message: string; at: string } | null>(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disconnectedAt: ts('disconnected_at'),
  },
  (t) => [index('integration_connections_tenant_idx').on(t.tenantId, t.provider)],
);

export const integrationResources = pgTable(
  'integration_resources',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
    resourceType: text('resource_type')
      .$type<'meta_ad_account' | 'meta_page' | 'instagram_account' | 'google_customer' | 'waba' | 'wa_phone_number' | 'calendar' | 'crm_pipeline'>()
      .notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    currency: text('currency'),
    timezone: text('timezone'),
    selected: integer('selected').notNull().default(0),
    capabilities: jsonb('capabilities').$type<Record<string, boolean | string>>().notNull().default({}),
    paymentStatus: text('payment_status').$type<'ok' | 'missing' | 'failed' | 'unknown'>().notNull().default('unknown'),
    verificationStatus: text('verification_status').$type<'verified' | 'pending' | 'missing' | 'unknown'>().notNull().default('unknown'),
    permissionsOk: integer('permissions_ok').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('integration_resources_uq').on(t.connectionId, t.resourceType, t.externalId)],
);

export const syncRuns = pgTable(
  'sync_runs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
    kind: text('kind').$type<'metrics' | 'leads' | 'status' | 'crm' | 'calendar' | 'templates'>().notNull(),
    trigger: text('trigger').$type<'webhook' | 'schedule' | 'manual' | 'reconcile'>().notNull(),
    status: text('status').$type<'running' | 'succeeded' | 'partial' | 'failed'>().notNull().default('running'),
    stats: jsonb('stats').$type<Record<string, number>>().notNull().default({}),
    error: text('error'),
    startedAt: ts('started_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('sync_runs_connection_idx').on(t.connectionId, t.startedAt)],
);

/** Verbindungsprotokoll: verständliche Fehlerdetails ohne Geheimnisse (I07, I35). */
export const integrationLogs = pgTable(
  'integration_logs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id'),
    provider: text('provider').notNull(),
    level: text('level').$type<'info' | 'warn' | 'error'>().notNull(),
    action: text('action').notNull(),
    status: text('status').$type<'success' | 'failure' | 'info'>().notNull(),
    message: text('message').notNull(),
    actorType: text('actor_type').$type<'user' | 'ai' | 'system'>().notNull(),
    refType: text('ref_type'),
    refId: text('ref_id'),
    createdAt: createdAt(),
  },
  (t) => [index('integration_logs_tenant_idx').on(t.tenantId, t.createdAt)],
);

/** Feld- und Statuszuordnung, führendes System je Feld, Konfliktregel (I24, I25, LC35). */
export const fieldMappings = pgTable('field_mappings', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
  object: text('object').$type<'contact' | 'deal' | 'appointment'>().notNull(),
  direction: text('direction').$type<'to_external' | 'from_external' | 'bidirectional'>().notNull(),
  mappings: jsonb('mappings').$type<{ source: string; target: string; required: boolean; leading: 'okun' | 'external' }[]>().notNull().default([]),
  statusMapping: jsonb('status_mapping').$type<Record<string, string>>().notNull().default({}),
  conflictRule: text('conflict_rule').$type<'leading_system_wins' | 'newest_wins' | 'manual_review'>().notNull().default('manual_review'),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/** Allgemeine Synchronisierungs-, Benachrichtigungs- und Integrationsregeln je Mandant (I05, I29, I32). */
export const integrationSettings = pgTable('integration_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  /** Automatische Abgleiche (Wiederholung fehlgeschlagener CRM-Übertragungen, Vorlagenstatus) */
  autoSync: boolean('auto_sync').notNull().default(true),
  /** Handlungsbedarf (abgelaufene Rechte, fehlgeschlagene Synchronisierung) als Benachrichtigung melden */
  notifyOnError: boolean('notify_on_error').notNull().default(true),
  /** Ab diesem Datenalter gilt eine Verbindung als veraltet */
  staleAfterHours: integer('stale_after_hours').notNull().default(24),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * Tracking auf OKUN-Seiten und -Formularen (L04, L33, I22, API02): Meta-Pixel + Conversions API, Google-Tag (GA4 bzw.
 * Google Ads) – ausschließlich nach Einwilligung der Besucher. Der Conversions-API-Schlüssel liegt nur verschlüsselt vor.
 */
export const trackingSettings = pgTable('tracking_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  enabled: boolean('enabled').notNull().default(false),
  /** Meta-Pixel (Datensatz-ID) */
  metaPixelId: text('meta_pixel_id'),
  /** Zugriffsschlüssel der Conversions API aus dem Events Manager (verschlüsselt) */
  metaCapiTokenEncrypted: text('meta_capi_token_encrypted'),
  /** Test-Code aus dem Events Manager (Ereignisse erscheinen nur unter „Test-Ereignisse“) */
  metaTestEventCode: text('meta_test_event_code'),
  /** Google-Tag-ID (G-… für Google Analytics 4 bzw. AW-… für Google Ads) */
  googleTagId: text('google_tag_id'),
  /** Google-Ads-Conversion für Anfragen (AW-…/Label) */
  googleAdsSendTo: text('google_ads_send_to'),
  /** Steigt, wenn sich die eingesetzten Dienste ändern – Besucher werden dann erneut gefragt */
  consentVersion: integer('consent_version').notNull().default(1),
  lastCapiAt: ts('last_capi_at'),
  lastCapiError: jsonb('last_capi_error').$type<{ message: string; at: string } | null>(),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * Kundenlisten bei Werbeplattformen (Stufe 3 Retargeting): nur Personen mit ausdrücklicher Werbe-Einwilligung.
 * Eine Liste je Plattform und Unternehmen.
 */
export const customerLists = pgTable(
  'customer_lists',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    platform: text('platform').$type<'meta' | 'google'>().notNull(),
    connectionId: uuid('connection_id'),
    mode: text('mode').$type<'live' | 'sandbox'>().notNull(),
    /** Meta: Custom-Audience-ID */
    externalId: text('external_id'),
    name: text('name').notNull(),
    status: text('status').$type<'active' | 'error' | 'disabled'>().notNull().default('active'),
    /** Personen auf der Liste von neuen Neukunden-/Retargeting-Anzeigengruppen ausschließen */
    excludeFromAds: boolean('exclude_from_ads').notNull().default(true),
    memberCount: integer('member_count').notNull().default(0),
    lastSyncAt: ts('last_sync_at'),
    lastError: jsonb('last_error').$type<{ message: string; at: string } | null>(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('customer_lists_platform_uq').on(t.tenantId, t.platform)],
);

/**
 * Übertragene Personen je Liste. Gespeichert werden nur die Hashes (plattformspezifisch normalisiert) – nötig, um eine
 * Person nach Widerruf oder Löschung ihrer Kontaktdaten wieder zu entfernen. Die Zeile verschwindet mit der Entfernung.
 */
export const customerListMembers = pgTable(
  'customer_list_members',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    listId: uuid('list_id').notNull().references(() => customerLists.id),
    contactId: uuid('contact_id').notNull(),
    emailHash: text('email_hash'),
    phoneHash: text('phone_hash'),
    syncedAt: ts('synced_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('customer_list_members_uq').on(t.listId, t.contactId)],
);

/** Externe IDs und letzter Sync-Hash → keine Dubletten, keine Sync-Schleifen (API15). */
export const externalRefs = pgTable(
  'external_refs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
    objectType: text('object_type').notNull(),
    localId: uuid('local_id').notNull(),
    externalId: text('external_id').notNull(),
    lastSyncedHash: text('last_synced_hash'),
    lastDirection: text('last_direction').$type<'in' | 'out'>(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('external_refs_local_uq').on(t.connectionId, t.objectType, t.localId),
    uniqueIndex('external_refs_external_uq').on(t.connectionId, t.objectType, t.externalId),
  ],
);

/** Mandantengebundene API-Schlüssel mit Ablauf, Rotation und Widerruf (I33). Nur Hash gespeichert. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
    lastUsedAt: ts('last_used_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('api_keys_hash_uq').on(t.keyHash)],
);

export const webhookEndpoints = pgTable('webhook_endpoints', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull().default(''),
  url: text('url').notNull(),
  events: jsonb('events').$type<string[]>().notNull(),
  secretEncrypted: text('secret_encrypted').notNull(),
  status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    endpointId: uuid('endpoint_id').notNull().references(() => webhookEndpoints.id),
    eventType: text('event_type').notNull(),
    eventId: text('event_id').notNull(),
    status: text('status').$type<'pending' | 'delivered' | 'failed'>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    responseCode: integer('response_code'),
    nextRetryAt: ts('next_retry_at'),
    /** Nutzdaten bis zur endgültigen Zustellung; danach entfernt (Datensparsamkeit) */
    payload: jsonb('payload').$type<Record<string, unknown> | null>(),
    lastError: text('last_error'),
    deliveredAt: ts('delivered_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('webhook_deliveries_uq').on(t.endpointId, t.eventId), index('webhook_deliveries_pending_idx').on(t.status).where(sql`${t.status} = 'pending'`)],
);
