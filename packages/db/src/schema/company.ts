/**
 * Unternehmensprofil, Angebote, Zielgruppen, Marke, Assets und Wissensbasis (U01–U40, S37, O17–O23).
 */
import { sql, type SQL } from 'drizzle-orm';
import { customType, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, boolean } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

/** Strukturierte Aussage mit Bestätigungsstatus – unbestätigte Angaben werden markiert (U16, O23). */
export interface Claim {
  id: string;
  title: string;
  text: string;
  confirmed: boolean;
  source?: string;
}

export const companyProfiles = pgTable('company_profiles', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  legalName: text('legal_name').notNull().default(''),
  legalForm: text('legal_form').notNull().default(''),
  industry: text('industry').notNull().default(''),
  website: text('website').notNull().default(''),
  location: text('location').notNull().default(''),
  sizeRange: text('size_range').notNull().default(''),
  contactEmail: text('contact_email').notNull().default(''),
  contactPhone: text('contact_phone').notNull().default(''),
  responsiblePerson: text('responsible_person').notNull().default(''),
  description: text('description').notNull().default(''),
  usps: jsonb('usps').$type<Claim[]>().notNull().default([]),
  references: jsonb('references').$type<Claim[]>().notNull().default([]),
  /** Feldweise Bestätigung: welche Angaben vom Kunden bestätigt sind (U08, U16). */
  confirmedFields: jsonb('confirmed_fields').$type<string[]>().notNull().default([]),
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: updatedAt(),
});

export const companyProfileVersions = pgTable(
  'company_profile_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    changedBy: uuid('changed_by'),
    changedByType: text('changed_by_type').$type<'user' | 'ai' | 'import'>().notNull().default('user'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('company_profile_versions_uq').on(t.tenantId, t.version)],
);

export const offers = pgTable(
  'offers',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    services: jsonb('services').$type<string[]>().notNull().default([]),
    benefits: jsonb('benefits').$type<string[]>().notNull().default([]),
    priceText: text('price_text').notNull().default(''),
    conditions: text('conditions').notNull().default(''),
    targetAudienceText: text('target_audience_text').notNull().default(''),
    exclusions: text('exclusions').notNull().default(''),
    sellingPoints: jsonb('selling_points').$type<string[]>().notNull().default([]),
    proofs: jsonb('proofs').$type<Claim[]>().notNull().default([]),
    status: text('status').$type<'draft' | 'active' | 'archived'>().notNull().default('draft'),
    source: text('source').$type<'manual' | 'ai' | 'website' | 'document' | 'import'>().notNull().default('manual'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('offers_tenant_idx').on(t.tenantId, t.status)],
);

export const offerVersions = pgTable(
  'offer_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    offerId: uuid('offer_id').notNull().references(() => offers.id),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    changedBy: uuid('changed_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('offer_versions_uq').on(t.offerId, t.version)],
);

export const personas = pgTable(
  'personas',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    offerId: uuid('offer_id').references(() => offers.id),
    name: text('name').notNull(),
    industry: text('industry').notNull().default(''),
    companySize: text('company_size').notNull().default(''),
    role: text('role').notNull().default(''),
    region: text('region').notNull().default(''),
    needs: text('needs').notNull().default(''),
    motivations: text('motivations').notNull().default(''),
    exclusions: text('exclusions').notNull().default(''),
    status: text('status').$type<'draft' | 'confirmed' | 'archived'>().notNull().default('draft'),
    source: text('source').$type<'manual' | 'ai'>().notNull().default('manual'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('personas_tenant_idx').on(t.tenantId)],
);

