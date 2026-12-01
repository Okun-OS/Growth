/** Gemeinsame Testhilfen des KI-WhatsApp-Setters: Mandant mit Testverbindung, genehmigten Vorlagen und aktivem Setter. */
import { expect } from 'vitest';
import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { campaigns, conversations, integrationConnections, jobs, leads, messages, setterConfigs, waTemplates, withTenant } from '@okun/db';
import type { SetterDefinition } from '@okun/shared';
import { buildJobHandlers, ingestLead, JobWorker, runAction, type Actor, type CoreDeps } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

export const FORCE = ['setter.reply', 'setter.send', 'setter.templateSync', 'setter.templateSubmit', 'crm.syncLead', 'setter.leadReceived'];

export type SetterRun = <T = any>(name: string, input: unknown) => Promise<{ data: T }>;

export interface SetupOpts {
  booking?: boolean;
  questions?: SetterDefinition['qualification']['questions'];
  followups?: boolean;
  /** Übergabepunkt an den Vertrieb ab diesem Score */
  handoffAtScore?: number;
  /** No-Show-Nachfassen mit genehmigter Vorlage (ohne Wartezeit) */
  noShow?: boolean;
  /** Eigener Buchungskalender (z. B. Live-Verbindung gegen einen Nachbau); Standard: Testkalender */
  connectCalendar?: (run: SetterRun) => Promise<string>;
}

/** Testumgebung des Setters für beliebige Abhängigkeiten (z. B. mit Live-Kalender gegen einen lokalen Nachbau) */
export function setterHarness(deps: CoreDeps) {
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

  async function setup(opts: SetupOpts = {}) {
    const u = await createUserWithTenant(deps);
    const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
    const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
    const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
    await run('integration.connectSandbox', { provider: 'whatsapp' });
    const [wa] = await tx((t) => t.select().from(integrationConnections).where(eq(integrationConnections.provider, 'whatsapp')));
    let calendarId: string | null = null;
    if (opts.booking) {
      calendarId = opts.connectCalendar ? await opts.connectCalendar(run) : (await run<{ connectionId: string }>('integration.connectSandbox', { provider: 'google_calendar' })).data.connectionId;
    }
    const first = await run<{ templateId: string }>('setter.createTemplate', { name: 'erstnachricht_test', category: 'marketing', purpose: 'first_message', body: 'Hallo {{vorname}}, danke für dein Interesse! Ich bin der digitale Assistent von {{unternehmen}}. Darf ich dir ein paar Fragen stellen?' });
    const fu = await run<{ templateId: string }>('setter.createTemplate', { name: 'followup_test', category: 'marketing', purpose: 'followup', body: 'Hallo {{vorname}}, hast du noch Fragen zu unserem Angebot? Melde dich gern.' });
    await run('setter.submitTemplate', { templateId: first.data.templateId });
    await run('setter.submitTemplate', { templateId: fu.data.templateId });
    const ns = opts.noShow ? await run<{ templateId: string }>('setter.createTemplate', { name: 'no_show_test', category: 'marketing', purpose: 'no_show', body: 'Hallo {{vorname}}, schade, dass es mit unserem Termin nicht geklappt hat. Sollen wir einen neuen Termin finden?' }) : null;
    if (ns) await run('setter.submitTemplate', { templateId: ns.data.templateId });
    await drain(u.tenantId);
    const tpls = await tx((t) => t.select().from(waTemplates));
    expect(tpls.every((t) => t.status === 'approved')).toBe(true);

    const [cfg] = await tx((t) => t.select().from(setterConfigs));
    const def: SetterDefinition = structuredClone(cfg!.draft);
    def.firstMessage.templateId = first.data.templateId;
    // Rund um die Uhr, ohne Nachtruhe – Tests laufen unabhängig von der Tageszeit
    def.timing = { ...def.timing, mode: 'immediate', businessHours: { days: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '23:59' }, dailyLimit: 100, firstMessageAnyTime: false };
    def.triggers.sources = ['meta', 'google', 'okun', 'crm'];
    def.followups = opts.followups === false ? [] : [{ afterHours: 24, templateId: fu.data.templateId, text: 'Hallo {{vorname}}, hast du noch Fragen?' }, { afterHours: 72, templateId: fu.data.templateId, text: 'Hallo {{vorname}}, melde dich gern.' }];
    def.qualification = { questions: opts.questions ?? [], qualifiedThreshold: 50 };
    if (opts.booking) {
      def.booking = { ...def.booking, enabled: true, connectionId: calendarId, leadTimeHours: 1, businessHours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }, requireQualified: true };
    }
    if (opts.handoffAtScore) def.handoff = { atScore: opts.handoffAtScore, notifyHotLeads: true };
    if (ns) def.noShow = { enabled: true, delayHours: 0, templateId: ns.data.templateId, text: '' };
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
    return { ...u, run, tx, wa: wa!, calendarId, configId: cfg!.id, campaignId: c.data.campaignId, templates: { first: first.data.templateId, followup: fu.data.templateId, noShow: ns?.data.templateId ?? null }, newLead, conversationOf, messagesOf, inbound };
  }

  return { deps, drain, sentTo, setup };
}

const shared = setterHarness(testCore());
export const deps = shared.deps;
export const drain = shared.drain;
export const sentTo = shared.sentTo;
export const setup = shared.setup;
