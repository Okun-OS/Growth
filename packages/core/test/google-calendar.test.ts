/**
 * Google Kalender live (I24, WA22–WA25) gegen einen lokalen Nachbau von Google OAuth und der Calendar API – keine
 * echten Zugänge, keine echten Termine: Anmeldung mit Kalenderauswahl, Setter bietet nur wirklich freie Zeiten an,
 * bucht mit Einladung an den Lead, Absage storniert im Kalender, Trennen widerruft den Zugriff.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { appointments, conversations, integrationConnections, integrationResources, setterConfigs, withTenant } from '@okun/db';
import { createCore, loadConfig, readOauthState, runAction, silentLogger, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant } from './helpers.js';
import { setterHarness, type SetterRun } from './setter-helpers.js';
import { FAKE_GOOGLE_CAL, fakeGoogleCalendarEnv, startFakeGoogleCalendar, type FakeGoogleCalendar } from '../../integrations/test/fake-google-calendar.js';

let fake: FakeGoogleCalendar;
let deps: CoreDeps;
let h: ReturnType<typeof setterHarness>;

beforeAll(async () => {
  fake = await startFakeGoogleCalendar();
  deps = createCore(loadConfig({ ...process.env, ...fakeGoogleCalendarEnv(fake) }), { log: silentLogger });
  h = setterHarness(deps);
});
afterAll(() => fake.close());
beforeEach(() => fake.reset());

const QUESTIONS = [{ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?', required: true, weight: 100 }];
type Setup = Awaited<ReturnType<ReturnType<typeof setterHarness>['setup']>>;
const connectCalendar = async (run: SetterRun) => (await run<{ connectionId: string }>('integration.completeLiveConnect', { provider: 'google_calendar', code: 'kalender-code' })).data.connectionId;

/** Gespräch bis zum Terminangebot führen */
async function untilOffer(t: Setup) {
  const lead = await t.newLead();
  await h.drain(t.tenantId);
  const conv = (await t.conversationOf(lead.leadId))!;
  for (const text of ['Ja, gerne', 'Wir sind etwa 40 Leute', 'Ja, ein Termin wäre gut']) {
    await t.inbound(conv.id, text);
    await h.drain(t.tenantId);
  }
  const [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
  expect(c!.offeredSlots.length).toBeGreaterThan(0);
  return { lead, conv };
}

describe('Google Kalender verbinden', () => {
  it('Anmeldung an Unternehmen und Person gebunden; Kalender übernommen, Hauptkalender gewählt; Zugang verschlüsselt', async () => {
    const u = await createUserWithTenant(deps);
    const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
    const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });

    const start = await run<{ url: string }>('integration.startLiveConnect', { provider: 'google_calendar' });
    const url = new URL(start.data.url);
    expect(url.origin).toBe('https://accounts.google.test');
    expect(url.searchParams.get('redirect_uri')).toBe(`${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/integrations/google_calendar/callback`);
    expect(url.searchParams.get('scope')).toContain('calendar.events');
    expect(readOauthState(deps, url.searchParams.get('state')!)).toEqual({ tenantId: u.tenantId, userId: u.userId, provider: 'google_calendar' });

    const denied = await run<{ ok: boolean; reason: string }>('integration.completeLiveConnect', { provider: 'google_calendar', code: 'nur-lesen' });
    expect(denied.data).toMatchObject({ ok: false, reason: 'permission' });

    const r = await run<{ ok: boolean; calendars: number }>('integration.completeLiveConnect', { provider: 'google_calendar', code: 'kalender-code' });
    expect(r.data).toMatchObject({ ok: true, calendars: 2 });
    const [conn] = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.provider, 'google_calendar')));
    expect(conn).toMatchObject({ mode: 'live', status: 'connected', accountLabel: FAKE_GOOGLE_CAL.primary });
    expect(conn!.credentialsEncrypted).not.toContain(FAKE_GOOGLE_CAL.refreshToken);
    const res = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn!.id)));
    expect(res).toHaveLength(2);
    expect(res.find((x) => x.selected)!.externalId).toBe(FAKE_GOOGLE_CAL.primary);

    // Trennen widerruft den Zugriff bei Google und löscht die Zugangsdaten
    await run('integration.disconnect', { connectionId: conn!.id, confirm: true });
    expect(fake.state.revoked).toContain(FAKE_GOOGLE_CAL.refreshToken);
    const [after] = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.id, conn!.id)));
    expect(after).toMatchObject({ status: 'disconnected', credentialsEncrypted: null });
  });
});

