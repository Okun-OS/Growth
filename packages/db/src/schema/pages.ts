/**
 * KI-Landingpage-Builder (L01–L40): strukturierter Komponenten-Renderer statt KI-Code,
 * stabile URLs, Versionen/Rollback, eigene Domains, Funnel-Ereignisse (A05–A07).
 */
import { sql } from 'drizzle-orm';
import { bigserial, boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaigns } from './campaigns.js';

export type PageSectionKind = 'hero' | 'benefits' | 'process' | 'testimonials' | 'faq' | 'cta' | 'form' | 'text' | 'image' | 'video' | 'footer' | 'booking';

export interface PageSection {
  id: string;
  kind: PageSectionKind;
  hidden?: { desktop?: boolean; mobile?: boolean };
  props: Record<string, unknown>;
}

export interface PageDocument {
  sections: PageSection[];
  theme: {
    primaryColor: string;
    background: 'dark' | 'light';
    fontFamily: string;
    radius: number;
    logoAssetId?: string;
  };
  meta: { title: string; description: string; indexable: boolean; language: string };
  legal: { imprintUrl: string; privacyUrl: string };
  tracking: { metaPixelId?: string; googleTagId?: string; consentRequired: boolean };
}

export const landingPages = pgTable(
  'landing_pages',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    name: text('name').notNull(),
    pageType: text('page_type').$type<'landing' | 'quiz' | 'appointment' | 'thank_you'>().notNull(),
    /** Mandantenbezogener, stabiler Slug – bleibt bei Aktualisierungen gleich (L31) */
    slug: text('slug').notNull(),
    status: text('status').$type<'draft' | 'published' | 'unpublished' | 'archived'>().notNull().default('draft'),
    draft: jsonb('draft').$type<PageDocument>().notNull(),
    revision: integer('revision').notNull().default(1),
    publishedVersionId: uuid('published_version_id'),
    latestVersionNo: integer('latest_version_no').notNull().default(0),
    domainId: uuid('domain_id'),
    linkedFormId: uuid('linked_form_id'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [uniqueIndex('landing_pages_slug_uq').on(t.tenantId, t.slug), index('landing_pages_campaign_idx').on(t.tenantId, t.campaignId)],
);

export const landingPageVersions = pgTable(
  'landing_page_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    pageId: uuid('page_id').notNull().references(() => landingPages.id),
    versionNo: integer('version_no').notNull(),
    document: jsonb('document').$type<PageDocument>().notNull(),
    formVersionId: uuid('form_version_id'),
    note: text('note').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    publishedAt: ts('published_at'),
  },
  (t) => [uniqueIndex('landing_page_versions_uq').on(t.pageId, t.versionNo)],
);

/** Kundendomains mit DNS-Verifizierung und Zertifikatsstatus (L31, API13). */
export const domains = pgTable(
  'domains',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    hostname: citext('hostname').notNull(),
    status: text('status').$type<'pending_verification' | 'verified' | 'active' | 'error' | 'removed'>().notNull().default('pending_verification'),
    verificationToken: text('verification_token').notNull(),
    certStatus: text('cert_status').$type<'none' | 'pending' | 'active' | 'error'>().notNull().default('none'),
    providerRef: text('provider_ref'),
    lastCheckedAt: ts('last_checked_at'),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('domains_hostname_uq').on(t.hostname).where(sql`${t.status} <> 'removed'`)],
);

/**
 * Funnel-Ereignisse eigener Seiten/Formulare (A05–A07, L33, L36, F32).
 * Pseudonyme Sitzungs-ID, keine Eingabetexte, Testereignisse markiert, Event-ID dedupliziert.
 */
export const funnelEvents = pgTable(
  'funnel_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    pageId: uuid('page_id'),
    pageVersionId: uuid('page_version_id'),
    formId: uuid('form_id'),
    formVersionId: uuid('form_version_id'),
    eventId: text('event_id').notNull(),
    sessionId: text('session_id').notNull(),
    eventType: text('event_type')
      .$type<'page_view' | 'cta_click' | 'quiz_start' | 'step_view' | 'step_complete' | 'form_start' | 'form_submit' | 'form_error' | 'booking' | 'tech_error'>()
      .notNull(),
    stepKey: text('step_key'),
    deviceClass: text('device_class').$type<'mobile' | 'tablet' | 'desktop' | 'unknown'>().notNull().default('unknown'),
    source: jsonb('source').$type<{ utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; fbclid?: boolean; gclid?: boolean }>().notNull().default({}),
    consentState: text('consent_state').$type<'granted' | 'denied' | 'unknown'>().notNull().default('unknown'),
    isTest: boolean('is_test').notNull().default(false),
    loadMs: integer('load_ms'),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('funnel_events_event_uq').on(t.tenantId, t.eventId),
    index('funnel_events_page_idx').on(t.tenantId, t.pageId, t.occurredAt),
  ],
);
