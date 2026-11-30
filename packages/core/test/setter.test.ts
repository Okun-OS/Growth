/**
 * KI-WhatsApp-Setter – Abnahmetests (WA40) und Kontrollen (WA29, WA30, WA32):
 * fehlende Einwilligung, abgelehnte Vorlage, 24-h-Fenster, Stopps durch Antwort/Opt-out, Übernahme,
 * Kalenderkonflikt, CRM-Retry, isolierte Simulation, Not-Aus, Idempotenz und Mandantentrennung.
 * Alle externen Aktionen laufen über Testadapter (keine echten Nachrichten oder Termine).
 */
import { describe, expect, it } from 'vitest';
import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';
import {
  leadNotes,
  appointments,
  campaigns,
  contactConsents,
  conversations,
  externalRefs,
  featureFlags,
  integrationConnections,
  jobs,
  leadEvents,
  leads,
  messages,
  setterConfigs,
  suppressionList,
  waTemplates,
  withTenant,
} from '@okun/db';
import type { SetterDefinition } from '@okun/shared';
import { buildJobHandlers, conversationDetail, ingestInbound, ingestLead, JobWorker, onboardingState, runAction, sendQueuedMessage, setterFunnel, setterReadiness, syncLeadToCrm, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const FORCE = ['setter.reply', 'setter.send', 'setter.templateSync', 'setter.templateSubmit', 'crm.syncLead', 'setter.leadReceived'];

/**
 * Verarbeitet fällige (bzw. erzwungene) Jobs dieses Mandanten – Follow-ups nur, wenn ausdrücklich gewünscht.
 * `only`: ausschließlich diese Warteschlangen (z. B. Antwort erzeugen, aber noch nicht senden).
 */
async function drain(tenantId: string, force: string[] = FORCE, only?: string[]) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < 20; i++) {
    const due = await deps.db.system
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued'), only ? inArray(jobs.queue, only) : or(lte(jobs.runAt, new Date()), inArray(jobs.queue, force))));
    if (!due.length) return;
    for (const p of due) {
      const [job] = await deps.db.system
        .update(jobs)
        .set({ status: 'running', attempts: sql`${jobs.attempts} + 1` })
        .where(and(eq(jobs.id, p.id), eq(jobs.status, 'queued')))
        .returning();
      if (job) await worker.process({ ...job, id: Number(job.id) } as never);
    }
  }
}

const sentTo = (phone: string) => deps.external.whatsapp.sandbox.sent.filter((s) => s.to === phone);

interface SetupOpts {
  booking?: boolean;
  questions?: SetterDefinition['qualification']['questions'];
  followups?: boolean;
}

