/**
 * Google-Kalender-Adapter gegen einen lokalen Nachbau von Google OAuth und der Calendar API v3: Anmeldung mit
 * Offline-Zugriff und Berechtigungsprüfung, Kalenderliste, freie Zeiten, idempotente Buchung mit Einladung,
 * Stornierung, erneuter Zugriffs-Token bei Ablauf, Widerruf.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ExternalServiceError, GOOGLE_CALENDAR_SCOPES, GoogleCalendarApi, GoogleCalendarConnector, GoogleCalendarProvider, googleEventId, GoogleOAuth, type CalendarContext } from '../src/index.js';
import { FAKE_GOOGLE_CAL, startFakeGoogleCalendar, type FakeGoogleCalendar } from './fake-google-calendar.js';

let fake: FakeGoogleCalendar;
let api: GoogleCalendarApi;

beforeAll(async () => {
  fake = await startFakeGoogleCalendar();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.reset();
  // frischer Token-Speicher je Test
  api = new GoogleCalendarApi(new GoogleOAuth({ clientId: FAKE_GOOGLE_CAL.clientId, clientSecret: FAKE_GOOGLE_CAL.clientSecret, authUrl: 'https://accounts.google.test/o/oauth2/v2/auth', tokenUrl: `${fake.url}/token` }), { apiBase: fake.url });
});

const ctx = (over: Partial<CalendarContext> = {}): CalendarContext => ({ connectionId: 'conn-cal', provider: 'google_calendar', mode: 'live', accessToken: null, refreshToken: FAKE_GOOGLE_CAL.refreshToken, calendarId: FAKE_GOOGLE_CAL.primary, ...over });
const slot = { start: '2099-03-02T09:00:00.000Z', end: '2099-03-02T09:30:00.000Z', timezone: 'Europe/Berlin', summary: 'Sommer Solar: Termin mit Mia', description: 'Vereinbart per WhatsApp über OKUN Growth.' };

describe('Anmeldung', () => {
  it('Anmeldeadresse mit Offline-Zugriff, Zustimmung und beiden Kalender-Berechtigungen', () => {
    const url = new URL(new GoogleCalendarConnector(api).authorizeUrl({ redirectUri: 'https://okun-growth.com/api/integrations/google_calendar/callback', state: 'st.123' }));
    expect(url.origin).toBe('https://accounts.google.test');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(GOOGLE_CALENDAR_SCOPES);
    expect(url.searchParams.get('state')).toBe('st.123');
  });

  it('übernimmt beschreibbare Kalender (Hauptkalender zuerst) und speichert nur den Refresh-Token', async () => {
    const r = await new GoogleCalendarConnector(api).complete({ code: 'kalender-code', redirectUri: 'https://okun-growth.com/cb' });
    expect(r.credentials).toEqual({ refreshToken: FAKE_GOOGLE_CAL.refreshToken });
    expect(r.accountLabel).toBe(FAKE_GOOGLE_CAL.primary);
    expect(r.resources.map((x) => x.externalId)).toEqual([FAKE_GOOGLE_CAL.primary, FAKE_GOOGLE_CAL.team]);
    expect(r.resources[0]).toMatchObject({ resourceType: 'calendar', name: `${FAKE_GOOGLE_CAL.primary} (Hauptkalender)`, timezone: 'Europe/Berlin' });
    const list = fake.calls.find((c) => c.path.endsWith('users/me/calendarList'))!;
    expect(list.query.minAccessRole).toBe('writer');
  });

  it('fehlende Termin-Berechtigung bzw. fehlender Offline-Zugriff werden klar abgelehnt', async () => {
    const c = new GoogleCalendarConnector(api);
    await expect(c.complete({ code: 'nur-lesen', redirectUri: 'https://okun-growth.com/cb' })).rejects.toMatchObject({ code: 'permission' });
    await expect(c.complete({ code: 'ohne-refresh', redirectUri: 'https://okun-growth.com/cb' })).rejects.toMatchObject({ code: 'refresh_token_missing' });
    await expect(c.complete({ code: 'falsch', redirectUri: 'https://okun-growth.com/cb' })).rejects.toMatchObject({ code: 'token_invalid' });
  });
});

describe('Verfügbarkeit und Buchung', () => {
  it('freie Zeiten berücksichtigen fremde Termine; unbekannter Kalender ist ein klarer Fehler', async () => {
    fake.state.busy.push({ start: '2099-03-02T10:00:00Z', end: '2099-03-02T11:00:00Z' });
    const p = new GoogleCalendarProvider(api);
    expect(await p.freeBusy(ctx(), { from: '2099-03-02T00:00:00Z', to: '2099-03-03T00:00:00Z' })).toEqual([{ start: '2099-03-02T10:00:00.000Z', end: '2099-03-02T11:00:00.000Z' }]);
    await expect(p.freeBusy(ctx({ calendarId: 'weg@example.test' }), { from: '2099-03-02T00:00:00Z', to: '2099-03-03T00:00:00Z' })).rejects.toMatchObject({ code: 'calendar_unavailable' });
    await expect(p.freeBusy(ctx({ refreshToken: null }), { from: '2099-03-02T00:00:00Z', to: '2099-03-03T00:00:00Z' })).rejects.toMatchObject({ code: 'token_invalid' });
  });

  it('Buchung mit Einladung; Wiederholung legt keinen zweiten Termin an; Stornierung und erneute Bestätigung', async () => {
    const p = new GoogleCalendarProvider(api);
    const key = 'setter-book:conv-1:2099-03-02T09:00:00.000Z';
    const r1 = await p.createEvent(ctx(), { ...slot, attendeeEmail: 'mia@example.test', idempotencyKey: key });
    expect(r1.externalEventId).toBe(googleEventId(key));
    expect(r1.externalEventId).toMatch(/^[a-v0-9]+$/);
    const ins = fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/events'))!;
    expect(ins.query.sendUpdates).toBe('all');
    expect(ins.body).toMatchObject({ summary: slot.summary, attendees: [{ email: 'mia@example.test' }], start: { dateTime: slot.start, timeZone: 'Europe/Berlin' } });
    // Gebuchter Termin ist jetzt belegt
    expect(await p.freeBusy(ctx(), { from: slot.start, to: slot.end })).toHaveLength(1);

    // Wiederholung (z. B. nach Zeitüberschreitung): derselbe Termin, kein Duplikat
    const r2 = await p.createEvent(ctx(), { ...slot, attendeeEmail: 'mia@example.test', idempotencyKey: key });
    expect(r2.externalEventId).toBe(r1.externalEventId);
    expect(fake.events.size).toBe(1);

    await p.cancelEvent(ctx(), { externalEventId: r1.externalEventId });
    expect(fake.events.get(r1.externalEventId)!.status).toBe('cancelled');
    expect(fake.calls.at(-1)!.query.sendUpdates).toBe('all');
    // Bereits gelöscht (410) gilt als storniert
    await p.cancelEvent(ctx(), { externalEventId: r1.externalEventId });
    // Erneute Buchung desselben Zeitfensters bestätigt den stornierten Termin wieder
    await p.createEvent(ctx(), { ...slot, attendeeEmail: 'mia@example.test', idempotencyKey: key });
    expect(fake.events.get(r1.externalEventId)!.status).toBe('confirmed');
    expect(fake.events.size).toBe(1);
  });

  it('ohne E-Mail keine Einladung; Serverfehler ist wiederholbar; abgelaufener Zugriffs-Token wird erneuert', async () => {
    const p = new GoogleCalendarProvider(api);
    await p.createEvent(ctx(), { ...slot, attendeeEmail: null, idempotencyKey: 'k-ohne-mail' });
    const ins = fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/events'))!;
    expect(ins.query.sendUpdates).toBe('none');
    expect(ins.body.attendees).toBeUndefined();

    fake.state.failInserts = 1;
    const err = await p.createEvent(ctx(), { ...slot, idempotencyKey: 'k-fehler' }).catch((e) => e);
    expect(err).toBeInstanceOf(ExternalServiceError);
    expect(err).toMatchObject({ code: 'http_503', retryable: true });

    const tokensBefore = fake.calls.filter((c) => c.path === '/token').length;
    fake.state.expireNextAccess = true;
    await p.freeBusy(ctx(), { from: '2099-03-02T00:00:00Z', to: '2099-03-03T00:00:00Z' });
    expect(fake.calls.filter((c) => c.path === '/token').length).toBe(tokensBefore + 1);
  });

  it('Widerruf: danach ist kein Zugriff mehr möglich', async () => {
    const c = new GoogleCalendarConnector(api);
    await c.revoke({ refreshToken: FAKE_GOOGLE_CAL.refreshToken });
    expect(fake.state.revoked).toContain(FAKE_GOOGLE_CAL.refreshToken);
    await expect(c.refresh({ refreshToken: FAKE_GOOGLE_CAL.refreshToken })).rejects.toMatchObject({ code: 'token_invalid' });
  });
});
