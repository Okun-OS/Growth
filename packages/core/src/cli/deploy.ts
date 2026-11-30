/**
 * Vorbereitung vor jedem Deployment (z. B. Railway „Pre-Deploy Command“, läuft vor dem Start der neuen Version):
 *  1. Bei einer gehosteten Datenbank mit Admin-Verbindung (DATABASE_URL): Rollen okun_app (ohne BYPASSRLS) und
 *     okun_system (mit BYPASSRLS) anlegen bzw. Passwörter abgleichen, Erweiterungen anlegen – idempotent.
 *  2. Migrationen und Sicherheits-Setup (RLS, Rechte) anwenden.
 *  3. Referenzdaten (Modellregister, Job-Zeitpläne, Feature Flags) idempotent einspielen.
 *  4. Optional ersten Superadmin anlegen (STAFF_BOOTSTRAP_EMAIL/STAFF_BOOTSTRAP_PASSWORD) – nur, solange es noch keine
 *     Mitarbeitenden gibt. Die Zwei-Faktor-Anmeldung wird bei der ersten Anmeldung eingerichtet.
 * Jeder Fehler bricht mit Exit-Code 1 ab; der Hoster startet die neue Version dann nicht.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { runMigrations, seedReferenceData, staffUsers } from '@okun/db';
import { deriveDatabaseUrls, loadConfig } from '../config.js';
import { createCore } from '../create.js';
import { silentLogger } from '../deps.js';
import { createStaffUser } from '../staff/staff-auth.js';

const log = (msg: string) => console.log(`[deploy] ${msg}`);

class DeployError extends Error {}

/** Rollen und Erweiterungen über die Admin-Verbindung (Superuser) – Passwörter nur als Bind-Parameter. */
export async function ensureDatabaseRoles(adminUrl: string, passwords: { app: string; system: string }) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const [{ rolsuper } = { rolsuper: false }] = (await client.query<{ rolsuper: boolean }>('select rolsuper from pg_roles where rolname = current_user')).rows;
    if (!rolsuper) throw new DeployError('Die Admin-Verbindung (DATABASE_URL) braucht Superuser-Rechte, um die Rollen okun_app und okun_system anzulegen.');
    await client.query(`select set_config('okun.app_pw', $1, false), set_config('okun.system_pw', $2, false)`, [passwords.app, passwords.system]);
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'okun_app') THEN
        EXECUTE format('CREATE ROLE okun_app LOGIN NOBYPASSRLS PASSWORD %L', current_setting('okun.app_pw'));
      ELSE
        EXECUTE format('ALTER ROLE okun_app WITH LOGIN NOBYPASSRLS PASSWORD %L', current_setting('okun.app_pw'));
      END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'okun_system') THEN
        EXECUTE format('CREATE ROLE okun_system LOGIN BYPASSRLS PASSWORD %L', current_setting('okun.system_pw'));
      ELSE
        EXECUTE format('ALTER ROLE okun_system WITH LOGIN BYPASSRLS PASSWORD %L', current_setting('okun.system_pw'));
      END IF;
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO okun_app, okun_system', current_database());
    END $$;`);
    for (const ext of ['pgcrypto', 'citext', 'btree_gist', 'pg_trgm']) await client.query(`CREATE EXTENSION IF NOT EXISTS ${ext}`);
  } finally {
    await client.end();
  }
}

async function bootstrapStaff() {
  const email = process.env.STAFF_BOOTSTRAP_EMAIL?.trim();
  const password = process.env.STAFF_BOOTSTRAP_PASSWORD;
  if (!email || email.startsWith('<') || !password) return;
  const deps = createCore(loadConfig(process.env), { log: silentLogger });
  try {
    const [row] = await deps.db.system.select({ n: sql<number>`count(*)::int` }).from(staffUsers);
    if ((row?.n ?? 0) > 0) {
      log('Superadmin-Erstzugang übersprungen – es gibt bereits Mitarbeiterkonten. STAFF_BOOTSTRAP_PASSWORD bitte entfernen.');
      return;
    }
    await createStaffUser(deps, { email, displayName: process.env.STAFF_BOOTSTRAP_NAME?.trim() || 'OKUN Administration', roles: ['management'], password });
    log(`Superadmin-Erstzugang für ${email} angelegt (Rolle Geschäftsführung). Zwei-Faktor-Anmeldung bei der ersten Anmeldung unter /admin. STAFF_BOOTSTRAP_PASSWORD jetzt entfernen.`);
  } finally {
    await deps.db.close();
  }
}

export async function deploy() {
  const env = deriveDatabaseUrls(process.env);
  if (process.env.NODE_ENV === 'production' && process.env.OKUN_ALLOW_PROD_MIGRATION !== 'yes') {
    throw new DeployError('Migrationen im gehosteten Betrieb nur mit ausdrücklicher Freigabe: OKUN_ALLOW_PROD_MIGRATION=yes setzen.');
  }
  if (process.env.DATABASE_URL) {
    const app = process.env.OKUN_DB_APP_PASSWORD ?? '';
    const system = process.env.OKUN_DB_SYSTEM_PASSWORD ?? '';
    if (app.length < 16 || system.length < 16 || app === system) throw new DeployError('OKUN_DB_APP_PASSWORD und OKUN_DB_SYSTEM_PASSWORD setzen (je mindestens 16 Zeichen, unterschiedlich).');
    await ensureDatabaseRoles(process.env.DATABASE_URL, { app, system });
    log('Datenbankrollen und Erweiterungen bereit.');
  }
  if (!env.DATABASE_URL_OWNER) throw new DeployError('DATABASE_URL (bzw. DATABASE_URL_OWNER) fehlt.');
  if (!env.DATABASE_URL_SYSTEM) throw new DeployError('DATABASE_URL_SYSTEM fehlt (oder DATABASE_URL und OKUN_DB_SYSTEM_PASSWORD setzen).');
  await runMigrations(env.DATABASE_URL_OWNER, log);
  await seedReferenceData(env.DATABASE_URL_SYSTEM);
  log('Referenzdaten eingespielt.');
  await bootstrapStaff();
  log('Fertig.');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  deploy().catch((err) => {
    console.error(`[deploy] Abgebrochen: ${(err as Error).message}`);
    process.exit(1);
  });
}
