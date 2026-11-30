/**
 * KI-Setter: Wiederaufnahme von Gesprächen (wie bei „WhatsApp KI-Settern“ im Vertrieb üblich).
 *
 *  - No-Show-Nachfassen: Nach einem verpassten Termin schreibt der Setter per genehmigter Vorlage und bietet einen
 *    neuen Termin an (Reterminierung). Nur mit Opt-in, ohne Kontaktstopp/Sperrliste, nicht bei menschlicher Übernahme.
 *  - Reaktivierung von Bestandsleads („Termine aus dem Bestand“): ausgewählte Leads (nie erreicht, ohne Termin, No-Show)
 *    mit gültigem WhatsApp-Opt-in erhalten eine genehmigte Vorlage; Antworten führt der Setter weiter.
 *
 * Unternehmensinitiierte Nachrichten laufen über dieselbe Versandkette wie die Erstnachricht: Geschäftszeiten, Tageslimit,
 * Vorlagenstatus und Opt-out werden unmittelbar vor dem Versand erneut geprüft. Gekaufte Listen sind ausgeschlossen –
 * angeschrieben werden nur eigene Leads mit dokumentierter Einwilligung.
 */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appointments, contacts, conversations, leads, messages, setterReactivations, waTemplates, withTenant, type Tx } from '@okun/db';
import { nextBusinessTime, renderTemplate, SEND_BLOCK_REASONS, type SendBlockReason, type SetterDefinition } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { consentGranted, isSuppressed, leadEvent, resolveSetter, templateValues, triggerSourceOf, waConnection, type WaConnection } from './setter-runtime.js';

type LeadRow = typeof leads.$inferSelect;

export const REACTIVATION_SEGMENTS = {
  not_reached: { label: 'Nie erreicht', description: 'Angeschrieben, aber nie geantwortet' },
  no_appointment: { label: 'Ohne Termin', description: 'Bisher kein Termin vereinbart' },
  no_show: { label: 'No-Show', description: 'Letzten Termin verpasst, seitdem kein neuer' },
} as const;
export type ReactivationSegment = keyof typeof REACTIVATION_SEGMENTS;

/** Offenes Gespräch des Kontakts weiterführen oder anlegen (ein Chat je Rufnummer). */
async function ensureConversation(tx: Tx, tenantId: string, lead: LeadRow, wa: WaConnection, setter: Awaited<ReturnType<typeof resolveSetter>>) {
  const def = setter.definition!;
  const first = def.phases.find((p) => p.enabled)?.key ?? 'greeting';
  await tx
    .insert(conversations)
    .values({ tenantId, leadId: lead.id, contactId: lead.contactId, campaignId: lead.campaignId, connectionId: wa.connectionId, setterConfigId: setter.config!.id, setterVersionNo: setter.versionNo, source: triggerSourceOf(lead), phase: first, phaseHistory: [{ phase: first, at: new Date().toISOString() }] })
    .onConflictDoNothing();
  const [conv] = await tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.contactId, lead.contactId), eq(conversations.status, 'open'), eq(conversations.isSimulation, false)))
    .for('update');
  return conv ?? null;
}

/** Terminphase für die Reterminierung (falls im Gesprächsablauf aktiv) */
const appointmentPhase = (def: SetterDefinition) => def.phases.find((p) => p.enabled && p.key === 'appointment')?.key ?? null;

// ---------------------------------------------------------------- No-Show-Nachfassen

