/**
 * Outlook-Kalender live über HTTP: Rückleitung nach der Microsoft-Anmeldung, Kalender im Integrationscenter ohne
 * Zugangsdaten, Auswahl im KI-Setter. Gegen einen Nachbau von Microsoft-Anmeldung und Graph.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer, SESSION_COOKIE } from '../src/server.js';
import { createCore, loadConfig, silentLogger, type CoreDeps } from '../../../packages/core/src/index.js';
import { createUserWithTenant } from '../../../packages/core/test/helpers.js';
import { FAKE_MS, fakeMicrosoftEnv, startFakeMicrosoft, type FakeMicrosoft } from '../../../packages/integrations/test/fake-microsoft.js';

let fake: FakeMicrosoft;
let deps: CoreDeps;
let app: FastifyInstance;

beforeAll(async () => {
  fake = await startFakeMicrosoft();
  deps = createCore(loadConfig({ ...process.env, ...fakeMicrosoftEnv(fake) }), { log: silentLogger });
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
  await fake.close();
});

describe('Rückleitung nach der Microsoft-Anmeldung', () => {
  it('Abbruch gemeldet; Erfolg übernimmt die Kalender; Zugangsdaten nie ausgeliefert', async () => {
    const u = await createUserWithTenant(deps);
    const cookie = `${SESSION_COOKIE}=${u.sessionToken}`;
    const start = await app.inject({ method: 'POST', url: '/api/actions/integration.startLiveConnect', headers: { 'x-okun-request': '1', 'content-type': 'application/json', cookie }, payload: { provider: 'microsoft_calendar' } });
    expect(start.statusCode).toBe(200);
    const state = new URL((start.json() as { data: { url: string } }).data.url).searchParams.get('state')!;
    const go = (q: Record<string, string>) => app.inject({ method: 'GET', url: `/api/integrations/microsoft_calendar/callback?${new URLSearchParams(q)}`, headers: { cookie } });

    let res = await go({ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent', state });
    expect(new URL(String(res.headers.location)).searchParams.get('connect')).toBe('cancelled');
    res = await go({ code: 'outlook-code', state });
    expect(Object.fromEntries(new URL(String(res.headers.location)).searchParams)).toEqual({ provider: 'microsoft_calendar', connect: 'ok' });

    const center = await app.inject({ method: 'GET', url: '/api/integrations/center', headers: { cookie } });
    expect(center.body).not.toMatch(/MS_REFRESH|MS_ACCESS/);
    const cal = (center.json() as { library: { provider: string; state: string; connections: { mode: string; resources: { externalId: string; selected: boolean }[] }[] }[] }).library.find((l) => l.provider === 'microsoft_calendar')!;
    expect(cal.state).toBe('connected');
    expect(cal.connections[0]!.resources.find((r) => r.selected)!.externalId).toBe(FAKE_MS.defaultCal);
    const setter = await app.inject({ method: 'GET', url: '/api/setter/overview', headers: { cookie } });
    expect((setter.json() as { calendarConnections: { provider: string; mode: string }[] }).calendarConnections).toEqual([expect.objectContaining({ provider: 'microsoft_calendar', mode: 'live' })]);
  });
});