async function setup(opts: SetupOpts = {}) {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  await run('integration.connectSandbox', { provider: 'whatsapp' });
  const [wa] = await tx((t) => t.select().from(integrationConnections).where(eq(integrationConnections.provider, 'whatsapp')));
  let calendarId: string | null = null;
  if (opts.booking) {
    const res = await run<{ connectionId: string }>('integration.connectSandbox', { provider: 'google_calendar' });
    calendarId = res.data.connectionId;
  }
  const first = await run<{ templateId: string }>('setter.createTemplate', { name: 'erstnachricht_test', category: 'marketing', purpose: 'first_message', body: 'Hallo {{vorname}}, danke für dein Interesse! Ich bin der digitale Assistent von {{unternehmen}}. Darf ich dir ein paar Fragen stellen?' });
  const fu = await run<{ templateId: string }>('setter.createTemplate', { name: 'followup_test', category: 'marketing', purpose: 'followup', body: 'Hallo {{vorname}}, hast du noch Fragen zu unserem Angebot? Melde dich gern.' });
  await run('setter.submitTemplate', { templateId: first.data.templateId });
  await run('setter.submitTemplate', { templateId: fu.data.templateId });
  await drain(u.tenantId);
  const tpls = await tx((t) => t.select().from(waTemplates));
  expect(tpls.every((t) => t.status === 'approved')).toBe(true);

  const [cfg] = await tx((t) => t.select().from(setterConfigs));
  const def: SetterDefinition = structuredClone(cfg!.draft);
  def.firstMessage.templateId = first.data.templateId;
  def.timing = { ...def.timing, mode: 'immediate', businessHours: { days: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '23:59' }, dailyLimit: 100 };
  def.triggers.sources = ['meta', 'google', 'okun', 'crm'];
  def.followups = opts.followups === false ? [] : [{ afterHours: 24, templateId: fu.data.templateId, text: 'Hallo {{vorname}}, hast du noch Fragen?' }, { afterHours: 72, templateId: fu.data.templateId, text: 'Hallo {{vorname}}, melde dich gern.' }];
  def.qualification = { questions: opts.questions ?? [], qualifiedThreshold: 50 };
  if (opts.booking) {
    def.booking = { ...def.booking, enabled: true, connectionId: calendarId, leadTimeHours: 1, businessHours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }, requireQualified: true };
  }
  await run('setter.saveDraft', { campaignId: null, definition: def });
  await run('setter.publish', { configId: cfg!.id });
  await run('setter.activate', { configId: cfg!.id });

  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Setter-Abnahme Kampagne', goalType: 'leads' });
  await tx((t) => t.update(campaigns).set({ leadProcess: { crmConnectionId: null, setterEnabled: true, trackingChecked: false, consentChecked: true } }).where(eq(campaigns.id, c.data.campaignId)));
  let n = 0;
  const newLead = async (o: { consent?: boolean; isTest?: boolean; phone?: string; firstName?: string } = {}) => {
    n++;
    const phone = o.phone ?? `+49 151 ${String(20000000 + Math.floor(Math.random() * 7000000) + n)}`;
    const r = await tx((t) =>
      ingestLead(t, u.tenantId, {
        platform: 'okun',
        source: 'okun_form',
        campaignId: c.data.campaignId,
        submittedAt: new Date(),
        isTest: o.isTest,
        contact: { firstName: o.firstName ?? 'Mia', lastName: 'Beispiel', email: `mia${n}-${Math.random().toString(36).slice(2, 6)}@example.test`, phone },
        consent: o.consent === false ? {} : { whatsapp: { granted: true, at: new Date().toISOString(), source: 'okun_form', scope: 'Kontakt per WhatsApp zur Terminvereinbarung', text: 'Ich bin einverstanden, per WhatsApp kontaktiert zu werden.' } },
      }),
    );
    const [lead] = await tx((t) => t.select().from(leads).where(eq(leads.id, r.leadId)));
    return { leadId: r.leadId, phone: (await tx((t) => t.execute<{ p: string }>(sql`select phone_normalized as p from contacts where id = ${lead!.contactId}`))).rows[0]!.p };
  };
  const conversationOf = async (leadId: string) => (await tx((t) => t.select().from(conversations).where(eq(conversations.leadId, leadId))))[0];
  const messagesOf = (conversationId: string) => tx((t) => t.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(messages.createdAt));
  const inbound = (conversationId: string, text: string) => run('setter.sandboxInbound', { conversationId, text });
  return { ...u, run, tx, wa: wa!, calendarId, configId: cfg!.id, campaignId: c.data.campaignId, templates: { first: first.data.templateId, followup: fu.data.templateId }, newLead, conversationOf, messagesOf, inbound };
}

