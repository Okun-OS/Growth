import { randomUUID } from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import { emailOutbox, users } from '@okun/db';
import { createCore, loadConfig, silentLogger, registerUser, verifyEmail, login, createTenant, type CoreDeps } from '../src/index.js';

let shared: CoreDeps | null = null;

export function testCore(): CoreDeps {
  shared ??= createCore(loadConfig(process.env), { log: silentLogger });
  return shared;
}

export function uniqueEmail(prefix = 'user') {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
}

/** Liest den Verifizierungslink aus der Dev-Outbox (nur Testmodus). */
export async function latestMailLink(deps: CoreDeps, email: string, pathPart: string): Promise<string> {
  const [mail] = await deps.db.system.select().from(emailOutbox).where(eq(emailOutbox.toEmail, email)).orderBy(desc(emailOutbox.createdAt)).limit(1);
  const m = mail?.bodyText.match(new RegExp(`https?://\\S*${pathPart}\\?token=([A-Za-z0-9_-]+)`));
  if (!m?.[1]) throw new Error(`Kein Link ${pathPart} für ${email}`);
  return m[1];
}

export const TEST_PASSWORD = 'Sicheres-Passwort-2026!';

/** Registrierung → Verifizierung → Login → Workspace. */
export async function createUserWithTenant(deps: CoreDeps, opts: { tenantName?: string; email?: string } = {}) {
  const email = opts.email ?? uniqueEmail();
  await registerUser(deps, { email, password: TEST_PASSWORD, displayName: 'Test Nutzer', acceptTerms: true, acceptPrivacy: true });
  const token = await latestMailLink(deps, email, '/auth/verify');
  await verifyEmail(deps, token);
  const [user] = await deps.db.system.select().from(users).where(eq(users.email, email));
  const { tenantId } = await createTenant(deps, user!.id, { name: opts.tenantName ?? `Testfirma ${randomUUID().slice(0, 6)}` });
  const session = await login(deps, { email, password: TEST_PASSWORD });
  return { email, userId: user!.id, tenantId, sessionToken: session.token };
}
