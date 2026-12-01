/**
 * Outlook-Kalender live (I21, WA22–WA25) gegen einen Nachbau von Microsoft-Anmeldung und Graph – keine echten Zugänge:
 * Anmeldung an Unternehmen/Person gebunden, Kalender übernommen, Setter bucht nur freie Zeiten mit Einladung,
 * Absage löscht den Termin, erneuerte Refresh-Tokens werden verschlüsselt nachgeführt.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { appointments, conversations, integrationConnections, integrationResources, withTenant } from '@okun/db';
import { createCore, loadConfig, readOauthState, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { setterHarness, type SetterRun } from './setter-helpers.js';
import { FAKE_MS, fakeMicrosoftEnv, startFakeMicrosoft, type FakeMicrosoft } from '../../integrations/test/fake-microsoft.js';

let fake: FakeMicrosoft;
let deps: CoreDeps;
let h: ReturnType<typeof setterHarness>;

beforeAll(async () => {
  fake = await startFakeMicrosoft();
  deps = createCore(loadConfig({ ...process.env, ...fakeMicrosoftEnv(fake) }), { log: silentLogger });
  h = setterHarness(deps);
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const QUESTIONS = [{ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?', required: true, weight: 100 }];
const connectCalendar = async (run: SetterRun) => (await run<{ connectionId: string }>('integration.completeLiveConnect', { provider: 'microsoft_calendar', code: 'outlook-code' })).data.connectionId;

describe('Outlook-Kalender verbinden', () => {
  it('Anmeldung gebunden, Kalender übernommen (Standard gewählt), Zugang verschlüsselt; Trennen löscht Zugangsdaten', async () => {
    const u = await createUserWithTenant(deps);
    const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
    const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
    const start = await run<{ url: string }>('integration.startLiveConnect', { provider: 'microsoft_calendar' });
    const url = new URL(start.data.url);
    expect(url.searchParams.get('redirect_uri')).toBe(`${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/integrations/microsoft_calendar/callback`);
    expect(readOauthState(deps, url.searchParams.get('state')!)).toEqual({ tenantId: u.tenantId, userId: u.userId, provider: 'microsoft_calendar' });
    expect((await run<{ ok: boolean; reason: string }>('integration.completeLiveConnect', { provider: 'microsoft_calendar', code: 'ohne-kalender' })).data).toMatchObject({ ok: false, reason: 'permission' });
    const r = await run<{ ok: boolean; calendars: number }>('integration.completeLiveConnect', { provider: 'microsoft_calendar', code: 'outlook-code' });
    expect(r.data).toMatchObject({ ok: true, calendars: 2 });
    const [conn] = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'microsoft_calendar')));
    expect(conn).toMatchObject({ mode: 'live', status: 'connected', accountLabel: FAKE_MS.mail });
    expect(conn!.credentialsEncrypted).not.toMatch(/MS_REFRESH/);
    const res = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn!.id)));
    expect(res.find((x) => x.selected)!.externalId).toBe(FAKE_MS.defaultCal);
    await run('integration.disconnect', { connectionId: conn!.id, confirm: true });
    const [after] = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.id, conn!.id)));
    expect(after).toMatchObject({ status: 'disconnected', credentialsEncrypted: null });
  });
});

describe('KI-Setter bucht im Outlook-Kalender', () => {
  it('nur freie Zeiten, Einladung an den Lead, Absage löscht den Termin; erneuerter Token gespeichert', async () => {
    // Kurzlebige Zugriffs-Tokens → jede Abfrage erneuert den Token (Microsoft gibt dabei neue Refresh-Tokens aus)
    fake.state.expiresIn = 30;
    const t = await h.setup({ booking: true, followups: false, questions: QUESTIONS, connectCalendar });
    const lead = await t.newLead();
    await h.drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    for (const text of ['Ja, gerne', 'Wir sind etwa 40 Leute']) {
      await t.inbound(conv.id, text);
      await h.drain(t.tenantId);
    }
    const blocked = { start: new Date().toISOString(), end: new Date(Date.now() + 26 * 3_600_000).toISOString() };
    fake.state.busy.push(blocked);
    await t.inbound(conv.id, 'Ja, ein Termin wäre gut');
    await h.drain(t.tenantId);
    const [c1] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c1!.offeredSlots.length).toBeGreaterThan(0);
    for (const s of c1!.offeredSlots) expect(new Date(s.start).getTime()).toBeGreaterThanOrEqual(new Date(blocked.end).getTime());

    await t.inbound(conv.id, 'Der erste passt');
    await h.drain(t.tenantId);
    const [appt] = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appt).toMatchObject({ status: 'confirmed', provider: 'microsoft_calendar', bookedBy: 'setter' });
    const ev = fake.events.get(appt!.externalEventId!)!;
    expect(ev.calendarId).toBe(FAKE_MS.defaultCal);
    expect(ev.attendees![0]!.emailAddress.address).toMatch(/@example\.test$/);
    expect(new Date(`${ev.start.dateTime}Z`).toISOString()).toBe(appt!.startsAt.toISOString());

    // Microsoft hat bei den Abfragen neue Refresh-Tokens ausgegeben → der neueste liegt verschlüsselt in der Verbindung
    const [conn] = await t.tx((x) => x.select().from(integrationConnections).where(eq(integrationConnections.provider, 'microsoft_calendar')));
    const stored = JSON.parse(deps.crypto.decrypt(conn!.credentialsEncrypted!)) as { refreshToken: string };
    expect(stored.refreshToken).toBe(fake.state.refreshTokens.at(-1));
    expect(fake.state.refreshTokens.length).toBeGreaterThan(2);

    await t.inbound(conv.id, 'Ich muss den Termin leider absagen');
    await h.drain(t.tenantId);
    const [after] = await t.tx((x) => x.select().from(appointments).where(eq(appointments.id, appt!.id)));
    expect(after!.status).toBe('cancelled');
    expect(fake.events.has(appt!.externalEventId!)).toBe(false);
  });
});