describe('KI-WhatsApp-Setter – Abnahme (WA40)', () => {
  it('Erstnachricht nur mit Opt-in und genehmigter Vorlage; fehlende Einwilligung blockiert den Versand', async () => {
    const t = await setup();
    const ok = await t.newLead();
    await drain(t.tenantId);
    const conv = await t.conversationOf(ok.leadId);
    expect(conv).toBeTruthy();
    const msgs = await t.messagesOf(conv!.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ purpose: 'first_message', kind: 'template', status: 'sent' });
    expect(msgs[0]!.body).toContain('Hallo Mia');
    expect(sentTo(ok.phone)).toHaveLength(1);

    const noConsent = await t.newLead({ consent: false });
    await drain(t.tenantId);
    expect(await t.conversationOf(noConsent.leadId)).toBeUndefined();
    expect(sentTo(noConsent.phone)).toHaveLength(0);
    const ev = await t.tx((x) => x.select().from(leadEvents).where(and(eq(leadEvents.leadId, noConsent.leadId), eq(leadEvents.type, 'message'))));
    expect(ev.map((e) => e.payload)).toContainEqual({ reason: 'no_opt_in' });

    // Testlead: nur Simulation, keine echte Nachricht
    const test = await t.newLead({ isTest: true });
    await drain(t.tenantId);
    expect(sentTo(test.phone)).toHaveLength(0);
  });

  it('abgelehnte Vorlage bleibt gesperrt: keine Freigabe, kein Versand, auch nicht manuell', async () => {
    const t = await setup();
    const bad = await t.run<{ templateId: string }>('setter.createTemplate', { name: 'abgelehnt_test', category: 'marketing', purpose: 'first_message', body: 'Hallo {{vorname}}, bitte ABLEHNEN – Testvorlage für die Prüfung.' });
    await t.run('setter.submitTemplate', { templateId: bad.data.templateId });
    await drain(t.tenantId);
    const [tpl] = await t.tx((x) => x.select().from(waTemplates).where(eq(waTemplates.id, bad.data.templateId)));
    expect(tpl!.status).toBe('rejected');

    const [cfg] = await t.tx((x) => x.select().from(setterConfigs).where(eq(setterConfigs.id, t.configId)));
    const def = structuredClone(cfg!.draft);
    def.firstMessage.templateId = bad.data.templateId;
    await t.run('setter.saveDraft', { campaignId: null, definition: def });
    await expect(t.run('setter.publish', { configId: t.configId })).rejects.toThrow(/nicht genehmigt/);

    // Bereits geplante Nachricht, deren Vorlage nachträglich pausiert wird → beim Versand gesperrt
    const lead = await t.newLead();
    const [job] = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'setter.leadReceived'), eq(jobs.status, 'queued')));
    expect(job).toBeTruthy();
    await drain(t.tenantId, [], ['setter.leadReceived']);
    const conv = await t.conversationOf(lead.leadId);
    const [queued] = await t.messagesOf(conv!.id);
    await t.tx((x) => x.update(waTemplates).set({ status: 'paused' }).where(eq(waTemplates.id, t.templates.first)));
    await sendQueuedMessage(deps, t.tenantId, queued!.id);
    const [after] = await t.messagesOf(conv!.id);
    expect(after).toMatchObject({ status: 'blocked', blockReason: 'template_not_approved' });
    expect(sentTo(lead.phone)).toHaveLength(0);
    await expect(t.run('setter.sendManual', { conversationId: conv!.id, templateId: bad.data.templateId })).rejects.toThrow(/nicht genehmigt/);
  });

  it('Ablauf des 24-Stunden-Fensters verhindert freie Nachrichten (manuell und KI)', async () => {
    const t = await setup({ followups: false });
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    // Ohne Antwort des Leads ist kein Fenster offen → freier Text unzulässig
    await expect(t.run('setter.sendManual', { conversationId: conv.id, text: 'Kurze Rückfrage' })).rejects.toThrow(/24-Stunden-Fenster/);
    // Antwort öffnet das Fenster → freier Text zulässig
    await t.inbound(conv.id, 'Hallo, ja gerne');
    await t.tx((x) => x.update(conversations).set({ aiState: 'paused' }).where(eq(conversations.id, conv.id)));
    await t.run('setter.sendManual', { conversationId: conv.id, text: 'Danke für deine Antwort!' });
    await drain(t.tenantId);
    expect(sentTo(lead.phone).map((s) => s.body)).toContain('Danke für deine Antwort!');
    // Fenster läuft ab, während eine Nachricht geplant ist → Versand gesperrt
    await t.run('setter.sendManual', { conversationId: conv.id, text: 'Noch eine Info' });
    await t.tx((x) => x.update(conversations).set({ lastInboundAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(conversations.id, conv.id)));
    await drain(t.tenantId);
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.find((m) => m.body === 'Noch eine Info')).toMatchObject({ status: 'blocked', blockReason: 'window_closed' });
  });

  it('Antwort stoppt Follow-ups; Opt-out stoppt alles und verhindert erneute Kontaktaufnahme', async () => {
    const t = await setup();
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    const [fu] = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'setter.followup'), eq(jobs.status, 'queued')));
    expect(fu).toBeTruthy();
    expect(fu!.runAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);

    // Antwort → das geplante Follow-up wird beim Ausführen verworfen (vor der nächsten KI-Nachricht)
    await t.inbound(conv.id, 'Hallo zurück');
    await drain(t.tenantId, [], ['setter.followup']);
    const [fuAfter] = await deps.db.system.select().from(jobs).where(eq(jobs.id, fu!.id));
    expect(fuAfter!.result).toMatchObject({ skipped: 'replied' });
    const afterReply = await t.messagesOf(conv.id);
    expect(afterReply.filter((m) => m.purpose === 'followup')).toHaveLength(0);
    // Die KI antwortet; danach beginnt eine neue Follow-up-Sequenz ab dieser Nachricht
    await drain(t.tenantId);
    const [convAfter] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(convAfter!.awaitingReplySince).toBeTruthy();
    expect(convAfter!.followupStep).toBe(0);

    // Ohne Antwort greift das Follow-up (nach der nächsten KI-Nachricht)
    const lead2 = await t.newLead({ firstName: 'Ben' });
    await drain(t.tenantId);
    const conv2 = (await t.conversationOf(lead2.leadId))!;
    await drain(t.tenantId, [...FORCE, 'setter.followup']);
    const m2 = await t.messagesOf(conv2.id);
    expect(m2.filter((m) => m.purpose === 'followup' && m.status === 'sent').length).toBeGreaterThanOrEqual(1);

    // Opt-out
    await t.inbound(conv2.id, 'STOP');
    const [c2] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv2.id)));
    expect(c2).toMatchObject({ aiState: 'stopped' });
    expect(c2!.optOutAt).toBeTruthy();
    const sup = await t.tx((x) => x.select().from(suppressionList).where(eq(suppressionList.valueNormalized, lead2.phone)));
    expect(sup).toHaveLength(1);
    const consents = await t.tx((x) => x.select().from(contactConsents).where(and(eq(contactConsents.channel, 'whatsapp'), eq(contactConsents.status, 'granted'))));
    expect(consents.some((cc) => cc.contactId === c2!.contactId)).toBe(false);
    await expect(t.run('setter.sendManual', { conversationId: conv2.id, text: 'Hallo?' })).rejects.toThrow(/Opt-out/);
    await expect(t.run('setter.resumeAi', { conversationId: conv2.id })).rejects.toThrow(/Opt-out/);
    // Neue Anfrage desselben Kontakts → keine erneute Kontaktaufnahme
    const before = sentTo(lead2.phone).length;
    await t.newLead({ phone: lead2.phone, firstName: 'Ben' });
    await drain(t.tenantId, [...FORCE, 'setter.followup']);
    expect(sentTo(lead2.phone).length).toBe(before);
  });

  it('manuelle Übernahme stoppt wartende KI-Antworten atomar; Fortsetzen sendet nichts Veraltetes nach', async () => {
    const t = await setup({ followups: false });
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    await t.inbound(conv.id, 'Ja, gerne!');
    // KI-Antwort erzeugen, aber noch nicht senden
    await drain(t.tenantId, [], ['setter.reply']);
    const pending = (await t.messagesOf(conv.id)).find((m) => m.author === 'ai' && m.purpose === 'reply');
    expect(pending?.status).toBe('queued');
    const res = await t.run<{ cancelled: number }>('setter.takeOver', { conversationId: conv.id });
    expect(res.data.cancelled).toBe(1);
    const before = sentTo(lead.phone).length;
    await sendQueuedMessage(deps, t.tenantId, pending!.id);
    await drain(t.tenantId);
    expect(sentTo(lead.phone).length).toBe(before);
    const [after] = await t.tx((x) => x.select().from(messages).where(eq(messages.id, pending!.id)));
    expect(after).toMatchObject({ status: 'cancelled', blockReason: 'ai_paused' });
    // Fortsetzen: die offene Nachricht wird neu beantwortet – die stornierte bleibt storniert
    await t.run('setter.resumeAi', { conversationId: conv.id });
    await drain(t.tenantId);
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.find((m) => m.id === pending!.id)?.status).toBe('cancelled');
  });

  it('Kalenderkonflikt führt zu Alternativtermin; Buchung erst nach Kalenderbestätigung, CRM-Retry ohne Dublette', async () => {
    const t = await setup({ booking: true, followups: false, questions: [{ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?', required: true, weight: 100 }] });
    const crm = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'hubspot' });
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;

    await t.inbound(conv.id, 'Ja, gerne');
    await drain(t.tenantId);
    let msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)!.body).toContain('Wie viele Mitarbeitende');

    await t.inbound(conv.id, 'Wir sind etwa 40 Leute');
    await drain(t.tenantId);
    await t.inbound(conv.id, 'Ja, ein Termin wäre gut');
    await drain(t.tenantId);
    const [c1] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c1!.offeredSlots.length).toBeGreaterThan(0);
    const offered = c1!.offeredSlots;

    // Slot wird zwischen Angebot und Buchung durch Dritte belegt → Alternativen statt Buchung
    deps.external.calendar.sandbox.raceConflictOnce = true;
    await t.inbound(conv.id, 'Der erste passt');
    await drain(t.tenantId);
    expect(await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)))).toHaveLength(0);
    msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)!.body).toContain('Alternativen');
    const [c2] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c2!.offeredSlots.map((s) => s.start)).not.toContain(offered[0]!.start);

    await t.inbound(conv.id, 'Dann nehme ich den ersten davon');
    await drain(t.tenantId);
    const appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appts).toHaveLength(1);
    expect(appts[0]).toMatchObject({ status: 'confirmed', bookedBy: 'setter', provider: 'sandbox' });
    expect(appts[0]!.externalEventId).toBeTruthy();
    msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)).toMatchObject({ purpose: 'booking_confirmation', status: 'sent' });
    const [l] = await t.tx((x) => x.select().from(leads).where(eq(leads.id, lead.leadId)));
    expect(l!.pipelineStage).toBe('appointment');
    expect(l!.qualificationStatus).toBe('qualified');

    // CRM: erneute Synchronisierung (Retry) erzeugt keine Dublette
    const refs1 = await t.tx((x) => x.select().from(externalRefs).where(eq(externalRefs.connectionId, crm.data.connectionId)));
    expect(refs1.map((r) => r.objectType).sort()).toEqual(['contact', 'deal']);
    const sizes = { contacts: deps.external.crm.sandbox.contacts.size, deals: deps.external.crm.sandbox.deals.size };
    await syncLeadToCrm(deps, t.tenantId, lead.leadId);
    await syncLeadToCrm(deps, t.tenantId, lead.leadId);
    const refs2 = await t.tx((x) => x.select().from(externalRefs).where(eq(externalRefs.connectionId, crm.data.connectionId)));
    expect(refs2).toHaveLength(refs1.length);
    expect(deps.external.crm.sandbox.contacts.size).toBe(sizes.contacts);
    expect(deps.external.crm.sandbox.deals.size).toBe(sizes.deals);
  });

  it('Simulation löst keine externen Aktionen aus (keine Nachrichten, Termine, Gespräche)', async () => {
    const t = await setup({ booking: true, questions: [] });
    const sentBefore = deps.external.whatsapp.sandbox.sent.length;
    const eventsBefore = deps.external.calendar.sandbox.events.size;
    for (const scenario of ['interested', 'skeptical', 'price_question', 'opt_out', 'no_slot'] as const) {
      const res = await t.run<{ runId: string; transcript: { role: string; text: string }[]; outcome: Record<string, unknown> }>('setter.simulationStart', { scenario, source: 'draft' });
      expect(res.data.transcript.length).toBeGreaterThan(2);
      expect(res.data.outcome.externalActions).toBe(0);
    }
    const opt = await t.run<{ outcome: { optOut: boolean } }>('setter.simulationStart', { scenario: 'opt_out' });
    expect(opt.data.outcome.optOut).toBe(true);
    expect(deps.external.whatsapp.sandbox.sent.length).toBe(sentBefore);
    expect(deps.external.calendar.sandbox.events.size).toBe(eventsBefore);
    expect(await t.tx((x) => x.select().from(conversations))).toHaveLength(0);
    expect(await t.tx((x) => x.select().from(messages))).toHaveLength(0);
    expect(await t.tx((x) => x.select().from(appointments))).toHaveLength(0);
  });

  it('Not-Aus und Pause verhindern bereits eingeplante Nachrichten; kein Doppelversand', async () => {
    const t = await setup({ followups: false });
    const lead = await t.newLead();
    await drain(t.tenantId, [], ['setter.leadReceived']);
    const conv = (await t.conversationOf(lead.leadId))!;
    const [first] = await t.messagesOf(conv.id);
    expect(first!.status).toBe('queued');
    await deps.db.system
      .insert(featureFlags)
      .values({ key: 'global_job_stop', description: 'Test', defaultEnabled: true })
      .onConflictDoUpdate({ target: featureFlags.key, set: { defaultEnabled: true } });
    try {
      await sendQueuedMessage(deps, t.tenantId, first!.id);
    } finally {
      await deps.db.system.update(featureFlags).set({ defaultEnabled: false }).where(eq(featureFlags.key, 'global_job_stop'));
    }
    const [m] = await t.messagesOf(conv.id);
    expect(m).toMatchObject({ status: 'cancelled', blockReason: 'global_stop' });
    expect(sentTo(lead.phone)).toHaveLength(0);

    // Pause storniert Geplantes
    const lead2 = await t.newLead({ firstName: 'Ida' });
    await drain(t.tenantId, [], ['setter.leadReceived']);
    const conv2 = (await t.conversationOf(lead2.leadId))!;
    const res = await t.run<{ cancelled: number }>('setter.pause', { configId: t.configId });
    expect(res.data.cancelled).toBeGreaterThanOrEqual(1);
    await drain(t.tenantId);
    expect(sentTo(lead2.phone)).toHaveLength(0);
    expect((await t.messagesOf(conv2.id))[0]).toMatchObject({ status: 'cancelled', blockReason: 'setter_inactive' });

    // Idempotenz: doppelt ausgeführter Versandjob sendet nur einmal
    await t.run('setter.activate', { configId: t.configId });
    const lead3 = await t.newLead({ firstName: 'Ole' });
    await drain(t.tenantId, [], ['setter.leadReceived']);
    const conv3 = (await t.conversationOf(lead3.leadId))!;
    const [q] = await t.messagesOf(conv3.id);
    await Promise.all([sendQueuedMessage(deps, t.tenantId, q!.id), sendQueuedMessage(deps, t.tenantId, q!.id)]);
    await sendQueuedMessage(deps, t.tenantId, q!.id);
    expect(sentTo(lead3.phone)).toHaveLength(1);
    // Eingehende Ereignisse werden dedupliziert
    const a = await ingestInbound(deps, t.tenantId, t.wa.id, { from: lead3.phone.replace('+', ''), profileName: null, externalMessageId: 'wamid.test-dup-1', timestamp: new Date(), type: 'text', text: 'Hallo' });
    const b = await ingestInbound(deps, t.tenantId, t.wa.id, { from: lead3.phone.replace('+', ''), profileName: null, externalMessageId: 'wamid.test-dup-1', timestamp: new Date(), type: 'text', text: 'Hallo' });
    expect(a).toBeTruthy();
    expect(b).toBeNull();
    expect((await t.messagesOf(conv3.id)).filter((x) => x.direction === 'in')).toHaveLength(1);
  });

  it('Mandantentrennung: fremde Gespräche sind weder lesbar noch steuerbar', async () => {
    const a = await setup({ followups: false });
    const lead = await a.newLead();
    await drain(a.tenantId);
    const conv = (await a.conversationOf(lead.leadId))!;
    const b = await setup({ followups: false });
    await expect(withTenant(deps.db.app, { tenantId: b.tenantId }, (tx) => conversationDetail(tx, conv.id))).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('setter.takeOver', { conversationId: conv.id })).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('setter.sendManual', { conversationId: conv.id, text: 'Hallo' })).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('setter.publish', { configId: a.configId })).rejects.toThrow(/nicht gefunden/);
    const [stillActive] = await a.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(stillActive!.aiState).toBe('active');
  });
});

