/**
 * Führt Drizzle-Migrationen als Schema-Owner aus und wendet anschließend das
 * Sicherheits-Setup (RLS, Rechte, Constraints) an. Produktive Migrationen nur nach Freigabe.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(ownerUrl: string, log: (msg: string) => void = console.log): Promise<void> {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: path.join(here, '..', 'migrations') });
    log('Migrationen angewendet.');
    const postSql = await readFile(path.join(here, '..', 'sql', 'post-migrate.sql'), 'utf8');
    await pool.query(postSql);
    log('Sicherheits-Setup (RLS, Rechte, Constraints) angewendet.');
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL_OWNER;
  if (!url) {
    console.error('DATABASE_URL_OWNER fehlt.');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production' && process.env.OKUN_ALLOW_PROD_MIGRATION !== 'yes') {
    console.error('Produktive Migration nur mit ausdrücklicher Freigabe (OKUN_ALLOW_PROD_MIGRATION=yes).');
    process.exit(1);
  }
  runMigrations(url).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
