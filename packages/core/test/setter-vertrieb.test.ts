/**
 * KI-Setter im Vertrieb (Speed-to-Lead, Hot Leads, Übergabepunkt, No-Show-Nachfassen, Reaktivierung, Kennzahlen,
 * Wochenbericht). Alle externen Aktionen laufen über Testadapter – keine echten Nachrichten oder Termine.
 */
import { describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { appointments, conversations, leads, messages, notifications, setterReactivations } from '@okun/db';
import { nextBusinessTime, QUIET_HOURS, withinBusinessHours, zonedTimeToUtc } from '@okun/shared';
import { isoWeek, listSetterConversations, reactivationPreview, sendSetterWeeklyReport, setterKpis } from '../src/index.js';
import { deps, drain, sentTo, setup } from './setter-helpers.js';

const QUESTIONS = [{ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?', required: true, weight: 100 }];

/** Gespräch bis zur Qualifizierung (ohne Termin) bzw. bis zum gebuchten Termin */
async function converse(t: Awaited<ReturnType<typeof setup>>, lines: string[]) {
  const lead = await t.newLead();
  await drain(t.tenantId);
  const conv = (await t.conversationOf(lead.leadId))!;
  for (const text of lines) {
    await t.inbound(conv.id, text);
    await drain(t.tenantId);
  }
  return { lead, conv };
}

const reload = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, id))))[0]!;

