/**
 * Leadformular- & Quiz-Builder (F01–F36): ein Entwurf, plattformspezifische veröffentlichte Versionen.
 */
import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaigns } from './campaigns.js';

export type QuestionType = 'single_choice' | 'multi_choice' | 'short_text' | 'long_text' | 'number' | 'date' | 'contact';
export type ContactField = 'first_name' | 'last_name' | 'full_name' | 'email' | 'phone' | 'company' | 'job_title' | 'city' | 'zip';

export interface FormOption {
  id: string;
  label: string;
  points: number;
  imageAssetId?: string;
}

export interface FormQuestion {
  id: string;
  type: QuestionType;
  label: string;
  description?: string;
  required: boolean;
  options: FormOption[];
  contactField?: ContactField;
  /** Schlüssel, unter dem die Antwort in Lead/Setter übernommen wird (WA15: nicht doppelt fragen) */
  key: string;
}

export interface FormStep {
  id: string;
  kind: 'intro' | 'questions' | 'contact' | 'end';
  title: string;
  description?: string;
  imageAssetId?: string;
  questions: FormQuestion[];
  ctaLabel?: string;
}

export interface FormRule {
  id: string;
  /** Wenn Antwort auf questionId eine der optionIds enthält … */
  when: { questionId: string; optionIds: string[] };
  /** … dann zu Schritt springen bzw. Endseite wählen */
  then: { action: 'goto_step' | 'end'; targetStepId?: string; endKey?: 'qualified' | 'not_qualified' | 'default' };
}

export interface FormDefinition {
  steps: FormStep[];
  rules: FormRule[];
  scoring: { qualifiedThreshold: number; maxScore: number };
  endings: { key: 'qualified' | 'not_qualified' | 'default'; title: string; text: string; ctaLabel?: string; ctaUrl?: string; bookingEnabled?: boolean }[];
  design: { primaryColor: string; logoAssetId?: string; backgroundAssetId?: string; fontFamily: string; theme: 'dark' | 'light' };
  settings: {
    language: string;
    privacyUrl: string;
    consentText: string;
    whatsappOptInText: string;
    whatsappOptInEnabled: boolean;
    ownerUserId?: string;
  };
}

export const forms = pgTable(
  'forms',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    name: text('name').notNull(),
    type: text('type').$type<'contact' | 'quiz' | 'appointment'>().notNull(),
    status: text('status').$type<'draft' | 'publishing' | 'ready' | 'error' | 'archived'>().notNull().default('draft'),
    draft: jsonb('draft').$type<FormDefinition>().notNull(),
    revision: integer('revision').notNull().default(1),
    latestVersionNo: integer('latest_version_no').notNull().default(0),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('forms_campaign_idx').on(t.tenantId, t.campaignId)],
);

export const formVersions = pgTable(
  'form_versions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    formId: uuid('form_id').notNull().references(() => forms.id),
    versionNo: integer('version_no').notNull(),
    definition: jsonb('definition').$type<FormDefinition>().notNull(),
    note: text('note').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('form_versions_uq').on(t.formId, t.versionNo)],
);

/** Plattformspezifische Veröffentlichung einer Formularversion (F29, F30). */
export const formPublications = pgTable(
  'form_publications',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    formId: uuid('form_id').notNull().references(() => forms.id),
    formVersionId: uuid('form_version_id').notNull().references(() => formVersions.id),
    target: text('target').$type<'meta_native' | 'google_native' | 'okun_web'>().notNull(),
    connectionId: uuid('connection_id'),
    externalId: text('external_id'),
    status: text('status').$type<'transferring' | 'ready' | 'error' | 'archived'>().notNull(),
    compatibility: jsonb('compatibility').$type<{ ok: boolean; issues: { code: string; message: string; alternative?: string }[] }>().notNull(),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('form_publications_uq').on(t.formVersionId, t.target)],
);

export const formTemplates = pgTable('form_templates', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  goal: text('goal').notNull().default(''),
  industry: text('industry').notNull().default(''),
  definition: jsonb('definition').$type<FormDefinition>().notNull(),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});
