/**
 * Komplettexport der Unternehmensdaten (SA39, U39). Hilfsmittel für Datenübertragbarkeit und Vertragsende –
 * keine pauschale DSGVO-Konformitätsgarantie.
 *
 *  - Angefordert über die Aktion `privacy.requestTenantExport` (nur Owner/Admin, nicht durch Growth AI).
 *  - Erstellt im Worker mit Mandantenkontext (RLS): Jede Mandantentabelle wird als JSON exportiert,
 *    Geheimnisse (Zugangsdaten, Schlüssel-Hashes, Einladungs-Token, Speicherpfade) werden ausgelassen.
 *  - Dateien (Bilder, Dokumente, Anhänge) optional im Ordner `dateien/`, begrenzt durch TENANT_EXPORT_MAX_FILE_MB.
 *  - Die ZIP-Datei liegt privat im Speicher, ist TENANT_EXPORT_DOWNLOAD_DAYS Tage herunterladbar und wird danach gelöscht.
 *    Jeder Download wird im Audit-Log protokolliert.
 */
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { and, desc, eq, gt, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assets, memberships, tenantExports, tenants, users, withTenant, type TenantExportCounts, type Tx } from '@okun/db';
import { formatDateTimeDe } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';

/** Technische Tabellen ohne Kundeninhalt (Warteschlange, Feature-Steuerung, Exportaufträge selbst). */
const SKIP_TABLES = new Set(['jobs', 'feature_flag_assignments', 'tenant_exports']);
/** Spalten mit Geheimnissen oder internen Speicherpfaden – nie im Export. */
const SECRET_COLUMN = /(secret|_encrypted$|^token_hash$|^key_hash$|password|^verification_token$|^storage_key$)/;
const PAGE = 2000;
const MAX_EXPORTS_PER_DAY = 3;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

function jsonReplacer(_key: string, value: unknown) {
  if (typeof value === 'bigint') return value.toString();
  if (value && typeof value === 'object' && (value as { type?: string }).type === 'Buffer' && Array.isArray((value as { data?: unknown }).data)) {
    return { base64: Buffer.from((value as { data: number[] }).data).toString('base64') };
  }
  return value;
}

const safeName = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^[._]+/, '')
    .slice(0, 80) || 'datei';

/** Streamt Einträge in eine ZIP-Datei im Speicher (Deflate für Text, unverändert für bereits komprimierte Medien). */
class ZipWriter {
  private chunks: Uint8Array[] = [];
  private error: Error | null = null;
  private zip = new Zip((err, data) => {
    if (err) this.error = err;
    else this.chunks.push(data);
  });

  text(name: string, content: string) {
    const f = new ZipDeflate(name, { level: 6 });
    this.zip.add(f);
    f.push(strToU8(content), true);
  }

  stream(name: string) {
    const f = new ZipDeflate(name, { level: 6 });
    this.zip.add(f);
    return { push: (s: string) => f.push(strToU8(s)), end: () => f.push(new Uint8Array(0), true) };
  }

  binary(name: string, data: Uint8Array, compress: boolean) {
    const f = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    this.zip.add(f);
    f.push(data, true);
  }

  finish(): Buffer {
    this.zip.end();
    if (this.error) throw this.error;
    return Buffer.concat(this.chunks);
  }
}

interface TableInfo {
  name: string;
  file: string;
  rows: number;
  omittedColumns: string[];
}

