/** Lead Center: Zuweisung im Rundlauf, Termine (Status, Umbuchung, Kalender-Storno), CSV-Export, Qualifizierungsprofile. */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { appointments, auditLog, jobs, leadEvents, leads, memberships, users, withTenant } from '@okun/db';
import { buildJobHandlers, exportLeadsCsv, ingestLead, JobWorker, listAppointments, qualificationOverview, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  let n = 0;
  const lead = async (extra: Partial<Parameters<typeof ingestLead>[2]> = {}) => {
    n++;
    return tx((x) => ingestLead(x, u.tenantId, { platform: 'okun', source: 'okun_form', campaignId: null, submittedAt: new Date(), contact: { firstName: `Lena${n}`, lastName: 'Test', email: `lc-${n}-${Math.random().toString(36).slice(2, 7)}@example.test` }, ...extra }));
  };
  return { ...u, run, tx, lead };
}

describe('Lead Center (LC08–LC13, LC25, LC36)', () => {
  it('automatische Zuweisung im Rundlauf, ohne Testleads, nur aktive Mitglieder', async () => {
    const t = await setup();
    const [second] = await deps.db.system.insert(users).values({ email: `zweit-${Math.random().toString(36).slice(2, 8)}@example.test`, displayName: 'Zweite Person', emailVerifiedAt: new Date() }).returning();
    await deps.db.system.insert(memberships).values({ tenantId: t.tenantId, userId: second!.id, role: 'sales', status: 'active' });
    await t.run('leadCenter.saveAssignment', { enabled: true, userIds: [t.userId, second!.id] });
    const a = await t.lead();
    const b = await t.lead();
    const c = await t.lead();
    const test = await t.lead({ isTest: true });
    const rows = await t.tx((x) => x.select({ id: leads.id, assignee: leads.assigneeUserId }).from(leads));
    const by = new Map(rows.map((r) => [r.id, r.assignee]));
    expect([by.get(a.leadId), by.get(b.leadId), by.get(c.leadId)]).toEqual([t.userId, second!.id, t.userId]);
    expect(by.get(test.leadId)).toBeNull();
    const ev = await t.tx((x) => x.select().from(leadEvents).where(and(eq(leadEvents.leadId, a.leadId), eq(leadEvents.type, 'assignment'))));
    expect(ev[0]!.summary).toContain('Rundlauf');
    await expect(t.run('leadCenter.saveAssignment', { enabled: true, userIds: [] })).rejects.toThrow(/mindestens eine Person/);
  });

  it('Termine: erfassen, kein Doppeltermin, Status nur nach Beginn, Umbuchung, Kalender-Storno', async () => {
    const t = await setup();
    const l = await t.lead();
    const start = new Date(Date.now() + 2 * 86400_000).toISOString();
    const res = await t.run<{ appointmentId: string }>('appointment.create', { leadId: l.leadId, startsAt: start, durationMinutes: 30 });
    await expect(t.run('appointment.create', { leadId: l.leadId, startsAt: start })).rejects.toThrow(/bereits einen bestätigten Termin/);
    await expect(t.run('appointment.setStatus', { appointmentId: res.data.appointmentId, status: 'completed' })).rejects.toThrow(/Zukunft/);
    const [lead] = await t.tx((x) => x.select().from(leads).where(eq(leads.id, l.leadId)));
    expect(lead!.pipelineStage).toBe('appointment');
    const moved = await t.run<{ appointmentId: string }>('appointment.reschedule', { appointmentId: res.data.appointmentId, startsAt: new Date(Date.now() + 3 * 86400_000).toISOString() });
    const all = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, l.leadId)));
    expect(all.find((x) => x.id === res.data.appointmentId)!.status).toBe('rescheduled');
    expect(all.find((x) => x.id === moved.data.appointmentId)).toMatchObject({ status: 'confirmed', rescheduledFromId: res.data.appointmentId, provider: 'manual' });
    // Vergangener Termin → No-show
    await t.tx((x) => x.update(appointments).set({ startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(Date.now() - 1800_000) }).where(eq(appointments.id, moved.data.appointmentId)));
    await t.run('appointment.setStatus', { appointmentId: moved.data.appointmentId, status: 'no_show' });
    const list = await t.tx((x) => listAppointments(x, { range: 'past', page: 1 }));
    expect(list.rows[0]).toMatchObject({ status: 'no_show' });

    // Kalendertermin (Testkalender) absagen → Storno im Kalender
    const cal = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'google_calendar' });
    const created = await deps.external.calendar.sandbox.createEvent({ connectionId: cal.data.connectionId, provider: 'sandbox', mode: 'sandbox', accessToken: null, calendarId: 'x' }, { start: new Date(Date.now() + 5 * 86400_000).toISOString(), end: new Date(Date.now() + 5 * 86400_000 + 1800_000).toISOString(), summary: 'Test', idempotencyKey: `lc-${Math.random()}` });
    const [ext] = await t.tx((x) =>
      x.insert(appointments).values({ tenantId: t.tenantId, leadId: l.leadId, connectionId: cal.data.connectionId, provider: 'sandbox', externalEventId: created.externalEventId, startsAt: new Date(Date.now() + 5 * 86400_000), endsAt: new Date(Date.now() + 5 * 86400_000 + 1800_000), timezone: 'Europe/Berlin', status: 'confirmed', bookedBy: 'setter' }).returning(),
    );
    await t.run('appointment.setStatus', { appointmentId: ext!.id, status: 'cancelled' });
    const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 10 });
    const [job] = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'appointments.cancelExternal')));
    const [claimed] = await deps.db.system.update(jobs).set({ status: 'running', attempts: 1 }).where(eq(jobs.id, job!.id)).returning();
    await worker.process({ ...claimed!, id: Number(claimed!.id) } as never);
    expect(deps.external.calendar.sandbox.events.get(created.externalEventId)?.cancelled).toBe(true);
  });

  it('CSV-Export: protokolliert, ohne Testleads, Schutz vor Formel-Injektion', async () => {
    const t = await setup();
    await t.lead({ contact: { firstName: '=HYPERLINK("http://x")', lastName: 'Angriff', email: `csv-${Math.random().toString(36).slice(2, 7)}@example.test` } });
    await t.lead({ isTest: true });
    const out = await t.tx((x) => exportLeadsCsv(x, t.tenantId, t.userId, {}));
    expect(out.rows).toBe(1);
    expect(out.csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    const audit = await t.tx((x) => x.select().from(auditLog).where(eq(auditLog.action, 'lead.export')));
    expect(audit).toHaveLength(1);
  });

  it('Qualifizierungsprofile anlegen, ändern, löschen; Übersicht nach Status und Quelle', async () => {
    const t = await setup();
    const p = await t.run<{ profileId: string }>('qualification.saveProfile', { name: 'B2B Mittelstand', minRequirements: [{ key: 'mitarbeiter', label: 'Mindestens 20 Mitarbeitende' }], scoring: [{ criterion: 'Budget vorhanden', points: 30 }], exclusions: ['Privatperson'], qualifiedThreshold: 50 });
    await t.run('qualification.saveProfile', { profileId: p.data.profileId, name: 'B2B Mittelstand (neu)', qualifiedThreshold: 60 });
    const q1 = await t.lead();
    await t.tx((x) => x.update(leads).set({ qualificationStatus: 'qualified' }).where(eq(leads.id, q1.leadId)));
    await t.lead();
    const ov = await t.tx((x) => qualificationOverview(x, new Date(Date.now() - 86400_000), new Date(Date.now() + 86400_000)));
    expect(ov.profiles[0]).toMatchObject({ name: 'B2B Mittelstand (neu)', qualifiedThreshold: 60 });
    expect(ov.bySource.find((s) => s.platform === 'okun')).toMatchObject({ total: 2, qualified: 1 });
    await t.run('qualification.deleteProfile', { profileId: p.data.profileId });
    const again = await t.tx((x) => qualificationOverview(x, new Date(Date.now() - 86400_000), new Date(Date.now() + 86400_000)));
    expect(again.profiles).toHaveLength(0);
  });
});
