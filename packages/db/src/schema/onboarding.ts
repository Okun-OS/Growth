/**
 * Kunden-Onboarding (O01–O40): Fortschritt wird aus bestätigten Daten abgeleitet;
 * hier werden nur Modus, explizit übersprungene Schritte und Zeitstempel gespeichert.
 */
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';

export const onboardingProgress = pgTable('onboarding_progress', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().unique().references(() => tenants.id),
  mode: text('mode').$type<'guided' | 'self'>().notNull().default('guided'),
  skippedSteps: jsonb('skipped_steps').$type<string[]>().notNull().default([]),
  completedAt: ts('completed_at'),
  dismissedAt: ts('dismissed_at'),
  /** O40: erster Abschluss je Schritt (nur Schritt-Schlüssel und Zeitpunkt – keine Inhalte, Freitexte oder Zugangsdaten) */
  stepTimes: jsonb('step_times').$type<Partial<Record<string, string>>>().notNull().default({}),
  /** Zeitpunkt des zuletzt neu abgeschlossenen Schritts (Grundlage für Abbruchstellen) */
  lastProgressAt: ts('last_progress_at'),
  updatedAt: updatedAt(),
});

/**
 * Demo-Anfragen (Zugang vor dem ersten Produktzugriff): Kontakt und Wunschzeiten des Kunden; OKUN stimmt den Termin ab
 * und schaltet den Zugang nach der Demo im Superadmin frei.
 */
export const demoRequests = pgTable(
  'demo_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    requestedBy: uuid('requested_by').references(() => users.id),
    contactName: text('contact_name').notNull(),
    phone: text('phone'),
    preferredTimes: text('preferred_times').notNull().default(''),
    message: text('message').notNull().default(''),
    status: text('status').$type<'requested' | 'scheduled' | 'completed' | 'cancelled'>().notNull().default('requested'),
    scheduledFor: ts('scheduled_for'),
    staffNote: text('staff_note').notNull().default(''),
    handledBy: uuid('handled_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('demo_requests_tenant_idx').on(t.tenantId, t.createdAt), check('demo_requests_status_ck', sql`${t.status} in ('requested','scheduled','completed','cancelled')`)],
);
