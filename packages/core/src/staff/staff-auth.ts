/**
 * Anmeldung für OKUN-Mitarbeiter (SA01, SA37): vollständig getrennt von Kundenkonten (eigene Tabelle,
 * eigenes Cookie), MFA verpflichtend, kurze Sitzungsdauer, protokolliert. Kein Selbstregistrieren –
 * Mitarbeiterkonten werden per CLI (`pnpm staff:create`) angelegt.
 */
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { staffSessions, staffUsers } from '@okun/db';
import { STAFF_ROLES, type StaffRole } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { AppError, invalid } from '../errors.js';
import { generateTotpSecret, hashPassword, randomToken, totpUri, verifyPassword, verifyTotp } from '../crypto.js';
import { writeAudit } from '../audit.js';

export interface StaffSession {
  sessionId: string;
  staffId: string;
  email: string;
  displayName: string;
  roles: StaffRole[];
  mfaConfigured: boolean;
  mfaVerified: boolean;
}

const STAFF_SESSION_HOURS = 8;

let dummy: Promise<string> | null = null;
function dummyHash() {
  dummy ??= hashPassword(randomToken(24));
  return dummy;
}

export async function createStaffUser(deps: CoreDeps, input: { email: string; displayName: string; roles: StaffRole[]; password: string }) {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw invalid('Ungültige E-Mail-Adresse.');
  if (input.password.length < 14) throw invalid('Mitarbeiter-Passwörter brauchen mindestens 14 Zeichen.');
  if (!input.roles.length || input.roles.some((r) => !STAFF_ROLES.includes(r))) throw invalid('Mindestens eine gültige Rolle angeben.');
  const [row] = await deps.db.system
    .insert(staffUsers)
    .values({ email, displayName: input.displayName.trim().slice(0, 120), roles: input.roles, passwordHash: await hashPassword(input.password) })
    .returning({ id: staffUsers.id });
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'system', actorId: null, action: 'staff.created', targetType: 'staff_user', targetId: row!.id, changes: { email, roles: input.roles } });
  return row!.id;
}

export async function staffLogin(deps: CoreDeps, input: { email: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  const [u] = await deps.db.system.select().from(staffUsers).where(eq(staffUsers.email, email));
  // Gleiche Antwort und vergleichbare Laufzeit für unbekannte Konten und falsche Passwörter
  const ok = await verifyPassword(u?.passwordHash ?? (await dummyHash()), input.password);
  if (!u || !ok || u.status !== 'active') throw new AppError('unauthenticated', 'E-Mail oder Passwort ist falsch.');
  const token = randomToken(32);
  const [s] = await deps.db.system
    .insert(staffSessions)
    .values({ staffId: u.id, tokenHash: deps.crypto.hashToken(token), expiresAt: new Date(Date.now() + STAFF_SESSION_HOURS * 3600_000) })
    .returning({ id: staffSessions.id });
  await deps.db.system.update(staffUsers).set({ lastLoginAt: new Date() }).where(eq(staffUsers.id, u.id));
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: u.id, action: 'staff.login', targetType: 'staff_session', targetId: s!.id });
  return { token, session: (await resolveStaffSession(deps, token))! };
}

export async function resolveStaffSession(deps: CoreDeps, token: string | undefined): Promise<StaffSession | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const [row] = await deps.db.system
    .select({ s: staffSessions, u: staffUsers })
    .from(staffSessions)
    .innerJoin(staffUsers, eq(staffUsers.id, staffSessions.staffId))
    .where(and(eq(staffSessions.tokenHash, deps.crypto.hashToken(token)), isNull(staffSessions.revokedAt), gt(staffSessions.expiresAt, new Date())));
  if (!row || row.u.status !== 'active') return null;
  if (Date.now() - row.s.lastSeenAt.getTime() > 5 * 60_000) await deps.db.system.update(staffSessions).set({ lastSeenAt: new Date() }).where(eq(staffSessions.id, row.s.id));
  return { sessionId: row.s.id, staffId: row.u.id, email: row.u.email, displayName: row.u.displayName, roles: row.u.roles, mfaConfigured: Boolean(row.u.mfaConfirmedAt), mfaVerified: row.s.mfaVerified };
}

export async function staffLogout(deps: CoreDeps, token: string) {
  await deps.db.system.update(staffSessions).set({ revokedAt: new Date() }).where(eq(staffSessions.tokenHash, deps.crypto.hashToken(token)));
}

/** Erstes Einrichten der MFA direkt nach der ersten Anmeldung (Pflicht). */
export async function staffStartMfa(deps: CoreDeps, session: StaffSession) {
  if (session.mfaConfigured) throw new AppError('precondition_failed', 'Die Zwei-Faktor-Anmeldung ist bereits eingerichtet.');
  const secret = generateTotpSecret();
  await deps.db.system.update(staffUsers).set({ mfaSecretEncrypted: deps.crypto.encrypt(secret), updatedAt: new Date() }).where(eq(staffUsers.id, session.staffId));
  return { secret, uri: totpUri(secret, session.email, 'OKUN Growth Superadmin') };
}

