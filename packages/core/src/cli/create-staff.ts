/**
 * Legt ein OKUN-Mitarbeiterkonto für den Superadmin an (kein Selbstregistrieren).
 * Aufruf: pnpm staff:create --email person@okun.example --name "Vorname Nachname" --roles management,finance
 * Passwort: aus STAFF_PASSWORD (Umgebungsvariable) oder zufällig erzeugt und einmalig ausgegeben.
 * Die Zwei-Faktor-Anmeldung wird bei der ersten Anmeldung verpflichtend eingerichtet.
 */
import { randomBytes } from 'node:crypto';
import { STAFF_ROLES, type StaffRole } from '@okun/shared';
import { createCore, loadConfig, silentLogger } from '../index.js';
import { createStaffUser } from '../staff/staff-auth.js';

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg('email');
  const name = arg('name');
  const roles = (arg('roles') ?? '').split(',').map((r) => r.trim()).filter(Boolean) as StaffRole[];
  if (!email || !name || !roles.length || roles.some((r) => !STAFF_ROLES.includes(r))) {
    console.error(`Aufruf: pnpm staff:create --email <adresse> --name "<Name>" --roles <${STAFF_ROLES.join('|')}>[,…]`);
    process.exit(1);
  }
  const generated = !process.env.STAFF_PASSWORD;
  const password = process.env.STAFF_PASSWORD ?? randomBytes(18).toString('base64url');
  const deps = createCore(loadConfig(process.env), { log: silentLogger });
  try {
    const id = await createStaffUser(deps, { email, displayName: name, roles, password });
    console.log(`Mitarbeiterkonto angelegt (${id}).`);
    if (generated) console.log(`Einmaliges Startpasswort (bitte sicher übergeben, wird nicht gespeichert): ${password}`);
    console.log('Bei der ersten Anmeldung unter /admin wird die Zwei-Faktor-Anmeldung eingerichtet.');
  } finally {
    await deps.db.close();
  }
}

void main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
