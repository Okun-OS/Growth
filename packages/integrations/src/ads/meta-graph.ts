/**
 * Meta Graph API (Marketing API, Seiten, Lead Ads) – gemeinsamer HTTP-Client und Anmeldung über
 * „Facebook Login for Business“ mit Konfiguration (System-User-Zugriffsschlüssel).
 *
 * - Jeder Aufruf sendet `appsecret_proof` (HMAC des Tokens mit dem App-Geheimnis) – Tokens allein reichen nicht.
 * - Fehler werden auf ExternalServiceError abgebildet: Ratenlimits und Serverfehler sind wiederholbar, ungültige oder
 *   abgelaufene Tokens (OAuthException, Code 190) nicht.
 * - Basis-URLs sind für Tests überschreibbar (lokaler Nachbau der API).
 */
import { createHmac } from 'node:crypto';
import { ExternalServiceError } from '../types.js';

export interface MetaGraphOptions {
  appId: string;
  appSecret: string;
  /** z. B. v27.0 */
  version: string;
  /** Nur Tests: abweichende Basis (Standard https://graph.facebook.com) */
  graphBase?: string;
  /** Nur Tests: abweichende Basis des Anmeldedialogs (Standard https://www.facebook.com) */
  dialogBase?: string;
  timeoutMs?: number;
}

interface GraphError {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
  fbtrace_id?: string;
}

/** Ratenlimit- und Drosselungscodes laut Graph-API-Dokumentation */
const THROTTLE_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);

export class MetaGraph {
  constructor(readonly o: MetaGraphOptions) {}

  get version() {
    return this.o.version;
  }

  private base() {
    return `${(this.o.graphBase ?? 'https://graph.facebook.com').replace(/\/$/, '')}/${this.o.version}`;
  }

