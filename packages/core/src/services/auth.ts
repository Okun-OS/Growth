/**
 * Registrierung, E-Mail-Verifizierung, Anmeldung, Sitzungen, Passwort-Reset und MFA (O01–O08).
 * Läuft über die Systemrolle, da vor der Anmeldung kein Mandantenkontext existiert.
 * Antworten sind bewusst generisch, um Nutzer-Enumeration zu verhindern.
 */
import { and, eq, gt, isNull, inArray, ne } from 'drizzle-orm';
import {
  authIdentities,
  authTokens,
  legalAcceptances,
  memberships,
  mfaTotp,
  sessions,
  tenants,
  users,
  type Tx,
} from '@okun/db';
import type { TenantRole } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { AppError, invalid } from '../errors.js';
import { generateTotpSecret, passwordProblems, randomToken, totpUri, verifyTotp, sha256Hex } from '../crypto.js';
import { sendEmail } from '../email/send.js';
import { writeAudit } from '../audit.js';
import { SupabaseAuthProvider } from './auth-provider.js';

export const LEGAL_VERSIONS = { agb: 'agb-entwurf-2026-11', datenschutz: 'datenschutz-entwurf-2026-11' } as const;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  acceptTerms: boolean;
  acceptPrivacy: boolean;
}

export async function registerUser(deps: CoreDeps, input: RegisterInput): Promise<{ status: 'check_email' }> {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) throw invalid('Bitte gib eine gültige E-Mail-Adresse ein.', { field: 'email' });
  const problems = passwordProblems(input.password, email);
  if (problems.length) throw invalid('Das Passwort erfüllt die Anforderungen nicht.', { field: 'password', problems });
  if (!input.acceptTerms || !input.acceptPrivacy) {
    throw invalid('Bitte bestätige AGB und Datenschutzinformationen.', { field: 'legal' });
  }
  const displayName = input.displayName.trim().slice(0, 120);

  const outcome = await deps.db.system.transaction(async (tx) => {
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) return { kind: 'exists' as const };

    const [user] = await tx.insert(users).values({ email, displayName }).returning({ id: users.id });
    const userId = user!.id;
    const creds = await deps.auth.createCredentials(tx, userId, email, input.password, `${deps.config.APP_BASE_URL}/auth/confirm`);
    if (creds.alreadyExists) {
      // Supabase kennt die Adresse bereits – lokalen Datensatz nicht anlegen
      tx.rollback();
    }
    if (creds.providerUserId) await tx.update(users).set({ authProviderUserId: creds.providerUserId }).where(eq(users.id, userId));
    await tx.insert(authIdentities).values({ userId, provider: 'password', providerSubject: creds.providerUserId ?? userId, email });
    await tx.insert(legalAcceptances).values([
      { userId, document: 'agb', version: LEGAL_VERSIONS.agb, context: { at: 'registration' } },
      { userId, document: 'datenschutz', version: LEGAL_VERSIONS.datenschutz, context: { at: 'registration' } },
    ]);
    let verifyToken: string | null = null;
    if (deps.auth.sendsOwnAuthEmails) {
      verifyToken = randomToken();
      await tx.insert(authTokens).values({
        userId,
        email,
        purpose: 'verify_email',
        tokenHash: deps.crypto.hashToken(verifyToken),
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      });
    }
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: userId, action: 'auth.register', targetType: 'user', targetId: userId });
    return { kind: 'created' as const, verifyToken, displayName };
  }).catch((err) => {
    // tx.rollback() wirft absichtlich – als "exists" behandeln
    if (err && (err as Error).name === 'TransactionRollbackError') return { kind: 'exists' as const };
    throw err;
  });

  if (outcome.kind === 'exists') {
    await sendEmail(deps, { to: email, template: 'register_existing', data: { loginUrl: `${deps.config.APP_BASE_URL}/login` } });
  } else if (outcome.verifyToken) {
    await sendEmail(deps, {
      to: email,
      template: 'verify_email',
      data: { name: outcome.displayName, url: `${deps.config.APP_BASE_URL}/auth/verify?token=${outcome.verifyToken}` },
    });
  }
  return { status: 'check_email' };
}