/** Liest alle Mandantentabellen, die die Anwendung lesen darf; RLS beschränkt jede Abfrage auf den Mandanten. */
async function dumpTables(tx: Tx, zip: ZipWriter): Promise<TableInfo[]> {
  const catalog = await tx.execute<{ table_name: string; columns: string[] }>(sql`
    select c.table_name::text as table_name, array_agg(c.column_name::text order by c.ordinal_position) as columns
    from information_schema.columns c
    join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
      and (c.table_name in (select table_name from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id') or c.table_name = 'tenants')
      and has_table_privilege(current_user, format('%I.%I', c.table_schema, c.table_name), 'SELECT')
    group by c.table_name
    order by c.table_name
  `);
  const out: TableInfo[] = [];
  for (const t of catalog.rows) {
    if (SKIP_TABLES.has(t.table_name)) continue;
    const cols = t.columns.filter((c) => !SECRET_COLUMN.test(c));
    const omitted = t.columns.filter((c) => SECRET_COLUMN.test(c));
    if (!cols.length) continue;
    const file = t.table_name === 'tenants' ? 'daten/_unternehmenskonto.json' : `daten/${t.table_name}.json`;
    const order = t.columns.includes('created_at') ? ' order by created_at' : t.columns.includes('id') ? ' order by id' : '';
    const cursor = `okun_export_${out.length}`;
    await tx.execute(sql.raw(`declare ${cursor} no scroll cursor for select ${cols.map(quoteIdent).join(', ')} from ${quoteIdent(t.table_name)}${order}`));
    const w = zip.stream(file);
    w.push('[');
    let n = 0;
    for (;;) {
      const page = await tx.execute<Record<string, unknown>>(sql.raw(`fetch ${PAGE} from ${cursor}`));
      for (const r of page.rows) {
        w.push(`${n ? ',' : ''}\n  ${JSON.stringify(r, jsonReplacer)}`);
        n++;
      }
      if (page.rows.length < PAGE) break;
    }
    w.push(n ? '\n]\n' : ']\n');
    w.end();
    await tx.execute(sql.raw(`close ${cursor}`));
    out.push({ name: t.table_name, file, rows: n, omittedColumns: omitted });
  }
  // Mitglieder des Kontos (Nutzerkonten sind mandantenübergreifend – nur Stammdaten, keine Anmeldegeheimnisse)
  const members = await tx
    .select({ userId: users.id, email: users.email, displayName: users.displayName, role: memberships.role, status: memberships.status, joinedAt: memberships.createdAt, lastLoginAt: users.lastLoginAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId));
  zip.text('daten/_mitglieder.json', `${JSON.stringify(members, jsonReplacer, 2)}\n`);
  out.push({ name: 'mitglieder', file: 'daten/_mitglieder.json', rows: members.length, omittedColumns: [] });
  return out;
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

/** Dateiname im Export: Asset-ID + bereinigter Originalname, Endung aus dem Dateityp, falls sie fehlt. */
function exportFileName(id: string, name: string, kind: string, mime: string) {
  const base = safeName(name || kind);
  const ext = MIME_EXT[mime];
  return `dateien/${id}-${ext && !base.toLowerCase().endsWith(`.${ext}`) && !/\.[a-z0-9]{2,4}$/i.test(base) ? `${base}.${ext}` : base}`;
}

const COMPRESSED_MIME = /^(image\/(png|jpe?g|webp|gif|avif)|video\/|audio\/(mpeg|mp4|aac|ogg|webm)|application\/(zip|pdf))/;

const README = (tenantName: string, createdAt: Date, files: boolean, maxMb: number) => `OKUN Growth – Komplettexport der Unternehmensdaten
=================================================

Unternehmen: ${tenantName}
Erstellt am: ${formatDateTimeDe(createdAt)}

Inhalt
------
uebersicht.json          Verzeichnis aller Dateien mit Zeilenanzahl je Tabelle und ausgelassenen Spalten
daten/                   Je Datenbereich eine JSON-Datei (UTF-8). Zeitangaben in UTC (ISO 8601), Geldbeträge in Cent.
daten/_unternehmenskonto.json   Stammdaten des Kontos
daten/_mitglieder.json          Nutzer mit Zugriff auf das Konto und ihre Rollen
dateien/                 ${files ? `Hochgeladene und erzeugte Dateien (Bilder, Dokumente, Lead-Anhänge) bis insgesamt ${maxMb} MB; darüber hinaus nur in uebersicht.json aufgeführt` : 'Nicht enthalten – der Export wurde ohne Dateien angefordert'}

Nicht enthalten
---------------
- Zugangsdaten und Geheimnisse von Integrationen und Webhooks, Schlüssel-Hashes von API-Schlüsseln und Einladungen
- Interne Speicherpfade sowie technische Warteschlangen- und Steuerungsdaten
- Daten bei verbundenen Drittanbietern (Werbeplattformen, CRM, Kalender, WhatsApp) – diese exportierst du dort
- Bereits gelöschte oder anonymisierte personenbezogene Daten

Hinweise
--------
Die Datei enthält personenbezogene Daten deiner Leads und Mitarbeitenden. Bewahre sie geschützt auf und
lösche sie, sobald du sie nicht mehr benötigst. Feldnamen entsprechen den technischen Bezeichnungen in OKUN Growth.
`;

/** Erstellt den Export (Worker). Idempotent: bereits fertige Exporte werden nicht erneut erzeugt. */
export async function buildTenantExport(deps: CoreDeps, tenantId: string, exportId: string) {
  const scope = { tenantId };
  const row = await withTenant(deps.db.app, scope, async (tx) => {
    const [r] = await tx.select().from(tenantExports).where(eq(tenantExports.id, exportId));
    if (!r || r.status === 'ready') return null;
    await tx.update(tenantExports).set({ status: 'running', startedAt: new Date(), error: null }).where(eq(tenantExports.id, exportId));
    return r;
  });
  if (!row) return { skipped: true };
  try {
    const zip = new ZipWriter();
    const createdAt = new Date();
    const { tables, tenantName, fileRows } = await withTenant(deps.db.app, scope, async (tx) => {
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
      const tables = await dumpTables(tx, zip);
      const fileRows = row.includeFiles
        ? await tx
            .select({ id: assets.id, key: assets.storageKey, mime: assets.mimeType, size: assets.sizeBytes, name: assets.originalFilename, kind: assets.kind, purgeAt: assets.purgeAt })
            .from(assets)
            .where(sql`${assets.storageKey} not like 'purged/%'`)
            .orderBy(assets.createdAt)
        : [];
      return { tables, tenantName: t?.name ?? '', fileRows };
    });

    const maxBytes = deps.config.TENANT_EXPORT_MAX_FILE_MB * 1024 * 1024;
    const files = { included: 0, skipped: [] as { assetId: string; name: string; reason: string }[], bytes: 0 };
    for (const f of fileRows) {
      const name = exportFileName(f.id, f.name, f.kind, f.mime);
      if (f.purgeAt && f.purgeAt.getTime() <= Date.now()) continue;
      if (files.bytes + f.size > maxBytes) {
        files.skipped.push({ assetId: f.id, name: f.name, reason: 'Größenlimit des Exports erreicht – Datei einzeln in OKUN herunterladen' });
        continue;
      }
      try {
        const buf = await deps.storage.get(f.key);
        zip.binary(name, buf, !COMPRESSED_MIME.test(f.mime));
        files.included++;
        files.bytes += buf.length;
      } catch {
        files.skipped.push({ assetId: f.id, name: f.name, reason: 'Datei im Speicher nicht lesbar' });
      }
    }

    const counts: TenantExportCounts = { tables: Object.fromEntries(tables.map((t) => [t.name, t.rows])), files: { included: files.included, skipped: files.skipped.length, bytes: files.bytes } };
    zip.text(
      'uebersicht.json',
      `${JSON.stringify(
        {
          format: 'okun-growth-komplettexport',
          version: 1,
          exportId,
          createdAt: createdAt.toISOString(),
          tenant: { id: tenantId, name: tenantName },
          tables: tables.map((t) => ({ name: t.name, file: t.file, rows: t.rows, omittedColumns: t.omittedColumns })),
          files: { included: files.included, bytes: files.bytes, skipped: files.skipped, requested: row.includeFiles },
        },
        null,
        2,
      )}\n`,
    );
    zip.text('LIESMICH.txt', README(tenantName, createdAt, row.includeFiles, deps.config.TENANT_EXPORT_MAX_FILE_MB));
    const buf = zip.finish();
    const key = `exports/${tenantId}/${exportId}.zip`;
    await deps.storage.put(key, buf, 'application/zip');
    const expiresAt = new Date(Date.now() + deps.config.TENANT_EXPORT_DOWNLOAD_DAYS * 86400_000);
    await withTenant(deps.db.app, scope, async (tx) => {
      await tx.update(tenantExports).set({ status: 'ready', storageKey: key, sizeBytes: buf.length, counts, finishedAt: new Date(), expiresAt }).where(eq(tenantExports.id, exportId));
      await writeAudit(tx, { tenantId, actorType: 'system', action: 'privacy.export.ready', targetType: 'tenant_export', targetId: exportId, changes: { sizeBytes: buf.length, tables: tables.length, files: files.included, skippedFiles: files.skipped.length } });
      await notify(tx, {
        tenantId,
        userId: row.requestedBy,
        type: 'system',
        title: 'Dein Komplettexport ist bereit',
        body: `Download unter „Datenschutz & Aufbewahrung“ bis ${formatDateTimeDe(expiresAt)} möglich.`,
        linkPath: '/settings/privacy',
        dedupeKey: `tenant-export:${exportId}`,
        email: false,
      });
    });
    return { sizeBytes: buf.length, tables: tables.length, files: files.included };
  } catch (err) {
    deps.log.error('Komplettexport fehlgeschlagen', { tenantId, exportId, error: String(err) });
    await withTenant(deps.db.app, scope, (tx) =>
      tx.update(tenantExports).set({ status: 'failed', error: 'Der Export konnte nicht erstellt werden. Bitte versuche es später erneut.', finishedAt: new Date() }).where(eq(tenantExports.id, exportId)),
    );
    throw err;
  }
}

export const requestTenantExport = defineAction({
  name: 'privacy.requestTenantExport',
  title: 'Komplettexport anfordern',
  description: 'Erstellt eine ZIP-Datei mit allen Unternehmensdaten (inkl. personenbezogener Lead-Daten). Nicht durch Growth AI ausführbar.',
  input: z.object({ includeFiles: z.boolean().default(true) }),
  permission: 'privacy:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const open = await ctx.tx.select({ id: tenantExports.id }).from(tenantExports).where(inArray(tenantExports.status, ['queued', 'running']));
    if (open.length) throw precondition('Es wird bereits ein Export erstellt. Du wirst benachrichtigt, sobald er bereitsteht.');
    const [recent] = await ctx.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(tenantExports)
      .where(gt(tenantExports.createdAt, new Date(Date.now() - 86400_000)));
    if ((recent?.n ?? 0) >= MAX_EXPORTS_PER_DAY) throw precondition(`Pro Tag sind höchstens ${MAX_EXPORTS_PER_DAY} Komplettexporte möglich.`);
    const [row] = await ctx.tx.insert(tenantExports).values({ tenantId: ctx.tenantId, requestedBy: ctx.actor.userId, includeFiles: input.includeFiles }).returning({ id: tenantExports.id });
    await enqueueJob(ctx.tx, 'privacy.tenantExport', { tenantId: ctx.tenantId, payload: { exportId: row!.id }, maxAttempts: 2 });
    return {
      data: { exportId: row!.id },
      summary: 'Komplettexport angefordert – du wirst benachrichtigt, sobald die Datei bereitsteht',
      object: { type: 'tenant_export', id: row!.id, linkPath: '/settings/privacy' },
    };
  },
});

