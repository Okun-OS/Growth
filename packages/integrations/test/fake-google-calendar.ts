/**
 * Lokaler Nachbau von Google OAuth und der Google Calendar API v3 für Tests – keine echten Zugänge, keine echten Termine.
 * Bildet nur ab, was OKUN nutzt (Kalenderliste, freeBusy, Termine anlegen/lesen/ändern/löschen), und protokolliert jeden Aufruf.
 * Wie bei Google bleiben gelöschte Termine mit Status „cancelled“ bestehen; eine erneute Anlage mit derselben ID ergibt 409.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_GOOGLE_CAL = {
  clientId: 'test-client.apps.googleusercontent.com',
  clientSecret: 'test-client-geheimnis',
  refreshToken: 'REFRESH_KALENDER_TEST',
  primary: 'praxis@example.test',
  team: 'team-kalender@group.calendar.google.test',
};
const SCOPES = 'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events';

export interface CalendarCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
}

export interface FakeEvent {
  id: string;
  calendarId: string;
  status: 'confirmed' | 'cancelled';
  summary: string;
  description: string;
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
  attendees?: { email: string }[];
}

export interface FakeGoogleCalendar {
  url: string;
  calls: CalendarCall[];
  events: Map<string, FakeEvent>;
  state: {
    /** Von außen belegte Zeiten (z. B. andere Termine im Kalender) */
    busy: { start: string; end: string }[];
    /** Nächster Zugriffs-Token wird als abgelaufen behandelt (401) */
    expireNextAccess: boolean;
    /** So viele der nächsten Terminanlagen schlagen mit einem Serverfehler fehl */
    failInserts: number;
    revoked: string[];
  };
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeGoogleCalendar(): Promise<FakeGoogleCalendar> {
  const calls: CalendarCall[] = [];
  const events = new Map<string, FakeEvent>();
  const fresh = () => ({ busy: [] as { start: string; end: string }[], expireNextAccess: false, failInserts: 0, revoked: [] as string[] });
  const state: FakeGoogleCalendar['state'] = fresh();
  let access = 0;
  const validAccess = new Set<string>();
  const calendars = [
    { id: FAKE_GOOGLE_CAL.team, summary: 'Team-Termine', timeZone: 'Europe/Berlin', accessRole: 'writer' },
    { id: FAKE_GOOGLE_CAL.primary, summary: FAKE_GOOGLE_CAL.primary, primary: true, timeZone: 'Europe/Berlin', accessRole: 'owner' },
  ];

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ctype = req.headers['content-type'] ?? '';
      const body = ctype.includes('json') ? (raw ? JSON.parse(raw) : {}) : Object.fromEntries(new URLSearchParams(raw));
      calls.push({ method: req.method!, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
      const send = (status: number, payload?: unknown) => (payload === undefined ? res.writeHead(status).end() : res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload)));
      const gError = (status: number, message: string, reason = 'error') => send(status, { error: { code: status, message, errors: [{ domain: 'global', reason, message }] } });

      // ---- OAuth
      if (url.pathname === '/token') {
        if (body.client_id !== FAKE_GOOGLE_CAL.clientId || body.client_secret !== FAKE_GOOGLE_CAL.clientSecret) return send(401, { error: 'invalid_client' });
        if (body.grant_type === 'authorization_code') {
          const token = `CAL_ACCESS_${++access}`;
          validAccess.add(token);
          if (body.code === 'kalender-code') return send(200, { access_token: token, expires_in: 3599, refresh_token: FAKE_GOOGLE_CAL.refreshToken, scope: SCOPES, token_type: 'Bearer' });
          // Person hat im Zustimmungsbildschirm das Häkchen für Termine nicht gesetzt
          if (body.code === 'nur-lesen') return send(200, { access_token: token, expires_in: 3599, refresh_token: FAKE_GOOGLE_CAL.refreshToken, scope: 'https://www.googleapis.com/auth/calendar.readonly', token_type: 'Bearer' });
          if (body.code === 'ohne-refresh') return send(200, { access_token: token, expires_in: 3599, scope: SCOPES, token_type: 'Bearer' });
          return send(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' });
        }
        if (body.grant_type === 'refresh_token') {
          if (body.refresh_token !== FAKE_GOOGLE_CAL.refreshToken || state.revoked.includes(body.refresh_token)) return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          const token = `CAL_ACCESS_${++access}`;
          validAccess.add(token);
          return send(200, { access_token: token, expires_in: 3599, scope: SCOPES, token_type: 'Bearer' });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }
      if (url.pathname === '/revoke') {
        state.revoked.push(url.searchParams.get('token') ?? '');
        return send(200, {});
      }

      // ---- Calendar API v3
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (state.expireNextAccess) {
        state.expireNextAccess = false;
        validAccess.delete(bearer);
      }
      if (!validAccess.has(bearer)) return gError(401, 'Request had invalid authentication credentials.', 'authError');
      const p = url.pathname.replace(/^\/calendar\/v3\//, '');

      if (req.method === 'GET' && p === 'users/me/calendarList') {
        const writers = url.searchParams.get('minAccessRole') === 'writer' ? calendars.filter((c) => ['writer', 'owner'].includes(c.accessRole)) : calendars;
        return send(200, { kind: 'calendar#calendarList', items: writers });
      }

      if (req.method === 'POST' && p === 'freeBusy') {
        const from = new Date(body.timeMin).getTime();
        const to = new Date(body.timeMax).getTime();
        const result: Record<string, unknown> = {};
        for (const item of body.items ?? []) {
          if (!calendars.some((c) => c.id === item.id)) {
            result[item.id] = { errors: [{ domain: 'global', reason: 'notFound' }], busy: [] };
            continue;
          }
          const own = [...events.values()].filter((e) => e.calendarId === item.id && e.status === 'confirmed').map((e) => ({ start: e.start.dateTime, end: e.end.dateTime }));
          const busy = [...own, ...state.busy].filter((b) => new Date(b.start).getTime() < to && new Date(b.end).getTime() > from);
          result[item.id] = { busy };
        }
        return send(200, { kind: 'calendar#freeBusy', timeMin: body.timeMin, timeMax: body.timeMax, calendars: result });
      }

      const m = /^calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(p);
      if (m) {
        const calendarId = decodeURIComponent(m[1]!);
        const eventId = m[2] ? decodeURIComponent(m[2]) : null;
        if (!calendars.some((c) => c.id === calendarId)) return gError(404, 'Not Found', 'notFound');
        if (req.method === 'POST' && !eventId) {
          if (state.failInserts > 0) {
            state.failInserts--;
            return gError(503, 'Backend Error', 'backendError');
          }
          if (body.id && !/^[a-v0-9]{5,1024}$/.test(body.id)) return gError(400, 'Invalid resource id value.', 'invalid');
          const id = body.id ?? `evt${events.size + 1}`;
          if (events.has(id)) return gError(409, 'The requested identifier already exists.', 'duplicate');
          const ev: FakeEvent = { id, calendarId, status: 'confirmed', summary: body.summary, description: body.description, start: body.start, end: body.end, ...(body.attendees ? { attendees: body.attendees } : {}) };
          events.set(id, ev);
          return send(200, { kind: 'calendar#event', ...ev });
        }
        const ev = eventId ? events.get(eventId) : undefined;
        if (!ev || ev.calendarId !== calendarId) return gError(404, 'Not Found', 'notFound');
        if (req.method === 'GET') return send(200, { kind: 'calendar#event', ...ev });
        if (req.method === 'PATCH') {
          Object.assign(ev, body);
          return send(200, { kind: 'calendar#event', ...ev });
        }
        if (req.method === 'DELETE') {
          if (ev.status === 'cancelled') return gError(410, 'Resource has been deleted', 'deleted');
          ev.status = 'cancelled';
          return send(204);
        }
      }
      return gError(404, `Unknown ${req.method} ${p}`, 'notFound');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    events,
    state,
    reset() {
      calls.length = 0;
      events.clear();
      Object.assign(state, fresh());
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Umgebungsvariablen für OKUN gegen den Nachbau */
export function fakeGoogleCalendarEnv(fake: FakeGoogleCalendar) {
  return {
    GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE_CAL.clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: FAKE_GOOGLE_CAL.clientSecret,
    GOOGLE_OAUTH_AUTH_URL: 'https://accounts.google.test/o/oauth2/v2/auth',
    GOOGLE_OAUTH_TOKEN_URL: `${fake.url}/token`,
    GOOGLE_CALENDAR_API_BASE_URL: fake.url,
  };
}