/** Plant das No-Show-Nachfassen für einen verpassten Termin (Job „setter.noShow“). */
export async function startNoShowFollowup(deps: CoreDeps, tenantId: string, appointmentId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
    if (!a || a.status !== 'no_show') return { started: false, reason: 'not_no_show' };
    const [lead] = await tx.select().from(leads).where(eq(leads.id, a.leadId));
    if (!lead || lead.erasedAt) return { started: false, reason: 'lead_not_found' };
    const setter = await resolveSetter(tx, lead.campaignId);
    const def = setter.definition;
    if (!setter.active || !def?.noShow?.enabled) return { started: false, reason: 'disabled' };
    const block = async (reason: SendBlockReason) => {
      await leadEvent(tx, tenantId, lead.id, `No-Show-Nachfassen nicht gestartet: ${SEND_BLOCK_REASONS[reason]}.`, { appointmentId, reason });
      return { started: false, reason };
    };
    if (lead.isTest) return block('test_lead');
    if (lead.contactStop) return block('contact_stop');
    if (!(await consentGranted(tx, lead, lead.contactId))) return block('no_opt_in');
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, lead.contactId));
    if (!contact?.phoneNormalized) return block('no_phone');
    if (await isSuppressed(tx, contact.phoneNormalized)) return block('suppressed');
    const [upcoming] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, lead.id), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).limit(1);
    if (upcoming) return block('appointment_upcoming');
    if (!def.noShow.templateId) return block('template_missing');
    const [tpl] = await tx.select().from(waTemplates).where(eq(waTemplates.id, def.noShow.templateId));
    if (!tpl) return block('template_missing');
    if (tpl.status !== 'approved') return block('template_not_approved');
    const wa = await waConnection(deps, tx);
    if (!wa) return block('no_connection');
    if (!wa.provider) return block('connection_not_live_ready');
    const conv = await ensureConversation(tx, tenantId, lead, wa, setter);
    if (!conv) throw new Error('Gespräch konnte nicht angelegt werden');
    if (conv.optOutAt || conv.aiState === 'stopped') return block('opted_out');
    if (conv.aiState === 'paused') return block('ai_paused');

    const rendered = renderTemplate(tpl.body, await templateValues(tx, tenantId, contact, lead.campaignId), def.firstMessage.fallbacks);
    const scheduledFor = nextBusinessTime(new Date(), def.timing.businessHours, def.timing.timezone) ?? new Date();
    const [msg] = await tx
      .insert(messages)
      .values({ tenantId, conversationId: conv.id, direction: 'out', author: 'ai', body: rendered.text, templateId: tpl.id, templateParams: rendered.params, kind: 'template', purpose: 'no_show_followup', status: 'queued', scheduledFor, idempotencyKey: `noshow:${a.id}`, meta: { appointmentId: a.id, setterVersionNo: setter.versionNo } })
      .onConflictDoNothing()
      .returning({ id: messages.id });
    if (!msg) return { started: false, reason: 'already_started', conversationId: conv.id };
    const phase = appointmentPhase(def);
    await tx
      .update(conversations)
      .set({ leadId: lead.id, campaignId: lead.campaignId ?? conv.campaignId, offeredSlots: [], rescheduleAppointmentId: null, ...(phase ? { phase, phaseHistory: [...conv.phaseHistory, { phase, at: new Date().toISOString() }] } : {}), updatedAt: new Date() })
      .where(eq(conversations.id, conv.id));
    await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: msg.id }, runAt: scheduledFor, singletonKey: `wa-send:${msg.id}`, maxAttempts: 6 });
    await leadEvent(tx, tenantId, lead.id, `No-Show-Nachfassen geplant – der Setter bietet einen neuen Termin an${wa.mode === 'sandbox' ? ' (Testmodus, keine echte Zustellung)' : ''}.`, { appointmentId: a.id, conversationId: conv.id, messageId: msg.id }, 'ai');
    return { started: true, conversationId: conv.id, messageId: msg.id };
  });
}

/** Nach dem Markieren als „nicht erschienen“: Nachfassen nach der eingestellten Wartezeit einplanen. */
export async function scheduleNoShowFollowup(tx: Tx, tenantId: string, appointment: { id: string; campaignId: string | null }) {
  const setter = await resolveSetter(tx, appointment.campaignId);
  const ns = setter.definition?.noShow;
  if (!setter.active || !ns?.enabled) return false;
  await enqueueJob(tx, 'setter.noShow', { tenantId, payload: { appointmentId: appointment.id }, runAt: new Date(Date.now() + ns.delayHours * 3600_000), singletonKey: `wa-noshow:${appointment.id}` });
  return true;
}

// ---------------------------------------------------------------- Reaktivierung von Bestandsleads

const reactivationCriteria = z.object({
  campaignId: z.uuid().nullable().default(null),
  segment: z.enum(['not_reached', 'no_appointment', 'no_show']),
  /** Mindestalter des Leads bzw. der letzten Nachricht in Tagen – schützt vor zu häufiger Ansprache */
  minAgeDays: z.number().int().min(7).max(730).default(14),
  maxLeads: z.number().int().min(1).max(500).default(100),
});
export type ReactivationCriteria = z.infer<typeof reactivationCriteria>;