export async function listTenantExports(tx: Tx) {
  const rows = await tx
    .select({
      id: tenantExports.id,
      status: tenantExports.status,
      includeFiles: tenantExports.includeFiles,
      sizeBytes: tenantExports.sizeBytes,
      counts: tenantExports.counts,
      error: tenantExports.error,
      createdAt: tenantExports.createdAt,
      finishedAt: tenantExports.finishedAt,
      expiresAt: tenantExports.expiresAt,
      downloadCount: tenantExports.downloadCount,
      lastDownloadedAt: tenantExports.lastDownloadedAt,
      storageKey: tenantExports.storageKey,
      requestedBy: users.displayName,
    })
    .from(tenantExports)
    .leftJoin(users, eq(users.id, tenantExports.requestedBy))
    .orderBy(desc(tenantExports.createdAt))
    .limit(10);
  const now = Date.now();
  return rows.map(({ storageKey, counts, ...r }) => ({
    ...r,
    expired: r.status === 'ready' && (!r.expiresAt || r.expiresAt.getTime() <= now || !storageKey || storageKey.startsWith('purged/')),
    tables: counts ? Object.keys(counts.tables).length : null,
    rows: counts ? Object.values(counts.tables).reduce((a, b) => a + b, 0) : null,
    files: counts?.files ?? null,
  }));
}