describe('Absage, Umbuchung, Übergabe und Funnel (WA25, WA26, WA34)', () => {
  const QUESTIONS = [{ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?', required: true, weight: 100 }];

  /** Führt ein Gespräch bis zum gebuchten Termin. */
  async function booked(t: Awaited<ReturnType<typeof setup>>) {
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    for (const text of ['Ja, gerne', 'Wir sind etwa 40 Leute', 'Ja, ein Termin wäre gut', 'Der erste passt']) {
      await t.inbound(conv.id, text);
      await drain(t.tenantId);
    }
    const appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)));
    expect(appts).toHaveLength(1);
    return { lead, conv, appt: appts[0]! };
  }

  it('Umbuchung im Chat: Alternativen, neuer Termin, alter erst danach storniert; Absage erst nach Kalenderbestätigung', async () => {
    const from = new Date(Date.now() - 60_000);
    const t = await setup({ booking: true, followups: false, questions: QUESTIONS });
    const { lead, conv, appt } = await booked(t);
    const cal = deps.external.calendar.sandbox;

    // Umbuchungswunsch → freie Alternativen, bisheriger Termin bleibt bestehen
    await t.inbound(conv.id, 'Können wir den Termin verschieben?');
    await drain(t.tenantId);
    let [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.rescheduleAppointmentId).toBe(appt.id);
    expect(c!.offeredSlots.length).toBeGreaterThan(0);
    expect(c!.offeredSlots.map((s) => s.start)).not.toContain(appt.startsAt.toISOString());
    let msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)!.body).toMatch(/verschieben wir deinen Termin[\s\S]*bisheriger Termin bleibt bestehen/);
    expect((await t.tx((x) => x.select().from(appointments).where(eq(appointments.id, appt.id))))[0]!.status).toBe('confirmed');

    await t.inbound(conv.id, 'Der zweite passt');
    await drain(t.tenantId);
    let appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)).orderBy(appointments.createdAt));
    expect(appts).toHaveLength(2);
    expect(appts[0]).toMatchObject({ id: appt.id, status: 'rescheduled' });
    expect(appts[1]).toMatchObject({ status: 'confirmed', rescheduledFromId: appt.id, bookedBy: 'setter' });
    expect(cal.events.get(appt.externalEventId!)!.cancelled).toBe(true);
    msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)).toMatchObject({ purpose: 'booking_confirmation' });
    expect(msgs.at(-1)!.body).toContain('verschoben');
    [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.rescheduleAppointmentId).toBeNull();

    // Absage → Kalender storniert, dann Bestätigung im Chat, Pipeline zurück auf qualifiziert
    await t.inbound(conv.id, 'Ich muss den Termin leider absagen');
    await drain(t.tenantId);
    appts = await t.tx((x) => x.select().from(appointments).where(eq(appointments.leadId, lead.leadId)).orderBy(appointments.createdAt));
    expect(appts[1]!.status).toBe('cancelled');
    expect(cal.events.get(appts[1]!.externalEventId!)!.cancelled).toBe(true);
    msgs = await t.messagesOf(conv.id);
    expect(msgs.at(-1)!.body).toContain('ist abgesagt');
    const [l] = await t.tx((x) => x.select().from(leads).where(eq(leads.id, lead.leadId)));
    expect(l!.pipelineStage).toBe('qualified');
    const events = await t.tx((x) => x.select().from(leadEvents).where(eq(leadEvents.leadId, lead.leadId)));
    expect(events.map((e) => e.summary)).toEqual(expect.arrayContaining([expect.stringContaining('umgebucht'), expect.stringContaining('per WhatsApp abgesagt')]));

    // Phasenverlauf und Funnel
    [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.phaseHistory.map((h) => h.phase)).toEqual(expect.arrayContaining(['greeting', 'appointment']));
    const funnel = await t.tx((x) => setterFunnel(x, from, new Date(Date.now() + 60_000)));
    expect(funnel.total).toBe(1);
    expect(funnel.outcomes.booked).toBe(1);
    const apptPhase = funnel.phases.find((p) => p.key === 'appointment')!;
    expect(apptPhase.reached).toBe(1);
    expect(funnel.phases.find((p) => p.key === 'greeting')!.medianMinutes).not.toBeNull();
  });

  it('Absage ohne Kalenderbestätigung: kein falscher Erfolg, Übergabe mit strukturierter Zusammenfassung', async () => {
    const t = await setup({ booking: true, followups: false, questions: QUESTIONS });
    const { lead, conv, appt } = await booked(t);
    deps.external.calendar.sandbox.failNextCancel = true;
    await t.inbound(conv.id, 'Ich kann am Termin leider nicht kommen');
    await drain(t.tenantId);
    expect((await t.tx((x) => x.select().from(appointments).where(eq(appointments.id, appt.id))))[0]!.status).toBe('confirmed');
    const msgs = await t.messagesOf(conv.id);
    expect(msgs.some((m) => m.direction === 'out' && /ist abgesagt/.test(m.body))).toBe(false);
    const [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.aiState).toBe('paused');
    expect(c!.handoverReason).toMatch(/Absagewunsch.*simulierte Störung/);
    expect(c!.handoverSummary).toMatchObject({ qualification: { status: 'qualified' }, appointment: { id: appt.id, status: 'confirmed' } });
    expect(c!.handoverSummary!.collected).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'mitarbeiter', label: 'Wie viele Mitarbeitende habt ihr?' })]));
    expect(c!.handoverSummary!.lastMessages.length).toBeGreaterThan(0);
    const notes = await t.tx((x) => x.select().from(leadNotes).where(eq(leadNotes.leadId, lead.leadId)));
    expect(notes.some((n) => n.authorType === 'ai' && n.body.startsWith('Übergabe-Zusammenfassung') && n.body.includes('Wie viele Mitarbeitende habt ihr?: Wir sind etwa 40 Leute'))).toBe(true);
  });

  it('Übergabe auf Wunsch nach einem Menschen enthält offene Kriterien', async () => {
    const t = await setup({ booking: false, followups: false, questions: [...QUESTIONS, { key: 'budget', label: 'Welches Budget plant ihr?', required: true, weight: 0 }] });
    const lead = await t.newLead();
    await drain(t.tenantId);
    const conv = (await t.conversationOf(lead.leadId))!;
    await t.inbound(conv.id, 'Ich möchte bitte mit einem Menschen sprechen');
    await drain(t.tenantId);
    const [c] = await t.tx((x) => x.select().from(conversations).where(eq(conversations.id, conv.id)));
    expect(c!.aiState).toBe('paused');
    expect(c!.handoverSummary!.open.map((o) => o.key)).toEqual(expect.arrayContaining(['mitarbeiter', 'budget']));
    expect(c!.handoverSummary!.appointment).toBeNull();
  });
});