/** Qualifizierungsvorgaben je Angebot – wiederverwendet in Formular und Setter (U22). */
export const qualificationProfiles = pgTable(
  'qualification_profiles',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    offerId: uuid('offer_id').references(() => offers.id),
    name: text('name').notNull(),
    minRequirements: jsonb('min_requirements').$type<{ key: string; label: string }[]>().notNull().default([]),
    scoring: jsonb('scoring').$type<{ criterion: string; points: number }[]>().notNull().default([]),
    exclusions: jsonb('exclusions').$type<string[]>().notNull().default([]),
    qualifiedThreshold: integer('qualified_threshold').notNull().default(50),
    handover: jsonb('handover').$type<{ to: 'crm' | 'setter' | 'booking' | 'sales'; note?: string }>().notNull().default({ to: 'sales' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('qualification_profiles_tenant_idx').on(t.tenantId)],
);

export interface BrandRule {
  id: string;
  text: string;
  binding: boolean;
}

export const brandProfiles = pgTable('brand_profiles', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  colors: jsonb('colors').$type<{ name: string; hex: string; role: 'primary' | 'secondary' | 'accent' | 'background' | 'text' }[]>().notNull().default([]),
  fonts: jsonb('fonts').$type<{ family: string; role: 'heading' | 'body'; licensed: boolean }[]>().notNull().default([]),
  logoAssetIds: jsonb('logo_asset_ids').$type<string[]>().notNull().default([]),
  tone: text('tone').notNull().default(''),
  rules: jsonb('rules').$type<BrandRule[]>().notNull().default([]),
  logoMinClearancePx: integer('logo_min_clearance_px').notNull().default(16),
  status: text('status').$type<'draft' | 'confirmed'>().notNull().default('draft'),
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * Medien und Dateien (Uploads, KI-Bilder, Logos, Dokumente). Originale bleiben erhalten (S14, S25, U23).
 * Speicherung privat; Zugriff nur über signierte, mandantengebundene URLs.
 */
export const assets = pgTable(
  'assets',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    kind: text('kind').$type<'logo' | 'image' | 'video' | 'document' | 'audio' | 'reference' | 'render'>().notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    sha256: text('sha256').notNull(),
    originalFilename: text('original_filename').notNull().default(''),
    purpose: text('purpose').$type<'unchanged' | 'background' | 'template' | 'style_reference' | 'product' | 'brand' | 'knowledge' | 'lead_attachment' | 'transcription'>().notNull().default('unchanged'),
    rightsStatus: text('rights_status').$type<'owned' | 'licensed' | 'ai_generated' | 'unknown'>().notNull().default('unknown'),
    rightsNote: text('rights_note').notNull().default(''),
    source: text('source').$type<'upload' | 'ai' | 'import' | 'render'>().notNull().default('upload'),
    scanStatus: text('scan_status').$type<'pending' | 'clean' | 'rejected' | 'not_scanned'>().notNull().default('not_scanned'),
    isPublic: boolean('is_public').notNull().default(false),
    altText: text('alt_text').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    archivedAt: ts('archived_at'),
    purgeAt: ts('purge_at'),
  },
  (t) => [index('assets_tenant_campaign_idx').on(t.tenantId, t.campaignId), index('assets_sha_idx').on(t.tenantId, t.sha256)],
);

export const knowledgeCategories = pgTable(
  'knowledge_categories',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    systemKey: text('system_key'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('knowledge_categories_uq').on(t.tenantId, t.name)],
);

/** Wissenseintrag mit Quelle, Version, Gültigkeit und Status (U26–U28, WA17). */
export const knowledgeEntries = pgTable(
  'knowledge_entries',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    categoryId: uuid('category_id').references(() => knowledgeCategories.id),
    campaignId: uuid('campaign_id'),
    offerId: uuid('offer_id').references(() => offers.id),
    title: text('title').notNull(),
    body: text('body').notNull(),
    status: text('status').$type<'draft' | 'confirmed' | 'outdated' | 'archived'>().notNull().default('draft'),
    sourceType: text('source_type').$type<'manual' | 'website' | 'document' | 'ai' | 'import' | 'conversation'>().notNull().default('manual'),
    sourceRef: text('source_ref'),
    sourceUrl: text('source_url'),
    retrievedAt: ts('retrieved_at'),
    validFrom: ts('valid_from'),
    validUntil: ts('valid_until'),
    lastReviewedAt: ts('last_reviewed_at'),
    ownerUserId: uuid('owner_user_id'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('knowledge_entries_tenant_idx').on(t.tenantId, t.status)],
);

/** Segmentierte Wissensabschnitte für die quellengebundene Suche (Volltext; pgvector optional). */
export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    entryId: uuid('entry_id').notNull().references(() => knowledgeEntries.id, { onDelete: 'cascade' }),
    entryVersion: integer('entry_version').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    searchVector: tsvector('search_vector').generatedAlwaysAs((): SQL => sql`to_tsvector('german', ${knowledgeChunks.content})`),
    createdAt: createdAt(),
  },
  (t) => [index('knowledge_chunks_entry_idx').on(t.entryId), index('knowledge_chunks_search_idx').using('gin', t.searchVector)],
);

/** KI-Rollen (Strategie, Creatives, Setter) mit Tonalität und Grenzen (U30–U34). */
export const aiProfiles = pgTable(
  'ai_profiles',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    role: text('role').$type<'strategy' | 'creative' | 'setter'>().notNull(),
    name: text('name').notNull(),
    tone: jsonb('tone')
      .$type<{ address: 'du' | 'sie'; language: string; style: string; length: 'short' | 'medium' | 'long'; emoji: 'none' | 'sparse' | 'normal'; terms: string[] }>()
      .notNull()
      .default({ address: 'du', language: 'de', style: 'professionell', length: 'medium', emoji: 'sparse', terms: [] }),
    instructions: text('instructions').notNull().default(''),
    boundaries: jsonb('boundaries').$type<string[]>().notNull().default([]),
    status: text('status').$type<'draft' | 'active'>().notNull().default('draft'),
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ai_profiles_role_uq').on(t.tenantId, t.role)],
);

/** Kontextabhängige Marketingerkenntnisse – keine universellen Regeln (U35, F07). */
export const marketingLearnings = pgTable(
  'marketing_learnings',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id'),
    offerId: uuid('offer_id'),
    dimension: text('dimension').$type<'creative' | 'audience' | 'platform' | 'conversion_path' | 'form' | 'landing_page' | 'setter'>().notNull(),
    observation: text('observation').notNull(),
    metric: text('metric').notNull(),
    sampleSize: integer('sample_size').notNull(),
    periodStart: ts('period_start').notNull(),
    periodEnd: ts('period_end').notNull(),
    dataQuality: text('data_quality').$type<'high' | 'medium' | 'low'>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('marketing_learnings_tenant_idx').on(t.tenantId)],
);