/** Liefert die Exportdatei aus und protokolliert den Download (Route prüft die Berechtigung). */
export async function downloadTenantExport(deps: CoreDeps, scope: { tenantId: string; userId: string }, exportId: string) {
  const row = await withTenant(deps.db.app, scope, async (tx) => {
    const [r] = await tx.select().from(tenantExports).where(eq(tenantExports.id, exportId));
    return r ?? null;
  });
  if (!row) throw notFound('Export');
  if (row.status !== 'ready' || !row.storageKey) throw precondition('Der Export ist noch nicht fertig.');
  if (row.storageKey.startsWith('purged/') || !row.expiresAt || row.expiresAt.getTime() <= Date.now()) throw precondition('Der Download-Zeitraum ist abgelaufen. Fordere bei Bedarf einen neuen Export an.');
  const buffer = await deps.storage.get(row.storageKey);
  await withTenant(deps.db.app, scope, async (tx) => {
    await tx
      .update(tenantExports)
      .set({ downloadCount: sql`${tenantExports.downloadCount} + 1`, lastDownloadedAt: new Date() })
      .where(eq(tenantExports.id, exportId));
    await writeAudit(tx, { tenantId: scope.tenantId, actorType: 'user', actorId: scope.userId, action: 'privacy.export.downloaded', targetType: 'tenant_export', targetId: exportId, changes: { sizeBytes: buffer.length } });
  });
  return { buffer, createdAt: row.createdAt };
}

