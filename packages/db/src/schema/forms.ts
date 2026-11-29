/**
 * Leadformular- & Quiz-Builder (F01–F36): ein Entwurf, plattformspezifische veröffentlichte Versionen.
 */
import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';
import { campaigns } from './campaigns.js';

import type { FormDefinition, FormQuestion, FormStep, FormRule, FormOption, FormQuestionType, FormContactField } from '@okun/shared';

export type { FormDefinition, FormQuestion, FormStep, FormRule, FormOption };
export type QuestionType = FormQuestionType;
export type ContactField = FormContactField;

export const forms = pgTable(
  'forms',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
    name: text('name').notNull(),
    type: text('type').$type<'contact' | 'quiz' | 'appointment'>().notNull(),
    /** native: Meta-Sofortformular/Google-Lead-Formular (Anzeigenmanager); web: OKUN-Webformular (Builder) */
    channel: text('channel').$type<'native' | 'web'>().notNull().default('web'),
    status: text('status').$type<'draft' | 'publishing' | 'ready' | 'error' | 'archived'>().notNull().default('draft'),
    draft: jsonb('draft').$type<FormDefinition>().notNull(),
    revision: integer('revision').notNull().default(1),
    latestVersionNo: integer('latest_version_no').notNull().default(0),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: ts('archived_at'),
  },
  (t) => [index('forms_campaign_idx').on(t.tenantId, t.campaignId, t.channel)],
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
