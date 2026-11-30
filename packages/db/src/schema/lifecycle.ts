/**
 * Lebenszyklus eines Kundenkontos (SA39, U39): Komplettexport der Unternehmensdaten und Kontoschließung.
 * Die Exportdatei liegt im privaten Speicher und wird nach Ablauf des Download-Fensters gelöscht.
 */
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ClosureReason, ClosureStatus } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';

export interface TenantExportCounts {
  tables: Record<string, number>;
  files: { included: number; skipped: number; bytes: number };
}

export const tenantExports = pgTable(
  'tenant_exports',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    requestedBy: uuid('requested_by'),
    status: text('status').$type<'queued' | 'running' | 'ready' | 'failed'>().notNull().default('queued'),
    includeFiles: boolean('include_files').notNull().default(true),
    /** Privater Speicherschlüssel der ZIP-Datei; nach Ablauf `purged/…` */
    storageKey: text('storage_key'),
    sizeBytes: integer('size_bytes'),
    counts: jsonb('counts').$type<TenantExportCounts>(),
    error: text('error'),
    createdAt: createdAt(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    expiresAt: ts('expires_at'),
    downloadCount: integer('download_count').notNull().default(0),
    lastDownloadedAt: ts('last_downloaded_at'),
  },
  (t) => [index('tenant_exports_tenant_idx').on(t.tenantId, t.createdAt)],
);

export interface TenantClosureResult {
  /** Beim Schließen gestoppte bzw. getrennte Objekte */
  stopped?: Record<string, number>;
  /** Beim endgültigen Löschen entfernte Datensätze je Bereich */
  purged?: Record<string, number>;
  /** Aus Nachweisgründen aufbewahrte Datensätze je Bereich */
  retained?: Record<string, number>;
  manualFollowUps?: { system: string; detail: string }[];
  error?: string;
}

/**
 * Kontoschließung (SA39): Antrag durch die Inhaberin bzw. den Inhaber, Ausführung durch OKUN (Vertragsbedingungen sind
 * kommerziell offen und werden manuell geprüft), Sperre und Löschung nach der Karenzzeit. Der Datensatz bleibt als
 * Nachweis erhalten.
 */
export const tenantClosures = pgTable(
  'tenant_closures',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    status: text('status').$type<ClosureStatus>().notNull().default('requested'),
    reason: text('reason').$type<ClosureReason>().notNull(),
    comment: text('comment').notNull().default(''),
    requestedBy: uuid('requested_by'),
    requestedAt: createdAt(),
    decidedByStaffId: uuid('decided_by_staff_id'),
    decidedAt: ts('decided_at'),
    /** Begründung von OKUN (bei „nicht ausgeführt“ für den Kunden sichtbar) */
    decisionNote: text('decision_note').notNull().default(''),
    closedAt: ts('closed_at'),
    purgeAfter: ts('purge_after'),
    purgedAt: ts('purged_at'),
    result: jsonb('result').$type<TenantClosureResult>().notNull().default({}),
    updatedAt: updatedAt(),
  },
  (t) => [index('tenant_closures_tenant_idx').on(t.tenantId, t.requestedAt), uniqueIndex('tenant_closures_open_uq').on(t.tenantId).where(sql`${t.status} in ('requested','closed')`)],
);