  /** appsecret_proof: HMAC-SHA256 des Tokens mit dem App-Geheimnis (Schutz bei abgefangenen Tokens) */
  proof(token: string) {
    return createHmac('sha256', this.o.appSecret).update(token).digest('hex');
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, token: string | null, params: Record<string, unknown> = {}, opts: { timeoutMs?: number; formBody?: boolean } = {}): Promise<T> {
    const url = new URL(`${this.base()}/${path.replace(/^\//, '')}`);
    const form = new URLSearchParams();
    // POST immer, DELETE auf Wunsch mit Formular-Rumpf (z. B. Personen aus einer Kundenliste entfernen)
    const inBody = method === 'POST' || (method === 'DELETE' && opts.formBody);
    const all: Record<string, unknown> = { ...params, ...(token ? { access_token: token, appsecret_proof: this.proof(token) } : {}) };
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined || v === null) continue;
      const value = typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (inBody) form.set(k, value);
      else url.searchParams.set(k, value);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(url, { method, signal: controller.signal, ...(inBody ? { body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}) });
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError';
      // POST mit Zeitüberschreitung: Ergebnis unklar → Abgleich über findExisting vor erneutem Senden
      throw new ExternalServiceError('meta', aborted ? 'timeout' : 'network', aborted ? 'Zeitüberschreitung bei Meta' : 'Meta nicht erreichbar', true, aborted && method === 'POST');
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    const err = (body as { error?: GraphError } | null)?.error;
    if (!res.ok || err) {
      const code = err?.code ?? 0;
      const retryable = res.status === 429 || res.status >= 500 || THROTTLE_CODES.has(code) || Boolean((err as { is_transient?: boolean } | undefined)?.is_transient);
      const msg = err?.error_user_msg || err?.message || `HTTP ${res.status}`;
      const kind = code === 190 ? 'token_invalid' : code === 10 || code === 200 || (code >= 200 && code < 300) ? 'permission' : THROTTLE_CODES.has(code) ? 'rate_limited' : `graph_${code || res.status}`;
      throw new ExternalServiceError('meta', kind, String(msg).slice(0, 500), retryable, false, res.status);
    }
    return body as T;
  }

  get<T>(path: string, token: string | null, params?: Record<string, unknown>) {
    return this.request<T>('GET', path, token, params);
  }
  post<T>(path: string, token: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) {
    return this.request<T>('POST', path, token, params, opts);
  }
  delete<T>(path: string, token: string, params?: Record<string, unknown>, opts?: { formBody?: boolean }) {
    return this.request<T>('DELETE', path, token, params, opts);
  }

  /** Alle Seiten einer Liste lesen (Cursor-Paginierung, mit Obergrenze) */
  async list<T>(path: string, token: string, params: Record<string, unknown>, max = 500): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (let i = 0; i < 20 && out.length < max; i++) {
      const page = await this.get<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(path, token, { limit: 100, ...params, ...(after ? { after } : {}) });
      out.push(...(page.data ?? []));
      after = page.paging?.next ? page.paging.cursors?.after : undefined;
      if (!after) break;
    }
    return out.slice(0, max);
  }

  // ------------------------------------------------------------ Anmeldung (Facebook Login for Business)

  /** Anmeldedialog mit Konfiguration (Assets, Berechtigungen und Token-Art sind in der Konfiguration festgelegt) */
  authorizeUrl(input: { redirectUri: string; state: string; configId: string }) {
    const u = new URL(`${(this.o.dialogBase ?? 'https://www.facebook.com').replace(/\/$/, '')}/${this.o.version}/dialog/oauth`);
    u.searchParams.set('client_id', this.o.appId);
    u.searchParams.set('redirect_uri', input.redirectUri);
    u.searchParams.set('state', input.state);
    u.searchParams.set('config_id', input.configId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('override_default_response_type', 'true');
    return u.toString();
  }

  /** Code gegen Zugriffsschlüssel tauschen (System-User-Token laufen je nach Konfiguration nicht ab) */
  async exchangeCode(input: { code: string; redirectUri: string }) {
    const r = await this.get<{ access_token: string; token_type?: string; expires_in?: number }>('oauth/access_token', null, {
      client_id: this.o.appId,
      client_secret: this.o.appSecret,
      redirect_uri: input.redirectUri,
      code: input.code,
    });
    if (!r.access_token) throw new ExternalServiceError('meta', 'token_missing', 'Meta hat keinen Zugriffsschlüssel geliefert.', false);
    return { accessToken: r.access_token, expiresAt: r.expires_in ? new Date(Date.now() + r.expires_in * 1000) : null };
  }

  /** Freigegebene Assets: Werbekonten, Seiten (mit Seiten-Schlüssel und Instagram-Konto) und die Identität hinter dem Token */
  async discoverAssets(token: string) {
    const me = await this.get<{ id: string; name?: string }>('me', token, { fields: 'id,name' });
    // Kundenportfolio des System-Users (für Deinstallations-Webhooks); nur bei Business-Integrationen vorhanden
    const business = await this.get<{ client_business_id?: string }>('me', token, { fields: 'client_business_id' }).catch(() => null);
    const accounts = await this.list<{ id: string; account_id: string; name?: string; currency?: string; timezone_name?: string; account_status?: number; disable_reason?: number; business?: { id: string; name?: string } }>(
      'me/adaccounts',
      token,
      { fields: 'id,account_id,name,currency,timezone_name,account_status,disable_reason,business{id,name}' },
    );
    const pages = await this.list<{ id: string; name?: string; tasks?: string[]; access_token?: string; instagram_business_account?: { id: string; username?: string } }>('me/accounts', token, {
      fields: 'id,name,tasks,access_token,instagram_business_account{id,username}',
    });
    return { me, accounts, pages, clientBusinessId: business?.client_business_id ?? null };
  }

  /** Token prüfen (App-Zugriffsschlüssel): erteilte Berechtigungen, Ablauf, Token-Art */
  async debugToken(token: string) {
    const r = await this.get<{ data?: { is_valid?: boolean; scopes?: string[]; expires_at?: number; type?: string; user_id?: string } }>('debug_token', null, {
      input_token: token,
      access_token: `${this.o.appId}|${this.o.appSecret}`,
    });
    const d = r.data ?? {};
    return { valid: Boolean(d.is_valid), scopes: d.scopes ?? [], expiresAt: d.expires_at ? new Date(d.expires_at * 1000) : null, type: d.type ?? null, userId: d.user_id ?? null };
  }

  /** Seiten-Zugriffsschlüssel für Seitenvorgänge (Lead-Formulare, Webhook-Abo); Rückfall auf die Seitenliste des System-Users */
  async pageAccessToken(token: string, pageId: string): Promise<string> {
    const r = await this.get<{ access_token?: string }>(pageId, token, { fields: 'access_token' }).catch(() => null);
    if (r?.access_token) return r.access_token;
    const pages = await this.list<{ id: string; access_token?: string }>('me/accounts', token, { fields: 'id,access_token' });
    const hit = pages.find((p) => p.id === pageId)?.access_token;
    if (!hit) throw new ExternalServiceError('meta', 'page_token_missing', 'Für diese Seite fehlt die Berechtigung (Seiten-Zugriffsschlüssel). Bitte Meta erneut anmelden und die Seite freigeben.', false);
    return hit;
  }

  /** Seite für den leadgen-Webhook dieser App abonnieren */
  async subscribeLeadgen(pageToken: string, pageId: string) {
    await this.post(`${pageId}/subscribed_apps`, pageToken, { subscribed_fields: 'leadgen' });
  }
}

/** Kontostatus laut Marketing API (account_status): 1 = aktiv, 2 = deaktiviert, 3 = unbeglichen, 7/8/9 = Prüfung/Abwicklung, 101 = geschlossen */
export function metaAccountPaymentStatus(accountStatus: number | undefined): 'ok' | 'failed' | 'unknown' {
  if (accountStatus === 1) return 'ok';
  if (accountStatus === 3 || accountStatus === 2 || accountStatus === 101) return 'failed';
  return 'unknown';
}

/** Gültigkeit einer signed_request (Deautorisierung, Datenlöschung): base64url(Signatur).base64url(JSON), HMAC-SHA256 mit App-Geheimnis */
export function parseSignedRequest(signedRequest: string, appSecret: string): Record<string, unknown> | null {
  const [sig, payload] = signedRequest.split('.');
  if (!sig || !payload) return null;
  const expected = createHmac('sha256', appSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig.replace(/=+$/, ''));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  if (diff !== 0) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (String(data.algorithm ?? '').toUpperCase() !== 'HMAC-SHA256') return null;
    return data;
  } catch {
    return null;
  }
}
