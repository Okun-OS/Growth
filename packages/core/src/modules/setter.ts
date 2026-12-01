/**
 * KI-WhatsApp-Setter – Konfiguration, Vorlagen, Gesprächssteuerung und Abfragen (WA01–WA33).
 * Schreibende Vorgänge laufen ausschließlich über das Aktionsregister (UI und Growth AI identisch).
 * Growth AI darf Entwürfe anlegen und pausieren, aber nicht freigeben, aktivieren, einreichen oder senden.
 */
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  appointments,
  campaigns,
  contacts,
  conversations,
  integrationConnections,
  leadEvents,
  leadNotes,
  leads,
  memberships,
  messages,
  setterConfigs,
  setterConfigVersions,
  simulationRuns,
  users,
  waTemplates,
  type Tx,
} from '@okun/db';
import {
  extractTemplateVariables,
  renderTemplate,
  serviceWindow,
  SETTER_TRIGGER_SOURCES,
  WA_TEMPLATE_PURPOSES,
  templateFamilyBase,
  templateFamilyPattern,
  validateSetterDefinition,
  validateTemplate,
  type SetterDefinition,
  type SetterIssue,
} from '@okun/shared';
import { defineAction, type ActionContext } from '../actions/framework.js';
import { AppError, conflict, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { knowledgeCoverage } from './knowledge.js';
import { setterReadiness } from './setter-readiness.js';
import { cancelQueuedAiMessages, recordInbound, resolveSetter, templateValues, waConnection } from './setter-runtime.js';
import { defaultSetterDefinition } from '../services/setter-defaults.js';

// ---------------------------------------------------------------- Definition (Eingabeprüfung)

const hours = z.object({ days: z.array(z.number().int().min(1).max(7)).max(7), from: z.string().regex(/^\d{2}:\d{2}$/), to: z.string().regex(/^\d{2}:\d{2}$/) });
const shortList = (max = 20, len = 300) => z.array(z.string().trim().min(1).max(len)).max(max);

export const setterDefinitionSchema = z.object({
  identity: z.object({
    name: z.string().trim().min(1).max(60),
    role: z.string().trim().max(160),
    address: z.enum(['du', 'sie']),
    language: z.string().regex(/^[a-z]{2}$/),
    emoji: z.enum(['none', 'sparse', 'normal']),
    maxLength: z.number().int().min(80).max(1000),
    style: z.string().trim().max(200),
    discloseAi: z.literal(true),
  }),
  firstMessage: z.object({ mode: z.enum(['fixed', 'personalized', 'ai']), templateId: z.uuid().nullable(), text: z.string().trim().max(1024), fallbacks: z.record(z.string().regex(/^[a-z_]{1,30}$/), z.string().max(80)) }),
  timing: z.object({ mode: z.enum(['immediate', 'delay']), delayMinutes: z.number().int().min(0).max(1440), businessHours: hours, timezone: z.string().min(1).max(60), dailyLimit: z.number().int().min(1).max(10_000), firstMessageAnyTime: z.boolean().optional() }),
  triggers: z.object({ sources: z.array(z.enum(SETTER_TRIGGER_SOURCES)).max(5) }),
  phases: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().trim().min(1).max(60), goal: z.string().trim().max(300), enabled: z.boolean(), condition: z.string().trim().max(300).optional() })).min(1).max(12),
  rules: z.object({ mustAsk: shortList(), allowed: shortList(), forbidden: shortList(), priceLimits: z.string().trim().max(500), abortConditions: shortList(), escalation: shortList() }),
  qualification: z.object({
    questions: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z0-9_]{1,40}$/),
          label: z.string().trim().min(1).max(200),
          required: z.boolean(),
          weight: z.number().int().min(0).max(100),
          answerType: z.enum(['text', 'number', 'choice', 'yes_no']).optional(),
          options: shortList(12, 80).optional(),
          disqualifying: shortList(12, 80).optional(),
        }),
      )
      .max(15),
    qualifiedThreshold: z.number().int().min(0).max(100),
  }),
  objections: z.array(z.object({ objection: z.string().trim().min(1).max(200), response: z.string().trim().min(1).max(800) })).max(30),
  followups: z.array(z.object({ afterHours: z.number().int().min(1).max(720), templateId: z.uuid().nullable(), text: z.string().trim().max(1024) })).max(5),
  handoff: z.object({ atScore: z.number().int().min(1).max(100).nullable(), notifyHotLeads: z.boolean() }).optional(),
  noShow: z.object({ enabled: z.boolean(), delayHours: z.number().int().min(0).max(168), templateId: z.uuid().nullable(), text: z.string().trim().max(1024) }).optional(),
  booking: z.object({
    enabled: z.boolean(),
    connectionId: z.uuid().nullable(),
    durationMinutes: z.number().int().min(10).max(240),
    bufferMinutes: z.number().int().min(0).max(120),
    leadTimeHours: z.number().int().min(0).max(336),
    businessHours: hours,
    requireQualified: z.boolean(),
    staffUserId: z.uuid().nullable(),
    slotsToOffer: z.number().int().min(1).max(5).optional(),
    horizonDays: z.number().int().min(1).max(60).optional(),
    confirmationTemplateId: z.uuid().nullable().optional(),
    reminderHoursBefore: z.number().int().min(1).max(72).nullable().optional(),
    reminderTemplateId: z.uuid().nullable().optional(),
    inviteLead: z.boolean().optional(),
  }),
}) satisfies z.ZodType<SetterDefinition>;

// ---------------------------------------------------------------- Hilfen

async function loadConfig(tx: Tx, configId: string, lock = false) {
  const q = tx.select().from(setterConfigs).where(eq(setterConfigs.id, configId));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw notFound('Die Setter-Konfiguration');
  return c;
}

export async function validationContext(tx: Tx) {
  const templates = await tx.select({ id: waTemplates.id, status: waTemplates.status, purpose: waTemplates.purpose, name: waTemplates.name }).from(waTemplates);
  const cals = await tx
    .select({ id: integrationConnections.id })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, ['google_calendar', 'microsoft_calendar', 'calcom']), eq(integrationConnections.status, 'connected')));
  return { templates, calendarConnectionIds: cals.map((c) => c.id) };
}

async function issuesFor(tx: Tx, def: SetterDefinition): Promise<SetterIssue[]> {
  return validateSetterDefinition(def, await validationContext(tx));
}

const configLink = (configId: string) => ({ type: 'setter_config', id: configId, linkPath: '/leads/setter/settings' });

// ---------------------------------------------------------------- Konfiguration (WA06–WA09, WA13–WA15, WA20, WA23, WA32)