async function consumeToken(tx: Tx, deps: CoreDeps, token: string, purpose: 'verify_email' | 'reset_password') {
  const [row] = await tx
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, deps.crypto.hashToken(token)), eq(authTokens.purpose, purpose), isNull(authTokens.consumedAt), gt(authTokens.expiresAt, new Date())));
  if (!row?.userId) return null;
  await tx.update(authTokens).set({ consumedAt: new Date() }).where(eq(authTokens.id, row.id));
  return row;
}

export async function verifyEmail(deps: CoreDeps, token: string): Promise<{ ok: boolean }> {
  if (deps.auth instanceof SupabaseAuthProvider) {
    const client = deps.auth.client;
    const session = await client.verifyOtp('signup', token).catch(() => null);
    if (!session) return { ok: false };
    await deps.db.system.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.authProviderUserId, session.user.id));
    return { ok: true };
  }
  return deps.db.system.transaction(async (tx) => {
    const row = await consumeToken(tx, deps, token, 'verify_email');
    if (!row) return { ok: false };
    await tx.update(users).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, row.userId!));
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: row.userId, action: 'auth.email_verified', targetType: 'user', targetId: row.userId });
    return { ok: true };
  });
}

export async function resendVerification(deps: CoreDeps, emailRaw: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  if (!deps.auth.sendsOwnAuthEmails) return; // Supabase versendet selbst
  const token = await deps.db.system.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.email, email));
    if (!user || user.emailVerifiedAt) return null;
    // Höchstens 5 offene Tokens je Stunde
    const recent = await tx
      .select({ id: authTokens.id })
      .from(authTokens)
      .where(and(eq(authTokens.userId, user.id), eq(authTokens.purpose, 'verify_email'), gt(authTokens.createdAt, new Date(Date.now() - 3600_000))));
    if (recent.length >= 5) return null;
    const t = randomToken();
    await tx.insert(authTokens).values({ userId: user.id, email, purpose: 'verify_email', tokenHash: deps.crypto.hashToken(t), expiresAt: new Date(Date.now() + 24 * 3600_000) });
    return { t, name: user.displayName };
  });
  if (token) {
    await sendEmail(deps, { to: email, template: 'verify_email', data: { name: token.name, url: `${deps.config.APP_BASE_URL}/auth/verify?token=${token.t}` } });
  }
}

export interface SessionInfo {
  sessionId: string;
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  themePreference: 'system' | 'dark' | 'light';
  /** Produkttour abgeschlossen bzw. übersprungen (ISO-Zeitpunkt) oder null */
  tourCompletedAt: string | null;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  activeTenantId: string | null;
  memberships: { tenantId: string; tenantName: string; role: TenantRole; tenantStatus: string; tenantAccess: 'granted' | 'pending' }[];
}

export async function login(
  deps: CoreDeps,
  input: { email: string; password: string; userAgent?: string; ip?: string },
): Promise<{ token: string; session: SessionInfo }> {
  const email = normalizeEmail(input.email);
  const result = await deps.db.system.transaction(async (tx) => {
    const check = await deps.auth.checkPassword(tx, email, input.password);
    if (!check.ok) return null;
    const [user] = await tx.select().from(users).where(eq(users.email, email));
    if (!user || user.status !== 'active') return null;
    if (check.emailVerified && !user.emailVerifiedAt) {
      await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
    }
    const token = randomToken(32);
    const [m] = await tx
      .select({ tenantId: memberships.tenantId })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.status, 'active')))
      .limit(1);
    const [s] = await tx
      .insert(sessions)
      .values({
        userId: user.id,
        tokenHash: deps.crypto.hashToken(token),
        activeTenantId: m?.tenantId ?? null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        ipHash: input.ip ? deps.crypto.pseudonymize(input.ip) : null,
        expiresAt: new Date(Date.now() + deps.config.SESSION_TTL_HOURS * 3600_000),
      })
      .returning({ id: sessions.id });
    await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: user.id, action: 'auth.login', targetType: 'session', targetId: s!.id });
    return token;
  });
  if (!result) throw new AppError('unauthenticated', 'E-Mail oder Passwort ist falsch.');
  const session = await resolveSession(deps, result);
  if (!session) throw new AppError('internal', 'Sitzung konnte nicht erstellt werden.');
  return { token: result, session };
}

