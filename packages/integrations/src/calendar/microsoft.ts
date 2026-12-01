/**
 * Outlook-Kalender (Microsoft Graph) für die Terminbuchung des KI-Setters.
 *
 * - Anmeldung über die Microsoft Identity Platform (OAuth 2.0, Mandant „common“: Arbeits-/Schulkonten und private
 *   Microsoft-Konten), delegierte Berechtigungen Calendars.ReadWrite, User.Read und offline_access.
 * - Microsoft erneuert den Refresh-Token bei jeder Verwendung; der neue Token wird über `onRefreshTokenRotated`
 *   verschlüsselt gespeichert (sonst liefe die Verbindung nach spätestens 90 Tagen ab).
 * - Belegte Zeiten über die Kalenderansicht (calendarView, UTC); Termine idempotent über `transactionId`;
 *   Teilnehmer erhalten die Einladung von Outlook, Absage per DELETE informiert sie.
 */
import { createHash } from 'node:crypto';
import { ExternalServiceError } from '../types.js';
import type { DiscoveredResource, LiveConnectResult, LiveConnector } from '../ads/connectors.js';
import type { BusyInterval, CalendarContext, CalendarProvider } from './types.js';

export const MICROSOFT_CALENDAR_SCOPES = ['offline_access', 'User.Read', 'Calendars.ReadWrite'];

export interface MicrosoftOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Mandant der Anmeldung (Standard „common“) */
  tenant?: string;
  /** Nur Tests: abweichende Anmeldeadresse */
  authBase?: string;
  timeoutMs?: number;
}

export class MicrosoftOAuth {
  private readonly tokens = new Map<string, { token: string; exp: number; rotated: string | null }>();
  constructor(readonly o: MicrosoftOAuthOptions) {}

  private base() {
    return `${(this.o.authBase ?? 'https://login.microsoftonline.com').replace(/\/$/, '')}/${encodeURIComponent(this.o.tenant ?? 'common')}/oauth2/v2.0`;
  }

