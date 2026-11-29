/**
 * Supabase Auth (GoTrue REST) – vorgesehene Produktionslösung (API12, API08).
 * Bestätigungs- und Reset-E-Mails versendet Supabase Auth selbst (Custom SMTP über Resend).
 * Hinweis: Gegen eine echte Supabase-Instanz noch nicht getestet (kein Zugang vorhanden).
 */
import { fetchJson, ExternalServiceError } from '../types.js';

export interface SupabaseUser {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  identities?: { provider: string; identity_id?: string; id?: string }[];
}

export interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  user: SupabaseUser;
}

export class SupabaseAuthClient {
  constructor(
    private readonly baseUrl: string,
    private readonly anonKey: string,
  ) {}

  private url(path: string) {
    return `${this.baseUrl.replace(/\/$/, '')}/auth/v1${path}`;
  }

  private headers(extra: Record<string, string> = {}) {
    return { apikey: this.anonKey, 'Content-Type': 'application/json', ...extra };
  }

  async signUp(email: string, password: string, redirectTo: string): Promise<{ user: SupabaseUser | null; session: SupabaseSession | null }> {
    const body = await fetchJson<SupabaseUser & { user?: SupabaseUser; access_token?: string; refresh_token?: string }>('supabase_auth', this.url(`/signup?redirect_to=${encodeURIComponent(redirectTo)}`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ email, password }),
    });
    // Antwortform: entweder Nutzerobjekt (Bestätigung ausstehend) oder Session
    if (body.access_token && body.user) {
      return { user: body.user, session: body as unknown as SupabaseSession };
    }
    return { user: body.id ? body : (body.user ?? null), session: null };
  }

  async signInWithPassword(email: string, password: string): Promise<SupabaseSession | null> {
    try {
      return await fetchJson<SupabaseSession>('supabase_auth', this.url('/token?grant_type=password'), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ email, password }),
      });
    } catch (err) {
      if (err instanceof ExternalServiceError && (err.httpStatus === 400 || err.httpStatus === 401)) return null;
      throw err;
    }
  }

  async recover(email: string, redirectTo: string): Promise<void> {
    await fetchJson('supabase_auth', this.url(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ email }),
    });
  }

  /** Verifiziert einen Token-Hash aus Bestätigungs- oder Reset-Link. */
  async verifyOtp(type: 'signup' | 'recovery' | 'invite' | 'email', tokenHash: string): Promise<SupabaseSession> {
    return fetchJson<SupabaseSession>('supabase_auth', this.url('/verify'), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ type, token_hash: tokenHash }),
    });
  }

  async updatePassword(accessToken: string, password: string): Promise<void> {
    await fetchJson('supabase_auth', this.url('/user'), {
      method: 'PUT',
      headers: this.headers({ Authorization: `Bearer ${accessToken}` }),
      body: JSON.stringify({ password }),
    });
  }

  /** OAuth (Google/Microsoft) per PKCE: URL für den Redirect erzeugen. */
  authorizeUrl(provider: 'google' | 'azure', redirectTo: string, codeChallenge: string): string {
    const params = new URLSearchParams({
      provider,
      redirect_to: redirectTo,
      code_challenge: codeChallenge,
      code_challenge_method: 's256',
      scopes: provider === 'azure' ? 'email openid profile' : 'email openid profile',
    });
    return this.url(`/authorize?${params.toString()}`);
  }

  async exchangeCode(authCode: string, codeVerifier: string): Promise<SupabaseSession> {
    return fetchJson<SupabaseSession>('supabase_auth', this.url('/token?grant_type=pkce'), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ auth_code: authCode, code_verifier: codeVerifier }),
    });
  }
}
