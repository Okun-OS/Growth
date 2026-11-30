/**
 * Lebenszyklus eines Kundenkontos (SA39, U39): Komplettexport der Unternehmensdaten.
 * Die Exportdatei liegt im privaten Speicher und wird nach Ablauf des Download-Fensters gelöscht.
 */
import { boolean, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts } from './_helpers.js';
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
