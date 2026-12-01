/**
 * Google Kalender live über HTTP: Rückleitung nach der Google-Anmeldung, Kalender im Integrationscenter ohne
 * Zugangsdaten, Auswahl im KI-Setter. Gegen einen lokalen Nachbau von Google OAuth und der Calendar API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer, SESSION_COOKIE } from '../src/server.js';
import { createCore, loadConfig, silentLogger, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';
import { FAKE_GOOGLE_CAL, fakeGoogleCalendarEnv, startFakeGoogleCalendar, type FakeGoogleCalendar } from '../../../packages/integrations/test/fake-google-calendar.js';

let fake: FakeGoogleCalendar;
let deps: CoreDeps;
let app: FastifyInstance;

beforeAll(async () => {
  fake = await startFakeGoogleCalendar();
  deps = createCore(loadConfig({ ...process.env, ...fakeGoogleCalendarEnv(fake) }), { log: silentLogger });
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
  await fake.close();
});

describe('Rückleitung nach der Google-Kalender-Anmeldung', () => {
  it('fehlende Berechtigung wird erklärt; Erfolg übernimmt die Kalender; Zugangsdaten werden nie ausgeliefert', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = `${SESSION_COOKIE}=${u.sessionToken}`;
    const start = await app.inject({ method: 'POST', url: '/api/actions/integration.startLiveConnect', headers: { 'x-okun-request': '1', 'content-type': 'application/json', cookie }, payload: { provider: 'google_calendar' } });
    expect(start.statusCode).toBe(200);
    const state = new URL((start.json() as { data: { url: string } }).data.url).searchParams.get('state')!;
    const go = (q: Record<string, string>) => app.inject({ method: 'GET', url: `/api/integrations/google_calendar/callback?${new URLSearchParams(q)}`, headers: { cookie } });

    // Fremder Anbieter im state passt nicht zur Rückleitung
    let res = await app.inject({ method: 'GET', url: `/api/integrations/google_ads/callback?${new URLSearchParams({ code: 'kalender-code', state })}`, headers: { cookie } });
    expect(new URL(String(res.headers.location)).searchParams.get('reason')).toBe('state');

    res = await go({ code: 'nur-lesen', state });
    expect(Object.fromEntries(new URL(String(res.headers.location)).searchParams)).toEqual({ provider: 'google_calendar', connect: 'failed', reason: 'permission' });

    res = await go({ code: 'kalender-code', state });
    expect(Object.fromEntries(new URL(String(res.headers.location)).searchParams)).toEqual({ provider: 'google_calendar', connect: 'ok' });

    const center = await app.inject({ method: 'GET', url: '/api/integrations/center', headers: { cookie } });
    expect(center.body).not.toContain(FAKE_GOOGLE_CAL.refreshToken);
    const cal = (center.json() as { library: { provider: string; state: string; connections: { mode: string; resources: { externalId: string; type: string; selected: boolean }[] }[] }[] }).library.find((l) => l.provider === 'google_calendar')!;
    expect(cal.state).toBe('connected');
    expect(cal.connections[0]!.mode).toBe('live');
    expect(cal.connections[0]!.resources.map((r) => r.externalId).sort()).toEqual([FAKE_GOOGLE_CAL.team, FAKE_GOOGLE_CAL.primary].sort());
    expect(cal.connections[0]!.resources.find((r) => r.selected)!.externalId).toBe(FAKE_GOOGLE_CAL.primary);

    // Im KI-Setter als Buchungskalender wählbar (ohne Testkalender-Kennzeichnung)
    const setter = await app.inject({ method: 'GET', url: '/api/setter/overview', headers: { cookie } });
    expect(setter.statusCode).toBe(200);
    const conns = (setter.json() as { calendarConnections: { provider: string; mode: string; label: string }[] }).calendarConnections;
    expect(conns).toEqual([expect.objectContaining({ provider: 'google_calendar', mode: 'live', label: FAKE_GOOGLE_CAL.primary })]);
  });
});