export async function resolveSession(deps: CoreDeps, token: string): Promise<SessionInfo | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const db = deps.db.system;
  const [row] = await db
    .select({ s: sessions, u: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, deps.crypto.hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  if (!row || row.u.status !== 'active') return null;
  const [mfa] = await db.select({ confirmedAt: mfaTotp.confirmedAt }).from(mfaTotp).where(eq(mfaTotp.userId, row.u.id));
  const ms = await db
    .select({ tenantId: memberships.tenantId, role: memberships.role, tenantName: tenants.name, tenantStatus: tenants.status, tenantAccess: tenants.access })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(and(eq(memberships.userId, row.u.id), eq(memberships.status, 'active')));
  if (Date.now() - row.s.lastSeenAt.getTime() > 5 * 60_000) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.s.id));
  }
  let activeTenantId = row.s.activeTenantId;
  if (activeTenantId && !ms.some((m) => m.tenantId === activeTenantId)) activeTenantId = ms[0]?.tenantId ?? null;
  if (!activeTenantId && ms[0]) activeTenantId = ms[0].tenantId;
  return {
    sessionId: row.s.id,
    userId: row.u.id,
    email: row.u.email,
    displayName: row.u.displayName,
    emailVerified: Boolean(row.u.emailVerifiedAt),
    themePreference: row.u.themePreference,
    tourCompletedAt: row.u.tourCompletedAt?.toISOString() ?? null,
    mfaEnabled: Boolean(mfa?.confirmedAt),
    mfaVerified: row.s.mfaVerified,
    activeTenantId,
    memberships: ms,
  };
}

export async function logout(deps: CoreDeps, token: string): Promise<void> {
  await deps.db.system.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.tokenHash, deps.crypto.hashToken(token)));
}

export async function switchTenant(deps: CoreDeps, session: SessionInfo, tenantId: string): Promise<void> {
  if (!session.memberships.some((m) => m.tenantId === tenantId)) throw new AppError('forbidden', 'Kein Zugriff auf dieses Unternehmen.');
  await deps.db.system.update(sessions).set({ activeTenantId: tenantId }).where(eq(sessions.id, session.sessionId));
}

export async function requestPasswordReset(deps: CoreDeps, emailRaw: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  if (!EMAIL_RE.test(email)) return;
  if (!deps.auth.sendsOwnAuthEmails) {
    await deps.auth.requestReset?.(email, `${deps.config.APP_BASE_URL}/auth/reset`);
    return;
  }
  const token = await deps.db.system.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.email, email));
    if (!user || user.status !== 'active') return null;
    const recent = await tx
      .select({ id: authTokens.id })
      .from(authTokens)
      .where(and(eq(authTokens.userId, user.id), eq(authTokens.purpose, 'reset_password'), gt(authTokens.createdAt, new Date(Date.now() - 3600_000))));
    if (recent.length >= 5) return null;
    const t = randomToken();
    await tx.insert(authTokens).values({ userId: user.id, email, purpose: 'reset_password', tokenHash: deps.crypto.hashToken(t), expiresAt: new Date(Date.now() + 3600_000) });
    return t;
  });
  if (token) {
    await sendEmail(deps, { to: email, template: 'reset_password', data: { url: `${deps.config.APP_BASE_URL}/auth/reset?token=${token}` } });
  }
}