/** Passende Bestandsleads: je Kontakt der jüngste Lead, nur mit Opt-in, ohne Sperrliste, ohne künftigen Termin. */
export async function reactivationCandidates(tx: Tx, criteria: ReactivationCriteria) {
  const since = new Date(Date.now() - criteria.minAgeDays * 86400_000);
  const segment =
    criteria.segment === 'not_reached'
      ? sql`exists (select 1 from conversations cv join messages m on m.conversation_id = cv.id where cv.contact_id = l.contact_id and m.direction = 'out' and m.status in ('sent','delivered','read') and not m.is_simulation)
            and not exists (select 1 from conversations cv join messages m on m.conversation_id = cv.id where cv.contact_id = l.contact_id and m.direction = 'in' and not m.is_simulation)`
      : criteria.segment === 'no_appointment'
        ? sql`not exists (select 1 from appointments a where a.lead_id = l.id)`
        : sql`exists (select 1 from appointments a where a.lead_id = l.id and a.status = 'no_show')
              and not exists (select 1 from appointments a where a.lead_id = l.id and a.status in ('confirmed','completed')
                and a.starts_at > (select max(n.starts_at) from appointments n where n.lead_id = l.id and n.status = 'no_show'))`;
  const rows = await tx.execute<{ id: string }>(sql`
    select distinct on (l.contact_id) l.id
    from leads l
    join contacts c on c.id = l.contact_id
    where not l.is_test and l.duplicate_of_lead_id is null and not l.contact_stop and l.erased_at is null
      and c.phone_normalized is not null
      and l.pipeline_stage <> 'customer'
      and l.created_at <= ${since}
      ${criteria.campaignId ? sql`and l.campaign_id = ${criteria.campaignId}` : sql``}
      and not exists (select 1 from appointments a where a.lead_id = l.id and a.status = 'confirmed' and a.starts_at > now())
      and not exists (select 1 from conversations cv where cv.contact_id = l.contact_id and (cv.opt_out_at is not null or cv.ai_state <> 'active') and cv.status = 'open' and not cv.is_simulation)
      and not exists (select 1 from conversations cv where cv.contact_id = l.contact_id and cv.opt_out_at is not null)
      and not exists (select 1 from conversations cv join messages m on m.conversation_id = cv.id where cv.contact_id = l.contact_id and m.direction = 'out' and m.created_at > ${since} and not m.is_simulation)
      and ${segment}
    order by l.contact_id, l.created_at desc
    limit 2000`);
  const ids = rows.rows.map((r) => r.id);
  const eligible: LeadRow[] = [];
  const skipped: Record<string, number> = {};
  const skip = (k: SendBlockReason) => (skipped[k] = (skipped[k] ?? 0) + 1);
  for (const id of ids) {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, id));
    if (!lead) continue;
    if (!(await consentGranted(tx, lead, lead.contactId))) {
      skip('no_opt_in');
      continue;
    }
    const [contact] = await tx.select({ phone: contacts.phoneNormalized }).from(contacts).where(eq(contacts.id, lead.contactId));
    if (await isSuppressed(tx, contact?.phone ?? null)) {
      skip('suppressed');
      continue;
    }
    eligible.push(lead);
  }
  eligible.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { matched: ids.length, eligible: eligible.slice(0, criteria.maxLeads), eligibleTotal: eligible.length, skipped };
}

/** Vorschau ohne Versand: wie viele Leads angeschrieben würden und warum andere ausgeschlossen sind. */
export async function reactivationPreview(tx: Tx, raw: unknown) {
  const criteria = reactivationCriteria.parse(raw);
  const c = await reactivationCandidates(tx, criteria);
  const runs = await tx.select().from(setterReactivations).orderBy(desc(setterReactivations.createdAt)).limit(10);
  return {
    criteria,
    matched: c.matched,
    eligible: c.eligibleTotal,
    willContact: c.eligible.length,
    skipped: Object.entries(c.skipped).map(([reason, count]) => ({ reason, label: SEND_BLOCK_REASONS[reason as SendBlockReason] ?? reason, count })),
    runs,
  };
}

