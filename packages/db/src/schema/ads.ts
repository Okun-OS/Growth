/**
 * Anzeigenmanager & Publishing Engine (P01–P40): Anzeigenentwürfe, Freigaben, dauerhafte
 * Publishing-Aufträge je Plattform mit idempotenten Einzelschritten und Plattform-Metriken.
 */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Platform, PlatformStatus } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaignPlatforms, campaigns } from './campaigns.js';

export type AdFormat = 'meta_single_image' | 'meta_video' | 'meta_carousel' | 'google_rsa' | 'google_demand_gen' | 'google_pmax_asset_group';
export type AdDestination = 'meta_instant_form' | 'google_lead_form' | 'external_url' | 'landing_page';

export interface AdContent {
  headlines: string[];
  descriptions: string[];
  primaryText: string;
  cta: string;
  displayUrl?: string;
  keywords: { text: string; match: 'broad' | 'phrase' | 'exact' }[];
  negativeKeywords: string[];
}

export const ads = pgTable(
  'ads',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    campaignPlatformId: uuid('campaign_platform_id').references(() => campaignPlatforms.id),
    platform: text('platform').$type<Platform>().notNull(),
    name: text('name').notNull(),
    format: text('format').$type<AdFormat>().notNull(),
    status: text('status').$type<PlatformStatus | 'ready' | 'archived'>().notNull().default('draft'),
    creativeVersionIds: jsonb('creative_version_ids').$type<string[]>().notNull().default([]),
    content: jsonb('content').$type<AdContent>().notNull(),
    destination: text('destination').$type<AdDestination>(),
    destinationRef: text('destination_ref'),
    destinationUrl: text('destination_url'),
    targeting: jsonb('targeting').$type<Record<string, unknown>>().notNull().default({}),
    /** Entwurfsrevision; die Freigabe bindet an eine konkrete Revision (P28) */
    revision: integer('revision').notNull().default(1),
    publishedRevision: integer('published_revision'),
    externalIds: jsonb('external_ids').$type<Record<string, string>>().notNull().default({}),
    reviewStatus: text('review_status'),
    statusConfirmedAt: ts('status_confirmed_at'),
    /** Extern erkannte Änderung – keine stille Überschreibung (P34) */
    externalChangeDetected: boolean('external_change_detected').notNull().default(false),
    lastSyncedAt: ts('last_synced_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('ads_campaign_idx').on(t.tenantId, t.campaignId, t.platform)],
);

/**
 * Freigegebene Veröffentlichung (E19, P28, P29): an Rolle und unveränderte Entwurfsversion gebunden.
 * Ein zentraler Button erzeugt genau einen Request; der Idempotenzschlüssel verhindert Doppelauslösung.
 */
export const publishRequests = pgTable(
  'publish_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    approvalId: uuid('approval_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    platforms: jsonb('platforms').$type<Platform[]>().notNull(),
    status: text('status').$type<'queued' | 'running' | 'completed' | 'partially_completed' | 'failed'>().notNull().default('queued'),
    requestedBy: uuid('requested_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('publish_requests_idem_uq').on(t.tenantId, t.idempotencyKey)],
);

export interface PublishStep {
  key: string; // z. B. 'campaign', 'adset', 'creative:<id>', 'ad:<id>', 'form'
  status: 'pending' | 'done' | 'failed' | 'skipped';
  externalId?: string;
  error?: string;
  at?: string;
}

/** Dauerhafter Auftrag je Plattform – erfolgreiche Teile werden bei Retry nicht erneut gesendet (P31). */
export const publishJobs = pgTable(
  'publish_jobs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    publishRequestId: uuid('publish_request_id').notNull().references(() => publishRequests.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    platform: text('platform').$type<Platform>().notNull(),
    mode: text('mode').$type<'live' | 'sandbox'>().notNull(),
    status: text('status').$type<'queued' | 'submitting' | 'submitted' | 'in_review' | 'active' | 'rejected' | 'error' | 'reconciling' | 'blocked'>().notNull().default('queued'),
    steps: jsonb('steps').$type<PublishStep[]>().notNull().default([]),
    attempt: integer('attempt').notNull().default(0),
    lastError: jsonb('last_error').$type<{ code: string; message: string; retryable: boolean } | null>(),
    blockers: jsonb('blockers').$type<{ code: string; message: string; fixPath?: string }[]>().notNull().default([]),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('publish_jobs_uq').on(t.publishRequestId, t.platform)],
);

/** Tageswerte je Anzeige/Plattformkampagne aus den Plattform-APIs (A01, P36). Fehlende Tage = keine Daten, nicht 0. */
export const platformMetricsDaily = pgTable(
  'platform_metrics_daily',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    platform: text('platform').$type<Platform>().notNull(),
    adId: uuid('ad_id'),
    /** Anzeigengruppe: Neukunden (Standard) bzw. Retargeting – Summen über alle Zeilen bleiben die Kampagnenwerte */
    segment: text('segment').$type<'prospecting' | 'retargeting'>().notNull().default('prospecting'),
    date: date('date').notNull(),
    impressions: bigint('impressions', { mode: 'number' }).notNull().default(0),
    clicks: bigint('clicks', { mode: 'number' }).notNull().default(0),
    spendCents: bigint('spend_cents', { mode: 'number' }).notNull().default(0),
    platformLeads: integer('platform_leads'),
    videoViews: bigint('video_views', { mode: 'number' }),
    currency: text('currency').notNull().default('EUR'),
    source: text('source').$type<'api' | 'sandbox' | 'import'>().notNull(),
    isPartial: boolean('is_partial').notNull().default(false),
    syncedAt: ts('synced_at').notNull().defaultNow(),
  },
  (t) => [
    unique('platform_metrics_daily_uq').on(t.tenantId, t.campaignId, t.platform, t.adId, t.segment, t.date).nullsNotDistinct(),
    check('platform_metrics_segment_ck', sql`${t.segment} in ('prospecting','retargeting')`),
    index('platform_metrics_daily_date_idx').on(t.tenantId, t.date),
    check('platform_metrics_nonneg_ck', sql`${t.impressions} >= 0 and ${t.clicks} >= 0 and ${t.spendCents} >= 0`),
  ],
);
