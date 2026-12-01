/**
 * Lokaler Nachbau der Microsoft-Anmeldung (OAuth 2.0 v2) und von Microsoft Graph (Kalender) für Tests – keine echten
 * Zugänge, keine echten Termine. Wie bei Microsoft liefert jede Token-Erneuerung einen neuen Refresh-Token.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_MS = { clientId: 'ms-client-test-id', clientSecret: 'ms-client-geheimnis', mail: 'praxis@contoso.example', defaultCal: 'AAMkADefaultKalender', teamCal: 'AAMkADTeamKalender', readOnlyCal: 'AAMkADFeiertage' };

export interface FakeMsEvent {
  id: string;
  calendarId: string;
  subject: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  attendees?: { emailAddress: { address: string }; type: string }[];
  transactionId?: string;
}

export interface FakeMicrosoft {
  url: string;
  calls: { method: string; path: string; body: any; headers: Record<string, string | undefined> }[];
  events: Map<string, FakeMsEvent>;
  state: { busy: { start: string; end: string }[]; refreshTokens: string[]; failInserts: number; expiresIn: number };
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeMicrosoft(): Promise<FakeMicrosoft> {
  const calls: FakeMicrosoft['calls'] = [];
  const events = new Map<string, FakeMsEvent>();
  const fresh = () => ({ busy: [] as { start: string; end: string }[], refreshTokens: [] as string[], failInserts: 0, expiresIn: 3600 });
  const state: FakeMicrosoft['state'] = fresh();
  const access = new Set<string>();
  let seq = 0;
  const calendars = [
    { id: FAKE_MS.teamCal, name: 'Team', canEdit: true, isDefaultCalendar: false },
    { id: FAKE_MS.defaultCal, name: 'Kalender', canEdit: true, isDefaultCalendar: true },
    { id: FAKE_MS.readOnlyCal, name: 'Feiertage in Deutschland', canEdit: false, isDefaultCalendar: false },
  ];
  const SCOPE = 'https://graph.microsoft.com/Calendars.ReadWrite https://graph.microsoft.com/User.Read openid profile offline_access';

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ctype = req.headers['content-type'] ?? '';
      const body = ctype.includes('json') ? (raw ? JSON.parse(raw) : {}) : Object.fromEntries(new URLSearchParams(raw));
      calls.push({ method: req.method!, path: url.pathname + url.search, body, headers: { authorization: req.headers.authorization, prefer: req.headers.prefer as string | undefined } });
      const send = (status: number, payload?: unknown) => (payload === undefined ? res.writeHead(status).end() : res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload)));
      const newTokens = () => {
        const at = `MS_ACCESS_${++seq}`;
        access.add(at);
        const rt = `MS_REFRESH_${seq}`;
        state.refreshTokens.push(rt);
        return { at, rt };
      };

      // ---- Anmeldung
      if (url.pathname === '/common/oauth2/v2.0/token') {
        if (body.client_id !== FAKE_MS.clientId || body.client_secret !== FAKE_MS.clientSecret) return send(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
        if (body.grant_type === 'authorization_code') {
          if (body.code === 'outlook-code' || body.code === 'ohne-kalender') {
            const t = newTokens();
            return send(200, { token_type: 'Bearer', scope: body.code === 'ohne-kalender' ? 'https://graph.microsoft.com/User.Read openid profile offline_access' : SCOPE, expires_in: state.expiresIn, access_token: t.at, refresh_token: t.rt });
          }
          return send(400, { error: 'invalid_grant', error_description: 'AADSTS70000: The provided authorization code is invalid.\r\nTrace ID: x' });
        }
        if (body.grant_type === 'refresh_token') {
          if (!state.refreshTokens.includes(body.refresh_token)) return send(400, { error: 'invalid_grant', error_description: 'AADSTS70008: The refresh token has expired.' });
          const t = newTokens();
          return send(200, { token_type: 'Bearer', scope: SCOPE, expires_in: state.expiresIn, access_token: t.at, refresh_token: t.rt });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }

      // ---- Microsoft Graph
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (!access.has(bearer)) return send(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token is empty or invalid.' } });
      const p = url.pathname.replace(/^\/v1\.0\//, '');
      if (req.method === 'GET' && p === 'me') return send(200, { mail: FAKE_MS.mail, userPrincipalName: FAKE_MS.mail, displayName: 'Praxis Beispiel' });
      if (req.method === 'GET' && p === 'me/calendars') return send(200, { value: calendars });
      const view = /^me\/calendars\/([^/]+)\/calendarView$/.exec(p);
      if (req.method === 'GET' && view) {
        const cal = decodeURIComponent(view[1]!);
        if (!calendars.some((c) => c.id === cal)) return send(404, { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } });
        const from = new Date(url.searchParams.get('startDateTime')!).getTime();
        const to = new Date(url.searchParams.get('endDateTime')!).getTime();
        const own = [...events.values()].filter((e) => e.calendarId === cal).map((e) => ({ start: { dateTime: `${e.start.dateTime}.0000000`, timeZone: 'UTC' }, end: { dateTime: `${e.end.dateTime}.0000000`, timeZone: 'UTC' }, showAs: 'busy', isCancelled: false }));
        const external = state.busy.map((b) => ({ start: { dateTime: new Date(b.start).toISOString().replace('Z', '0000'), timeZone: 'UTC' }, end: { dateTime: new Date(b.end).toISOString().replace('Z', '0000'), timeZone: 'UTC' }, showAs: 'busy', isCancelled: false }));
        const free = [{ start: { dateTime: new Date(from).toISOString().replace('Z', ''), timeZone: 'UTC' }, end: { dateTime: new Date(to).toISOString().replace('Z', ''), timeZone: 'UTC' }, showAs: 'free', isCancelled: false }];
        const all = [...own, ...external, ...free].filter((e) => new Date(`${e.start.dateTime.slice(0, 19)}Z`).getTime() < to && new Date(`${e.end.dateTime.slice(0, 19)}Z`).getTime() > from);
        return send(200, { value: all });
      }
      const create = /^me\/calendars\/([^/]+)\/events$/.exec(p);
      if (req.method === 'POST' && create) {
        const cal = decodeURIComponent(create[1]!);
        if (!calendars.some((c) => c.id === cal && c.canEdit)) return send(404, { error: { code: 'ErrorItemNotFound', message: 'Not found' } });
        if (state.failInserts > 0) {
          state.failInserts--;
          return send(503, { error: { code: 'ServiceNotAvailable', message: 'Service unavailable' } });
        }
        const dup = body.transactionId ? [...events.values()].find((e) => e.transactionId === body.transactionId) : undefined;
        if (dup) return send(201, dup);
        const id = `AAMkEvent${++seq}`;
        const ev: FakeMsEvent = { id, calendarId: cal, subject: body.subject, start: body.start, end: body.end, ...(body.attendees ? { attendees: body.attendees } : {}), transactionId: body.transactionId };
        events.set(id, ev);
        return send(201, ev);
      }
      const del = /^me\/events\/([^/]+)$/.exec(p);
      if (req.method === 'DELETE' && del) {
        const id = decodeURIComponent(del[1]!);
        if (!events.delete(id)) return send(404, { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } });
        return send(204);
      }
      return send(400, { error: { code: 'BadRequest', message: `Unsupported ${req.method} ${p}` } });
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

export function fakeMicrosoftEnv(fake: FakeMicrosoft) {
  return { MICROSOFT_CLIENT_ID: FAKE_MS.clientId, MICROSOFT_CLIENT_SECRET: FAKE_MS.clientSecret, MICROSOFT_AUTH_BASE_URL: fake.url, MICROSOFT_GRAPH_BASE_URL: fake.url };
}