export async function staffConfirmMfa(deps: CoreDeps, session: StaffSession, code: string) {
  const [u] = await deps.db.system.select().from(staffUsers).where(eq(staffUsers.id, session.staffId));
  if (!u?.mfaSecretEncrypted || u.mfaConfirmedAt) throw new AppError('precondition_failed', 'Bitte starte die Einrichtung erneut.');
  if (!verifyTotp(deps.crypto.decrypt(u.mfaSecretEncrypted), code)) throw invalid('Der Code ist ungültig.');
  await deps.db.system.update(staffUsers).set({ mfaConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(staffUsers.id, u.id));
  await deps.db.system.update(staffSessions).set({ mfaVerified: true }).where(eq(staffSessions.id, session.sessionId));
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: u.id, action: 'staff.mfa_confirmed', targetType: 'staff_user', targetId: u.id });
}

export async function staffVerifyMfa(deps: CoreDeps, session: StaffSession, code: string) {
  const [u] = await deps.db.system.select().from(staffUsers).where(eq(staffUsers.id, session.staffId));
  if (!u?.mfaSecretEncrypted || !u.mfaConfirmedAt) throw new AppError('precondition_failed', 'MFA ist nicht eingerichtet.');
  if (!verifyTotp(deps.crypto.decrypt(u.mfaSecretEncrypted), code)) {
    await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: u.id, action: 'staff.mfa_failed', targetType: 'staff_session', targetId: session.sessionId });
    throw new AppError('unauthenticated', 'Der Code ist ungültig.');
  }
  await deps.db.system.update(staffSessions).set({ mfaVerified: true }).where(eq(staffSessions.id, session.sessionId));
}

/**
 * Eigenes Passwort ändern (SA37) – z. B. direkt nach der ersten Anmeldung mit dem Startpasswort aus dem Deployment.
 * Verlangt eine vollständig bestätigte Sitzung (inkl. zweitem Faktor) und das aktuelle Passwort; alle anderen
 * Sitzungen dieses Kontos werden beendet.
 */
export async function staffChangePassword(deps: CoreDeps, session: StaffSession | null, input: { currentPassword: string; newPassword: string }) {
  const me = requireStaffRole(session, STAFF_READ_ROLES);
  const [u] = await deps.db.system.select().from(staffUsers).where(eq(staffUsers.id, me.staffId));
  if (!u || !(await verifyPassword(u.passwordHash, input.currentPassword))) {
    await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: me.staffId, action: 'staff.password_change_failed', targetType: 'staff_user', targetId: me.staffId });
    throw invalid('Das aktuelle Passwort ist falsch.');
  }
  const next = input.newPassword;
  if (next.length < 14) throw invalid('Mitarbeiter-Passwörter brauchen mindestens 14 Zeichen.');
  if (next.length > 200) throw invalid('Höchstens 200 Zeichen.');
  if (next === input.currentPassword) throw invalid('Das neue Passwort muss sich vom bisherigen unterscheiden.');
  if (next.toLowerCase().includes(u.email.split('@')[0]!.toLowerCase())) throw invalid('Das Passwort darf nicht die E-Mail-Adresse enthalten.');
  await deps.db.system.update(staffUsers).set({ passwordHash: await hashPassword(next), updatedAt: new Date() }).where(eq(staffUsers.id, u.id));
  const ended = await deps.db.system
    .update(staffSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(staffSessions.staffId, u.id), ne(staffSessions.id, me.sessionId), isNull(staffSessions.revokedAt)))
    .returning({ id: staffSessions.id });
  await writeAudit(deps.db.system, { tenantId: null, actorType: 'staff', actorId: u.id, action: 'staff.password_changed', targetType: 'staff_user', targetId: u.id, changes: { endedSessions: ended.length } });
  return { ok: true, endedSessions: ended.length };
}

/** Least Privilege (SA37): jede Verwaltungsfunktion nennt die zulässigen Rollen. */
export function requireStaffRole(session: StaffSession | null, roles: readonly StaffRole[]): StaffSession {
  if (!session) throw new AppError('unauthenticated', 'Bitte melde dich im Superadmin an.');
  if (!session.mfaVerified) throw new AppError('unauthenticated', 'Bitte bestätige die Anmeldung mit deinem zweiten Faktor.', { reason: 'mfa_required' });
  if (!session.roles.some((r) => roles.includes(r))) throw new AppError('forbidden', 'Für diesen Bereich fehlt dir die Rolle.');
  return session;
}

export const STAFF_READ_ROLES: readonly StaffRole[] = ['management', 'finance', 'support', 'tech', 'audit'];