export const saveSetterDraft = defineAction({
  name: 'setter.saveDraft',
  title: 'Setter-Entwurf speichern',
  description:
    'Speichert den Entwurf des WhatsApp-Setters (Identität, Erstnachricht, Zeitpunkt, Auslöser, Phasen, Regeln, Qualifizierung, Einwände, Follow-ups, Buchung). campaignId = null bearbeitet den unternehmensweiten Standard. Entwürfe wirken nicht auf echte Gespräche – Freigabe und Aktivierung erfolgen durch einen Menschen.',
  input: z.object({ campaignId: z.uuid().nullable().default(null), definition: setterDefinitionSchema, expectedRevision: z.number().int().positive().optional() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    if (input.campaignId) {
      const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
      if (!c) throw notFound('Die Kampagne');
    }
    const [existing] = await ctx.tx
      .select()
      .from(setterConfigs)
      .where(input.campaignId ? eq(setterConfigs.campaignId, input.campaignId) : isNull(setterConfigs.campaignId))
      .for('update');
    let configId: string;
    let revision: number;
    if (!existing) {
      const [row] = await ctx.tx.insert(setterConfigs).values({ tenantId: ctx.tenantId, campaignId: input.campaignId, status: 'draft', draft: input.definition, updatedBy: ctx.actor.userId }).returning();
      configId = row!.id;
      revision = row!.revision;
    } else {
      if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
        throw conflict('Der Entwurf wurde inzwischen an anderer Stelle geändert. Bitte neu laden.', { revision: existing.revision });
      }
      revision = existing.revision + 1;
      await ctx.tx.update(setterConfigs).set({ draft: input.definition, revision, updatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(setterConfigs.id, existing.id));
      configId = existing.id;
    }
    const issues = await issuesFor(ctx.tx, input.definition);
    return { data: { configId, revision, issues }, summary: `Setter-Entwurf gespeichert${issues.some((i) => i.level === 'error') ? ' – vor der Freigabe sind noch Punkte offen' : ''}`, object: configLink(configId) };
  },
});

export const createCampaignOverride = defineAction({
  name: 'setter.createCampaignOverride',
  title: 'Kampagnen-Setter anlegen',
  description: 'Legt für eine Kampagne eine eigene Setter-Konfiguration als Entwurf an (Kopie des Standards). Bis zur Aktivierung gilt weiter der Standard-Setter.',
  input: z.object({ campaignId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Die Kampagne');
    const [base] = await ctx.tx.select().from(setterConfigs).where(isNull(setterConfigs.campaignId));
    if (!base) throw precondition('Es gibt noch keinen Standard-Setter.');
    const [row] = await ctx.tx.insert(setterConfigs).values({ tenantId: ctx.tenantId, campaignId: c.id, status: 'draft', draft: base.draft, updatedBy: ctx.actor.userId }).onConflictDoNothing().returning({ id: setterConfigs.id });
    if (!row) throw conflict('Für diese Kampagne existiert bereits ein eigener Setter.');
    return { data: { configId: row.id }, summary: `Eigener Setter für „${c.name}“ als Entwurf angelegt (Kopie des Standards)`, object: configLink(row.id) };
  },
});

export const publishSetterVersion = defineAction({
  name: 'setter.publish',
  title: 'Setter-Version freigeben',
  description: 'Gibt den aktuellen Entwurf als neue Version frei. Erst freigegebene Versionen werden in echten Gesprächen verwendet.',
  input: z.object({ configId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const cfg = await loadConfig(ctx.tx, input.configId, true);
    const parsed = setterDefinitionSchema.safeParse(cfg.draft);
    if (!parsed.success) throw new AppError('validation', 'Der Entwurf ist unvollständig.', z.flattenError(parsed.error));
    const issues = await issuesFor(ctx.tx, parsed.data);
    const errors = issues.filter((i) => i.level === 'error');
    if (errors.length) throw precondition(`Freigabe nicht möglich: ${errors.map((e) => e.message).join(' ')}`, { issues });
    const [max] = await ctx.tx.select({ n: sql<number>`coalesce(max(${setterConfigVersions.versionNo}), 0)::int` }).from(setterConfigVersions).where(eq(setterConfigVersions.setterConfigId, cfg.id));
    const versionNo = (max?.n ?? 0) + 1;
    await ctx.tx.insert(setterConfigVersions).values({ tenantId: ctx.tenantId, setterConfigId: cfg.id, versionNo, definition: parsed.data, publishedBy: ctx.actor.userId });
    await ctx.tx.update(setterConfigs).set({ publishedVersionNo: versionNo, updatedAt: new Date() }).where(eq(setterConfigs.id, cfg.id));
    return { data: { versionNo, issues }, summary: `Version ${versionNo} freigegeben${cfg.status === 'active' ? ' – gilt ab sofort für neue Nachrichten' : ' – Setter ist noch nicht aktiv'}`, object: configLink(cfg.id) };
  },
});

export const restoreSetterVersion = defineAction({
  name: 'setter.restoreVersion',
  title: 'Setter-Version in den Entwurf laden',
  description: 'Lädt eine frühere Version als Entwurf (Zurücksetzen). Wirkt erst nach erneuter Freigabe.',
  input: z.object({ configId: z.uuid(), versionNo: z.number().int().positive() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const cfg = await loadConfig(ctx.tx, input.configId, true);
    const [v] = await ctx.tx.select().from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, cfg.id), eq(setterConfigVersions.versionNo, input.versionNo)));
    if (!v) throw notFound('Die Version');
    await ctx.tx.update(setterConfigs).set({ draft: v.definition, revision: cfg.revision + 1, updatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(setterConfigs.id, cfg.id));
    return { data: { revision: cfg.revision + 1 }, summary: `Version ${v.versionNo} in den Entwurf geladen – zum Übernehmen erneut freigeben`, object: configLink(cfg.id) };
  },
});

export const activateSetter = defineAction({
  name: 'setter.activate',
  title: 'Setter aktivieren',
  description: 'Aktiviert den Setter (Standard = Gesamtschalter, sonst die Kampagne). Prüft freigegebene Version, genehmigte Vorlagen und WhatsApp-Verbindung. Löst danach echte WhatsApp-Nachrichten aus.',
  input: z.object({ configId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const cfg = await loadConfig(ctx.tx, input.configId, true);
    if (cfg.publishedVersionNo === null) throw precondition('Bitte gib zuerst eine Version frei. Den Entwurf kannst du vorher in der Simulation testen.');
    const [v] = await ctx.tx.select().from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, cfg.id), eq(setterConfigVersions.versionNo, cfg.publishedVersionNo)));
    const errors = (await issuesFor(ctx.tx, v!.definition)).filter((i) => i.level === 'error');
    if (errors.length) throw precondition(`Aktivierung nicht möglich: ${errors.map((e) => e.message).join(' ')}`, { issues: errors });
    const wa = await waConnection(ctx.deps, ctx.tx);
    if (!wa) throw precondition('Verbinde zuerst eine WhatsApp-Business-Rufnummer im Integrationscenter.');
    if (!wa.provider) throw new AppError('not_configured', 'Der WhatsApp-Live-Adapter ist in dieser Umgebung nicht konfiguriert.');
    if (cfg.campaignId) {
      const [base] = await ctx.tx.select({ status: setterConfigs.status }).from(setterConfigs).where(isNull(setterConfigs.campaignId));
      if (base?.status !== 'active') throw precondition('Aktiviere zuerst den Standard-Setter (Gesamtschalter).');
    }
    await ctx.tx.update(setterConfigs).set({ status: 'active', updatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(setterConfigs.id, cfg.id));
    return { data: { status: 'active', mode: wa.mode }, summary: `Setter aktiv (Version ${cfg.publishedVersionNo})${wa.mode === 'sandbox' ? ' – Testverbindung: keine echte Zustellung' : ''}`, object: configLink(cfg.id) };
  },
});

export const pauseSetter = defineAction({
  name: 'setter.pause',
  title: 'Setter pausieren',
  description: 'Pausiert den Setter (Standard = alle Gespräche, sonst die Kampagne). Geplante KI-Nachrichten werden storniert und später nicht nachgesendet.',
  input: z.object({ configId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const cfg = await loadConfig(ctx.tx, input.configId, true);
    await ctx.tx.update(setterConfigs).set({ status: 'paused', updatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(setterConfigs.id, cfg.id));
    let ids: string[] | 'all' = 'all';
    if (cfg.campaignId) ids = (await ctx.tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.campaignId, cfg.campaignId))).map((r) => r.id);
    const cancelled = await cancelQueuedAiMessages(ctx.tx, ids, 'setter_inactive');
    return { data: { status: 'paused', cancelled }, summary: `Setter pausiert${cancelled ? ` – ${cancelled} geplante Nachricht(en) storniert` : ''}`, object: configLink(cfg.id) };
  },
});

// ---------------------------------------------------------------- Vorlagen (WA12)

export const createTemplate = defineAction({
  name: 'setter.createTemplate',
  title: 'WhatsApp-Vorlage anlegen',
  description: `Legt eine WhatsApp-Nachrichtenvorlage als Entwurf an (Erstnachricht, Follow-up, Erinnerung, Terminbestätigung). Variablen: {{vorname}}, {{nachname}}, {{angebot}}, {{kampagne}}, {{unternehmen}}. Einreichen zur Plattformprüfung erfolgt durch einen Menschen.`,
  input: z.object({
    name: z.string().trim().max(100),
    language: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default('de'),
    category: z.enum(['marketing', 'utility']),
    purpose: z.enum(WA_TEMPLATE_PURPOSES),
    body: z.string().trim().max(1024),
  }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const issues = validateTemplate(input);
    if (issues.length) throw new AppError('validation', issues.map((i) => i.message).join(' '), { issues });
    const [dup] = await ctx.tx.select({ id: waTemplates.id }).from(waTemplates).where(and(eq(waTemplates.name, input.name), eq(waTemplates.language, input.language)));
    if (dup) throw conflict('Eine Vorlage mit diesem Namen existiert bereits. Bearbeite sie, um eine neue Version zu erzeugen.');
    const [row] = await ctx.tx
      .insert(waTemplates)
      .values({ tenantId: ctx.tenantId, name: input.name, language: input.language, category: input.category, purpose: input.purpose, body: input.body, variables: extractTemplateVariables(input.body), status: 'draft' })
      .returning({ id: waTemplates.id });
    return { data: { templateId: row!.id }, summary: `Vorlage „${input.name}“ als Entwurf angelegt – zur Plattformprüfung einreichen`, object: { type: 'wa_template', id: row!.id, linkPath: '/leads/setter/automation' } };
  },
});

export const updateTemplate = defineAction({
  name: 'setter.updateTemplate',
  title: 'WhatsApp-Vorlage bearbeiten',
  description: 'Ändert den Text einer Vorlage. Entwürfe und abgelehnte Vorlagen werden direkt geändert; genehmigte Vorlagen erhalten eine neue Version als Entwurf (die genehmigte bleibt bis zur Umstellung gültig).',
  input: z.object({ templateId: z.uuid(), body: z.string().trim().max(1024), category: z.enum(['marketing', 'utility']).optional() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [tpl] = await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, input.templateId)).for('update');
    if (!tpl) throw notFound('Die Vorlage');
    const issues = validateTemplate({ name: tpl.name, body: input.body });
    if (issues.length) throw new AppError('validation', issues.map((i) => i.message).join(' '), { issues });
    if (tpl.status === 'submitted') throw precondition('Die Vorlage ist in Prüfung und kann gerade nicht geändert werden.');
    if (tpl.status === 'draft' || tpl.status === 'rejected') {
      await ctx.tx
        .update(waTemplates)
        .set({ body: input.body, variables: extractTemplateVariables(input.body), category: input.category ?? tpl.category, status: 'draft', rejectionReason: null, externalId: null, updatedAt: new Date() })
        .where(eq(waTemplates.id, tpl.id));
      return { data: { templateId: tpl.id, version: tpl.version }, summary: `Vorlage „${tpl.name}“ geändert`, object: { type: 'wa_template', id: tpl.id, linkPath: '/leads/setter/automation' } };
    }
    // Nächste Nummer über die ganze Vorlagenfamilie (auch wenn die genehmigte Vorlage erneut überarbeitet wird)
    const [max] = await ctx.tx
      .select({ v: sql<number>`max(${waTemplates.version})::int` })
      .from(waTemplates)
      .where(and(eq(waTemplates.language, tpl.language), sql`${waTemplates.name} ~ ${templateFamilyPattern(tpl.name)}`));
    const version = Math.max(max?.v ?? 0, tpl.version) + 1;
    // Plattformnamen sind je Version eindeutig
    const name = `${templateFamilyBase(tpl.name)}_v${version}`;
    const [row] = await ctx.tx
      .insert(waTemplates)
      .values({ tenantId: ctx.tenantId, name, language: tpl.language, category: input.category ?? tpl.category, purpose: tpl.purpose, body: input.body, variables: extractTemplateVariables(input.body), status: 'draft', version })
      .returning({ id: waTemplates.id });
    return { data: { templateId: row!.id, version }, summary: `Neue Version „${name}“ als Entwurf angelegt – die genehmigte Vorlage bleibt bis zur Umstellung aktiv`, object: { type: 'wa_template', id: row!.id, linkPath: '/leads/setter/automation' } };
  },
});