  authorizeUrl(input: { redirectUri: string; state: string }) {
    const u = new URL(`${this.base()}/authorize`);
    u.searchParams.set('client_id', this.o.clientId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', input.redirectUri);
    u.searchParams.set('response_mode', 'query');
    u.searchParams.set('scope', MICROSOFT_CALENDAR_SCOPES.join(' '));
    u.searchParams.set('prompt', 'select_account');
    u.searchParams.set('state', input.state);
    return u.toString();
  }

  private async tokenRequest(params: Record<string, string>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(`${this.base()}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, scope: MICROSOFT_CALENDAR_SCOPES.join(' '), ...params }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ExternalServiceError('microsoft', 'network', (err as Error).name === 'AbortError' ? 'Zeitüberschreitung bei Microsoft' : 'Microsoft nicht erreichbar', true);
    } finally {
      clearTimeout(timer);
    }
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
    if (!res.ok || body.error) {
      const invalid = body.error === 'invalid_grant';
      const desc = (body.error_description ?? body.error ?? `HTTP ${res.status}`).split('\n')[0]!.split('Trace ID')[0]!.trim();
      throw new ExternalServiceError('microsoft', invalid ? 'token_invalid' : `oauth_${body.error ?? res.status}`, desc.slice(0, 300), res.status >= 500, false, res.status);
    }
    return body;
  }

  async exchangeCode(input: { code: string; redirectUri: string }) {
    const r = await this.tokenRequest({ code: input.code, redirect_uri: input.redirectUri, grant_type: 'authorization_code' });
    if (!r.refresh_token) throw new ExternalServiceError('microsoft', 'refresh_token_missing', 'Microsoft hat keinen dauerhaften Zugriff erteilt. Bitte erneut anmelden und den Zugriff bestätigen.', false);
    const scopes = (r.scope ?? '').split(' ').filter(Boolean);
    // Microsoft liefert die Berechtigungen ohne bzw. mit Präfix https://graph.microsoft.com/
    if (scopes.length && !scopes.some((s) => /(^|\/)Calendars\.ReadWrite$/i.test(s))) throw new ExternalServiceError('microsoft', 'permission', 'Bei der Anmeldung wurde der Zugriff auf den Kalender nicht erteilt. Bitte erneut anmelden und zustimmen.', false);
    if (r.access_token) this.tokens.set(this.key(r.refresh_token), { token: r.access_token, exp: Date.now() + (r.expires_in ?? 3600) * 1000, rotated: null });
    return { refreshToken: r.refresh_token, scopes };
  }

  private key(refreshToken: string) {
    return createHash('sha256').update(refreshToken).digest('hex');
  }

  /** Zugriffs-Token; liefert ggf. den erneuerten Refresh-Token mit (muss gespeichert werden) */
  async accessToken(refreshToken: string, force = false): Promise<{ token: string; rotated: string | null }> {
    const k = this.key(refreshToken);
    const hit = this.tokens.get(k);
    if (!force && hit && hit.exp > Date.now() + 60_000) return { token: hit.token, rotated: hit.rotated };
    const r = await this.tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    if (!r.access_token) throw new ExternalServiceError('microsoft', 'token_invalid', 'Microsoft hat keinen Zugriffs-Token geliefert.', false);
    const rotated = r.refresh_token && r.refresh_token !== refreshToken ? r.refresh_token : null;
    this.tokens.set(k, { token: r.access_token, exp: Date.now() + (r.expires_in ?? 3600) * 1000, rotated });
    return { token: r.access_token, rotated };
  }
}

export class MicrosoftGraphCalendar {
  constructor(
    readonly oauth: MicrosoftOAuth,
    private readonly o: { graphBase?: string; timeoutMs?: number } = {},
  ) {}

  async request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, auth: { refreshToken: string; onRotate?: (t: string) => Promise<void> }, body?: unknown, retried = false): Promise<{ status: number; data: T }> {
    const { token, rotated } = await this.oauth.accessToken(auth.refreshToken, retried);
    if (rotated && auth.onRotate) await auth.onRotate(rotated).catch(() => undefined);
    const url = path.startsWith('https://') || path.startsWith('http://') ? path : `${(this.o.graphBase ?? 'https://graph.microsoft.com').replace(/\/$/, '')}/v1.0/${path.replace(/^\//, '')}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, prefer: 'outlook.timezone="UTC"', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError';
      throw new ExternalServiceError('microsoft_calendar', aborted ? 'timeout' : 'network', aborted ? 'Zeitüberschreitung beim Outlook-Kalender' : 'Outlook-Kalender nicht erreichbar', true, aborted && method !== 'GET');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 && !retried) return this.request<T>(method, path, auth, body, true);
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as T & { error?: { code?: string; message?: string } };
    if (res.status >= 400 && res.status !== 404) {
      const msg = data.error?.message ?? `HTTP ${res.status}`;
      const code = res.status === 401 ? 'token_invalid' : res.status === 403 ? 'permission' : res.status === 429 ? 'rate_limited' : `http_${res.status}`;
      throw new ExternalServiceError('microsoft_calendar', code, `Outlook-Kalender: ${msg}`.slice(0, 500), res.status === 429 || res.status >= 500, false, res.status);
    }
    return { status: res.status, data };
  }
}

/** UTC-Zeitpunkt → dateTimeTimeZone von Graph (Ortszeit ohne Versatz + Zeitzone UTC) */
function graphTime(iso: string) {
  return { dateTime: new Date(iso).toISOString().replace(/\.\d{3}Z$/, ''), timeZone: 'UTC' };
}

/** Graph liefert Ortszeit ohne Versatz (hier UTC, siehe Prefer-Header) */
function fromGraphTime(t: { dateTime: string; timeZone?: string }) {
  return new Date(`${t.dateTime.replace(/(\.\d+)?$/, '')}Z`).toISOString();
}

/** Idempotenz-Kennung für Graph (transactionId) aus dem Buchungsschlüssel */
export function graphTransactionId(key: string) {
  const h = createHash('sha256').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export class MicrosoftCalendarProvider implements CalendarProvider {
  readonly mode = 'live' as const;
  constructor(private readonly api: MicrosoftGraphCalendar) {}

  private auth(ctx: CalendarContext) {
    if (!ctx.refreshToken) throw new ExternalServiceError('microsoft_calendar', 'token_invalid', 'Für den Outlook-Kalender fehlt die Anmeldung. Bitte im Integrationscenter erneut verbinden.', false);
    return { refreshToken: ctx.refreshToken, onRotate: ctx.onRefreshTokenRotated };
  }

  async freeBusy(ctx: CalendarContext, input: { from: string; to: string }): Promise<BusyInterval[]> {
    const busy: BusyInterval[] = [];
    let path: string | null = `me/calendars/${encodeURIComponent(ctx.calendarId)}/calendarView?${new URLSearchParams({ startDateTime: input.from, endDateTime: input.to, $select: 'start,end,showAs,isCancelled', $top: '200' })}`;
    for (let i = 0; path && i < 20; i++) {
      const r: { status: number; data: { value?: { start: { dateTime: string }; end: { dateTime: string }; showAs?: string; isCancelled?: boolean }[]; '@odata.nextLink'?: string } } = await this.api.request('GET', path, this.auth(ctx));
      if (r.status === 404) throw new ExternalServiceError('microsoft_calendar', 'calendar_unavailable', 'Der gewählte Outlook-Kalender existiert nicht mehr. Bitte im Integrationscenter prüfen.', false, false, 404);
      for (const e of r.data.value ?? []) {
        if (e.isCancelled || e.showAs === 'free' || e.showAs === 'workingElsewhere') continue;
        busy.push({ start: fromGraphTime(e.start), end: fromGraphTime(e.end) });
      }
      path = r.data['@odata.nextLink'] ?? null;
    }
    return busy;
  }

  async createEvent(ctx: CalendarContext, input: { start: string; end: string; timezone: string; summary: string; description: string; attendeeEmail?: string | null; idempotencyKey: string }) {
    const r = await this.api.request<{ id?: string }>('POST', `me/calendars/${encodeURIComponent(ctx.calendarId)}/events`, this.auth(ctx), {
      subject: input.summary,
      body: { contentType: 'text', content: input.description },
      start: graphTime(input.start),
      end: graphTime(input.end),
      ...(input.attendeeEmail ? { attendees: [{ emailAddress: { address: input.attendeeEmail }, type: 'required' }] } : {}),
      // Wiederholung derselben Buchung (z. B. nach Zeitüberschreitung) legt keinen zweiten Termin an
      transactionId: graphTransactionId(input.idempotencyKey),
      allowNewTimeProposals: false,
    });
    if (r.status === 404 || !r.data.id) throw new ExternalServiceError('microsoft_calendar', 'calendar_unavailable', 'Der gewählte Outlook-Kalender existiert nicht mehr.', false, false, r.status);
    return { externalEventId: r.data.id };
  }

  async cancelEvent(ctx: CalendarContext, input: { externalEventId: string }) {
    // 404: bereits gelöscht – gilt als storniert; bei Besprechungen informiert Outlook die Teilnehmer
    await this.api.request('DELETE', `me/events/${encodeURIComponent(input.externalEventId)}`, this.auth(ctx));
  }
}

export class MicrosoftCalendarConnector implements LiveConnector {
  readonly provider = 'microsoft_calendar' as const;
  constructor(private readonly api: MicrosoftGraphCalendar) {}

  authorizeUrl(input: { redirectUri: string; state: string }) {
    return this.api.oauth.authorizeUrl(input);
  }

  async complete(input: { code: string; redirectUri: string }): Promise<LiveConnectResult> {
    const { refreshToken, scopes } = await this.api.oauth.exchangeCode(input);
    return this.discover(refreshToken, scopes);
  }

  async refresh(credentials: Record<string, string>): Promise<LiveConnectResult> {
    if (!credentials.refreshToken) throw new ExternalServiceError('microsoft_calendar', 'token_invalid', 'Für den Outlook-Kalender fehlt die Anmeldung.', false);
    return this.discover(credentials.refreshToken, MICROSOFT_CALENDAR_SCOPES);
  }

  private async discover(refreshToken: string, scopes: string[]): Promise<LiveConnectResult> {
    let current = refreshToken;
    const auth = { refreshToken, onRotate: async (t: string) => void (current = t) };
    const me = await this.api.request<{ mail?: string | null; userPrincipalName?: string; displayName?: string }>('GET', 'me?$select=mail,userPrincipalName,displayName', auth);
    const cals = await this.api.request<{ value?: { id: string; name?: string; canEdit?: boolean; isDefaultCalendar?: boolean }[] }>('GET', 'me/calendars?$select=id,name,canEdit,isDefaultCalendar&$top=100', auth);
    const writable = (cals.data.value ?? []).filter((c) => c.canEdit !== false).sort((a, b) => Number(Boolean(b.isDefaultCalendar)) - Number(Boolean(a.isDefaultCalendar)));
    if (!writable.length) throw new ExternalServiceError('microsoft_calendar', 'no_calendar', 'In diesem Microsoft-Konto gibt es keinen Kalender, in den Termine eingetragen werden dürfen.', false);
    const label = me.data.mail || me.data.userPrincipalName || me.data.displayName || 'Outlook-Kalender';
    const resources: DiscoveredResource[] = writable.map((c) => ({
      resourceType: 'calendar',
      externalId: c.id,
      name: `${c.name || 'Kalender'}${c.isDefaultCalendar ? ' (Standardkalender)' : ''}`,
      currency: null,
      timezone: null,
      capabilities: { primary: Boolean(c.isDefaultCalendar) },
      paymentStatus: 'unknown',
      verificationStatus: 'verified',
      permissionsOk: true,
    }));
    return { credentials: { refreshToken: current }, accountLabel: label, externalAccountId: label, scopes, tokenExpiresAt: null, resources, warnings: [] };
  }
}
