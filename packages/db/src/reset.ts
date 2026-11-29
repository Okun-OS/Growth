/**
 * Setzt eine Entwicklungs-/Testdatenbank vollständig zurück. In Produktion gesperrt.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runMigrations } from './migrate.js';

export async function resetDatabase(ownerUrl: string, log: (msg: string) => void = console.log): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('Reset in Produktion ist gesperrt.');
  const dbName = new URL(ownerUrl).pathname.slice(1);
  if (!/(_dev|_test|okun_growth)$/.test(dbName) && !dbName.startsWith('okun_growth')) {
    throw new Error(`Reset nur für lokale Datenbanken erlaubt (gefunden: ${dbName}).`);
  }
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await pool.query(`
      DROP SCHEMA IF EXISTS drizzle CASCADE;
      DROP SCHEMA IF EXISTS public CASCADE;
      CREATE SCHEMA public;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE EXTENSION IF NOT EXISTS citext;
      CREATE EXTENSION IF NOT EXISTS btree_gist;
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
    `);
    log(`Schema in ${dbName} zurückgesetzt.`);
  } finally {
    await pool.end();
  }
  await runMigrations(ownerUrl, log);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL_OWNER;
  if (!url) {
    console.error('DATABASE_URL_OWNER fehlt.');
    process.exit(1);
  }
  resetDatabase(url).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
