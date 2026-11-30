/**
 * Creative Studio (S01–S40): nicht destruktive Bearbeitung mit Original, Ebenen und Versionen.
 */
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Platform } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaigns, type CreativeIdea } from './campaigns.js';

export type CreativeFormat = '1:1' | '4:5' | '9:16' | '16:9' | '1.91:1';
export type CreativeType = 'image' | 'video' | 'carousel' | 'text';

export type CreativeShape = 'rect' | 'ellipse' | 'line' | 'frame';
export type CreativeIcon = 'check' | 'star' | 'arrow' | 'calendar' | 'pin' | 'heart' | 'phone' | 'bolt';

/** Strukturierte Ebene (Text, Logo, Preis, CTA, Form, Icon, Bild) – separat editierbar (S03, S24–S30). */
export interface CreativeLayer {
  id: string;
  kind: 'text' | 'logo' | 'price' | 'cta' | 'shape' | 'image' | 'icon';
  role?: 'headline' | 'subline' | 'body' | 'cta' | 'price' | 'badge';
  x: number; // relative Position 0..1
  y: number;
  w: number;
  h: number;
  rotation: number;
  locked: boolean;
  hidden: boolean;
  text?: string;
  shape?: CreativeShape;
  icon?: CreativeIcon;
  style?: {
    fontFamily?: string;
    fontSize?: number; // relativ zur Höhe (0..1)
    fontWeight?: number;
    color?: string;
    background?: string;
    align?: 'left' | 'center' | 'right';
    radius?: number;
    /** Formen: Füllung/Kontur, Konturstärke relativ zur Höhe */
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
    lineHeight?: number;
    letterSpacing?: number; // in em
  };
  assetId?: string;
}

/** Anpassung des Motivs (S25): Ausschnitt/Zoom und Bildwerte – das Original bleibt unverändert gespeichert. */
export interface CreativeBaseAdjust {
  zoom: number; // 1..3
  focusX: number; // 0..1
  focusY: number;
  brightness: number; // 0.5..1.5
  contrast: number;
  saturation: number; // 0..2
}

export interface CreativeCopy {
  headline: string;
  primaryText: string;
  description: string;
  cta: string;
  hooks: string[];
  keywords: string[];
}

export interface CreativeCheck {
  key: 'spelling' | 'branding' | 'brand_deviation' | 'claims' | 'policy' | 'resolution' | 'rights' | 'safe_area' | 'text_density' | 'contrast' | 'layout';
  status: 'pass' | 'warn' | 'fail' | 'not_checked';
  message: string;
  /** Einzelbefunde, z. B. Abweichungen vom Markenprofil (S27) */
  details?: string[];
}

/** Bewusste Bestätigung von Abweichungen vom Markenprofil für diese Version (S27). */
export interface CreativeBrandAck {
  at: string;
  by: string | null;
  items: string[];
}

export const creatives = pgTable(
  'creatives',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    name: text('name').notNull(),
    type: text('type').$type<CreativeType>().notNull(),
    format: text('format').$type<CreativeFormat>().notNull(),
    status: text('status').$type<'draft' | 'generating' | 'ready' | 'approved' | 'active' | 'archived' | 'failed'>().notNull().default('draft'),
    concept: text('concept').$type<'provocative' | 'problem' | 'comparison' | 'product' | 'result' | 'custom'>().notNull().default('custom'),
    conceptRationale: text('concept_rationale').notNull().default(''),
    platforms: jsonb('platforms').$type<Platform[]>().notNull().default([]),
    currentVersionId: uuid('current_version_id'),
    masterCreativeId: uuid('master_creative_id'),
    favorite: boolean('favorite').notNull().default(false),
    origin: text('origin').$type<'ai' | 'upload' | 'manual'>().notNull().default('ai'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('creatives_campaign_idx').on(t.tenantId, t.campaignId, t.status)],
);