describe('KI-Setter im Vertrieb', () => {
  it('Speed-to-Lead: sofort auch außerhalb der Geschäftszeiten, nie in der Nachtruhe (22–7 Uhr)', () => {
    const tz = 'Europe/Berlin';
    const evening = zonedTimeToUtc(2026, 12, 2, 21, 0, tz);
    expect(withinBusinessHours(evening, QUIET_HOURS, tz)).toBe(true);
    expect(nextBusinessTime(evening, QUIET_HOURS, tz)).toEqual(evening);
    const night = zonedTimeToUtc(2026, 12, 2, 23, 30, tz);
    expect(nextBusinessTime(night, QUIET_HOURS, tz)).toEqual(zonedTimeToUtc(2026, 12, 3, 7, 0, tz));
    const sunday = zonedTimeToUtc(2026, 12, 6, 10, 0, tz);
    expect(withinBusinessHours(sunday, QUIET_HOURS, tz)).toBe(true);
  });

  it('Hot Lead: qualifiziert ohne Termin wird markiert und gemeldet; der gebuchte Termin hebt die Markierung auf', async () => {
    const from = new Date(Date.now() - 60_000);
    const t = await setup({ booking: true, followups: false, questions: QUESTIONS });
    const { lead, conv } = await converse(t, ['Ja, gerne', 'Wir sind etwa 40 Leute']);
    let c = await reload(t, conv.id);
    expect(c.hotSince).toBeTruthy();
    expect(c.hotReason).toContain('noch kein Termin');
    const notes = await t.tx((x) => x.select().from(notifications).where(eq(notifications.type, 'hot_lead')));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toContain('Hot Lead');
    const hot = await t.tx((x) => listSetterConversations(x, { status: 'open', page: 1, hot: true }));
    expect(hot.rows.map((r) => r.id)).toEqual([conv.id]);

    for (const text of ['Ja, ein Termin wäre gut', 'Der erste passt']) {
      await t.inbound(conv.id, text);
      await drain(t.tenantId);
    }
    const appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appts).toHaveLength(1);
    c = await reload(t, conv.id);
    expect(c.hotSince).toBeNull();
    expect((await t.tx((x) => listSetterConversations(x, { status: 'open', page: 1, hot: true }))).rows).toHaveLength(0);

    // Kennzahlen wie im Setter-Vertrieb üblich – mit Zähler und Nenner
    const k = await t.tx((x) => setterKpis(x, from, new Date(Date.now() + 60_000)));
    expect(k.conversations).toBe(1);
    expect(k.touchpoints).toBe((await t.messagesOf(conv.id)).filter((m) => m.direction === 'out' && ['sent', 'delivered', 'read'].includes(m.status)).length);
    expect(k.speedToLeadSeconds).not.toBeNull();
    expect(k.speedToLeadSeconds!).toBeGreaterThanOrEqual(0);
    expect(k.settingRate).toMatchObject({ num: 1, den: 1, value: 1 });
    expect(k.showRate).toMatchObject({ num: 0, den: 0, value: null });
    expect(k.hotLeads).toBe(0);
  });

  it('Übergabepunkt: ab dem eingestellten Score übernimmt der Vertrieb, die KI pausiert', async () => {
    const t = await setup({ booking: false, followups: false, questions: QUESTIONS, handoffAtScore: 50 });
    const { conv } = await converse(t, ['Ja, gerne', 'Wir sind etwa 40 Leute']);
    const c = await reload(t, conv.id);
    expect(c.aiState).toBe('paused');
    expect(c.handoverReason).toMatch(/Übergabepunkt erreicht \(Score 100 von mindestens 50\)/);
    expect(c.handoverSummary).toMatchObject({ qualification: { status: 'qualified' } });
    const last = (await t.messagesOf(conv.id)).at(-1)!;
    expect(last).toMatchObject({ purpose: 'handover', status: 'sent' });
    expect(last.body).toContain('übernimmt ab hier');
    // Weitere Nachrichten des Leads beantwortet nicht mehr die KI
    await t.inbound(conv.id, 'Super, danke!');
    await drain(t.tenantId);
    expect((await t.messagesOf(conv.id)).at(-1)!.direction).toBe('in');
  });

  it('No-Show: Nachfassen mit genehmigter Vorlage, neuer Termin direkt im Chat', async () => {
    const from = new Date(Date.now() - 60_000);
    const t = await setup({ booking: true, followups: false, questions: QUESTIONS, noShow: true });
    const { lead, conv } = await converse(t, ['Ja, gerne', 'Wir sind etwa 40 Leute', 'Ja, ein Termin wäre gut', 'Der erste passt']);
    const [appt] = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    // Termin liegt in der Vergangenheit, der Lead ist nicht erschienen
    await t.tx((x) => x.update(appointments).set({ startsAt: new Date(Date.now() - 2 * 3600_000), endsAt: new Date(Date.now() - 1.5 * 3600_000) }).where(eq(appointments.id, appt!.id)));
    const res = await t.run<{ noShowFollowup: boolean }>('appointment.setStatus', { appointmentId: appt!.id, status: 'no_show' });
    expect(res.data.noShowFollowup).toBe(true);
    expect(res.summary).toContain('fasst nach');
    await drain(t.tenantId);
    let msgs = await t.messagesOf(conv.id);
    const ns = msgs.find((m) => m.purpose === 'no_show_followup')!;
    expect(ns).toMatchObject({ kind: 'template', status: 'sent', templateId: t.templates.noShow });
    expect(ns.body).toContain('nicht geklappt');
    expect((await reload(t, conv.id)).phase).toBe('appointment');

    // Lead antwortet → neuer Termin wird angeboten und gebucht
    for (const text of ['Ja, gerne einen neuen Termin', 'Der erste passt']) {
      await t.inbound(conv.id, text);
      await drain(t.tenantId);
    }
    const appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)).orderBy(appointments.createdAt));
    expect(appts.map((a) => a.status)).toEqual(['no_show', 'confirmed']);
    msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)).toMatchObject({ purpose: 'booking_confirmation' });

    // Kein zweites Nachfassen für denselben Termin; Show-Rate berücksichtigt den No-Show
    await t.run('appointment.setStatus', { appointmentId: appt!.id, status: 'completed' });
    const k = await t.tx((x) => setterKpis(x, from, new Date(Date.now() + 60_000)));
    expect(k.showRate.den).toBeGreaterThanOrEqual(1);
    expect(msgs.filter((m) => m.purpose === 'no_show_followup')).toHaveLength(1);
  });

  it('Reaktivierung von Bestandsleads: nur mit Opt-in, Vorschau ohne Versand, genehmigte Vorlage, protokolliert', async () => {
    const t = await setup({ followups: false });
    const reached = await t.newLead({ firstName: 'Ana' });
    const noConsent = await t.newLead({ consent: false, firstName: 'Ben' });
    const optedOut = await t.newLead({ firstName: 'Cem' });
    await drain(t.tenantId);
    const convOut = (await t.conversationOf(optedOut.leadId))!;
    await t.inbound(convOut.id, 'Stopp, bitte keine Nachrichten mehr');
    await drain(t.tenantId);
    // Bestand: Leads und bisherige Nachrichten liegen 30 Tage zurück
    const old = new Date(Date.now() - 30 * 86400_000);
    await t.tx(async (x) => {
      await x.update(leads).set({ createdAt: old }).where(sql`true`);
      await x.update(messages).set({ createdAt: old, sentAt: old }).where(sql`true`);
    });
    const tpl = await t.run<{ templateId: string }>('setter.createTemplate', { name: 'reaktivierung_test', category: 'marketing', purpose: 'reactivation', body: 'Hallo {{vorname}}, ist das Thema bei dir noch aktuell? Gern finden wir einen Termin.' });

    // Nicht genehmigte Vorlage → kein Versand
    await expect(t.run('setter.startReactivation', { segment: 'no_appointment', templateId: tpl.data.templateId, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });
    await t.run('setter.submitTemplate', { templateId: tpl.data.templateId });
    await drain(t.tenantId);

    const preview = await t.tx((x) => reactivationPreview(x, { segment: 'no_appointment', minAgeDays: 14 }));
    expect(preview.willContact).toBe(1);
    expect(preview.skipped).toEqual([expect.objectContaining({ reason: 'no_opt_in', count: 1 })]);
    const notReached = await t.tx((x) => reactivationPreview(x, { segment: 'not_reached', minAgeDays: 14 }));
    expect(notReached.willContact).toBe(1);
    expect(sentTo(reached.phone)).toHaveLength(1);

    const res = await t.run<{ queued: number; reactivationId: string }>('setter.startReactivation', { segment: 'not_reached', minAgeDays: 14, templateId: tpl.data.templateId, confirm: true });
    expect(res.data.queued).toBe(1);
    await drain(t.tenantId);
    const conv = (await t.conversationOf(reached.leadId))!;
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)).toMatchObject({ purpose: 'reactivation', kind: 'template', status: 'sent' });
    expect(msgs.at(-1)!.body).toContain('Hallo Ana');
    expect(sentTo(reached.phone)).toHaveLength(2);
    expect(sentTo(noConsent.phone)).toHaveLength(0);
    expect(sentTo(optedOut.phone)).toHaveLength(1); // nur die Erstnachricht vor dem Opt-out
    const [run] = await t.tx((x) => x.select().from(setterReactivations).where(eq(setterReactivations.id, res.data.reactivationId)));
    expect(run).toMatchObject({ status: 'completed', queued: 1, segment: 'not_reached' });

    // Gerade angeschrieben → keine erneute Ansprache innerhalb der Mindestwartezeit
    await expect(t.run('setter.startReactivation', { segment: 'not_reached', minAgeDays: 14, templateId: tpl.data.templateId, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });
    // Reaktivierung ist eine bewusste Entscheidung des Teams – nicht durch die Growth AI auslösbar
    const ai = deps.registry.get('setter.startReactivation');
    expect(ai?.aiExposed).toBe(false);
  });

  it('Wochenbericht: montags ab 7 Uhr einmal je Woche mit den Kennzahlen der Vorwoche', async () => {
    const t = await setup({ followups: false });
    await t.newLead();
    await drain(t.tenantId);
    // Nächster Montag 8 Uhr (Berlin): Die Vorwoche enthält das heutige Gespräch
    const tz = 'Europe/Berlin';
    const now = new Date();
    let monday = new Date(now.getTime() + 86400_000);
    while (new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(monday) !== 'Mon') monday = new Date(monday.getTime() + 86400_000);
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(monday).split('-').map(Number) as [number, number, number];
    const due = zonedTimeToUtc(y, m, d, 8, 0, tz);
    expect(await sendSetterWeeklyReport(deps, t.tenantId, zonedTimeToUtc(y, m, d, 6, 30, tz))).toEqual({ skipped: 'not_due' });
    const res = await sendSetterWeeklyReport(deps, t.tenantId, due);
    expect(res).toMatchObject({ sent: true });
    const [n] = await t.tx((x) => x.select().from(notifications).where(and(eq(notifications.type, 'setter_report'))));
    const week = isoWeek(new Date(due.getTime() - 4 * 86400_000)).week;
    expect(n!.title).toBe(`KI-Setter Wochenbericht KW ${week}/${isoWeek(new Date(due.getTime() - 4 * 86400_000)).year}`);
    expect(n!.body).toContain('Bearbeitete Leads: 1');
    expect(n!.body).toContain('Setting-Rate');
    expect(n!.body).toContain('Show-Rate');
    expect(await sendSetterWeeklyReport(deps, t.tenantId, new Date(due.getTime() + 3600_000))).toEqual({ skipped: 'already_sent' });
  });
});
