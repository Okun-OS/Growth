/**
 * Datenbankzugriff mit zwei getrennten Verbindungen:
 *  - app:    Rolle okun_app, unterliegt Row Level Security. Jede Mandantenoperation läuft in einer
 *            Transaktion, die app.tenant_id / app.user_id per SET LOCAL setzt (withTenant).
 *  - system: Rolle okun_system (BYPASSRLS) – nur für Auth, Webhook-Routing, Worker-Fan-out und
 *            den abgesicherten Superadmin. Aufrufer müssen den Zweck protokollieren.
 */
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { getTableName, sql, type Column, type SQL } from 'drizzle-orm';
import * as schema from './schema/index.js';

export { schema };
export * from './schema/index.js';

/**
 * Spalte immer mit Tabellennamen ausgeben. Drizzle lässt den Tabellennamen bei Abfragen ohne Join weg; in
 * korrelierten Unterabfragen würde ein unqualifiziertes "id" sonst auf die innere Tabelle zeigen.
 */
export function qcol(column: Column): SQL {
  return sql.raw(`"${getTableName(column.table)}"."${column.name}"`);
}

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Ein Handle, das sowohl eine Datenbank als auch eine laufende Transaktion sein kann. */
export type DbOrTx = Db | Tx;

export interface DbConfig {
  appUrl: string;
  systemUrl: string;
  maxConnections?: number;
}

export interface Databases {
  app: Db;
  system: Db;
  close(): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDatabases(config: DbConfig): Databases {
  // Zeitzone der Sitzung fix auf UTC (Startparameter, kein nachgelagertes SET) – Tagesgrenzen werden
  // explizit in der Unternehmenszeitzone berechnet.
  const options = '-c TimeZone=UTC';
  const appPool = new pg.Pool({ connectionString: config.appUrl, max: config.maxConnections ?? 10, options });
  const systemPool = new pg.Pool({ connectionString: config.systemUrl, max: Math.max(2, Math.floor((config.maxConnections ?? 10) / 2)), options });
  return {
    app: drizzle(appPool, { schema }),
    system: drizzle(systemPool, { schema }),
    async close() {
      await Promise.all([appPool.end(), systemPool.end()]);
    },
  };
}

export interface TenantScope {
  tenantId: string;
  userId?: string | null;
}

/**
 * Führt `fn` in einer Transaktion mit gesetztem Mandantenkontext aus.
 * RLS-Richtlinien filtern dann jede Abfrage auf genau diesen Mandanten.
 */
export async function withTenant<T>(db: Db, scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(scope.tenantId)) throw new Error('withTenant: ungültige tenantId');
  if (scope.userId && !UUID_RE.test(scope.userId)) throw new Error('withTenant: ungültige userId');
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.tenant_id', ${scope.tenantId}, true), set_config('app.user_id', ${scope.userId ?? ''}, true)`,
    );
    return fn(tx);
  });
}

export { sql };
export { runMigrations } from './migrate.js';
export { seedReferenceData } from './seed.js';
