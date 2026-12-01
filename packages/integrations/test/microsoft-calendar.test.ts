/**
 * Outlook-Kalender-Adapter gegen einen Nachbau von Microsoft-Anmeldung und Graph: Anmeldung mit Offline-Zugriff,
 * beschreibbare Kalender (Standard zuerst), belegte Zeiten in UTC, idempotente Buchung mit Einladung (transactionId),
 * Absage, erneuerter Refresh-Token wird gemeldet.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MICROSOFT_CALENDAR_SCOPES, MicrosoftCalendarConnector, MicrosoftCalendarProvider, MicrosoftGraphCalendar, MicrosoftOAuth, type CalendarContext } from '../src/index.js';
import { FAKE_MS, startFakeMicrosoft, type FakeMicrosoft } from './fake-microsoft.js';

let fake: FakeMicrosoft;
let api: MicrosoftGraphCalendar;

beforeAll(async () => {
  fake = await startFakeMicrosoft();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.reset();
  api = new MicrosoftGraphCalendar(new MicrosoftOAuth({ clientId: FAKE_MS.clientId, clientSecret: FAKE_MS.clientSecret, authBase: fake.url }), { graphBase: fake.url });
});

const slot = { start: '2099-03-02T09:00:00.000Z', end: '2099-03-02T09:30:00.000Z', timezone: 'Europe/Berlin', summary: 'Sommer Solar: Termin mit Mia', description: 'Vereinbart per WhatsApp über OKUN Growth.' };

async function connected() {
  const r = await new MicrosoftCalendarConnector(api).complete({ code: 'outlook-code', redirectUri: 'https://okun-growth.com/cb' });
  const rotated: string[] = [];
  const ctx: CalendarContext = { connectionId: 'c-ms', provider: 'microsoft_calendar', mode: 'live', accessToken: null, refreshToken: r.credentials.refreshToken!, calendarId: FAKE_MS.defaultCal, onRefreshTokenRotated: async (t) => void rotated.push(t) };
  return { r, ctx, rotated };
}

describe('Anmeldung', () => {
  it('Anmeldeadresse mit Offline-Zugriff und Kalenderrecht; nur beschreibbare Kalender, Standard zuerst', async () => {
    const url = new URL(new MicrosoftCalendarConnector(api).authorizeUrl({ redirectUri: 'https://okun-growth.com/api/integrations/microsoft_calendar/callback', state: 'st.1' }));
    expect(url.pathname).toBe('/common/oauth2/v2.0/authorize');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(MICROSOFT_CALENDAR_SCOPES);
    expect(url.searchParams.get('response_mode')).toBe('query');
    const { r } = await connected();
    expect(r.accountLabel).toBe(FAKE_MS.mail);
    expect(r.resources.map((x) => x.externalId)).toEqual([FAKE_MS.defaultCal, FAKE_MS.teamCal]);
    expect(r.resources[0]!.name).toBe('Kalender (Standardkalender)');
    // Der beim Abfragen erneuerte Refresh-Token wird gespeichert (nicht der ursprüngliche)
    expect(r.credentials.refreshToken).toBe(fake.state.refreshTokens.at(-1));
  });

  it('ohne Kalenderrecht bzw. mit ungültigem Code klar abgelehnt', async () => {
    const c = new MicrosoftCalendarConnector(api);
    await expect(c.complete({ code: 'ohne-kalender', redirectUri: 'https://okun-growth.com/cb' })).rejects.toMatchObject({ code: 'permission' });
    const err = await c.complete({ code: 'falsch', redirectUri: 'https://okun-growth.com/cb' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'token_invalid' });
    expect(err.message).not.toContain('Trace ID');
  });
});

describe('Verfügbarkeit und Buchung', () => {
  it('belegte Zeiten in UTC; Buchung mit Einladung, Wiederholung ohne Doppeltermin; Absage', async () => {
    const { ctx } = await connected();
    fake.state.busy.push({ start: '2099-03-02T10:00:00Z', end: '2099-03-02T11:00:00Z' });
    const p = new MicrosoftCalendarProvider(api);
    expect(await p.freeBusy(ctx, { from: '2099-03-02T00:00:00Z', to: '2099-03-03T00:00:00Z' })).toEqual([{ start: '2099-03-02T10:00:00.000Z', end: '2099-03-02T11:00:00.000Z' }]);
    expect(fake.calls.find((c) => c.path.includes('calendarView'))!.headers.prefer).toBe('outlook.timezone="UTC"');

    const r1 = await p.createEvent(ctx, { ...slot, attendeeEmail: 'mia@example.test', idempotencyKey: 'setter-book:conv-1:2099-03-02T09:00:00.000Z' });
    const ev = fake.events.get(r1.externalEventId)!;
    expect(ev).toMatchObject({ subject: slot.summary, start: { dateTime: '2099-03-02T09:00:00', timeZone: 'UTC' }, attendees: [{ emailAddress: { address: 'mia@example.test' }, type: 'required' }] });
    const r2 = await p.createEvent(ctx, { ...slot, attendeeEmail: 'mia@example.test', idempotencyKey: 'setter-book:conv-1:2099-03-02T09:00:00.000Z' });
    expect(r2.externalEventId).toBe(r1.externalEventId);
    expect(fake.events.size).toBe(1);
    expect(await p.freeBusy(ctx, { from: slot.start, to: slot.end })).toHaveLength(1);

    await p.cancelEvent(ctx, { externalEventId: r1.externalEventId });
    expect(fake.events.size).toBe(0);
    await p.cancelEvent(ctx, { externalEventId: r1.externalEventId }); // bereits gelöscht → ok
    await expect(p.freeBusy({ ...ctx, calendarId: 'gibt-es-nicht' }, { from: slot.start, to: slot.end })).rejects.toMatchObject({ code: 'calendar_unavailable' });
  });

  it('erneuerter Refresh-Token wird gemeldet; Serverfehler wiederholbar', async () => {
    const { ctx, rotated } = await connected();
    // Neuer Adapter (leerer Token-Speicher) → Erneuerung mit dem gespeicherten Refresh-Token
    const fresh = new MicrosoftCalendarProvider(new MicrosoftGraphCalendar(new MicrosoftOAuth({ clientId: FAKE_MS.clientId, clientSecret: FAKE_MS.clientSecret, authBase: fake.url }), { graphBase: fake.url }));
    await fresh.freeBusy(ctx, { from: slot.start, to: slot.end });
    expect(rotated).toEqual([fake.state.refreshTokens.at(-1)]);
    fake.state.failInserts = 1;
    await expect(fresh.createEvent(ctx, { ...slot, idempotencyKey: 'k-fehler' })).rejects.toMatchObject({ code: 'http_503', retryable: true });
  });
});