export const submitTemplate = defineAction({
  name: 'setter.submitTemplate',
  title: 'Vorlage zur Plattformprüfung einreichen',
  description: 'Reicht eine Vorlage bei WhatsApp zur Prüfung ein. Der Freigabestatus wird automatisch synchronisiert.',
  input: z.object({ templateId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const [tpl] = await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, input.templateId)).for('update');
    if (!tpl) throw notFound('Die Vorlage');
    if (tpl.status !== 'draft') throw precondition('Nur Entwürfe können eingereicht werden.');
    const wa = await waConnection(ctx.deps, ctx.tx);
    if (!wa) throw precondition('Verbinde zuerst eine WhatsApp-Business-Rufnummer im Integrationscenter.');
    if (!wa.provider) throw new AppError('not_configured', 'Der WhatsApp-Live-Adapter ist in dieser Umgebung nicht konfiguriert.');
    await ctx.tx.update(waTemplates).set({ status: 'submitted', rejectionReason: null, connectionId: wa.connectionId, updatedAt: new Date() }).where(eq(waTemplates.id, tpl.id));
    await enqueueJob(ctx.tx, 'setter.templateSubmit', { tenantId: ctx.tenantId, payload: { templateId: tpl.id }, singletonKey: `wa-tpl-submit:${tpl.id}`, maxAttempts: 5 });
    return { data: { status: 'submitted', mode: wa.mode }, summary: `Vorlage „${tpl.name}“ eingereicht${wa.mode === 'sandbox' ? ' – Testmodus: Prüfung wird simuliert' : ' – Status wird synchronisiert'}`, object: { type: 'wa_template', id: tpl.id, linkPath: '/leads/setter/automation' } };
  },
});