describe('Bereitschaft vor dem Versand (O28)', () => {
  it('Einzelprüfungen spiegeln Verbindung, Opt-in, Vorlage, Erstnachricht, Vorgaben, Simulation und Aktivierung', async () => {
    const fresh = await createUserWithTenant(deps);
    const r0 = await withTenant(deps.db.app, { tenantId: fresh.tenantId }, (tx) => setterReadiness(tx));
    expect(r0.ready).toBe(false);
    expect(r0.items.filter((i) => i.done)).toHaveLength(0);
    const ob0 = await withTenant(deps.db.app, { tenantId: fresh.tenantId }, (tx) => onboardingState(tx, fresh.tenantId));
    expect(ob0.steps.find((s) => s.key === 'whatsapp')).toMatchObject({ done: false, checks: expect.any(Array) });

    const t = await setup({ followups: false });
    const done = async () => Object.fromEntries((await t.tx((x) => setterReadiness(x))).items.map((i) => [i.key, i.done]));
    expect(await done()).toMatchObject({ connection: true, template: true, first_message: true, guidelines: true, active: true, consent: false, simulation: false });
    await t.newLead();
    await drain(t.tenantId);
    const r = await t.tx((x) => setterReadiness(x));
    expect(r.ready).toBe(true);
    expect(r.simulated).toBe(false);
    const ob = await t.tx((x) => onboardingState(x, t.tenantId));
    expect(ob.steps.find((s) => s.key === 'whatsapp')).toMatchObject({ done: true, sandbox: true });
    await t.run('setter.simulationStart', { configId: t.configId, scenario: 'interested' });
    expect((await t.tx((x) => setterReadiness(x))).simulated).toBe(true);
  });
});