describe('KI-Setter bucht im Google Kalender', () => {
  it('nur freie Zeiten, Buchung mit Einladung an den Lead, Absage storniert den Google-Termin', async () => {
    const t = await h.setup({ booking: true, followups: false, questions: QUESTIONS, connectCalendar });
    const lead = await t.newLead();
    await h.drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    for (const text of ['Ja, gerne', 'Wir sind etwa 40 Leute']) {
      await t.inbound(conv.id, text);
      await h.drain(t.tenantId);
    }
    // Vor dem Angebot: ein fremder Termin belegt den Kalender in den nächsten Tagen ganztägig bis auf Lücken
    const now = Date.now();
    const blocked = { start: new Date(now).toISOString(), end: new Date(now + 26 * 3_600_000).toISOString() };
    fake.state.busy.push(blocked);

    await t.inbound(conv.id, 'Ja, ein Termin wäre gut');
    await h.drain(t.tenantId);
    const [c1] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c1!.offeredSlots.length).toBeGreaterThan(0);
    for (const s of c1!.offeredSlots) expect(new Date(s.start).getTime()).toBeGreaterThanOrEqual(new Date(blocked.end).getTime());
    expect(fake.calls.some((c) => c.path.endsWith('/freeBusy') && c.body.items[0].id === FAKE_GOOGLE_CAL.primary)).toBe(true);

    await t.inbound(conv.id, 'Der erste passt');
    await h.drain(t.tenantId);
    const [appt] = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appt).toMatchObject({ status: 'confirmed', provider: 'google_calendar', bookedBy: 'setter' });
    const ev = fake.events.get(appt!.externalEventId!)!;
    expect(ev).toBeTruthy();
    expect(ev.status).toBe('confirmed');
    expect(ev.calendarId).toBe(FAKE_GOOGLE_CAL.primary);
    expect(ev.start.dateTime).toBe(appt!.startsAt.toISOString());
    expect(ev.summary).toContain('Termin mit Mia');
    // Einladung an die E-Mail-Adresse des Leads
    expect(ev.attendees).toHaveLength(1);
    expect(ev.attendees![0]!.email).toMatch(/^mia\d+-[a-z0-9]+@example\.test$/);
    expect(fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/events'))!.query.sendUpdates).toBe('all');
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)).toMatchObject({ purpose: 'booking_confirmation', status: 'sent' });

    // Absage im Chat → erst nach Bestätigung durch Google als storniert
    await t.inbound(conv.id, 'Ich muss den Termin leider absagen');
    await h.drain(t.tenantId);
    const [after] = await t.tx((x) => x.select().from(appointments).where(eq(appointments.id, appt!.id)));
    expect(after!.status).toBe('cancelled');
    expect(fake.events.get(appt!.externalEventId!)!.status).toBe('cancelled');
    expect((await t.messagesOf(conv.id)).at(-1)!.body).toContain('ist abgesagt');
  });

  it('ohne Einladungswunsch keine Teilnehmer; kurze Störung bei Google wird einmal wiederholt – ein Termin', async () => {
    const t = await h.setup({ booking: true, followups: false, questions: QUESTIONS, connectCalendar });
    // Einladung abschalten (neue Version veröffentlichen)
    const [cfg] = await t.tx((x) => x.select().from(setterConfigs));
    const def = structuredClone(cfg!.draft);
    def.booking.inviteLead = false;
    await t.run('setter.saveDraft', { campaignId: null, definition: def });
    await t.run('setter.publish', { configId: cfg!.id });

    const { lead, conv } = await untilOffer(t);
    fake.state.failInserts = 1;
    await t.inbound(conv.id, 'Der erste passt');
    await h.drain(t.tenantId);
    const appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appts).toHaveLength(1);
    expect(appts[0]).toMatchObject({ status: 'confirmed', provider: 'google_calendar' });
    expect(fake.events.size).toBe(1);
    expect(fake.events.get(appts[0]!.externalEventId!)!.attendees).toBeUndefined();
    expect(fake.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/events')).every((c) => c.query.sendUpdates === 'none')).toBe(true);
  });

  it('Google dauerhaft gestört → keine Scheinbuchung, ehrliche Übergabe an einen Menschen', async () => {
    const t = await h.setup({ booking: true, followups: false, questions: QUESTIONS, connectCalendar });
    const { lead, conv } = await untilOffer(t);
    fake.state.failInserts = 5;
    await t.inbound(conv.id, 'Der erste passt');
    await h.drain(t.tenantId);
    expect(await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)))).toHaveLength(0);
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.some((m) => m.purpose === 'booking_confirmation')).toBe(false);
    const [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.aiState).toBe('paused');
    expect(c!.handoverReason).toMatch(/Buchung nicht möglich: Google Kalender/);
  });
});