export const syncTemplates = defineAction({
  name: 'setter.syncTemplates',
  title: 'Vorlagenstatus abrufen',
  description: 'Fragt den Freigabestatus aller eingereichten Vorlagen erneut ab.',
  input: z.object({}),
  permission: 'setter:read',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx) {
    const rows = await ctx.tx.select({ id: waTemplates.id }).from(waTemplates).where(and(sql`${waTemplates.externalId} is not null`, inArray(waTemplates.status, ['submitted', 'approved', 'paused'])));
    for (const r of rows) await enqueueJob(ctx.tx, 'setter.templateSync', { tenantId: ctx.tenantId, payload: { templateId: r.id, attempt: 30 }, singletonKey: `wa-tpl-sync:${r.id}:manual` });
    return { data: { queued: rows.length }, summary: rows.length ? `Status von ${rows.length} Vorlage(n) wird abgerufen` : 'Keine eingereichten Vorlagen' };
  },
});

// ---------------------------------------------------------------- Gespräche (WA27–WA30)

async function lockConversation(tx: Tx, conversationId: string) {
  const [c] = await tx.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.isSimulation, false))).for('update');
  if (!c) throw notFound('Das Gespräch');
  return c;
}

/** Atomare Übernahme: KI pausieren und wartende KI-Nachrichten in derselben Transaktion stornieren (WA29). */
async function takeOverInTx(ctx: ActionContext, conversationId: string) {
  const conv = await lockConversation(ctx.tx, conversationId);
  const cancelled = await cancelQueuedAiMessages(ctx.tx, [conv.id], 'ai_paused');
  if (conv.aiState === 'active') {
    await ctx.tx
      .update(conversations)
      .set({ aiState: 'paused', humanOwnerUserId: ctx.actor.userId, takenOverAt: new Date(), handoverReason: 'Manuell übernommen', awaitingReplySince: null, updatedAt: new Date() })
      .where(eq(conversations.id, conv.id));
    if (conv.leadId) await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: conv.leadId, type: 'message', actorType: 'user', actorId: ctx.actor.userId, summary: `WhatsApp-Chat manuell übernommen – KI pausiert${cancelled ? `, ${cancelled} geplante KI-Nachricht(en) gestoppt` : ''}`, payload: { conversationId: conv.id } });
  } else if (!conv.humanOwnerUserId) {
    await ctx.tx.update(conversations).set({ humanOwnerUserId: ctx.actor.userId, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
  }
  return { conv, cancelled };
}

export const takeOverConversation = defineAction({
  name: 'setter.takeOver',
  title: 'Chat manuell übernehmen',
  description: 'Pausiert die KI für diesen Chat, stoppt geplante KI-Nachrichten und weist den Chat dir zu.',
  input: z.object({ conversationId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const { conv, cancelled } = await takeOverInTx(ctx, input.conversationId);
    if (conv.aiState === 'stopped') throw precondition('Für diesen Kontakt gilt ein Opt-out bzw. Kontaktstopp.');
    return { data: { cancelled }, summary: `Chat übernommen – KI pausiert${cancelled ? `, ${cancelled} geplante Nachricht(en) gestoppt` : ''}`, object: { type: 'conversation', id: conv.id, linkPath: `/leads/setter?c=${conv.id}` } };
  },
});

export const resumeAi = defineAction({
  name: 'setter.resumeAi',
  title: 'KI für Chat fortsetzen',
  description: 'Gibt den Chat an die KI zurück. Kontext und offene Aktionen werden neu bewertet; veraltete Nachrichten werden nicht nachgesendet.',
  input: z.object({ conversationId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const conv = await lockConversation(ctx.tx, input.conversationId);
    if (conv.aiState === 'stopped' || conv.optOutAt) throw precondition('Nach Opt-out bzw. Kontaktstopp ist keine erneute Kontaktaufnahme zulässig.');
    if (conv.aiState === 'active') return { data: { resumed: false, answering: false }, summary: 'Die KI ist für diesen Chat bereits aktiv' };
    const setter = await resolveSetter(ctx.tx, conv.campaignId);
    if (!setter.active) throw precondition('Der Setter ist nicht aktiv. Aktiviere ihn zuerst in den Einstellungen.');
    await ctx.tx.update(conversations).set({ aiState: 'active', takenOverAt: null, handoverReason: null, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    // Offene Frage des Leads? Dann eine frische Antwort erzeugen – keine alte nachsenden
    const [last] = await ctx.tx.select({ direction: messages.direction }).from(messages).where(and(eq(messages.conversationId, conv.id), inArray(messages.status, ['sent', 'delivered', 'read']))).orderBy(desc(messages.createdAt)).limit(1);
    const answer = last?.direction === 'in' && serviceWindow(conv.lastInboundAt).open;
    if (answer) await enqueueJob(ctx.tx, 'setter.reply', { tenantId: ctx.tenantId, payload: { conversationId: conv.id }, singletonKey: `wa-reply:${conv.id}`, maxAttempts: 3 });
    if (conv.leadId) await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: conv.leadId, type: 'message', actorType: 'user', actorId: ctx.actor.userId, summary: 'WhatsApp-Chat an die KI zurückgegeben', payload: { conversationId: conv.id } });
    return { data: { resumed: true, answering: answer }, summary: answer ? 'KI fortgesetzt – sie beantwortet die offene Nachricht neu' : 'KI fortgesetzt', object: { type: 'conversation', id: conv.id, linkPath: `/leads/setter?c=${conv.id}` } };
  },
});

export const assignConversation = defineAction({
  name: 'setter.assign',
  title: 'Chat zuweisen',
  description: 'Weist einen WhatsApp-Chat einer Person im Team zu (oder hebt die Zuweisung auf).',
  input: z.object({ conversationId: z.uuid(), userId: z.uuid().nullable() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const conv = await lockConversation(ctx.tx, input.conversationId);
    if (input.userId) {
      const [m] = await ctx.tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, input.userId), eq(memberships.status, 'active')));
      if (!m) throw notFound('Die Person im Team');
    }
    await ctx.tx.update(conversations).set({ humanOwnerUserId: input.userId, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    return { data: input, summary: input.userId ? 'Chat zugewiesen' : 'Zuweisung aufgehoben', object: { type: 'conversation', id: conv.id, linkPath: `/leads/setter?c=${conv.id}` } };
  },
});

export const markConversationRead = defineAction({
  name: 'setter.markRead',
  title: 'Chat als gelesen markieren',
  description: 'Setzt den Zähler ungelesener Nachrichten zurück.',
  input: z.object({ conversationId: z.uuid() }),
  permission: 'setter:read',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await ctx.tx.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, input.conversationId));
    return { data: input, summary: 'Als gelesen markiert' };
  },
});