export const creativeVersions = pgTable(
  'creative_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    creativeId: uuid('creative_id').notNull().references(() => creatives.id),
    versionNo: integer('version_no').notNull(),
    baseAssetId: uuid('base_asset_id'),
    renderAssetId: uuid('render_asset_id'),
    layers: jsonb('layers').$type<CreativeLayer[]>().notNull().default([]),
    baseAdjust: jsonb('base_adjust').$type<CreativeBaseAdjust | null>(),
    copy: jsonb('copy').$type<CreativeCopy>().notNull(),
    checks: jsonb('checks').$type<CreativeCheck[]>().notNull().default([]),
    note: text('note').notNull().default(''),
    isAutosave: boolean('is_autosave').notNull().default(false),
    brandAck: jsonb('brand_ack').$type<CreativeBrandAck | null>(),
    /** Entstehung per KI (Generierung/Anpassung); null bei Upload und manueller Bearbeitung */
    generation: jsonb('generation').$type<CreativeGenerationInfo | null>(),
    createdBy: uuid('created_by'),
    createdByType: text('created_by_type').$type<'user' | 'ai'>().notNull().default('user'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('creative_versions_uq').on(t.creativeId, t.versionNo)],
);

/** Texte, die die KI direkt ins Bild gesetzt hat (Gestaltung „fertiges Werbemotiv“) */
export interface CreativeImageText {
  headline: string;
  subline: string;
  cta: string;
}

/**
 * Wie eine Version entstanden ist (KI-Generierung oder KI-Anpassung): Gestaltung, Anweisung, verwendete Vorlagen.
 * „complete“: Text und Logo sind Teil des Bildes; „layers“: Motiv ohne Text, Texte als bearbeitbare Ebenen.
 */
export interface CreativeGenerationInfo {
  kind: 'generate' | 'refine';
  mode: 'complete' | 'layers';
  /** Idee bzw. Änderungswunsch des Nutzers */
  instruction: string;
  /** Vollständige Bildanweisung an das Bildmodell */
  imagePrompt: string;
  imageText: CreativeImageText | null;
  logoAssetId: string | null;
  referenceAssetIds: string[];
  model: string;
  sandbox: boolean;
}

export interface CreativeBrief {
  /** „refine“: bestehendes Creative per Anweisung anpassen (neue Version) */
  kind?: 'generate' | 'refine';
  /** Gestaltung; ältere Aufträge ohne Angabe: „layers“ */
  mode?: 'complete' | 'layers';
  /** Logo des Markenprofils als Vorlage ins Bild übernehmen (nur „complete“) */
  logoAssetId?: string | null;
  /** Markenfarben, Schriften und Tonalität vorgeben */
  useBrand?: boolean;
  /** Creative-Idee aus der Strategie (Momentaufnahme bei Auftragserstellung) */
  idea?: CreativeIdea | null;
  refine?: { creativeId: string; instruction: string } | null;
  goal: string;
  offer: string;
  audience: string;
  brand: string;
  concepts: string[];
  platform: Platform | 'all';
  type: CreativeType;
  format: CreativeFormat;
  language: string;
  variants: number;
  prompt: string;
  style?: string;
  tone?: string;
  textAmount?: 'low' | 'medium' | 'high';
  brandBinding?: 'strict' | 'flexible';
  quality?: 'premium' | 'fast';
  referenceAssetIds: string[];
  negative?: string;
  /** Beim ersten Lauf erzeugte Konzepte – Wiederholungen nutzen sie erneut (keine doppelten Textkosten) */
  generated?: { concept: string; rationale: string; headline: string; subline?: string; primaryText: string; description: string; cta: string; hooks: string[]; keywords: string[]; visual?: string; layout?: string; imagePrompt: string }[];
}

/** Asynchrone Generierungsaufträge mit Teilergebnissen und Retry ohne Doppelabbuchung (S19, S40). */
export const creativeGenerationJobs = pgTable(
  'creative_generation_jobs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    brief: jsonb('brief').$type<CreativeBrief>().notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').$type<'queued' | 'running' | 'partial' | 'completed' | 'failed' | 'cancelled'>().notNull().default('queued'),
    variantsRequested: integer('variants_requested').notNull(),
    variantsCompleted: integer('variants_completed').notNull().default(0),
    creativeIds: jsonb('creative_ids').$type<string[]>().notNull().default([]),
    /** Entstandene Versionen (Generierung: je Creative Version 1; Anpassung: die neue Version) – für den Verlauf */
    resultVersionIds: jsonb('result_version_ids').$type<string[]>().notNull().default([]),
    costReservationId: uuid('cost_reservation_id'),
    estimatedCostUsdMicros: integer('estimated_cost_usd_micros').notNull().default(0),
    error: text('error'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('creative_generation_jobs_campaign_idx').on(t.tenantId, t.campaignId)],
);