export async function resetPassword(deps: CoreDeps, token: string, newPassword: string): Promise<void> {
  const result = await deps.db.system.transaction(async (tx) => {
    let userId: string | null = null;
    let accessToken: string | undefined;
    if (deps.auth instanceof SupabaseAuthProvider) {
      const client = deps.auth.client;
      const s = await client.verifyOtp('recovery', token).catch(() => null);
      if (!s) return null;
      const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.authProviderUserId, s.user.id));
      userId = u?.id ?? null;
      accessToken = s.access_token;
    } else {
      const row = await consumeToken(tx, deps, token, 'reset_password');
      userId = row?.userId ?? null;
    }
    if (!userId) return null;
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    const problems = passwordProblems(newPassword, user?.email);
    if (problems.length) throw invalid('Das Passwort erfüllt die Anforderungen nicht.', { field: 'password', problems });
    await deps.auth.setPassword(tx, userId, newPassword, { accessToken });
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: userId, action: 'auth.password_reset', targetType: 'user', targetId: userId });
    return user?.email ?? null;
  });
  if (!result) throw new AppError('precondition_failed', 'Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an.');
  await sendEmail(deps, { to: result, template: 'password_changed', data: {} });
}

// ---------------------------------------------------------------- MFA (TOTP)

export async function startMfaSetup(deps: CoreDeps, session: SessionInfo): Promise<{ secret: string; uri: string }> {
  // Eine bestätigte MFA darf nicht durch erneutes Einrichten ohne gültigen Code ausgehebelt werden.
  const [existing] = await deps.db.system.select({ confirmedAt: mfaTotp.confirmedAt }).from(mfaTotp).where(eq(mfaTotp.userId, session.userId));
  if (existing?.confirmedAt) throw new AppError('precondition_failed', 'Die Zwei-Faktor-Anmeldung ist bereits aktiv. Deaktiviere sie zuerst mit einem gültigen Code.');
  const secret = generateTotpSecret();
  await deps.db.system
    .insert(mfaTotp)
    .values({ userId: session.userId, secretEncrypted: deps.crypto.encrypt(secret) })
    .onConflictDoUpdate({ target: mfaTotp.userId, set: { secretEncrypted: deps.crypto.encrypt(secret), confirmedAt: null } });
  return { secret, uri: totpUri(secret, session.email) };
}

export async function confirmMfaSetup(deps: CoreDeps, session: SessionInfo, code: string): Promise<{ recoveryCodes: string[] }> {
  const [row] = await deps.db.system.select().from(mfaTotp).where(eq(mfaTotp.userId, session.userId));
  if (!row) throw new AppError('precondition_failed', 'Bitte starte die Einrichtung erneut.');
  if (!verifyTotp(deps.crypto.decrypt(row.secretEncrypted), code)) throw invalid('Der Code ist ungültig.');
  const recoveryCodes = Array.from({ length: 8 }, () => randomToken(6));
  await deps.db.system
    .update(mfaTotp)
    .set({ confirmedAt: new Date(), recoveryCodeHashes: recoveryCodes.map((c) => deps.crypto.hashToken(c)) })
    .where(eq(mfaTotp.userId, session.userId));
  await deps.db.system.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, session.sessionId));
  return { recoveryCodes };
}

export async function verifyMfa(deps: CoreDeps, session: SessionInfo, code: string): Promise<void> {
  const [row] = await deps.db.system.select().from(mfaTotp).where(eq(mfaTotp.userId, session.userId));
  if (!row?.confirmedAt) throw new AppError('precondition_failed', 'MFA ist nicht eingerichtet.');
  let ok = verifyTotp(deps.crypto.decrypt(row.secretEncrypted), code);
  if (!ok) {
    const hash = deps.crypto.hashToken(code);
    if (row.recoveryCodeHashes.includes(hash)) {
      ok = true;
      await deps.db.system.update(mfaTotp).set({ recoveryCodeHashes: row.recoveryCodeHashes.filter((h) => h !== hash) }).where(eq(mfaTotp.userId, session.userId));
    }
  }
  if (!ok) throw new AppError('unauthenticated', 'Der Code ist ungültig.');
  await deps.db.system.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, session.sessionId));
}