export const sendManualMessage = defineAction({
  name: 'setter.sendManual',
  title: 'WhatsApp-Nachricht senden',
  description: 'Sendet eine Nachricht als Mensch. Es gelten dieselben Regeln: freier Text nur im 24-Stunden-Fenster, danach nur genehmigte Vorlagen; nie nach Opt-out. Die KI pausiert für diesen Chat.',
  input: z.object({ conversationId: z.uuid(), text: z.string().trim().min(1).max(4096).optional(), templateId: z.uuid().optional() }).refine((v) => Boolean(v.text) !== Boolean(v.templateId), 'Entweder Text oder Vorlage angeben.'),
  permission: 'message:send',
  effect: 'external',
  aiExposed: false,
  personalData: ['text'],
  async handler(ctx, input) {
    const { conv } = await takeOverInTx(ctx, input.conversationId);
    if (conv.aiState === 'stopped' || conv.optOutAt) throw precondition('Für diesen Kontakt gilt ein Opt-out bzw. Kontaktstopp – keine Nachrichten zulässig.');
    const window = serviceWindow(conv.lastInboundAt);
    let values: Partial<typeof messages.$inferInsert>;
    if (input.text) {
      if (!window.open) throw precondition('Das 24-Stunden-Fenster ist abgelaufen. Freier Text ist nicht zulässig – wähle eine genehmigte Vorlage.', { reason: 'window_closed' });
      values = { body: input.text, kind: 'text' };
    } else {
      const [tpl] = await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, input.templateId!));
      if (!tpl) throw notFound('Die Vorlage');
      if (tpl.status !== 'approved') throw precondition('Diese Vorlage ist nicht genehmigt und kann nicht gesendet werden.', { reason: 'template_not_approved' });
      const [contact] = conv.contactId ? await ctx.tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
      const rendered = renderTemplate(tpl.body, await templateValues(ctx.tx, ctx.tenantId, contact ?? null, conv.campaignId));
      values = { body: rendered.text, kind: 'template', templateId: tpl.id, templateParams: rendered.params };
    }
    const [m] = await ctx.tx
      .insert(messages)
      .values({ tenantId: ctx.tenantId, conversationId: conv.id, direction: 'out', author: 'user', authorUserId: ctx.actor.userId, body: values.body!, kind: values.kind!, templateId: values.templateId ?? null, templateParams: values.templateParams ?? null, purpose: 'manual', status: 'queued', idempotencyKey: `manual:${ctx.executionId ?? ctx.requestId}` })
      .returning({ id: messages.id });
    await enqueueJob(ctx.tx, 'setter.send', { tenantId: ctx.tenantId, payload: { messageId: m!.id }, singletonKey: `wa-send:${m!.id}`, maxAttempts: 6, priority: 10 });
    return { data: { messageId: m!.id }, summary: 'Nachricht wird gesendet – die KI ist für diesen Chat pausiert', object: { type: 'conversation', id: conv.id, linkPath: `/leads/setter?c=${conv.id}` } };
  },
});