export const startReactivation = defineAction({
  name: 'setter.startReactivation',
  title: 'Bestandsleads reaktivieren',
  description:
    'Schreibt ausgewählte Bestandsleads mit gültigem WhatsApp-Opt-in per genehmigter Vorlage an (nie erreicht, ohne Termin oder No-Show); Antworten führt der KI-Setter weiter. Geschäftszeiten, Tageslimit, Sperrliste und Opt-outs gelten. Für Vorlagennachrichten berechnet Meta Gebühren.',
  input: reactivationCriteria.extend({ templateId: z.uuid(), confirm: z.literal(true) }),
  permission: 'setter:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const setter = await resolveSetter(ctx.tx, null);
    if (!setter.active || !setter.definition || !setter.config) throw precondition('Der KI-Setter ist nicht aktiv. Aktiviere ihn zuerst unter „Einstellungen“.');
    const [tpl] = await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, input.templateId));
    if (!tpl) throw notFound('Die Vorlage');
    if (tpl.status !== 'approved') throw precondition(`Die Vorlage „${tpl.name}“ ist nicht genehmigt – Bestandsleads dürfen nur mit genehmigter Vorlage angeschrieben werden.`);
    const wa = await waConnection(ctx.deps, ctx.tx);
    if (!wa) throw precondition('Es ist keine WhatsApp-Rufnummer verbunden.');
    if (!wa.provider) throw precondition('Die WhatsApp-Verbindung ist noch nicht für den Versand bereit.');
    const c = await reactivationCandidates(ctx.tx, input);
    if (!c.eligible.length) throw precondition('Keine passenden Leads mit gültigem WhatsApp-Opt-in gefunden.');
    const def = setter.definition;
    const [run] = await ctx.tx
      .insert(setterReactivations)
      .values({ tenantId: ctx.tenantId, campaignId: input.campaignId, segment: input.segment, minAgeDays: input.minAgeDays, templateId: tpl.id, selected: c.eligible.length, skipped: c.skipped, createdBy: ctx.actor.userId })
      .returning({ id: setterReactivations.id });
    const scheduledFor = nextBusinessTime(new Date(), def.timing.businessHours, def.timing.timezone) ?? new Date();
    const skipped = { ...c.skipped };
    let queued = 0;
    for (const lead of c.eligible) {
      const leadSetter = await resolveSetter(ctx.tx, lead.campaignId);
      if (!leadSetter.active || !leadSetter.definition) {
        skipped.setter_inactive = (skipped.setter_inactive ?? 0) + 1;
        continue;
      }
      const conv = await ensureConversation(ctx.tx, ctx.tenantId, lead, wa, leadSetter);
      if (!conv || conv.optOutAt || conv.aiState !== 'active') {
        const k = conv?.aiState === 'paused' ? 'ai_paused' : 'opted_out';
        skipped[k] = (skipped[k] ?? 0) + 1;
        continue;
      }
      const [contact] = await ctx.tx.select().from(contacts).where(eq(contacts.id, lead.contactId));
      const rendered = renderTemplate(tpl.body, await templateValues(ctx.tx, ctx.tenantId, contact ?? null, lead.campaignId), def.firstMessage.fallbacks);
      const [msg] = await ctx.tx
        .insert(messages)
        .values({ tenantId: ctx.tenantId, conversationId: conv.id, direction: 'out', author: 'ai', body: rendered.text, templateId: tpl.id, templateParams: rendered.params, kind: 'template', purpose: 'reactivation', status: 'queued', scheduledFor, idempotencyKey: `react:${run!.id}:${lead.id}`, meta: { reactivationId: run!.id, segment: input.segment } })
        .onConflictDoNothing()
        .returning({ id: messages.id });
      if (!msg) continue;
      await ctx.tx.update(conversations).set({ leadId: lead.id, campaignId: lead.campaignId ?? conv.campaignId, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
      await enqueueJob(ctx.tx, 'setter.send', { tenantId: ctx.tenantId, payload: { messageId: msg.id }, runAt: scheduledFor, singletonKey: `wa-send:${msg.id}`, maxAttempts: 6 });
      await leadEvent(ctx.tx, ctx.tenantId, lead.id, `Reaktivierung geplant (${REACTIVATION_SEGMENTS[input.segment].label})${wa.mode === 'sandbox' ? ' – Testmodus, keine echte Zustellung' : ''}.`, { reactivationId: run!.id, messageId: msg.id }, 'user', ctx.actor.userId);
      queued++;
    }
    await ctx.tx.update(setterReactivations).set({ queued, skipped, status: 'completed', finishedAt: new Date() }).where(eq(setterReactivations.id, run!.id));
    const limit = def.timing.dailyLimit;
    return {
      data: { reactivationId: run!.id, queued, skipped },
      summary: `${queued} Bestandslead${queued === 1 ? '' : 's'} zur Reaktivierung eingeplant${queued > limit ? ` – höchstens ${limit} Kontaktaufnahmen pro Tag, der Rest folgt an den nächsten Tagen` : ''}${wa.mode === 'sandbox' ? ' (Testmodus, keine echte Zustellung)' : ''}`,
      object: { type: 'setter_reactivation', id: run!.id, linkPath: '/leads/setter/automation' },
    };
  },
});

export const setterReengageActions = [startReactivation];

registerJobHandlers((deps) => ({
  'setter.noShow': async (job) => startNoShowFollowup(deps, String(job.tenantId), String(job.payload.appointmentId)),
}));
