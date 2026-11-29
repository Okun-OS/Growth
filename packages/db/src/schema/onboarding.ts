/**
 * Kunden-Onboarding (O01–O40): Fortschritt wird aus bestätigten Daten abgeleitet;
 * hier werden nur Modus, explizit übersprungene Schritte und Zeitstempel gespeichert.
 */
import { jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';

export const onboardingProgress = pgTable('onboarding_progress', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().unique().references(() => tenants.id),
  mode: text('mode').$type<'guided' | 'self'>().notNull().default('guided'),
  skippedSteps: jsonb('skipped_steps').$type<string[]>().notNull().default([]),
  completedAt: ts('completed_at'),
  dismissedAt: ts('dismissed_at'),
  updatedAt: updatedAt(),
});