export const closeConversation = defineAction({
  name: 'setter.close',
  title: 'Gespräch schließen',
  description: 'Schließt ein Gespräch; geplante Nachrichten werden storniert. Eine neue Nachricht des Kontakts öffnet ein neues Gespräch.',
  input: z.object({ conversationId: z.uuid() }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const conv = await lockConversation(ctx.tx, input.conversationId);
    await ctx.tx.update(messages).set({ status: 'cancelled', blockReason: 'conversation_closed' }).where(and(eq(messages.conversationId, conv.id), eq(messages.status, 'queued')));
    await ctx.tx.update(conversations).set({ status: 'closed', awaitingReplySince: null, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    return { data: input, summary: 'Gespräch geschlossen' };
  },
});

/** Nur für Testverbindungen: eine eingehende Nachricht des Kontakts simulieren (Testmodus, keine echte Nachricht). */
export const sandboxInbound = defineAction({
  name: 'setter.sandboxInbound',
  title: 'Testnachricht als Kontakt empfangen',
  description: 'Testmodus: simuliert eine eingehende WhatsApp-Nachricht über die Testverbindung.',
  input: z.object({ conversationId: z.uuid().optional(), phone: z.string().trim().max(30).optional(), text: z.string().trim().min(1).max(1000) }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  personalData: ['text', 'phone'],
  async handler(ctx, input) {
    const wa = await waConnection(ctx.deps, ctx.tx);
    if (!wa || wa.mode !== 'sandbox') throw precondition('Nur mit einer WhatsApp-Testverbindung verfügbar.');
    let from = input.phone ?? '';
    if (input.conversationId) {
      const [c] = await ctx.tx.select({ phone: contacts.phoneNormalized }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(eq(conversations.id, input.conversationId));
      from = c?.phone ?? '';
    }
    if (!/^\+?\d{6,15}$/.test(from)) throw precondition('Für die Testnachricht wird eine Rufnummer benötigt.');
    // Gleiche Verarbeitung wie beim echten Webhook (Dedupe, Opt-out, Follow-up-Stopp, KI-Antwort)
    const res = await recordInbound(ctx.deps, ctx.tx, ctx.tenantId, wa.connectionId, { from: from.replace(/^\+/, ''), profileName: null, externalMessageId: `sbx_in_${ctx.executionId ?? ctx.requestId}`, timestamp: new Date(), type: 'text', text: input.text });
    if (res?.reply) await enqueueJob(ctx.tx, 'setter.reply', { tenantId: ctx.tenantId, payload: { conversationId: res.conversationId }, runAt: new Date(Date.now() + 1500), singletonKey: `wa-reply:${res.conversationId}`, maxAttempts: 3 });
    return { data: { conversationId: res?.conversationId ?? null }, summary: 'Testmodus: eingehende Nachricht empfangen (keine echte WhatsApp-Nachricht)', ...(res ? { object: { type: 'conversation', id: res.conversationId, linkPath: `/leads/setter?c=${res.conversationId}` } } : {}) };
  },
});

export const setterActions = [
  saveSetterDraft,
  createCampaignOverride,
  publishSetterVersion,
  restoreSetterVersion,
  activateSetter,
  pauseSetter,
  createTemplate,
  updateTemplate,
  submitTemplate,
  syncTemplates,
  takeOverConversation,
  resumeAi,
  assignConversation,
  markConversationRead,
  sendManualMessage,
  closeConversation,
  sandboxInbound,
];

// ---------------------------------------------------------------- Kennzahlen (WA33, WA34)

/**
 * Setter-Kennzahlen für eine Kohorte: Gespräche mit einer im Zeitraum gesendeten Erstnachricht.
 * Jede Quote nennt Zähler und Nenner; keine Schätzungen.
 */
export async function setterKpis(tx: Tx, from: Date, to: Date) {
  const cohort = await tx
    .select({ conversationId: messages.conversationId, firstAt: sql<Date>`min(${messages.sentAt})` })
    .from(messages)
    .where(and(eq(messages.purpose, 'first_message'), inArray(messages.status, ['sent', 'delivered', 'read']), gte(messages.sentAt, from), lt(messages.sentAt, to), eq(messages.isSimulation, false)))
    .groupBy(messages.conversationId);
  const ids = cohort.map((c) => c.conversationId);
  const [attempts] = await tx
    .select({ n: sql<number>`count(*)::int`, delivered: sql<number>`count(*) filter (where ${messages.status} in ('delivered','read'))::int`, failed: sql<number>`count(*) filter (where ${messages.status} = 'failed')::int` })
    .from(messages)
    .where(and(inArray(messages.purpose, ['first_message', 'followup']), inArray(messages.status, ['sent', 'delivered', 'read', 'failed']), gte(messages.createdAt, from), lt(messages.createdAt, to), eq(messages.isSimulation, false)));
  let responded = 0;
  let qualified = 0;
  let booked = 0;
  let noShows = 0;
  let completed = 0;
  let hotLeads = 0;
  const responseTimes: number[] = [];
  const speedToLead: number[] = [];
  // Touchpoints: alle tatsächlich gesendeten Nachrichten an Leads im Zeitraum (ohne Simulation)
  const [touch] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.direction, 'out'), inArray(messages.status, ['sent', 'delivered', 'read']), gte(messages.sentAt, from), lt(messages.sentAt, to), eq(messages.isSimulation, false)));
  if (ids.length) {
    const [r] = await tx.select({ n: sql<number>`count(distinct ${messages.conversationId})::int` }).from(messages).where(and(inArray(messages.conversationId, ids), eq(messages.direction, 'in')));
    responded = r?.n ?? 0;
    const convs = await tx.select({ leadId: conversations.leadId }).from(conversations).where(inArray(conversations.id, ids));
    const leadIds = convs.map((c) => c.leadId).filter((x): x is string => Boolean(x));
    if (leadIds.length) {
      const [q] = await tx.select({ n: sql<number>`count(*)::int` }).from(leads).where(and(inArray(leads.id, leadIds), eq(leads.qualificationStatus, 'qualified')));
      qualified = q?.n ?? 0;
      const [a] = await tx
        .select({
          booked: sql<number>`count(distinct ${appointments.leadId}) filter (where ${appointments.status} in ('confirmed','completed','no_show'))::int`,
          noShow: sql<number>`count(*) filter (where ${appointments.status} = 'no_show')::int`,
          completed: sql<number>`count(*) filter (where ${appointments.status} = 'completed')::int`,
        })
        .from(appointments)
        .where(and(inArray(appointments.leadId, leadIds), eq(appointments.bookedBy, 'setter')));
      booked = a?.booked ?? 0;
      noShows = a?.noShow ?? 0;
      completed = a?.completed ?? 0;
    }
    const [h] = await tx.select({ n: sql<number>`count(*)::int` }).from(conversations).where(and(inArray(conversations.id, ids), sql`${conversations.hotSince} is not null`));
    hotLeads = h?.n ?? 0;
    // Speed-to-Lead: Eingang des Leads → gesendete Erstnachricht
    const stl = await tx.execute<{ secs: number }>(sql`
      select extract(epoch from (m.sent_at - l.created_at))::float as secs
      from messages m
      join conversations c on c.id = m.conversation_id
      join leads l on l.id = c.lead_id
      where m.purpose = 'first_message' and m.sent_at is not null and not m.is_simulation
        and m.conversation_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      limit 5000`);
    for (const r of stl.rows) if (Number.isFinite(r.secs) && r.secs >= 0) speedToLead.push(r.secs);
    // Reaktionszeit: eingehende Nachricht → nächste gesendete Antwort (KI oder Mensch)
    const rows = await tx.execute<{ secs: number }>(sql`
      select extract(epoch from (o.sent_at - i.created_at))::float as secs
      from messages i
      join lateral (
        select sent_at from messages o
        where o.conversation_id = i.conversation_id and o.direction = 'out' and o.sent_at is not null and o.sent_at >= i.created_at
        order by o.sent_at asc limit 1
      ) o on true
      where i.direction = 'in' and i.conversation_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      limit 5000`);
    for (const r of rows.rows) if (Number.isFinite(r.secs) && r.secs >= 0) responseTimes.push(r.secs);
  }
  const medianOf = (xs: number[]) => {
    xs.sort((a, b) => a - b);
    return xs.length ? xs[Math.floor(xs.length / 2)]! : null;
  };
  const median = medianOf(responseTimes);
  const rate = (num: number, den: number) => ({ num, den, value: den > 0 ? num / den : null });
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    conversations: ids.length,
    touchpoints: touch?.n ?? 0,
    speedToLeadSeconds: medianOf(speedToLead),
    hotLeads,
    settingRate: rate(booked, ids.length),
    showRate: rate(completed, completed + noShows),
    contactAttempts: attempts?.n ?? 0,
    delivery: rate(attempts?.delivered ?? 0, attempts?.n ?? 0),
    failed: attempts?.failed ?? 0,
    responseRate: rate(responded, ids.length),
    qualified,
    booked,
    appointmentRate: rate(booked, qualified),
    noShows,
    medianResponseSeconds: median,
    definitions: {
      cohort: 'Gespräche, deren Erstnachricht im Zeitraum gesendet wurde',
      delivery: 'Zugestellte bzw. gelesene Kontaktversuche (Erstnachricht + Follow-ups) / gesendete Kontaktversuche im Zeitraum',
      responseRate: 'Gespräche der Kohorte mit mindestens einer Antwort / Gespräche der Kohorte',
      appointmentRate: 'Leads der Kohorte mit vom Setter bestätigtem Termin / qualifizierte Leads der Kohorte',
      responseTime: 'Median der Zeit zwischen eingehender Nachricht und der nächsten gesendeten Antwort',
      touchpoints: 'Alle im Zeitraum gesendeten Nachrichten an Leads (Erstnachricht, Antworten, Follow-ups, Erinnerungen)',
      speedToLead: 'Median der Zeit vom Eingang des Leads bis zur gesendeten Erstnachricht (Kohorte)',
      hotLeads: 'Gespräche der Kohorte, deren Lead qualifiziert wurde, aber (noch) keinen Termin hatte',
      settingRate: 'Leads der Kohorte mit vom Setter bestätigtem Termin / bearbeitete Leads der Kohorte',
      showRate: 'Stattgefundene Setter-Termine / (stattgefundene + nicht erschienene) Setter-Termine der Kohorte',
    },
  };
}

/** Ohne Antwort seit so vielen Stunden gilt ein Gespräch im Funnel als „keine Antwort“ (keine gesicherte Ursache). */
export const FUNNEL_NO_REPLY_HOURS = 72;

type FunnelOutcome = 'booked' | 'opt_out' | 'handover' | 'no_reply' | 'closed' | 'active';

/**
 * Gesprächs-Funnel (WA34): erreichte Phasen, Verweildauer je Phase (Median bis zum nächsten Phasenwechsel) und
 * Abbrüche nach beobachtbarem Grund. „Keine Antwort“ beschreibt nur den Zustand, nicht die Ursache.
 */
