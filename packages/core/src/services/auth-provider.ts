/**
 * Auth-Provider-Abstraktion.
 *  - LocalAuthProvider:    Entwicklung/Test. Argon2id-Hashes in auth_local_credentials, eigene
 *                          Verifizierungs-/Reset-Tokens über die E-Mail-Outbox. In Produktion gesperrt.
 *  - SupabaseAuthProvider: Produktion (Kernanbieter laut Konzept). Supabase versendet Bestätigung und
 *                          Reset selbst (Custom SMTP → Resend). Noch nicht gegen echte Instanz getestet.
 */
import { eq } from 'drizzle-orm';
import { authLocalCredentials, users, type Tx } from '@okun/db';
import type { SupabaseAuthClient } from '@okun/integrations';
import { hashPassword, verifyPassword } from '../crypto.js';

export interface PasswordCheck {
  ok: boolean;
  providerUserId?: string | null;
  emailVerified?: boolean;
  /** Nur Supabase: kurzlebiges Zugriffstoken für eine anschließende Passwortänderung (nie gespeichert) */
  accessToken?: string;
}

export interface AuthProvider {
  readonly id: 'local' | 'supabase';
  /** Ob unsere Anwendung Verifizierungs-/Reset-E-Mails selbst versendet */
  readonly sendsOwnAuthEmails: boolean;
  createCredentials(tx: Tx, userId: string, email: string, password: string, redirectTo: string): Promise<{ providerUserId: string | null; alreadyExists: boolean }>;
  checkPassword(tx: Tx, email: string, password: string): Promise<PasswordCheck>;
  setPassword(tx: Tx, userId: string, password: string, context?: { accessToken?: string }): Promise<void>;
  requestReset?(email: string, redirectTo: string): Promise<void>;
}

// Dummy-Hash für gleichmäßige Laufzeit bei unbekannten Nutzern (Schutz vor Nutzer-Enumeration)
let dummyHashPromise: Promise<string> | null = null;
function dummyHash() {
  dummyHashPromise ??= hashPassword('dummy-password-for-timing-equalization');
  return dummyHashPromise;
}

export class LocalAuthProvider implements AuthProvider {
  readonly id = 'local' as const;
  readonly sendsOwnAuthEmails = true;

  async createCredentials(tx: Tx, userId: string, _email: string, password: string) {
    await tx.insert(authLocalCredentials).values({ userId, passwordHash: await hashPassword(password) });
    return { providerUserId: null, alreadyExists: false };
  }

  async checkPassword(tx: Tx, email: string, password: string): Promise<PasswordCheck> {
    const [row] = await tx
      .select({ userId: users.id, hash: authLocalCredentials.passwordHash, verified: users.emailVerifiedAt, status: users.status })
      .from(users)
      .leftJoin(authLocalCredentials, eq(authLocalCredentials.userId, users.id))
      .where(eq(users.email, email));
    if (!row?.hash) {
      await verifyPassword(await dummyHash(), password);
      return { ok: false };
    }
    const ok = await verifyPassword(row.hash, password);
    return { ok: ok && row.status === 'active', emailVerified: Boolean(row.verified) };
  }

  async setPassword(tx: Tx, userId: string, password: string) {
    const hash = await hashPassword(password);
    await tx
      .insert(authLocalCredentials)
      .values({ userId, passwordHash: hash })
      .onConflictDoUpdate({ target: authLocalCredentials.userId, set: { passwordHash: hash, updatedAt: new Date() } });
  }
}

export class SupabaseAuthProvider implements AuthProvider {
  readonly id = 'supabase' as const;
  readonly sendsOwnAuthEmails = false;

  constructor(readonly client: SupabaseAuthClient) {}

  async createCredentials(_tx: Tx, _userId: string, email: string, password: string, redirectTo: string) {
    const { user } = await this.client.signUp(email, password, redirectTo);
    // Supabase liefert bei bereits existierender Adresse einen Nutzer ohne Identitäten (Enumerationsschutz)
    const alreadyExists = !user || (Array.isArray(user.identities) && user.identities.length === 0);
    return { providerUserId: user?.id ?? null, alreadyExists };
  }

  async checkPassword(_tx: Tx, email: string, password: string): Promise<PasswordCheck> {
    const session = await this.client.signInWithPassword(email, password);
    if (!session) return { ok: false };
    return { ok: true, providerUserId: session.user.id, emailVerified: Boolean(session.user.email_confirmed_at), accessToken: session.access_token };
  }

  async setPassword(_tx: Tx, _userId: string, password: string, context?: { accessToken?: string }) {
    if (!context?.accessToken) throw new Error('Supabase-Passwortänderung benötigt eine verifizierte Recovery-Sitzung');
    await this.client.updatePassword(context.accessToken, password);
  }

  async requestReset(email: string, redirectTo: string) {
    await this.client.recover(email, redirectTo);
  }
}