export const tenantExportActions = [requestTenantExport];

registerJobHandlers((deps) => ({
  'privacy.tenantExport': async (job, h) => {
    if (!job.tenantId) h.fatal('Export ohne Mandant');
    return buildTenantExport(deps, job.tenantId!, String(job.payload.exportId ?? ''));
  },
  /** Abgelaufene Exportdateien löschen; hängengebliebene Exporte als fehlgeschlagen markieren (Mandanten-Fan-out). */
  'privacy.exportCleanup': async () => {
    const due = await deps.db.system
      .select({ id: tenantExports.id, key: tenantExports.storageKey })
      .from(tenantExports)
      .where(and(eq(tenantExports.status, 'ready'), isNotNull(tenantExports.storageKey), lte(tenantExports.expiresAt, new Date()), sql`${tenantExports.storageKey} not like 'purged/%'`))
      .limit(200);
    let purged = 0;
    for (const d of due) {
      try {
        await deps.storage.delete(d.key!);
      } catch (err) {
        deps.log.warn('Exportdatei konnte nicht gelöscht werden – nächster Lauf versucht es erneut', { exportId: d.id, error: String(err) });
        continue;
      }
      await deps.db.system.update(tenantExports).set({ storageKey: `purged/${d.id}` }).where(eq(tenantExports.id, d.id));
      purged++;
    }
    const stale = await deps.db.system
      .update(tenantExports)
      .set({ status: 'failed', error: 'Der Export wurde abgebrochen. Bitte fordere ihn erneut an.', finishedAt: new Date() })
      .where(and(inArray(tenantExports.status, ['queued', 'running']), lte(tenantExports.createdAt, new Date(Date.now() - 6 * 3600_000))))
      .returning({ id: tenantExports.id });
    return { purged, stale: stale.length };
  },
}));