export async function setterFunnel(tx: Tx, from: Date, to: Date) {
  const convs = await tx
    .select({ id: conversations.id, leadId: conversations.leadId, phase: conversations.phase, phaseHistory: conversations.phaseHistory, aiState: conversations.aiState, optOutAt: conversations.optOutAt, handoverReason: conversations.handoverReason, status: conversations.status, awaitingReplySince: conversations.awaitingReplySince, createdAt: conversations.createdAt })
    .from(conversations)
    .where(and(eq(conversations.isSimulation, false), gte(conversations.createdAt, from), lt(conversations.createdAt, to)));
  const setter = await resolveSetter(tx, null);
  const defPhases = (setter.definition?.phases ?? []).filter((p) => p.enabled);
  // Bezeichnungen auch bei pausiertem oder noch nicht veröffentlichtem Setter: Entwurf, sonst Standardphasen
  const labelSource = [...(setter.definition?.phases ?? []), ...(setter.defaultConfig?.draft.phases ?? []), ...defaultSetterDefinition('').phases];
  const phaseLabel = (k: string) => labelSource.find((p) => p.key === k)?.label ?? k;
  const leadIds = [...new Set(convs.map((c) => c.leadId).filter((x): x is string => Boolean(x)))];
  const bookedLeads = new Set(
    leadIds.length
      ? (await tx.select({ leadId: appointments.leadId }).from(appointments).where(and(inArray(appointments.leadId, leadIds), eq(appointments.bookedBy, 'setter'), inArray(appointments.status, ['confirmed', 'completed', 'no_show', 'rescheduled'])))).map((r) => r.leadId)
      : [],
  );
  const now = Date.now();
  const outcomeOf = (c: (typeof convs)[number]): FunnelOutcome => {
    if (c.optOutAt) return 'opt_out';
    if (c.leadId && bookedLeads.has(c.leadId)) return 'booked';
    if (c.aiState === 'paused' && c.handoverReason) return 'handover';
    if (c.status === 'closed') return 'closed';
    if (c.awaitingReplySince && now - c.awaitingReplySince.getTime() > FUNNEL_NO_REPLY_HOURS * 3600_000) return 'no_reply';
    return 'active';
  };
  type Stat = { reached: number; durations: number[]; dropped: Record<'opt_out' | 'handover' | 'no_reply' | 'closed', number>; current: number };
  const order = defPhases.map((p) => p.key);
  const stats = new Map<string, Stat>();
  const stat = (k: string): Stat => {
    if (!order.includes(k)) order.push(k);
    let st = stats.get(k);
    if (!st) stats.set(k, (st = { reached: 0, durations: [], dropped: { opt_out: 0, handover: 0, no_reply: 0, closed: 0 }, current: 0 }));
    return st;
  };
  for (const k of [...order]) stat(k);
  const outcomes: Record<FunnelOutcome, number> = { booked: 0, opt_out: 0, handover: 0, no_reply: 0, closed: 0, active: 0 };
  for (const c of convs) {
    const hist = c.phaseHistory.length ? c.phaseHistory : [{ phase: c.phase, at: c.createdAt.toISOString() }];
    const seen = new Set<string>();
    hist.forEach((h, i) => {
      const st = stat(h.phase);
      if (!seen.has(h.phase)) {
        st.reached++;
        seen.add(h.phase);
      }
      const next = hist[i + 1];
      if (next) {
        const minutes = (new Date(next.at).getTime() - new Date(h.at).getTime()) / 60_000;
        if (Number.isFinite(minutes) && minutes >= 0) st.durations.push(minutes);
      }
    });
    const out = outcomeOf(c);
    outcomes[out]++;
    const last = stat(hist[hist.length - 1]!.phase);
    if (out === 'active') last.current++;
    else if (out !== 'booked') last.dropped[out]++;
  }
  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    total: convs.length,
    outcomes,
    phases: order
      .map((k) => {
        const st = stats.get(k)!;
        return { key: k, label: phaseLabel(k), reached: st.reached, medianMinutes: median(st.durations), transitions: st.durations.length, dropped: st.dropped, current: st.current };
      })
      .filter((p) => p.reached > 0 || defPhases.some((d) => d.key === p.key)),
    definitions: {
      cohort: 'Gespräche, die im Zeitraum begonnen haben (ohne Simulationen)',
      reached: 'Gespräche, die die Phase mindestens einmal erreicht haben',
      duration: 'Median der Zeit vom Eintritt in die Phase bis zum Wechsel in die nächste Phase',
      dropped: 'Gespräche, die in dieser Phase geendet haben – nach beobachtbarem Grund',
      noReply: `Letzte Setter-Nachricht seit mehr als ${FUNNEL_NO_REPLY_HOURS} Stunden unbeantwortet – das beschreibt den Zustand, nicht die Ursache`,
    },
  };
}

// ---------------------------------------------------------------- Abfragen

export async function setterOverview(tx: Tx, deps: Parameters<typeof waConnection>[0]) {
  const configs = await tx
    .select({ id: setterConfigs.id, campaignId: setterConfigs.campaignId, campaignName: campaigns.name, setterEnabled: sql<boolean | null>`(${campaigns.leadProcess} ->> 'setterEnabled')::boolean`, status: setterConfigs.status, publishedVersionNo: setterConfigs.publishedVersionNo, revision: setterConfigs.revision, draft: setterConfigs.draft, updatedAt: setterConfigs.updatedAt })
    .from(setterConfigs)
    .leftJoin(campaigns, eq(campaigns.id, setterConfigs.campaignId))
    .orderBy(asc(setterConfigs.createdAt));
  const base = configs.find((c) => c.campaignId === null) ?? null;
  const wa = await waConnection(deps, tx);
  const templates = await tx.select().from(waTemplates).orderBy(asc(waTemplates.name), desc(waTemplates.version));
  const vctx = await validationContext(tx);
  const published = base?.publishedVersionNo
    ? (await tx.select({ definition: setterConfigVersions.definition }).from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, base.id), eq(setterConfigVersions.versionNo, base.publishedVersionNo))))[0]?.definition ?? null
    : null;
  const def = published ?? base?.draft ?? null;
  const approved = (id: string | null | undefined) => Boolean(id && vctx.templates.find((t) => t.id === id && t.status === 'approved'));
  const sources = await tx
    .select({ source: conversations.source, n: sql<number>`count(*)::int` })
    .from(conversations)
    .where(and(eq(conversations.isSimulation, false), eq(conversations.status, 'open')))
    .groupBy(conversations.source);
  const campaignsWithSetter = await tx
    .select({ id: campaigns.id, name: campaigns.name, status: campaigns.status, setterEnabled: sql<boolean>`coalesce((${campaigns.leadProcess} ->> 'setterEnabled')::boolean, false)` })
    .from(campaigns)
    .where(ne(campaigns.status, 'archived'))
    .orderBy(desc(campaigns.updatedAt))
    .limit(100);
  return {
    configs: configs.map((c) => ({ ...c, issues: validateSetterDefinition(c.draft, vctx) })),
    defaultConfigId: base?.id ?? null,
    globalStatus: base?.status ?? 'draft',
    whatsapp: wa ? { connectionId: wa.connectionId, mode: wa.mode, label: wa.label, phone: wa.phoneLabel, liveReady: Boolean(wa.provider) } : null,
    calendars: vctx.calendarConnectionIds.length,
    calendarConnections: (
      await tx
        .select({ id: integrationConnections.id, provider: integrationConnections.provider, mode: integrationConnections.mode, label: integrationConnections.accountLabel })
        .from(integrationConnections)
        .where(and(inArray(integrationConnections.provider, ['google_calendar', 'microsoft_calendar', 'calcom']), eq(integrationConnections.status, 'connected')))
    ).map((c) => ({ ...c, label: c.label || c.provider })),
    templates,
    checklist: {
      automaticStart: Boolean(base?.status === 'active' && def?.triggers.sources.length && approved(def.firstMessage.templateId)),
      booking: Boolean(def?.booking.enabled && def.booking.connectionId && vctx.calendarConnectionIds.includes(def.booking.connectionId)),
      qualification: Boolean(def?.qualification.questions.length),
      followups: Boolean(def?.followups.length && def.followups.every((f) => approved(f.templateId))),
    },
    sources,
    campaigns: campaignsWithSetter,
    knowledge: await knowledgeCoverage(tx),
    publishedDefinition: published,
    readiness: await setterReadiness(tx),
  };
}

