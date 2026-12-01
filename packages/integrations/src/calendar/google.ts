/**
 * Google Kalender (Calendar API v3) für die Terminbuchung des KI-Setters.
 *
 * - Anmeldung per OAuth 2.0 mit dem OKUN-Google-Client (Offline-Zugriff, Refresh-Token verschlüsselt gespeichert).
 * - Freie Zeiten über freeBusy; ein Termin gilt erst als gebucht, wenn Google ihn angelegt hat.
 * - Idempotent: Die Termin-ID wird aus dem Buchungsschlüssel abgeleitet. Eine doppelte Anlage (409) liefert den
 *   vorhandenen Termin, ein zuvor stornierter wird wieder bestätigt.
 * - Der Lead erhält auf Wunsch eine Kalendereinladung per E-Mail (sendUpdates=all).
 */
import { createHash } from 'node:crypto';
import { ExternalServiceError } from '../types.js';
import type { DiscoveredResource, LiveConnectResult, LiveConnector } from '../ads/connectors.js';
import type { BusyInterval, CalendarContext, CalendarProvider } from './types.js';

export const GOOGLE_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events'];

export interface GoogleOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Nur Tests: abweichende Adressen */
  authUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
}

/** OAuth 2.0 bei Google (Webanwendung, Offline-Zugriff) – Zugriffs-Token nur im Speicher */
export class GoogleOAuth {
  private readonly tokens = new Map<string, { token: string; exp: number }>();
  constructor(readonly o: GoogleOAuthOptions) {}

  authorizeUrl(input: { scopes: string[]; redirectUri: string; state: string }) {
    const u = new URL(this.o.authUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', this.o.clientId);
    u.searchParams.set('redirect_uri', input.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', input.scopes.join(' '));
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('include_granted_scopes', 'true');
    u.searchParams.set('state', input.state);
    return u.toString();
  }

  private async tokenRequest(params: Record<string, string>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(this.o.tokenUrl ?? 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, ...params }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ExternalServiceError('google', 'network', (err as Error).name === 'AbortError' ? 'Zeitüberschreitung bei Google' : 'Google nicht erreichbar', true);
    } finally {
      clearTimeout(timer);
    }
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
    if (!res.ok || body.error) {
      const invalid = body.error === 'invalid_grant';
      throw new ExternalServiceError('google', invalid ? 'token_invalid' : `oauth_${body.error ?? res.status}`, body.error_description || body.error || `HTTP ${res.status}`, res.status >= 500, false, res.status);
    }
    return body;
  }

  async exchangeCode(input: { code: string; redirectUri: string; requiredScopes: string[]; label: string }) {
    const r = await this.tokenRequest({ code: input.code, redirect_uri: input.redirectUri, grant_type: 'authorization_code' });
    if (!r.refresh_token) throw new ExternalServiceError('google', 'refresh_token_missing', `Google hat keinen dauerhaften Zugriff erteilt. Bitte erneut anmelden und den Zugriff auf ${input.label} bestätigen.`, false);
    const scopes = (r.scope ?? '').split(' ').filter(Boolean);
    const missing = input.requiredScopes.filter((s) => !scopes.includes(s));
    if (scopes.length && missing.length) throw new ExternalServiceError('google', 'permission', `Bei der Anmeldung wurden nicht alle Berechtigungen für ${input.label} erteilt. Bitte erneut anmelden und alle Häkchen setzen.`, false);
    return { refreshToken: r.refresh_token, scopes };
  }

  async accessToken(refreshToken: string, force = false): Promise<string> {
    const key = createHash('sha256').update(refreshToken).digest('hex');
    const hit = this.tokens.get(key);
    if (!force && hit && hit.exp > Date.now() + 60_000) return hit.token;
    const r = await this.tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    if (!r.access_token) throw new ExternalServiceError('google', 'token_invalid', 'Google hat keinen Zugriffs-Token geliefert.', false);
    this.tokens.set(key, { token: r.access_token, exp: Date.now() + (r.expires_in ?? 3600) * 1000 });
    return r.access_token;
  }

  async revoke(refreshToken: string) {
    const u = new URL((this.o.tokenUrl ?? 'https://oauth2.googleapis.com/token').replace(/\/token$/, '/revoke'));
    u.searchParams.set('token', refreshToken);
    await fetch(u, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } }).catch(() => null);
    this.tokens.delete(createHash('sha256').update(refreshToken).digest('hex'));
  }
}