export async function updateThemePreference(deps: CoreDeps, userId: string, theme: 'system' | 'dark' | 'light'): Promise<void> {
  await deps.db.system.update(users).set({ themePreference: theme, updatedAt: new Date() }).where(eq(users.id, userId));
}

/** Produkttour als erledigt markieren bzw. zurücksetzen (persönliche Einstellung, keine Unternehmensdaten) */
export async function updateTourState(deps: CoreDeps, userId: string, completed: boolean): Promise<void> {
  await deps.db.system.update(users).set({ tourCompletedAt: completed ? new Date() : null, updatedAt: new Date() }).where(eq(users.id, userId));
}

/** Für Tests/Diagnose: Fingerprint der aktiven Sitzungen eines Nutzers. */
export async function activeSessionCount(deps: CoreDeps, userId: string): Promise<number> {
  const rows = await deps.db.system
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  return rows.length;
}

export { inArray, sha256Hex };

// ---------------------------------------------------------------- Konto (Mein Profil, O08)

export async function updateDisplayName(deps: CoreDeps, userId: string, displayName: string): Promise<void> {
  const name = displayName.trim();
  if (name.length < 2 || name.length > 120) throw invalid('Bitte gib einen Namen mit 2–120 Zeichen an.');
  await deps.db.system.update(users).set({ displayName: name, updatedAt: new Date() }).where(eq(users.id, userId));
}

/** Passwort ändern: aktuelles Passwort prüfen, Regeln anwenden, andere Sitzungen abmelden, Hinweis-E-Mail. */
export async function changePassword(deps: CoreDeps, session: SessionInfo, currentPassword: string, newPassword: string): Promise<void> {
  await deps.db.system.transaction(async (tx) => {
    const check = await deps.auth.checkPassword(tx, session.email, currentPassword);
    if (!check.ok) throw new AppError('validation', 'Das aktuelle Passwort ist nicht korrekt.', { field: 'currentPassword' });
    const problems = passwordProblems(newPassword, session.email);
    if (problems.length) throw invalid('Das neue Passwort erfüllt die Anforderungen nicht.', { field: 'password', problems });
    await deps.auth.setPassword(tx, session.userId, newPassword, { accessToken: check.accessToken });
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, session.userId), isNull(sessions.revokedAt), ne(sessions.id, session.sessionId)));
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: session.userId, action: 'auth.password_changed', targetType: 'user', targetId: session.userId });
  });
  await sendEmail(deps, { to: session.email, template: 'password_changed', data: {} });
}

/** MFA nur mit gültigem Code (TOTP oder Wiederherstellungscode) deaktivieren. */
export async function disableMfa(deps: CoreDeps, session: SessionInfo, code: string): Promise<void> {
  const [row] = await deps.db.system.select().from(mfaTotp).where(eq(mfaTotp.userId, session.userId));
  if (!row?.confirmedAt) throw new AppError('precondition_failed', 'Die Zwei-Faktor-Anmeldung ist nicht aktiv.');
  const ok = verifyTotp(deps.crypto.decrypt(row.secretEncrypted), code) || row.recoveryCodeHashes.includes(deps.crypto.hashToken(code));
  if (!ok) throw new AppError('validation', 'Der Code ist ungültig.', { field: 'code' });
  await deps.db.system.transaction(async (tx) => {
    await tx.delete(mfaTotp).where(eq(mfaTotp.userId, session.userId));
    await writeAudit(tx, { tenantId: null, actorType: 'user', actorId: session.userId, action: 'auth.mfa_disabled', targetType: 'user', targetId: session.userId });
  });
}

/** Alle anderen Sitzungen dieses Nutzers beenden (z. B. nach Geräteverlust). */
export async function revokeOtherSessions(deps: CoreDeps, session: SessionInfo): Promise<number> {
  const rows = await deps.db.system
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, session.userId), isNull(sessions.revokedAt), ne(sessions.id, session.sessionId)))
    .returning({ id: sessions.id });
  return rows.length;
}