export const conversationFilter = z.object({
  q: z.string().trim().max(100).optional(),
  campaignId: z.uuid().optional(),
  state: z.enum(['active', 'paused', 'stopped']).optional(),
  source: z.enum(['meta', 'google', 'okun', 'crm', 'inbound_whatsapp', 'manual']).optional(),
  unread: z.stringbool().optional(),
  human: z.stringbool().optional(),
  /** Nur Hot Leads: qualifiziert, aber noch ohne Termin */
  hot: z.stringbool().optional(),
  status: z.enum(['open', 'closed']).default('open'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function listSetterConversations(tx: Tx, f: z.infer<typeof conversationFilter>) {
  const pageSize = 25;
  const where = and(
    eq(conversations.isSimulation, false),
    eq(conversations.status, f.status),
    f.campaignId ? eq(conversations.campaignId, f.campaignId) : undefined,
    f.state ? eq(conversations.aiState, f.state) : undefined,
    f.source ? eq(conversations.source, f.source) : undefined,
    f.unread ? sql`${conversations.unreadCount} > 0` : undefined,
    f.human ? or(eq(conversations.aiState, 'paused'), sql`${conversations.humanOwnerUserId} is not null`) : undefined,
    f.hot ? sql`${conversations.hotSince} is not null` : undefined,
    f.q
      ? or(
          ilike(contacts.firstName, `%${f.q}%`),
          ilike(contacts.lastName, `%${f.q}%`),
          ilike(contacts.company, `%${f.q}%`),
          ilike(contacts.phone, `%${f.q}%`),
          ilike(conversations.lastMessagePreview, `%${f.q}%`),
        )
      : undefined,
  );
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(conversations).leftJoin(contacts, eq(contacts.id, conversations.contactId)).where(where);
  const rows = await tx
    .select({
      id: conversations.id,
      leadId: conversations.leadId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      company: contacts.company,
      campaignId: conversations.campaignId,
      campaignName: campaigns.name,
      source: conversations.source,
      aiState: conversations.aiState,
      phase: conversations.phase,
      humanOwnerUserId: conversations.humanOwnerUserId,
      unreadCount: conversations.unreadCount,
      lastMessageAt: conversations.lastMessageAt,
      lastMessagePreview: conversations.lastMessagePreview,
      lastInboundAt: conversations.lastInboundAt,
      qualificationStatus: leads.qualificationStatus,
      hotSince: conversations.hotSince,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .leftJoin(campaigns, eq(campaigns.id, conversations.campaignId))
    .leftJoin(leads, eq(leads.id, conversations.leadId))
    .where(where)
    .orderBy(sql`${conversations.lastMessageAt} desc nulls last`, desc(conversations.createdAt))
    .limit(pageSize)
    .offset((f.page - 1) * pageSize);
  return { total: count?.n ?? 0, page: f.page, pageSize, rows };
}

export async function conversationDetail(tx: Tx, id: string) {
  const [conv] = await tx.select().from(conversations).where(and(eq(conversations.id, id), eq(conversations.isSimulation, false)));
  if (!conv) throw notFound('Das Gespräch');
  const [contact] = conv.contactId ? await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
  const [lead] = conv.leadId ? await tx.select().from(leads).where(eq(leads.id, conv.leadId)) : [];
  const [campaign] = conv.campaignId ? await tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.id, conv.campaignId)) : [];
  const msgs = await tx.select().from(messages).where(eq(messages.conversationId, conv.id)).orderBy(asc(messages.createdAt)).limit(500);
  const appts = lead ? await tx.select().from(appointments).where(eq(appointments.leadId, lead.id)).orderBy(desc(appointments.startsAt)) : [];
  const notes = lead ? await tx.select().from(leadNotes).where(eq(leadNotes.leadId, lead.id)).orderBy(desc(leadNotes.createdAt)).limit(50) : [];
  const events = lead ? await tx.select().from(leadEvents).where(eq(leadEvents.leadId, lead.id)).orderBy(desc(leadEvents.occurredAt)).limit(100) : [];
  const [owner] = conv.humanOwnerUserId ? await tx.select({ id: users.id, name: users.displayName, email: users.email }).from(users).where(eq(users.id, conv.humanOwnerUserId)) : [];
  const templates = await tx.select({ id: waTemplates.id, name: waTemplates.name, purpose: waTemplates.purpose, body: waTemplates.body }).from(waTemplates).where(eq(waTemplates.status, 'approved'));
  const window = serviceWindow(conv.lastInboundAt);
  return {
    conversation: conv,
    window: { open: window.open, endsAt: window.endsAt?.toISOString() ?? null },
    contact: contact ? { id: contact.id, firstName: contact.firstName, lastName: contact.lastName, company: contact.company, phone: contact.phone, email: contact.email, jobTitle: contact.jobTitle, city: contact.city } : null,
    lead: lead
      ? { id: lead.id, platform: lead.platform, source: lead.source, answers: lead.answers, consent: lead.consent, qualificationStatus: lead.qualificationStatus, score: lead.score, scoreDetails: lead.scoreDetails, pipelineStage: lead.pipelineStage, contactStop: lead.contactStop, isTest: lead.isTest, receivedAt: lead.receivedAt }
      : null,
    campaign: campaign ?? null,
    owner: owner ?? null,
    messages: msgs,
    appointments: appts,
    notes,
    events,
    templates,
  };
}

export async function listSetterVersions(tx: Tx, configId: string) {
  return tx
    .select({ versionNo: setterConfigVersions.versionNo, createdAt: setterConfigVersions.createdAt, publishedBy: users.displayName, definition: setterConfigVersions.definition })
    .from(setterConfigVersions)
    .leftJoin(users, eq(users.id, setterConfigVersions.publishedBy))
    .where(eq(setterConfigVersions.setterConfigId, configId))
    .orderBy(desc(setterConfigVersions.versionNo))
    .limit(50);
}

export async function listSimulationRuns(tx: Tx, configId?: string) {
  return tx
    .select()
    .from(simulationRuns)
    .where(configId ? eq(simulationRuns.setterConfigId, configId) : undefined)
    .orderBy(desc(simulationRuns.createdAt))
    .limit(30);
}

export async function teamMembers(tx: Tx) {
  return tx
    .select({ userId: users.id, name: users.displayName, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.status, 'active'), ne(memberships.role, 'viewer')));
}

export type { SetterIssue };