interface GoogleCalendarEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  timeZone?: string;
  accessRole?: string;
}

/** Termin-ID nach Google-Vorgaben (Zeichen a–v und 0–9) aus dem Buchungsschlüssel */
export function googleEventId(idempotencyKey: string): string {
  return `okn${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 40)}`;
}

export class GoogleCalendarApi {
  constructor(
    readonly oauth: GoogleOAuth,
    private readonly o: { apiBase?: string; timeoutMs?: number } = {},
  ) {}

  async request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, refreshToken: string, body?: unknown, query: Record<string, string> = {}, retried = false): Promise<{ status: number; data: T }> {
    const token = await this.oauth.accessToken(refreshToken, retried);
    const url = new URL(`${(this.o.apiBase ?? 'https://www.googleapis.com').replace(/\/$/, '')}/calendar/v3/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: controller.signal });
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError';
      throw new ExternalServiceError('google_calendar', aborted ? 'timeout' : 'network', aborted ? 'Zeitüberschreitung beim Google Kalender' : 'Google Kalender nicht erreichbar', true, aborted && method !== 'GET');
    } finally {
      clearTimeout(timer);
    }
    // Abgelaufener Zugriffs-Token: einmal mit neuem Token wiederholen
    if (res.status === 401 && !retried) return this.request<T>(method, path, refreshToken, body, query, true);
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as T & { error?: { code?: number; message?: string; status?: string } };
    if (res.status >= 400 && ![404, 409, 410].includes(res.status)) {
      const msg = data.error?.message ?? `HTTP ${res.status}`;
      const code = res.status === 401 ? 'token_invalid' : res.status === 403 ? 'permission' : res.status === 429 ? 'rate_limited' : `http_${res.status}`;
      throw new ExternalServiceError('google_calendar', code, `Google Kalender: ${msg}`.slice(0, 500), res.status === 429 || res.status >= 500, false, res.status);
    }
    return { status: res.status, data };
  }

  /** Kalender, in die das Konto Termine eintragen darf (Hauptkalender zuerst) */
  async listCalendars(refreshToken: string): Promise<GoogleCalendarEntry[]> {
    const r = await this.request<{ items?: GoogleCalendarEntry[] }>('GET', 'users/me/calendarList', refreshToken, undefined, { minAccessRole: 'writer', maxResults: '250' });
    return (r.data.items ?? []).sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
  }
}

const enc = encodeURIComponent;

/** Kalender-Anbieter für Verfügbarkeit, Buchung und Stornierung (Setter) */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly mode = 'live' as const;
  constructor(private readonly api: GoogleCalendarApi) {}

  private token(ctx: CalendarContext) {
    if (!ctx.refreshToken) throw new ExternalServiceError('google_calendar', 'token_invalid', 'Für den Google Kalender fehlt die Anmeldung. Bitte im Integrationscenter erneut verbinden.', false);
    return ctx.refreshToken;
  }

  async freeBusy(ctx: CalendarContext, input: { from: string; to: string }): Promise<BusyInterval[]> {
    const r = await this.api.request<{ calendars?: Record<string, { busy?: BusyInterval[]; errors?: { reason?: string }[] }> }>('POST', 'freeBusy', this.token(ctx), { timeMin: input.from, timeMax: input.to, timeZone: 'UTC', items: [{ id: ctx.calendarId }] });
    const cal = r.data.calendars?.[ctx.calendarId];
    if (!cal || cal.errors?.length) throw new ExternalServiceError('google_calendar', 'calendar_unavailable', `Der Kalender ist nicht erreichbar (${cal?.errors?.[0]?.reason ?? 'unbekannt'}). Bitte im Integrationscenter prüfen.`, false);
    return (cal.busy ?? []).map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() }));
  }

  async createEvent(ctx: CalendarContext, input: { start: string; end: string; timezone: string; summary: string; description: string; attendeeEmail?: string | null; idempotencyKey: string }) {
    const id = googleEventId(input.idempotencyKey);
    const event = {
      id,
      summary: input.summary,
      description: input.description,
      start: { dateTime: input.start, timeZone: input.timezone },
      end: { dateTime: input.end, timeZone: input.timezone },
      ...(input.attendeeEmail ? { attendees: [{ email: input.attendeeEmail }] } : {}),
      reminders: { useDefault: true },
    };
    const query = { sendUpdates: input.attendeeEmail ? 'all' : 'none' };
    const path = `calendars/${enc(ctx.calendarId)}/events`;
    const r = await this.api.request<{ id?: string }>('POST', path, this.token(ctx), event, query);
    if (r.status === 409) {
      // Bereits angelegt (Wiederholung) bzw. früher storniert → vorhandenen Termin bestätigen
      const existing = await this.api.request<{ id?: string; status?: string }>('GET', `${path}/${enc(id)}`, this.token(ctx));
      if (existing.status === 200 && existing.data.status === 'cancelled') await this.api.request('PATCH', `${path}/${enc(id)}`, this.token(ctx), { ...event, status: 'confirmed' }, query);
      return { externalEventId: id };
    }
    if (r.status === 404) throw new ExternalServiceError('google_calendar', 'calendar_unavailable', 'Der gewählte Google Kalender existiert nicht mehr.', false, false, 404);
    return { externalEventId: r.data.id ?? id };
  }

  async cancelEvent(ctx: CalendarContext, input: { externalEventId: string }) {
    // 404/410: bereits gelöscht – gilt als storniert
    await this.api.request('DELETE', `calendars/${enc(ctx.calendarId)}/events/${enc(input.externalEventId)}`, this.token(ctx), undefined, { sendUpdates: 'all' });
  }
}

/** Anmeldung und Kalenderliste (Integrationscenter) */
export class GoogleCalendarConnector implements LiveConnector {
  readonly provider = 'google_calendar' as const;
  constructor(private readonly api: GoogleCalendarApi) {}

  authorizeUrl(input: { redirectUri: string; state: string }) {
    return this.api.oauth.authorizeUrl({ scopes: GOOGLE_CALENDAR_SCOPES, redirectUri: input.redirectUri, state: input.state });
  }

  async complete(input: { code: string; redirectUri: string }): Promise<LiveConnectResult> {
    const { refreshToken, scopes } = await this.api.oauth.exchangeCode({ code: input.code, redirectUri: input.redirectUri, requiredScopes: GOOGLE_CALENDAR_SCOPES, label: 'deinen Google Kalender' });
    return this.discover(refreshToken, scopes);
  }

  async refresh(credentials: Record<string, string>): Promise<LiveConnectResult> {
    if (!credentials.refreshToken) throw new ExternalServiceError('google_calendar', 'token_invalid', 'Für den Google Kalender fehlt die Anmeldung.', false);
    return this.discover(credentials.refreshToken, GOOGLE_CALENDAR_SCOPES);
  }

  async revoke(credentials: Record<string, string>) {
    if (credentials.refreshToken) await this.api.oauth.revoke(credentials.refreshToken);
  }

  private async discover(refreshToken: string, scopes: string[]): Promise<LiveConnectResult> {
    const calendars = await this.api.listCalendars(refreshToken);
    if (!calendars.length) throw new ExternalServiceError('google_calendar', 'no_calendar', 'In diesem Google-Konto gibt es keinen Kalender, in den Termine eingetragen werden dürfen.', false);
    const primary = calendars.find((c) => c.primary) ?? calendars[0]!;
    const resources: DiscoveredResource[] = calendars.map((c) => ({
      resourceType: 'calendar',
      externalId: c.id,
      name: `${c.summaryOverride || c.summary || c.id}${c.primary ? ' (Hauptkalender)' : ''}`,
      currency: null,
      timezone: c.timeZone ?? null,
      capabilities: { accessRole: c.accessRole ?? 'writer', primary: Boolean(c.primary) },
      paymentStatus: 'unknown',
      verificationStatus: 'verified',
      permissionsOk: true,
    }));
    return { credentials: { refreshToken }, accountLabel: primary.id, externalAccountId: primary.id, scopes, tokenExpiresAt: null, resources, warnings: [] };
  }
}
