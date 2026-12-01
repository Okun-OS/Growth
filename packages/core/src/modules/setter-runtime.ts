/**
 * Laufzeit des KI-WhatsApp-Setters (WA10–WA30, WA38–WA40).
 *
 *  - Start nach Lead-Eingang nur bei aktivem Setter, aktivierter Quelle, Opt-in, ohne Kontaktstopp,
 *    nie für Testleads oder Dubletten. Unternehmensinitiierter Kontakt nur mit genehmigter Vorlage.
 *  - Versand ausschließlich über idempotente Jobs. Direkt vor jedem Versand wird der aktuelle Zustand
 *    unter Zeilensperre erneut geprüft (Übernahme, Opt-out, Not-Aus, Vorlagenstatus, 24-h-Fenster).
 *  - Unklarer Versandstatus (Zeitüberschreitung) wird nicht automatisch wiederholt (kein Doppelversand).
 *  - Eingehende Nachrichten werden dedupliziert; Antwort, Opt-out, Buchung und Übernahme stoppen Follow-ups.
 *  - Ein Termin gilt erst nach Bestätigung durch den Kalender als gebucht; bei Konflikt Alternativen.
 */
import { and, asc, desc, eq, gt, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
  appointments,
  campaigns,
  contactConsents,
  contacts,
  conversations,
  featureFlags,
  inboundWebhookEvents,
  integrationConnections,
  integrationResources,
  leadEvents,
  leadNotes,
  leads,
  memberships,
  messages,
  offers,
  setterConfigs,
  setterConfigVersions,
  suppressionList,
  tenants,
  waTemplates,
  withTenant,
  type HandoverSummary,
  type Tx,
} from '@okun/db';
import {
  computeFreeSlots,
  DEFAULT_SETTER_NO_SHOW,
  detectAppointmentChange,
  detectOptOut,
  formatDateTimeDe,
  formatSlot,
  handoffReached,
  isHotLead,
  nextBusinessTime,
  QUIET_HOURS,
  renderTemplate,
  SEND_BLOCK_REASONS,
  serviceWindow,
  toPositionalTemplate,
  withinBusinessHours,
  zonedParts,
  zonedTimeToUtc,
  type MessagePurpose,
  type SendBlockReason,
  type SetterDefinition,
  type SetterTriggerSource,
  type Slot,
} from '@okun/shared';
import { ExternalServiceError, verifyMetaSignature, type CalendarContext, type CalendarProvider, type WaSendContext, type WhatsAppProvider } from '@okun/integrations';
import type { CoreDeps } from '../deps.js';
import { AppError } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { applyContactStop } from './leads.js';
import { notify } from './notifications.js';
import { searchKnowledge } from './knowledge.js';
import { activeProfile } from './ai-profiles.js';
import { appointmentPayload, emitWebhookEvent } from './api-access.js';
import { composeReply, handoffText, handoverText, openQuestions, planReply, slotListText, toSlotOffers, type ReplyContext, type SlotOffer } from './setter-ai.js';
import { connectionUsageAllowed } from './integrations.js';

type ConversationRow = typeof conversations.$inferSelect;
type MessageRow = typeof messages.$inferSelect;
type LeadRow = typeof leads.$inferSelect;
type ContactRow = typeof contacts.$inferSelect;

const SYSTEM_ACTOR = { type: 'system' as const, userId: null, role: null };

/** Phasenwechsel mit Zeitpunkt festhalten (Gesprächs-Funnel, WA34). */
function phasePatch(cur: Pick<ConversationRow, 'phase' | 'phaseHistory'>, phase: string): { phase: string; phaseHistory?: { phase: string; at: string }[] } {
  if (phase === cur.phase) return { phase };
  return { phase, phaseHistory: [...(cur.phaseHistory ?? []), { phase, at: new Date().toISOString() }].slice(-50) };
}

// ---------------------------------------------------------------- Setter-Auflösung (WA06, WA30)

export interface ResolvedSetter {
  defaultConfig: typeof setterConfigs.$inferSelect | null;
  config: typeof setterConfigs.$inferSelect | null;
  definition: SetterDefinition | null;
  versionNo: number | null;
  active: boolean;
  reason: SendBlockReason | null;
}

/**
 * Effektiver Setter für eine Kampagne: Der unternehmensweite Standard ist der Gesamtschalter; eine
 * aktive oder pausierte Kampagnen-Überschreibung ersetzt ihn für diese Kampagne. Genutzt wird stets
 * die freigegebene Version – Entwürfe wirken nie auf echte Gespräche.
 */
export async function resolveSetter(tx: Tx, campaignId: string | null): Promise<ResolvedSetter> {
  const rows = await tx
    .select()
    .from(setterConfigs)
    .where(campaignId ? or(isNull(setterConfigs.campaignId), eq(setterConfigs.campaignId, campaignId)) : isNull(setterConfigs.campaignId));
  const defaultConfig = rows.find((r) => r.campaignId === null) ?? null;
  const override = campaignId ? (rows.find((r) => r.campaignId === campaignId) ?? null) : null;
  const config = override && override.status !== 'draft' ? override : defaultConfig;
  const none = { defaultConfig, config, definition: null, versionNo: null };
  if (!defaultConfig || defaultConfig.status !== 'active') return { ...none, active: false, reason: 'setter_inactive' };
  if (!config || config.status !== 'active' || config.publishedVersionNo === null) return { ...none, active: false, reason: 'setter_inactive' };
  const [version] = await tx
    .select({ definition: setterConfigVersions.definition })
    .from(setterConfigVersions)
    .where(and(eq(setterConfigVersions.setterConfigId, config.id), eq(setterConfigVersions.versionNo, config.publishedVersionNo)));
  if (!version) return { ...none, active: false, reason: 'setter_inactive' };
  return { defaultConfig, config, definition: version.definition, versionNo: config.publishedVersionNo, active: true, reason: null };
}

// ---------------------------------------------------------------- Verbindungen

function decryptCredentials(deps: CoreDeps, encrypted: string | null): { accessToken?: string; refreshToken?: string } | null {
  if (!encrypted) return null;
  try {
    return JSON.parse(deps.crypto.decrypt(encrypted)) as { accessToken?: string; refreshToken?: string };
  } catch {
    return null;
  }
}

function decryptToken(deps: CoreDeps, encrypted: string | null): string | null {
  return decryptCredentials(deps, encrypted)?.accessToken ?? null;
}

export interface WaConnection {
  connectionId: string;
  mode: 'live' | 'sandbox';
  label: string;
  phoneLabel: string | null;
  ctx: WaSendContext;
  provider: WhatsAppProvider | null;
}

/** Verbundene WhatsApp-Rufnummer (Live vor Testverbindung). provider = null: Live-Adapter nicht konfiguriert. */
export async function waConnection(deps: CoreDeps, tx: Tx): Promise<WaConnection | null> {
  const conns = await tx
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, 'whatsapp'), eq(integrationConnections.status, 'connected')))
    .orderBy(asc(integrationConnections.connectedAt));
  const usable = conns.filter((c) => connectionUsageAllowed(c, 'setter'));
  const conn = usable.find((c) => c.mode === 'live') ?? usable[0];
  if (!conn) return null;
  const res = await tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn.id));
  const phone = res.find((r) => r.resourceType === 'wa_phone_number' && r.selected) ?? res.find((r) => r.resourceType === 'wa_phone_number');
  const waba = res.find((r) => r.resourceType === 'waba');
  const mode = conn.mode === 'sandbox' ? 'sandbox' : 'live';
  return {
    connectionId: conn.id,
    mode,
    label: conn.accountLabel,
    phoneLabel: phone?.name ?? null,
    ctx: { connectionId: conn.id, mode, accessToken: decryptToken(deps, conn.credentialsEncrypted), phoneNumberId: phone?.externalId ?? '', wabaId: waba?.externalId ?? '' },
    provider: mode === 'sandbox' ? deps.external.whatsapp.sandbox : (deps.external.whatsapp.live ?? null),
  };
}

export async function calendarFor(deps: CoreDeps, tx: Tx, connectionId: string | null): Promise<{ ctx: CalendarContext; provider: CalendarProvider } | null> {
  if (!connectionId) return null;
  const [conn] = await tx.select().from(integrationConnections).where(and(eq(integrationConnections.id, connectionId), eq(integrationConnections.status, 'connected')));
  if (!conn || !['google_calendar', 'microsoft_calendar', 'calcom'].includes(conn.provider) || !connectionUsageAllowed(conn, 'setterBooking')) return null;
  const [cal] = await tx
    .select()
    .from(integrationResources)
    .where(and(eq(integrationResources.connectionId, conn.id), eq(integrationResources.resourceType, 'calendar')))
    .orderBy(desc(integrationResources.selected))
    .limit(1);
  const provider = conn.mode === 'sandbox' ? deps.external.calendar.sandbox : deps.external.calendar.live[conn.provider as 'google_calendar' | 'microsoft_calendar' | 'calcom'];
  if (!provider) return null;
  return {
    provider,
    ctx: (() => {
      const creds = decryptCredentials(deps, conn.credentialsEncrypted);
      // Microsoft erneuert den Refresh-Token bei jeder Verwendung → verschlüsselt nachführen (eigene Transaktion)
      const tenantId = conn.tenantId;
      const onRefreshTokenRotated = async (refreshToken: string) => {
        await withTenant(deps.db.app, { tenantId, userId: null }, (t) => t.update(integrationConnections).set({ credentialsEncrypted: deps.crypto.encrypt(JSON.stringify({ ...(creds ?? {}), refreshToken })), updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id)));
      };
      return { connectionId: conn.id, provider: conn.mode === 'sandbox' ? 'sandbox' : (conn.provider as CalendarContext['provider']), mode: conn.mode === 'sandbox' ? ('sandbox' as const) : ('live' as const), accessToken: creds?.accessToken ?? null, refreshToken: creds?.refreshToken ?? null, onRefreshTokenRotated, calendarId: cal?.externalId ?? 'primary' };
    })(),
  };
}

// ---------------------------------------------------------------- Hilfen

export function triggerSourceOf(lead: Pick<LeadRow, 'platform'>): SetterTriggerSource {
  switch (lead.platform) {
    case 'meta':
      return 'meta';
    case 'google':
      return 'google';
    case 'okun':
    case 'external':
      return 'okun';
    default:
      return 'crm';
  }
}

async function globalStopActive(tx: Tx): Promise<boolean> {
  const [f] = await tx.select({ on: featureFlags.defaultEnabled }).from(featureFlags).where(eq(featureFlags.key, 'global_job_stop'));
  return Boolean(f?.on);
}

async function companyName(tx: Tx, tenantId: string): Promise<string> {
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.name ?? '';
}

/** Werte der Vorlagenvariablen (WA08) aus Kontakt, Kampagne, Angebot und Unternehmen. */
export async function templateValues(tx: Tx, tenantId: string, contact: Pick<ContactRow, 'firstName' | 'lastName'> | null, campaignId: string | null) {
  const [c] = campaignId ? await tx.select({ name: campaigns.name, offerId: campaigns.offerId }).from(campaigns).where(eq(campaigns.id, campaignId)) : [];
  const [o] = c?.offerId ? await tx.select({ name: offers.name }).from(offers).where(eq(offers.id, c.offerId)) : [];
  return { vorname: contact?.firstName ?? '', nachname: contact?.lastName ?? '', angebot: o?.name ?? '', kampagne: c?.name ?? '', unternehmen: await companyName(tx, tenantId) };
}

export async function leadEvent(tx: Tx, tenantId: string, leadId: string | null, summary: string, payload: Record<string, unknown> = {}, actorType: 'system' | 'ai' | 'user' | 'integration' = 'system', actorId: string | null = null) {
  if (!leadId) return;
  await tx.insert(leadEvents).values({ tenantId, leadId, type: 'message', actorType, actorId, summary, payload });
}

/** Geplante KI-Nachrichten stornieren (Übernahme, Pause, Not-Aus) – nie nachsenden (WA29, WA30). */
export async function cancelQueuedAiMessages(tx: Tx, conversationIds: string[] | 'all', reason: SendBlockReason, purposes?: MessagePurpose[]) {
  if (conversationIds !== 'all' && !conversationIds.length) return 0;
  const rows = await tx
    .update(messages)
    .set({ status: 'cancelled', blockReason: reason })
    .where(
      and(
        eq(messages.status, 'queued'),
        eq(messages.author, 'ai'),
        eq(messages.isSimulation, false),
        conversationIds === 'all' ? undefined : inArray(messages.conversationId, conversationIds),
        purposes ? inArray(messages.purpose, purposes) : undefined,
      ),
    )
    .returning({ id: messages.id });
  return rows.length;
}

export async function consentGranted(tx: Tx, lead: LeadRow | null, contactId: string | null): Promise<boolean> {
  if (!contactId) return false;
  const [revoked] = await tx
    .select({ id: contactConsents.id })
    .from(contactConsents)
    .where(and(eq(contactConsents.contactId, contactId), eq(contactConsents.channel, 'whatsapp'), eq(contactConsents.status, 'revoked')))
    .limit(1);
  if (revoked) return false;
  if (lead?.consent.whatsapp?.granted) return true;
  const [granted] = await tx
    .select({ id: contactConsents.id })
    .from(contactConsents)
    .where(and(eq(contactConsents.contactId, contactId), eq(contactConsents.channel, 'whatsapp'), eq(contactConsents.status, 'granted')))
    .limit(1);
  return Boolean(granted);
}

export async function isSuppressed(tx: Tx, phone: string | null): Promise<boolean> {
  if (!phone) return false;
  const [s] = await tx.select({ id: suppressionList.id }).from(suppressionList).where(and(eq(suppressionList.channel, 'whatsapp'), eq(suppressionList.valueNormalized, phone)));
  return Boolean(s);
}

// ---------------------------------------------------------------- Start nach Lead-Eingang (WA10, WA11)

const START_TEXT: Partial<Record<SendBlockReason, string>> = {
  test_lead: 'WhatsApp-Setter nicht gestartet: Testlead (nur isolierte Simulation).',
  duplicate: 'WhatsApp-Setter nicht gestartet: Dublette – keine erneute Erstnachricht.',
  campaign_disabled: 'WhatsApp-Setter nicht gestartet: für diese Kampagne deaktiviert.',
  setter_inactive: 'WhatsApp-Setter nicht gestartet: kein aktiver Setter eingerichtet.',
  source_disabled: 'WhatsApp-Setter nicht gestartet: diese Lead-Quelle ist nicht als Auslöser aktiviert.',
  contact_stop: 'WhatsApp-Setter nicht gestartet: Kontaktstopp aktiv.',
  no_phone: 'WhatsApp-Setter nicht gestartet: keine gültige Mobilnummer.',
  suppressed: 'WhatsApp-Setter nicht gestartet: Rufnummer steht auf der Sperrliste.',
  no_opt_in: 'WhatsApp-Setter nicht gestartet: kein WhatsApp-Opt-in vorhanden.',
  no_connection: 'WhatsApp-Setter nicht gestartet: keine verbundene WhatsApp-Rufnummer.',
  connection_not_live_ready: 'WhatsApp-Setter nicht gestartet: Live-Adapter für WhatsApp ist nicht konfiguriert.',
  template_missing: 'WhatsApp-Setter nicht gestartet: keine Vorlage für die Erstnachricht hinterlegt.',
  template_not_approved: 'WhatsApp-Setter nicht gestartet: Vorlage der Erstnachricht ist nicht genehmigt.',
};

export async function startSetterForLead(deps: CoreDeps, tenantId: string, leadId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId));
    if (!lead) return { started: false, reason: 'lead_not_found' };
    const [campaign] = lead.campaignId ? await tx.select({ leadProcess: campaigns.leadProcess }).from(campaigns).where(eq(campaigns.id, lead.campaignId)) : [];
    const block = async (reason: SendBlockReason) => {
      await tx.insert(leadEvents).values({ tenantId, leadId, type: 'message', actorType: 'system', summary: START_TEXT[reason] ?? `WhatsApp-Setter nicht gestartet: ${SEND_BLOCK_REASONS[reason]}`, payload: { reason } });
      return { started: false, reason };
    };
    // Kampagnen ohne aktivierten Setter: kein Eintrag (der Setter ist dort bewusst aus)
    if (lead.campaignId && !campaign?.leadProcess.setterEnabled) return { started: false, reason: 'setter_disabled' };
    const setter = await resolveSetter(tx, lead.campaignId);
    // Leads ohne Kampagne: ohne aktiven Standard-Setter nichts protokollieren
    if (!lead.campaignId && !setter.active) return { started: false, reason: 'setter_inactive' };
    // Zuerst leadbezogene Gründe (aussagekräftig für das Team), dann Konfiguration
    if (lead.isTest) return block('test_lead');
    if (lead.duplicateOfLeadId) return block('duplicate');
    if (lead.contactStop) return block('contact_stop');
    if (!(await consentGranted(tx, lead, lead.contactId))) return block('no_opt_in');
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, lead.contactId));
    const phone = contact?.phoneNormalized ?? null;
    if (!phone) return block('no_phone');
    if (await isSuppressed(tx, phone)) return block('suppressed');
    if (!setter.active || !setter.definition || !setter.config) return block('setter_inactive');
    const def = setter.definition;
    const source = triggerSourceOf(lead);
    if (!def.triggers.sources.includes(source)) return block('source_disabled');
    const wa = await waConnection(deps, tx);
    if (!wa) return block('no_connection');
    if (!wa.provider) return block('connection_not_live_ready');
    if (!def.firstMessage.templateId) return block('template_missing');
    const [tpl] = await tx.select().from(waTemplates).where(eq(waTemplates.id, def.firstMessage.templateId));
    if (!tpl) return block('template_missing');
    if (tpl.status !== 'approved') return block('template_not_approved');

    // Ein Chat je Rufnummer: bestehendes offenes Gespräch weiterführen statt neu anzuschreiben
    await tx
      .insert(conversations)
      .values({ tenantId, leadId, contactId: lead.contactId, campaignId: lead.campaignId, connectionId: wa.connectionId, setterConfigId: setter.config.id, setterVersionNo: setter.versionNo, source, phase: def.phases.find((p) => p.enabled)?.key ?? 'greeting', phaseHistory: [{ phase: def.phases.find((p) => p.enabled)?.key ?? 'greeting', at: new Date().toISOString() }] })
      .onConflictDoNothing();
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.contactId, lead.contactId), eq(conversations.status, 'open'), eq(conversations.isSimulation, false)))
      .for('update');
    if (!conv) throw new Error('Gespräch konnte nicht angelegt werden');
    if (conv.optOutAt || conv.aiState === 'stopped') return block('opted_out');
    const recent = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'out'), gte(messages.createdAt, new Date(Date.now() - 7 * 86400_000))))
      .limit(1);
    if (recent.length && conv.leadId !== leadId) {
      await tx.update(conversations).set({ leadId, campaignId: lead.campaignId ?? conv.campaignId, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
      await leadEvent(tx, tenantId, leadId, 'WhatsApp-Setter: bestehendes Gespräch mit diesem Kontakt wird fortgeführt – keine erneute Erstnachricht.', { conversationId: conv.id });
      return { started: false, reason: 'existing_conversation', conversationId: conv.id };
    }

    const values = await templateValues(tx, tenantId, contact ?? null, lead.campaignId);
    const rendered = renderTemplate(tpl.body, values, def.firstMessage.fallbacks);
    const base = def.timing.mode === 'delay' ? new Date(Date.now() + def.timing.delayMinutes * 60_000) : new Date();
    // Speed-to-Lead: sofort, auch außerhalb der Geschäftszeiten – nur nicht in der Nachtruhe
    const scheduledFor = nextBusinessTime(base, def.timing.firstMessageAnyTime ? QUIET_HOURS : def.timing.businessHours, def.timing.timezone) ?? base;
    const [msg] = await tx
      .insert(messages)
      .values({
        tenantId,
        conversationId: conv.id,
        direction: 'out',
        author: 'ai',
        body: rendered.text,
        templateId: tpl.id,
        templateParams: rendered.params,
        kind: 'template',
        purpose: 'first_message',
        status: 'queued',
        scheduledFor,
        idempotencyKey: `first:${leadId}`,
        meta: { setterVersionNo: setter.versionNo, missingVariables: rendered.missing },
      })
      .onConflictDoNothing()
      .returning();
    if (!msg) return { started: false, reason: 'already_started', conversationId: conv.id };
    await tx.update(conversations).set({ leadId, campaignId: lead.campaignId, setterConfigId: setter.config.id, setterVersionNo: setter.versionNo, source, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    if (lead.pipelineStage === 'new') await tx.update(leads).set({ pipelineStage: 'qualifying', updatedAt: new Date() }).where(eq(leads.id, leadId));
    await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: msg.id }, runAt: scheduledFor, singletonKey: `wa-send:${msg.id}`, maxAttempts: 6 });
    const when = new Intl.DateTimeFormat('de-DE', { timeZone: def.timing.timezone, dateStyle: 'short', timeStyle: 'short' }).format(scheduledFor);
    await leadEvent(tx, tenantId, leadId, `WhatsApp-Setter: Erstnachricht geplant (${when} Uhr)${wa.mode === 'sandbox' ? ' – Testmodus, keine echte Zustellung' : ''}.`, { conversationId: conv.id, messageId: msg.id }, 'ai');
    return { started: true, conversationId: conv.id, messageId: msg.id, scheduledFor: scheduledFor.toISOString() };
  });
}

// ---------------------------------------------------------------- Versand mit erneuter Prüfung (WA29, WA30, WA40)

type SendCheck = { ok: true; wa: WaConnection; template: typeof waTemplates.$inferSelect | null; phone: string } | { ok: false; reason: SendBlockReason; cancel?: boolean } | { ok: false; reschedule: Date; reason: 'business_hours' | 'daily_limit' | 'quiet_hours' };

const BUSINESS_INITIATED: MessagePurpose[] = ['first_message', 'followup', 'reminder', 'no_show_followup', 'reactivation'];
/** Kontaktaufnahmen, die auf das Tageslimit angerechnet werden */
const CONTACT_ATTEMPTS: MessagePurpose[] = ['first_message', 'followup', 'no_show_followup', 'reactivation'];

async function checkSend(deps: CoreDeps, tx: Tx, tenantId: string, msg: MessageRow, conv: ConversationRow): Promise<SendCheck> {
  const isAi = msg.author === 'ai';
  if (await globalStopActive(tx)) return { ok: false, reason: 'global_stop', cancel: true };
  if (conv.status === 'closed') return { ok: false, reason: 'conversation_closed', cancel: true };
  if (conv.optOutAt || conv.aiState === 'stopped') return { ok: false, reason: 'opted_out' };
  if (isAi && conv.aiState === 'paused' && msg.purpose !== 'handover') return { ok: false, reason: 'ai_paused', cancel: true };
  const [lead] = conv.leadId ? await tx.select().from(leads).where(eq(leads.id, conv.leadId)) : [];
  if (lead?.contactStop) return { ok: false, reason: 'contact_stop' };
  if (lead?.isTest) return { ok: false, reason: 'test_lead' };
  const [contact] = conv.contactId ? await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
  const phone = contact?.phoneNormalized ?? null;
  if (!phone) return { ok: false, reason: 'no_phone' };
  if (await isSuppressed(tx, phone)) return { ok: false, reason: 'suppressed' };
  let def: SetterDefinition | null = null;
  if (isAi) {
    const setter = await resolveSetter(tx, conv.campaignId);
    if (!setter.active) return { ok: false, reason: 'setter_inactive', cancel: true };
    def = setter.definition;
    if (conv.campaignId) {
      const [c] = await tx.select({ leadProcess: campaigns.leadProcess }).from(campaigns).where(eq(campaigns.id, conv.campaignId));
      if (c && !c.leadProcess.setterEnabled) return { ok: false, reason: 'campaign_disabled', cancel: true };
    }
  }
  const window = serviceWindow(conv.lastInboundAt);
  if (msg.kind === 'template') {
    // Vorlagen eröffnen eine Unterhaltung durch das Unternehmen → Opt-in zwingend
    if (!(await consentGranted(tx, lead ?? null, conv.contactId))) return { ok: false, reason: 'no_opt_in' };
  }
  const wa = await waConnection(deps, tx);
  if (!wa) return { ok: false, reason: 'no_connection' };
  if (!wa.provider) return { ok: false, reason: 'connection_not_live_ready' };
  let template: typeof waTemplates.$inferSelect | null = null;
  if (msg.kind === 'template') {
    if (!msg.templateId) return { ok: false, reason: 'template_missing' };
    template = (await tx.select().from(waTemplates).where(eq(waTemplates.id, msg.templateId)))[0] ?? null;
    if (!template) return { ok: false, reason: 'template_missing' };
    if (template.status !== 'approved') return { ok: false, reason: 'template_not_approved' };
  } else if (!window.open) {
    return { ok: false, reason: 'window_closed' };
  }
  if (msg.purpose === 'followup') {
    const since = typeof msg.meta.awaitingSince === 'string' ? msg.meta.awaitingSince : null;
    if (!conv.awaitingReplySince || (since && conv.awaitingReplySince.toISOString() !== since)) return { ok: false, reason: 'replied', cancel: true };
    if (conv.leadId) {
      const [booked] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, conv.leadId), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).limit(1);
      if (booked) return { ok: false, reason: 'booked', cancel: true };
    }
  }
  if (msg.purpose === 'reply' && typeof msg.meta.basedOnInboundAt === 'string' && conv.lastInboundAt && conv.lastInboundAt.toISOString() > msg.meta.basedOnInboundAt) {
    // Der Lead hat inzwischen erneut geschrieben – diese Antwort ist veraltet, eine neue wird erzeugt
    return { ok: false, reason: 'stale', cancel: true };
  }
  if (isAi && def && BUSINESS_INITIATED.includes(msg.purpose)) {
    const now = new Date();
    // Speed-to-Lead: Erstnachricht rund um die Uhr außer in der Nachtruhe; alles andere nur in den Geschäftszeiten
    const anyTime = msg.purpose === 'first_message' && def.timing.firstMessageAnyTime;
    const hours = anyTime ? QUIET_HOURS : def.timing.businessHours;
    if (!withinBusinessHours(now, hours, def.timing.timezone)) {
      const next = nextBusinessTime(now, hours, def.timing.timezone);
      if (next) return { ok: false, reschedule: next, reason: anyTime ? 'quiet_hours' : 'business_hours' };
    }
    if (msg.purpose === 'no_show_followup' && conv.leadId) {
      const [booked] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, conv.leadId), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, now))).limit(1);
      if (booked) return { ok: false, reason: 'appointment_upcoming', cancel: true };
    }
    const p = zonedParts(now, def.timing.timezone);
    const dayStart = zonedTimeToUtc(p.y, p.m, p.d, 0, 0, def.timing.timezone);
    const [sent] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(inArray(messages.purpose, CONTACT_ATTEMPTS), inArray(messages.status, ['sending', 'sent', 'delivered', 'read']), gte(messages.sentAt, dayStart), eq(messages.isSimulation, false)));
    if ((sent?.n ?? 0) >= def.timing.dailyLimit) {
      const tomorrow = zonedTimeToUtc(p.y, p.m, p.d + 1, 0, 0, def.timing.timezone);
      return { ok: false, reschedule: nextBusinessTime(tomorrow, def.timing.businessHours, def.timing.timezone) ?? tomorrow, reason: 'daily_limit' };
    }
  }
  return { ok: true, wa, template, phone };
}

class SendRetry extends Error {}

export async function sendQueuedMessage(deps: CoreDeps, tenantId: string, messageId: string): Promise<Record<string, unknown>> {
  // Phase 1: unter Sperre prüfen und als „wird gesendet“ markieren
  const claim = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [m0] = await tx.select({ conversationId: messages.conversationId }).from(messages).where(eq(messages.id, messageId));
    if (!m0) return { skip: 'not_found' as const };
    // Reihenfolge der Sperren: erst Gespräch, dann Nachricht (wie bei der Übernahme) → keine Wettläufe
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, m0.conversationId)).for('update');
    const [msg] = await tx.select().from(messages).where(eq(messages.id, messageId)).for('update');
    if (!conv || !msg) return { skip: 'not_found' as const };
    if (msg.status !== 'queued') return { skip: msg.status };
    if (msg.isSimulation || conv.isSimulation) return { skip: 'simulation' as const };
    const check = await checkSend(deps, tx, tenantId, msg, conv);
    if (!check.ok) {
      if ('reschedule' in check) {
        await tx.update(messages).set({ scheduledFor: check.reschedule }).where(eq(messages.id, msg.id));
        await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: msg.id }, runAt: check.reschedule, singletonKey: `wa-send:${msg.id}:${check.reschedule.toISOString()}`, maxAttempts: 6 });
        return { skip: check.reason };
      }
      await tx
        .update(messages)
        .set({ status: check.cancel ? 'cancelled' : 'blocked', blockReason: check.reason })
        .where(eq(messages.id, msg.id));
      if (BUSINESS_INITIATED.includes(msg.purpose) || msg.author === 'user') {
        await leadEvent(tx, tenantId, conv.leadId, `WhatsApp-Nachricht nicht gesendet: ${SEND_BLOCK_REASONS[check.reason]}.`, { messageId: msg.id, reason: check.reason });
      }
      return { skip: check.reason };
    }
    await tx.update(messages).set({ status: 'sending' }).where(eq(messages.id, msg.id));
    return { msg, conv, wa: check.wa, template: check.template, phone: check.phone };
  });
  if ('skip' in claim) return { skipped: claim.skip };
  const { msg, conv, wa, template, phone } = claim;

  // Phase 2: externer Versand (idempotenter Schlüssel je Nachricht)
  const key = msg.idempotencyKey ?? msg.id;
  let externalMessageId: string;
  try {
    const provider = wa.provider!;
    const res =
      msg.kind === 'template' && template
        ? await provider.sendTemplate(wa.ctx, { to: phone, templateName: template.name, language: template.language, params: msg.templateParams ?? [], idempotencyKey: key })
        : await provider.sendText(wa.ctx, { to: phone, body: msg.body, idempotencyKey: key });
    externalMessageId = res.externalMessageId;
  } catch (err) {
    const e = err instanceof ExternalServiceError ? err : null;
    const rateLimited = e?.httpStatus === 429 || e?.code === 'rate_limited';
    const definitelyNotSent = rateLimited || (e?.code === 'network' && !e.ambiguous);
    await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
      await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conv.id)).for('update');
      if (definitelyNotSent) {
        await tx.update(messages).set({ status: 'queued', error: e?.message ?? 'Versand vorübergehend nicht möglich' }).where(eq(messages.id, msg.id));
        return;
      }
      const unclear = !e || e.ambiguous || (e.httpStatus !== undefined && e.httpStatus >= 500);
      const error = unclear ? 'Zustellstatus ungeklärt – keine automatische Wiederholung, um Doppelversand zu vermeiden. Bitte Chat prüfen.' : (e?.message ?? 'Versand fehlgeschlagen');
      await tx.update(messages).set({ status: 'failed', error }).where(eq(messages.id, msg.id));
      await leadEvent(tx, tenantId, conv.leadId, `WhatsApp-Nachricht fehlgeschlagen: ${error}`, { messageId: msg.id, code: e?.code ?? 'error' });
    });
    if (definitelyNotSent) throw new SendRetry(e?.message ?? 'Versand vorübergehend nicht möglich');
    return { failed: true };
  }

  // Phase 3: Erfolg festhalten, Follow-up-Sequenz starten
  await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const now = new Date();
    // Sperrreihenfolge wie überall: erst Gespräch, dann Nachricht (verhindert Deadlocks)
    const [c] = await tx.select().from(conversations).where(eq(conversations.id, conv.id)).for('update');
    await tx.update(messages).set({ status: 'sent', externalMessageId, sentAt: now, error: null }).where(and(eq(messages.id, msg.id), eq(messages.status, 'sending')));
    if (!c) return;
    const startsWaiting = msg.author === 'ai' && ['first_message', 'reply'].includes(msg.purpose);
    // Nachfassen nach No-Show und Reaktivierung warten auf eine Antwort, starten aber keine weitere Follow-up-Sequenz
    const reengage = msg.purpose === 'no_show_followup' || msg.purpose === 'reactivation';
    const since = c.awaitingReplySince ?? (startsWaiting || reengage || msg.purpose === 'followup' ? now : null);
    await tx
      .update(conversations)
      .set({ lastMessageAt: now, lastOutboundAt: now, lastMessagePreview: msg.body.slice(0, 160), awaitingReplySince: since, updatedAt: now })
      .where(eq(conversations.id, c.id));
    const sandboxNote = wa.mode === 'sandbox' ? ' (Testmodus – keine echte Zustellung)' : '';
    if (msg.purpose === 'first_message') {
      await leadEvent(tx, tenantId, c.leadId, `WhatsApp-Setter: Erstnachricht gesendet${sandboxNote}.`, { messageId: msg.id }, 'ai');
    } else if (reengage) {
      await leadEvent(tx, tenantId, c.leadId, `WhatsApp-Setter: ${msg.purpose === 'no_show_followup' ? 'No-Show-Nachfassen' : 'Reaktivierung'} gesendet${sandboxNote}.`, { messageId: msg.id }, 'ai');
    }
    if (startsWaiting && since && !c.awaitingReplySince && c.aiState === 'active') await scheduleFollowup(tx, tenantId, c, 0, since);
  });
  return { sent: true, externalMessageId, mode: wa.mode };
}

async function scheduleFollowup(tx: Tx, tenantId: string, conv: ConversationRow, step: number, since: Date) {
  const setter = await resolveSetter(tx, conv.campaignId);
  const f = setter.definition?.followups[step];
  if (!setter.active || !f) return;
  const runAt = new Date(Math.max(Date.now(), since.getTime() + f.afterHours * 3600_000));
  await enqueueJob(tx, 'setter.followup', { tenantId, payload: { conversationId: conv.id, step, since: since.toISOString() }, runAt, singletonKey: `wa-followup:${conv.id}:${since.toISOString()}:${step}` });
}

// ---------------------------------------------------------------- Follow-ups (WA20, WA21)

export async function runFollowup(deps: CoreDeps, tenantId: string, conversationId: string, step: number, since: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId)).for('update');
    if (!conv) return { skipped: 'not_found' };
    if (!conv.awaitingReplySince || conv.awaitingReplySince.toISOString() !== since) return { skipped: 'replied' };
    if (conv.followupStep !== step) return { skipped: 'step_mismatch' };
    if (conv.aiState !== 'active' || conv.optOutAt || conv.status !== 'open') return { skipped: 'not_active' };
    const setter = await resolveSetter(tx, conv.campaignId);
    if (!setter.active || !setter.definition) return { skipped: 'setter_inactive' };
    const def = setter.definition;
    const f = def.followups[step];
    if (!f) return { skipped: 'no_step' };
    if (conv.leadId) {
      const [booked] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, conv.leadId), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).limit(1);
      if (booked) return { skipped: 'booked' };
    }
    const [contact] = conv.contactId ? await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
    const values = await templateValues(tx, tenantId, contact ?? null, conv.campaignId);
    const window = serviceWindow(conv.lastInboundAt);
    let insert: Partial<typeof messages.$inferInsert> & { body: string; kind: 'text' | 'template' };
    if (window.open) {
      insert = { body: renderTemplate(f.text, values, def.firstMessage.fallbacks).text, kind: 'text' };
    } else {
      const [tpl] = f.templateId ? await tx.select().from(waTemplates).where(eq(waTemplates.id, f.templateId)) : [];
      const rendered = renderTemplate(tpl?.body ?? f.text, values, def.firstMessage.fallbacks);
      insert = { body: rendered.text, kind: 'template', templateId: tpl?.id ?? null, templateParams: rendered.params };
      if (!tpl || tpl.status !== 'approved') {
        // Transparent festhalten, warum kein Follow-up ging; nächste Stufe trotzdem prüfen
        const reason: SendBlockReason = tpl ? 'template_not_approved' : 'template_missing';
        await tx
          .insert(messages)
          .values({ tenantId, conversationId: conv.id, direction: 'out', author: 'ai', ...insert, purpose: 'followup', status: 'blocked', blockReason: reason, idempotencyKey: `fu:${conv.id}:${since}:${step}`, meta: { step, awaitingSince: since } })
          .onConflictDoNothing();
        await tx.update(conversations).set({ followupStep: step + 1, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
        await leadEvent(tx, tenantId, conv.leadId, `Follow-up ${step + 1} nicht gesendet: ${SEND_BLOCK_REASONS[reason]}.`, { conversationId: conv.id, reason });
        if (def.followups[step + 1]) await scheduleFollowup(tx, tenantId, { ...conv, followupStep: step + 1 }, step + 1, new Date(since));
        return { blocked: reason };
      }
    }
    const scheduledFor = nextBusinessTime(new Date(), def.timing.businessHours, def.timing.timezone) ?? new Date();
    const [msg] = await tx
      .insert(messages)
      .values({ tenantId, conversationId: conv.id, direction: 'out', author: 'ai', ...insert, purpose: 'followup', status: 'queued', scheduledFor, idempotencyKey: `fu:${conv.id}:${since}:${step}`, meta: { step, awaitingSince: since } })
      .onConflictDoNothing()
      .returning({ id: messages.id });
    if (!msg) return { skipped: 'exists' };
    await tx.update(conversations).set({ followupStep: step + 1, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
    await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: msg.id }, runAt: scheduledFor, singletonKey: `wa-send:${msg.id}`, maxAttempts: 6 });
    if (def.followups[step + 1]) await scheduleFollowup(tx, tenantId, { ...conv, followupStep: step + 1 }, step + 1, new Date(since));
    return { queued: msg.id };
  });
}

// ---------------------------------------------------------------- Eingang (WA28, WA38, WA40)

export interface InboundMessage {
  from: string;
  profileName: string | null;
  externalMessageId: string;
  timestamp: Date;
  type: string;
  text: string;
}

function inboundText(m: { type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }): { text: string; isMedia: boolean } {
  if (m.type === 'text') return { text: m.text?.body ?? '', isMedia: false };
  if (m.type === 'button') return { text: m.button?.text ?? '', isMedia: false };
  if (m.type === 'interactive') return { text: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '', isMedia: false };
  return { text: `[${m.type ?? 'Unbekannt'} – Medieninhalte werden nicht automatisch verarbeitet]`, isMedia: true };
}

/**
 * Eingehende Nachricht speichern (dedupliziert über die Nachrichten-ID). Antwort, Opt-out und
 * Medien werden hier bewertet; KI-Antworten entstehen im Worker.
 */
export async function recordInbound(deps: CoreDeps, tx: Tx, tenantId: string, connectionId: string, m: InboundMessage & { isMedia?: boolean }): Promise<{ conversationId: string; messageId: string; reply: boolean } | null> {
  const phone = `+${m.from.replace(/\D/g, '')}`;
  const [contact0] = await tx.select().from(contacts).where(eq(contacts.phoneNormalized, phone)).orderBy(desc(contacts.createdAt)).limit(1);
  let contact = contact0;
  if (!contact) {
    const [first, ...rest] = (m.profileName ?? '').trim().split(/\s+/).filter(Boolean);
    [contact] = await tx.insert(contacts).values({ tenantId, firstName: first ?? '', lastName: rest.join(' '), phone, phoneNormalized: phone }).returning();
  }
  const [lastLead] = await tx.select().from(leads).where(eq(leads.contactId, contact!.id)).orderBy(desc(leads.receivedAt)).limit(1);
  let [conv] = await tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.contactId, contact!.id), eq(conversations.status, 'open'), eq(conversations.isSimulation, false)))
    .for('update');
  if (!conv) {
    const setter = await resolveSetter(tx, lastLead?.campaignId ?? null);
    const aiAllowed = setter.active && Boolean(setter.definition?.triggers.sources.includes('inbound_whatsapp'));
    await tx
      .insert(conversations)
      .values({
        tenantId,
        leadId: lastLead?.id ?? null,
        contactId: contact!.id,
        campaignId: lastLead?.campaignId ?? null,
        connectionId,
        setterConfigId: setter.config?.id ?? null,
        setterVersionNo: setter.versionNo,
        source: 'inbound_whatsapp',
        phaseHistory: [{ phase: 'greeting', at: new Date().toISOString() }],
        aiState: aiAllowed ? 'active' : 'paused',
        handoverReason: aiAllowed ? null : 'Eingehende Nachricht – Setter für diese Quelle nicht aktiv',
      })
      .onConflictDoNothing();
    [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.contactId, contact!.id), eq(conversations.status, 'open'), eq(conversations.isSimulation, false)))
      .for('update');
  }
  if (!conv) throw new Error('Gespräch konnte nicht angelegt werden');
  const [msg] = await tx
    .insert(messages)
    .values({ tenantId, conversationId: conv.id, direction: 'in', author: 'lead', body: m.text.slice(0, 4096), kind: m.isMedia ? 'media' : 'text', purpose: 'inbound', status: 'delivered', externalMessageId: m.externalMessageId, deliveredAt: m.timestamp, meta: { type: m.type } })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  if (!msg) return null; // Dublette (Webhook-Wiederholung)
  const lastInboundAt = conv.lastInboundAt && conv.lastInboundAt > m.timestamp ? conv.lastInboundAt : m.timestamp;
  await tx
    .update(conversations)
    .set({ lastInboundAt, lastMessageAt: new Date(), lastMessagePreview: m.text.slice(0, 160), unreadCount: sql`${conversations.unreadCount} + 1`, awaitingReplySince: null, followupStep: 0, updatedAt: new Date() })
    .where(eq(conversations.id, conv.id));
  // Antwort stoppt laufende Follow-ups (sie werden nach der nächsten Nachricht neu bewertet)
  await tx
    .update(messages)
    .set({ status: 'cancelled', blockReason: 'replied' })
    .where(and(eq(messages.conversationId, conv.id), eq(messages.status, 'queued'), eq(messages.purpose, 'followup')));

  if (detectOptOut(m.text)) {
    await applyOptOut(tx, tenantId, conv);
    return { conversationId: conv.id, messageId: msg.id, reply: false };
  }
  if (conv.aiState === 'active' && m.isMedia) {
    await handOver(tx, tenantId, conv, 'Medien-Nachricht – bitte persönlich prüfen');
    return { conversationId: conv.id, messageId: msg.id, reply: false };
  }
  if (conv.aiState !== 'active') {
    await notify(tx, { tenantId, userId: conv.humanOwnerUserId, type: 'lead_new', title: 'Neue WhatsApp-Nachricht', body: m.text.slice(0, 140), linkPath: `/leads/setter?c=${conv.id}`, dedupeKey: `wa-in:${msg.id}`, email: false });
  }
  return { conversationId: conv.id, messageId: msg.id, reply: conv.aiState === 'active' };
}

/** Opt-out sofort umsetzen: Widerruf, Sperrliste, KI gestoppt, geplante Nachrichten storniert (WA21, WA39). */
async function applyOptOut(tx: Tx, tenantId: string, conv: ConversationRow) {
  if (conv.leadId) {
    await applyContactStop({ tx, tenantId, actor: SYSTEM_ACTOR }, conv.leadId, 'opt_out');
  } else if (conv.contactId) {
    const [c] = await tx.select({ phone: contacts.phoneNormalized }).from(contacts).where(eq(contacts.id, conv.contactId));
    if (c?.phone) await tx.insert(suppressionList).values({ tenantId, channel: 'whatsapp', valueNormalized: c.phone, reason: 'opt_out' }).onConflictDoNothing();
    await tx.update(contactConsents).set({ status: 'revoked', revokedAt: new Date() }).where(and(eq(contactConsents.contactId, conv.contactId), eq(contactConsents.status, 'granted')));
  }
  await tx.update(conversations).set({ aiState: 'stopped', optOutAt: new Date(), awaitingReplySince: null, offeredSlots: [], updatedAt: new Date() }).where(eq(conversations.id, conv.id));
  await tx.update(messages).set({ status: 'cancelled', blockReason: 'opted_out' }).where(and(eq(messages.conversationId, conv.id), eq(messages.status, 'queued')));
}

/**
 * Strukturierte Übergabe-Zusammenfassung (WA26): erfasste Angaben, offene Kriterien, Qualifizierung, Termin und
 * letzter Verlauf – deterministisch aus den gespeicherten Daten, ohne KI-Interpretation.
 */
export async function buildHandoverSummary(tx: Tx, conv: ConversationRow, reason: string): Promise<HandoverSummary> {
  const setter = await resolveSetter(tx, conv.campaignId);
  const def = setter.definition;
  const [lead] = conv.leadId ? await tx.select().from(leads).where(eq(leads.id, conv.leadId)) : [];
  const answers = (lead?.answers ?? []).map((a) => [a.key, Array.isArray(a.value) ? a.value.join(', ') : a.value === null ? '' : String(a.value)] as const).filter(([, v]) => v);
  const known: Record<string, string> = { ...Object.fromEntries(answers), ...conv.collected };
  const labelOf = (key: string) => def?.qualification.questions.find((q) => q.key === key)?.label ?? lead?.answers.find((a) => a.key === key)?.label ?? key;
  const collected = Object.entries(known)
    .filter(([, v]) => v && String(v).trim())
    .map(([key, value]) => ({ key, label: labelOf(key), value: String(value).slice(0, 300) }));
  const open = def ? openQuestions(def, known).map((q) => ({ key: q.key, label: q.label, required: q.required })) : [];
  const [appt] = conv.leadId
    ? await tx.select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status }).from(appointments).where(eq(appointments.leadId, conv.leadId)).orderBy(desc(appointments.startsAt)).limit(1)
    : [];
  const recent = await tx
    .select({ direction: messages.direction, author: messages.author, body: messages.body, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), inArray(messages.status, ['sent', 'delivered', 'read', 'queued', 'sending'])))
    .orderBy(desc(messages.createdAt))
    .limit(6);
  return {
    reason,
    createdAt: new Date().toISOString(),
    collected,
    open,
    qualification: { status: lead?.qualificationStatus ?? 'unknown', score: lead?.score ?? null },
    appointment: appt ? { id: appt.id, startsAt: appt.startsAt.toISOString(), status: appt.status } : null,
    lastMessages: recent.reverse().map((m) => ({ from: m.direction === 'in' ? ('lead' as const) : m.author === 'user' ? ('mitarbeiter' as const) : ('setter' as const), text: m.body.slice(0, 240), at: m.createdAt.toISOString() })),
  };
}

const QUAL_DE: Record<string, string> = { qualified: 'Qualifiziert', not_qualified: 'Nicht qualifiziert', review: 'In Prüfung', unknown: 'Noch nicht bewertet' };
const APPT_DE: Record<string, string> = { confirmed: 'bestätigt', cancelled: 'abgesagt', rescheduled: 'umgebucht', no_show: 'nicht erschienen', completed: 'stattgefunden' };
const FROM_DE = { lead: 'Lead', setter: 'Setter', mitarbeiter: 'Team' } as const;

export function handoverSummaryText(sm: HandoverSummary): string {
  const lines = [
    'Übergabe-Zusammenfassung (WhatsApp-Setter, automatisch aus dem Gespräch erstellt)',
    `Grund: ${sm.reason}`,
    `Qualifizierung: ${QUAL_DE[sm.qualification.status] ?? sm.qualification.status}${sm.qualification.score !== null ? ` · Score ${sm.qualification.score}` : ''}`,
    sm.collected.length ? `Erfasste Angaben:\n${sm.collected.map((c) => `• ${c.label}: ${c.value}`).join('\n')}` : 'Erfasste Angaben: keine',
    sm.open.length ? `Offene Kriterien: ${sm.open.map((o) => `${o.label}${o.required ? ' (Pflicht)' : ''}`).join(', ')}` : 'Offene Kriterien: keine',
    `Termin: ${sm.appointment ? `${formatDateTimeDe(sm.appointment.startsAt)} (${APPT_DE[sm.appointment.status] ?? sm.appointment.status})` : 'kein Termin'}`,
    sm.lastMessages.length ? `Letzte Nachrichten:\n${sm.lastMessages.map((m) => `${FROM_DE[m.from]} (${formatDateTimeDe(m.at)}): ${m.text}`).join('\n')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/** KI pausiert, Mensch übernimmt (WA19) – mit strukturierter Zusammenfassung als Notiz und im Gespräch (WA26). */
async function handOver(tx: Tx, tenantId: string, conv: ConversationRow, reason: string, extra: Record<string, unknown> = {}) {
  const summary = await buildHandoverSummary(tx, conv, reason);
  const recent = conv.handoverSummary && Date.now() - new Date(conv.handoverSummary.createdAt).getTime() < 60_000 && conv.handoverSummary.reason === reason;
  await tx.update(conversations).set({ aiState: 'paused', handoverReason: reason, handoverSummary: summary, awaitingReplySince: null, updatedAt: new Date() }).where(eq(conversations.id, conv.id));
  await cancelQueuedAiMessages(tx, [conv.id], 'ai_paused', ['followup', 'reply', 'reminder']);
  const [lead] = conv.leadId ? await tx.select({ assignee: leads.assigneeUserId, erasedAt: leads.erasedAt }).from(leads).where(eq(leads.id, conv.leadId)) : [];
  if (conv.leadId && !recent && !lead?.erasedAt) await tx.insert(leadNotes).values({ tenantId, leadId: conv.leadId, body: handoverSummaryText(summary), authorType: 'ai' });
  const brief = [summary.open.length ? `${summary.open.length} offene Kriterien` : 'alle Kriterien erfasst', summary.appointment?.status === 'confirmed' ? 'Termin gebucht' : null].filter(Boolean).join(' · ');
  await notify(tx, { tenantId, userId: conv.humanOwnerUserId ?? lead?.assignee ?? null, type: 'approval_required', title: 'WhatsApp-Gespräch braucht dich', body: `${reason}${brief ? ` (${brief})` : ''}`, linkPath: `/leads/setter?c=${conv.id}`, isApproval: true, dedupeKey: `wa-handover:${conv.id}:${Math.floor(Date.now() / 60_000)}` });
  await leadEvent(tx, tenantId, conv.leadId, `WhatsApp-Setter an Mensch übergeben: ${reason}`, { conversationId: conv.id, ...extra }, 'ai');
}

// ---------------------------------------------------------------- Webhook (WA38)

/** Status nur vorwärts übernehmen (gesendet → zugestellt → gelesen). */
const STATUS_RANK: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

export async function receiveWhatsAppWebhook(deps: CoreDeps, rawBody: string, signature: string | undefined) {
  const secret = deps.config.META_APP_SECRET;
  if (!secret) throw new AppError('not_configured', 'WhatsApp-Webhooks sind nicht konfiguriert.');
  if (!verifyMetaSignature(secret, rawBody, signature)) throw new AppError('unauthenticated', 'Ungültige Signatur.');
  let body: { object?: string; entry?: { id?: string; changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new AppError('validation', 'Unbekanntes Webhook-Format.');
  }
  const result = { messages: 0, statuses: 0, duplicates: 0, ignored: 0 };
  for (const entry of body.entry ?? [])
    for (const change of entry.changes ?? []) {
      if (change.field !== 'messages' || !change.value) continue;
      const v = change.value as {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: { id?: string; from?: string; timestamp?: string; type?: string; text?: { body?: string } }[];
        statuses?: { id?: string; status?: string; timestamp?: string; biz_opaque_callback_data?: string; errors?: { title?: string; message?: string }[] }[];
      };
      const phoneNumberId = String(v.metadata?.phone_number_id ?? '');
      const [route] = phoneNumberId
        ? await deps.db.system
            .select({ tenantId: integrationResources.tenantId, connectionId: integrationResources.connectionId })
            .from(integrationResources)
            .innerJoin(integrationConnections, eq(integrationConnections.id, integrationResources.connectionId))
            .where(and(eq(integrationResources.resourceType, 'wa_phone_number'), eq(integrationResources.externalId, phoneNumberId), eq(integrationConnections.status, 'connected'), eq(integrationConnections.mode, 'live')))
            .limit(1)
        : [];
      for (const m of v.messages ?? []) {
        if (!m.id || !m.from) continue;
        const [ev] = await deps.db.system
          .insert(inboundWebhookEvents)
          .values({ provider: 'whatsapp', externalEventId: m.id, tenantId: route?.tenantId ?? null, eventType: 'message', signatureValid: true, status: route ? 'received' : 'ignored', error: route ? null : 'Rufnummer keiner aktiven Verbindung zugeordnet', payloadRedacted: { type: m.type ?? null, phoneNumberId } })
          .onConflictDoNothing()
          .returning({ id: inboundWebhookEvents.id });
        if (!ev) {
          result.duplicates++;
          continue;
        }
        if (!route) {
          result.ignored++;
          continue;
        }
        const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null;
        const { text, isMedia } = inboundText(m as never);
        const ts = m.timestamp && /^\d+$/.test(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : new Date();
        await ingestInbound(deps, route.tenantId, route.connectionId, { from: m.from, profileName: name, externalMessageId: m.id, timestamp: ts, type: m.type ?? 'text', text, isMedia });
        await deps.db.system.update(inboundWebhookEvents).set({ status: 'processed', processedAt: new Date() }).where(eq(inboundWebhookEvents.id, ev.id));
        result.messages++;
      }
      for (const s of v.statuses ?? []) {
        if (!s.id || !s.status || !route) continue;
        await withTenant(deps.db.app, { tenantId: route.tenantId, userId: null }, async (tx) => {
          let [msg] = await tx.select().from(messages).where(eq(messages.externalMessageId, s.id!));
          if (!msg && s.biz_opaque_callback_data) {
            // Ungeklärter Versand: Rückmeldung der Plattform klärt den Status (kein erneuter Versand)
            [msg] = await tx.select().from(messages).where(eq(messages.idempotencyKey, s.biz_opaque_callback_data));
            if (msg) await tx.update(messages).set({ externalMessageId: s.id!, sentAt: msg.sentAt ?? new Date(), error: null }).where(eq(messages.id, msg.id));
          }
          if (!msg) return;
          const at = s.timestamp && /^\d+$/.test(s.timestamp) ? new Date(Number(s.timestamp) * 1000) : new Date();
          if (s.status === 'failed') {
            if ((STATUS_RANK[msg.status] ?? 0) < 3) await tx.update(messages).set({ status: 'failed', error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? 'Zustellung fehlgeschlagen' }).where(eq(messages.id, msg.id));
            return;
          }
          const next = s.status as 'sent' | 'delivered' | 'read';
          if (!(next in STATUS_RANK) || (STATUS_RANK[msg.status] ?? 0) >= STATUS_RANK[next]!) return;
          await tx
            .update(messages)
            .set({ status: next, ...(next === 'delivered' ? { deliveredAt: at } : {}), ...(next === 'read' ? { readAt: at, deliveredAt: msg.deliveredAt ?? at } : {}), ...(next === 'sent' && !msg.sentAt ? { sentAt: at } : {}) })
            .where(eq(messages.id, msg.id));
        });
        result.statuses++;
      }
    }
  return result;
}

/** Eingang speichern und – falls die KI aktiv ist – gebündelte Antwort einplanen. */
export async function ingestInbound(deps: CoreDeps, tenantId: string, connectionId: string, m: InboundMessage & { isMedia?: boolean }) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const res = await recordInbound(deps, tx, tenantId, connectionId, m);
    if (res?.reply) {
      // kurze Bündelung: mehrere schnelle Nachrichten → eine Antwort
      await enqueueJob(tx, 'setter.reply', { tenantId, payload: { conversationId: res.conversationId }, runAt: new Date(Date.now() + 3000), singletonKey: `wa-reply:${res.conversationId}`, maxAttempts: 3 });
    }
    return res;
  });
}

// ---------------------------------------------------------------- KI-Antwort (WA16, WA19, WA24, WA26)

function scoreFromAnswers(def: SetterDefinition, known: Record<string, string>) {
  const qs = def.qualification.questions;
  if (!qs.length) return null;
  let total = 0;
  let points = 0;
  let disqualified = false;
  let requiredMissing = false;
  const details: { criterion: string; points: number }[] = [];
  for (const q of qs) {
    total += q.weight;
    const a = known[q.key]?.trim();
    if (!a) {
      if (q.required) requiredMissing = true;
      continue;
    }
    if (q.disqualifying?.some((d) => d.trim() && a.toLowerCase().includes(d.trim().toLowerCase()))) {
      disqualified = true;
      details.push({ criterion: `${q.label}: ${a}`, points: 0 });
      continue;
    }
    points += q.weight;
    details.push({ criterion: `${q.label}: ${a}`, points: q.weight });
  }
  const score = total > 0 ? Math.round((points / total) * 100) : null;
  const status: 'qualified' | 'not_qualified' | 'unknown' = disqualified ? 'not_qualified' : requiredMissing ? 'unknown' : score !== null && score >= def.qualification.qualifiedThreshold ? 'qualified' : score === null ? 'unknown' : 'not_qualified';
  return { score, status, details };
}

/** Bestätigter Termin des Leads, auf den sich Absage oder Umbuchung beziehen (WA25). */
interface ApptRef {
  id: string;
  leadId: string;
  startsAt: Date;
  endsAt: Date;
  label: string;
  connectionId: string | null;
  externalEventId: string | null;
  provider: string;
}

export interface ReplySnapshot {
  conv: ConversationRow;
  lead: LeadRow | null;
  def: SetterDefinition;
  versionNo: number | null;
  ctx: ReplyContext;
  lastInbound: MessageRow;
  calendarConnectionId: string | null;
  /** E-Mail des Leads für die Kalendereinladung (falls vorhanden und gewünscht) */
  attendeeEmail: string | null;
  /** Nächster bestätigter künftiger Termin */
  upcoming: ApptRef | null;
  /** Termin, dessen Umbuchung gerade läuft (neue Zeiten angeboten) */
  reschedule: ApptRef | null;
}

function apptRef(a: typeof appointments.$inferSelect, tz: string): ApptRef {
  return { id: a.id, leadId: a.leadId, startsAt: a.startsAt, endsAt: a.endsAt, label: formatSlot({ start: a.startsAt.toISOString(), end: a.endsAt.toISOString() }, tz), connectionId: a.connectionId, externalEventId: a.externalEventId, provider: a.provider };
}

/** Lädt alles für eine Antwort (eine Transaktion) – null, wenn nichts zu beantworten ist. */
async function loadReplySnapshot(deps: CoreDeps, tx: Tx, tenantId: string, conversationId: string): Promise<ReplySnapshot | { skip: string }> {
  const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return { skip: 'not_found' };
  if (conv.aiState !== 'active' || conv.optOutAt || conv.status !== 'open') return { skip: 'ai_not_active' };
  const setter = await resolveSetter(tx, conv.campaignId);
  if (!setter.active || !setter.definition) return { skip: 'setter_inactive' };
  const history = await tx.select().from(messages).where(and(eq(messages.conversationId, conv.id), inArray(messages.status, ['sent', 'delivered', 'read', 'queued', 'sending']))).orderBy(desc(messages.createdAt)).limit(30);
  history.reverse();
  const last = history[history.length - 1];
  if (!last || last.direction !== 'in') return { skip: 'nothing_to_answer' };
  const [lead] = conv.leadId ? await tx.select().from(leads).where(eq(leads.id, conv.leadId)) : [];
  const [contact] = conv.contactId ? await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
  const def = setter.definition;
  const [campaign] = conv.campaignId ? await tx.select({ name: campaigns.name, offerId: campaigns.offerId }).from(campaigns).where(eq(campaigns.id, conv.campaignId)) : [];
  const [offer] = campaign?.offerId ? await tx.select().from(offers).where(eq(offers.id, campaign.offerId)) : [];
  const knowledge = await searchKnowledge(tx, last.body, { campaignId: conv.campaignId, limit: 6 });
  const answers = (lead?.answers ?? []).map((a) => ({ key: a.key, label: a.label, value: Array.isArray(a.value) ? a.value.join(', ') : a.value === null ? '' : String(a.value) })).filter((a) => a.value);
  const lastSetter = [...history].reverse().find((h) => h.direction === 'out' && h.author === 'ai');
  const pendingQuestionKey = typeof lastSetter?.meta.askedKey === 'string' ? lastSetter.meta.askedKey : null;
  // Wiederaufnahme nach verpasstem Termin bzw. Reaktivierung: die KI knüpft daran an
  const reengagement = lastSetter?.purpose === 'no_show_followup' ? 'no_show' : lastSetter?.purpose === 'reactivation' ? 'reactivation' : null;
  const known = { ...Object.fromEntries(answers.map((a) => [a.key, a.value])), ...conv.collected };
  const scored = scoreFromAnswers(def, known);
  const qualified = lead?.qualificationStatus === 'qualified' || scored?.status === 'qualified';
  const eligible = def.booking.enabled && (!def.booking.requireQualified || qualified);
  const ctx: ReplyContext = {
    definition: def,
    companyName: await companyName(tx, tenantId),
    profile: await activeProfile(tx, 'setter'),
    offer: offer ? { name: offer.name, description: offer.description, priceText: offer.priceText, benefits: offer.benefits, sellingPoints: offer.sellingPoints, conditions: offer.conditions } : null,
    campaignName: campaign?.name ?? null,
    lead: { firstName: contact?.firstName || null, company: contact?.company || null, answers, qualificationStatus: lead?.qualificationStatus ?? 'unknown', score: lead?.score ?? null },
    history: history.map((h) => ({ role: h.direction === 'in' ? ('lead' as const) : h.author === 'user' ? ('mitarbeiter' as const) : ('setter' as const), text: h.body, at: h.createdAt.toISOString() })),
    knowledge: knowledge.map((k) => ({ title: k.title, content: k.content, source: k.sourceUrl ?? k.sourceType })),
    booking: { enabled: def.booking.enabled, eligible, available: [], offered: (conv.offeredSlots ?? []).map((s) => ({ ...s, label: s.label ?? formatSlot(s, def.timing.timezone) })) as SlotOffer[], timezone: def.timing.timezone },
    phase: conv.phase,
    collected: conv.collected,
    pendingQuestionKey,
    now: new Date().toISOString(),
    reengagement,
  };
  const [up] = lead
    ? await tx.select().from(appointments).where(and(eq(appointments.leadId, lead.id), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).orderBy(asc(appointments.startsAt)).limit(1)
    : [];
  const [rs] = conv.rescheduleAppointmentId ? await tx.select().from(appointments).where(and(eq(appointments.id, conv.rescheduleAppointmentId), eq(appointments.status, 'confirmed'))) : [];
  return {
    conv,
    lead: lead ?? null,
    def,
    versionNo: setter.versionNo,
    ctx,
    lastInbound: last,
    // Für eine laufende Umbuchung ist der Buchungskalender auch ohne erneute Qualifizierung nötig
    calendarConnectionId: eligible || rs ? def.booking.connectionId : null,
    attendeeEmail: def.booking.inviteLead !== false && contact?.email && !contact.erasedAt ? String(contact.email) : null,
    upcoming: up ? apptRef(up, def.timing.timezone) : null,
    reschedule: rs ? apptRef(rs, def.timing.timezone) : null,
  };
}

/** Storniert den Kalendereintrag eines Termins – Erfolg erst nach Bestätigung des Kalenders (WA25). */
async function cancelCalendarEvent(deps: CoreDeps, tenantId: string, appt: ApptRef): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!appt.externalEventId) return { ok: false, error: 'Der Termin ist mit keinem verbundenen Kalender verknüpft' };
  const cal = appt.connectionId ? await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => calendarFor(deps, tx, appt.connectionId)) : null;
  if (!cal) return { ok: false, error: 'Die Kalenderverbindung ist nicht verfügbar' };
  try {
    await cal.provider.cancelEvent(cal.ctx, { externalEventId: appt.externalEventId });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Kalenderfehler' };
  }
}

/** Termin in OKUN als abgesagt bzw. umgebucht festhalten: Erinnerungen stoppen, CRM und Webhooks informieren. */
async function closeAppointment(tx: Tx, tenantId: string, appt: ApptRef, conversationId: string, status: 'cancelled' | 'rescheduled', summary: string): Promise<boolean> {
  const done = await tx.update(appointments).set({ status, cancelledAt: new Date() }).where(and(eq(appointments.id, appt.id), eq(appointments.status, 'confirmed'))).returning({ id: appointments.id });
  if (!done.length) return false;
  await tx
    .update(messages)
    .set({ status: 'cancelled', blockReason: 'appointment_changed' })
    .where(and(eq(messages.status, 'queued'), eq(messages.purpose, 'reminder'), sql`${messages.meta}->>'appointmentId' = ${appt.id}`));
  await tx.insert(leadEvents).values({ tenantId, leadId: appt.leadId, type: 'appointment', actorType: 'ai', summary, payload: { appointmentId: appt.id, conversationId, status } });
  await enqueueJob(tx, 'crm.syncLead', { tenantId, payload: { leadId: appt.leadId }, singletonKey: `crm-lead:${appt.leadId}` });
  const ap = await appointmentPayload(tx, appt.id);
  if (ap) await emitWebhookEvent(tx, tenantId, 'appointment.updated', { ...ap, ...(status === 'rescheduled' ? { rescheduled: true } : { cancelled: true }) });
  return true;
}

async function queueSetterMessage(tx: Tx, tenantId: string, conversationId: string, body: string, purpose: MessagePurpose, meta: Record<string, unknown>, key: string, kind: 'text' | 'booking' = 'text') {
  const [m] = await tx
    .insert(messages)
    .values({ tenantId, conversationId, direction: 'out', author: 'ai', body, kind, purpose, status: 'queued', idempotencyKey: key, meta })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  if (m) await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: m.id }, singletonKey: `wa-send:${m.id}`, maxAttempts: 6, priority: 5 });
  return m?.id ?? null;
}

/**
 * Absage oder Umbuchung im Chat (WA25). Absage: erst nach Bestätigung des Kalenders melden; danach neue Zeiten
 * anbieten, wenn Buchung möglich ist. Umbuchung: freie Alternativen anbieten – der bisherige Termin bleibt bis zur
 * neuen Buchung bestehen. Ohne Kalender oder bei Fehlern übernimmt ein Mensch.
 */
async function handleAppointmentChange(deps: CoreDeps, tenantId: string, snap: ReplySnapshot, kind: 'cancel' | 'reschedule') {
  const { conv, def, lastInbound } = snap;
  const appt = snap.upcoming!;
  const you = (du: string, sie: string) => (def.identity.address === 'sie' ? sie : du);
  const bookingCal = def.booking.enabled && def.booking.connectionId ? await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => calendarFor(deps, tx, def.booking.connectionId)) : null;
  const cancel = kind === 'cancel' ? await cancelCalendarEvent(deps, tenantId, appt) : null;
  const canOffer = kind === 'reschedule' || (cancel?.ok && snap.ctx.booking.eligible);
  const slots = bookingCal && canOffer ? toSlotOffers(await availableSlots(bookingCal, def, [appt.startsAt.toISOString()]), def.timing.timezone) : [];
  const bookingPhase = def.phases.find((p) => p.key === 'appointment' && p.enabled)?.key;

  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [cur] = await tx.select().from(conversations).where(eq(conversations.id, conv.id)).for('update');
    if (!cur || cur.aiState !== 'active' || cur.optOutAt) return { skipped: 'ai_no_longer_active' };
    const meta = { intent: kind === 'cancel' ? 'cancel_appointment' : 'reschedule_appointment', appointmentId: appt.id, setterVersionNo: snap.versionNo, basedOnInboundAt: cur.lastInboundAt?.toISOString() ?? null, offeredSlots: slots.map((x) => x.id) };
    const handoverWith = async (reason: string) => {
      await tx.update(conversations).set({ offeredSlots: [], rescheduleAppointmentId: null, updatedAt: new Date() }).where(eq(conversations.id, cur.id));
      const id = await queueSetterMessage(tx, tenantId, cur.id, handoverText(def), 'handover', meta, `reply:${cur.id}:${lastInbound.id}`);
      await handOver(tx, tenantId, cur, reason, { appointmentId: appt.id });
      return { handover: true, messageId: id };
    };

    if (kind === 'cancel') {
      if (!cancel!.ok) return handoverWith(`Absagewunsch zum Termin am ${appt.label} – ${cancel!.error}. Bitte manuell absagen.`);
      await closeAppointment(tx, tenantId, appt, cur.id, 'cancelled', `Termin per WhatsApp abgesagt: ${appt.label}`);
      // Pipeline: ohne weiteren bestätigten Termin zurück auf den Qualifizierungsstand
      const [other] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, appt.leadId), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).limit(1);
      if (!other) {
        const [l] = await tx.select({ stage: leads.pipelineStage, q: leads.qualificationStatus }).from(leads).where(eq(leads.id, appt.leadId));
        if (l?.stage === 'appointment') await tx.update(leads).set({ pipelineStage: l.q === 'qualified' ? 'qualified' : 'qualifying', updatedAt: new Date() }).where(eq(leads.id, appt.leadId));
      }
      const [lead] = await tx.select({ assignee: leads.assigneeUserId }).from(leads).where(eq(leads.id, appt.leadId));
      await notify(tx, { tenantId, userId: cur.humanOwnerUserId ?? lead?.assignee ?? null, type: 'appointment_booked', title: 'Termin per WhatsApp abgesagt', body: appt.label, linkPath: `/leads/setter?c=${cur.id}`, dedupeKey: `wa-appt-cancel:${appt.id}` });
      const text = slots.length
        ? `${you('Alles klar – dein Termin', 'Alles klar – Ihr Termin')} am ${appt.label} ist abgesagt. ${you('Falls du einen neuen Termin möchtest, diese Zeiten sind frei:', 'Falls Sie einen neuen Termin möchten, diese Zeiten sind frei:')}\n${slotListText(def, slots)}`
        : `${you('Alles klar – dein Termin', 'Alles klar – Ihr Termin')} am ${appt.label} ist abgesagt. ${you('Melde dich gern, wenn du einen neuen Termin möchtest.', 'Melden Sie sich gern, wenn Sie einen neuen Termin möchten.')}`;
      await tx
        .update(conversations)
        .set({ ...phasePatch(cur, slots.length && bookingPhase ? bookingPhase : cur.phase), offeredSlots: slots, rescheduleAppointmentId: null, awaitingReplySince: null, updatedAt: new Date() })
        .where(eq(conversations.id, cur.id));
      const id = await queueSetterMessage(tx, tenantId, cur.id, text, 'reply', meta, `cancel:${appt.id}`);
      return { cancelled: true, appointmentId: appt.id, messageId: id };
    }

    if (!slots.length) return handoverWith(bookingCal ? `Umbuchungswunsch zum Termin am ${appt.label} – kein freier Alternativtermin gefunden` : `Umbuchungswunsch zum Termin am ${appt.label} – kein Kalender für Buchungen verbunden`);
    await tx
      .update(conversations)
      .set({ ...phasePatch(cur, bookingPhase ?? cur.phase), offeredSlots: slots, rescheduleAppointmentId: appt.id, updatedAt: new Date() })
      .where(eq(conversations.id, cur.id));
    await leadEvent(tx, tenantId, cur.leadId, `Umbuchungswunsch per WhatsApp – ${slots.length} freie Alternativtermine angeboten`, { appointmentId: appt.id, conversationId: cur.id }, 'ai');
    const text = `${you('Gern verschieben wir deinen Termin', 'Gern verschieben wir Ihren Termin')} am ${appt.label}. Diese Zeiten sind frei:\n${slotListText(def, slots)}\n${you('Dein bisheriger Termin bleibt bestehen, bis du einen neuen auswählst.', 'Ihr bisheriger Termin bleibt bestehen, bis Sie einen neuen auswählen.')}`;
    const id = await queueSetterMessage(tx, tenantId, cur.id, text, 'reply', meta, `reschedule:${appt.id}:${lastInbound.id}`);
    return { rescheduleOffered: slots.length, appointmentId: appt.id, messageId: id };
  });
}

/** Freie Slots aus dem verbundenen Kalender (nur tatsächliche Verfügbarkeit, WA24). */
async function availableSlots(cal: { ctx: CalendarContext; provider: CalendarProvider } | null, def: SetterDefinition, exclude: string[] = []): Promise<Slot[]> {
  if (!cal) return [];
  const now = new Date();
  const horizon = def.booking.horizonDays ?? 14;
  const busy = await cal.provider.freeBusy(cal.ctx, { from: now.toISOString(), to: new Date(now.getTime() + (horizon + 1) * 86400_000).toISOString() });
  return computeFreeSlots({ busy, now, durationMinutes: def.booking.durationMinutes, bufferMinutes: def.booking.bufferMinutes, leadTimeHours: def.booking.leadTimeHours, businessHours: def.booking.businessHours, timezone: def.timing.timezone, horizonDays: horizon, max: def.booking.slotsToOffer ?? 3, exclude });
}

type BookResult = { ok: true; externalEventId: string; slot: SlotOffer; mode: 'live' | 'sandbox' } | { ok: false; alternatives: SlotOffer[]; error?: string };

/** Vor der Buchung erneut prüfen, dann buchen; Erfolg erst nach Kalenderbestätigung (WA24). */
async function bookSlot(cal: { ctx: CalendarContext; provider: CalendarProvider } | null, def: SetterDefinition, conversationId: string, slot: SlotOffer, summary: string, attendeeEmail: string | null = null): Promise<BookResult> {
  if (!cal) return { ok: false, alternatives: [], error: 'Kein verbundener Kalender' };
  const buf = def.booking.bufferMinutes * 60_000;
  const recheck = await cal.provider.freeBusy(cal.ctx, { from: new Date(new Date(slot.start).getTime() - buf).toISOString(), to: new Date(new Date(slot.end).getTime() + buf).toISOString() });
  let conflict = recheck.length > 0;
  let externalEventId: string | null = null;
  if (!conflict) {
    const create = () => cal.provider.createEvent(cal.ctx, { start: slot.start, end: slot.end, timezone: def.timing.timezone, summary, description: 'Vereinbart per WhatsApp über OKUN Growth.', attendeeEmail, idempotencyKey: `setter-book:${conversationId}:${slot.start}` });
    try {
      let res: { externalEventId: string };
      try {
        res = await create();
      } catch (err) {
        // Kurzzeitige Störung beim Kalender: einmal wiederholen – gefahrlos, da die Termin-ID aus dem Buchungsschlüssel folgt
        if (!(err instanceof ExternalServiceError) || !err.retryable) throw err;
        res = await create();
      }
      externalEventId = res.externalEventId;
    } catch (err) {
      if ((err as { code?: string }).code === 'slot_taken' || (err instanceof ExternalServiceError && err.httpStatus === 409)) conflict = true;
      else return { ok: false, alternatives: [], error: err instanceof Error ? err.message : 'Kalenderfehler' };
    }
  }
  if (conflict || !externalEventId) {
    const alt = toSlotOffers(await availableSlots(cal, def, [slot.start]), def.timing.timezone);
    return { ok: false, alternatives: alt };
  }
  return { ok: true, externalEventId, slot, mode: cal.ctx.mode };
}

export async function processReply(deps: CoreDeps, tenantId: string, conversationId: string): Promise<Record<string, unknown>> {
  const snap = await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => loadReplySnapshot(deps, tx, tenantId, conversationId));
  if ('skip' in snap) return { skipped: snap.skip };
  const { conv, def, ctx, lastInbound } = snap;
  // Absage- oder Umbuchungswunsch zu einem bestätigten Termin (WA25) – deterministisch vor der KI
  const change = snap.upcoming ? detectAppointmentChange(lastInbound.body) : null;
  if (change) return handleAppointmentChange(deps, tenantId, snap, change);
  const cal = snap.calendarConnectionId ? await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => calendarFor(deps, tx, snap.calendarConnectionId)) : null;
  if (ctx.booking.eligible) ctx.booking.available = toSlotOffers(await availableSlots(cal, def), def.timing.timezone);

  const { decision, isSandbox, model } = await composeReply(deps, { tenantId, campaignId: conv.campaignId, conversationId: conv.id, actionName: 'setter.reply' }, ctx);
  const plan = planReply(ctx, decision);

  let booking: BookResult | null = null;
  if (plan.kind === 'book' && plan.bookSlot) {
    booking = await bookSlot(cal, def, conv.id, plan.bookSlot, `${ctx.companyName}: Termin mit ${ctx.lead.firstName ?? 'Lead'}${ctx.lead.company ? ` (${ctx.lead.company})` : ''}`, snap.attendeeEmail);
  }
  // Umbuchung: alten Kalendertermin erst nach erfolgreicher neuer Buchung stornieren
  const oldCancel = booking?.ok && snap.reschedule ? await cancelCalendarEvent(deps, tenantId, snap.reschedule) : null;

  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [cur] = await tx.select().from(conversations).where(eq(conversations.id, conv.id)).for('update');
    if (!cur) return { skipped: 'not_found' };
    const meta = { model, isSandbox, intent: decision.intent, phase: plan.phase, basedOnInboundAt: cur.lastInboundAt?.toISOString() ?? null, askedKey: plan.askedKey, setterVersionNo: snap.versionNo };
    const leadId = cur.leadId;

    // Termin ist im Kalender angelegt → immer festhalten, auch wenn sich das Gespräch inzwischen geändert hat
    let appointmentId: string | null = null;
    if (booking?.ok && leadId) {
      const [appt] = await tx
        .insert(appointments)
        .values({ tenantId, leadId, campaignId: cur.campaignId, connectionId: cal!.ctx.connectionId, provider: booking.mode === 'sandbox' ? 'sandbox' : (cal!.ctx.provider as (typeof appointments.$inferInsert)['provider']), externalEventId: booking.externalEventId, startsAt: new Date(booking.slot.start), endsAt: new Date(booking.slot.end), timezone: def.timing.timezone, status: 'confirmed', qualified: ctx.lead.qualificationStatus === 'qualified', bookedBy: 'setter', idempotencyKey: `setter-book:${cur.id}:${booking.slot.start}` })
        .onConflictDoNothing()
        .returning({ id: appointments.id });
      appointmentId = appt?.id ?? null;
      if (appointmentId) {
        await tx.update(leads).set({ pipelineStage: 'appointment', updatedAt: new Date() }).where(and(eq(leads.id, leadId), inArray(leads.pipelineStage, ['new', 'qualifying', 'qualified'])));
        await tx.insert(leadEvents).values({ tenantId, leadId, type: 'appointment', actorType: 'ai', summary: `Termin gebucht: ${booking.slot.label}${booking.mode === 'sandbox' ? ' (Testkalender – kein echter Termin)' : ''}`, payload: { appointmentId, conversationId: cur.id } });
        if (snap.reschedule) {
          await tx.update(appointments).set({ rescheduledFromId: snap.reschedule.id }).where(eq(appointments.id, appointmentId));
          if (oldCancel?.ok) await closeAppointment(tx, tenantId, snap.reschedule, cur.id, 'rescheduled', `Termin per WhatsApp umgebucht: ${snap.reschedule.label} → ${booking.slot.label}`);
        }
        await notify(tx, { tenantId, userId: cur.humanOwnerUserId, type: 'appointment_booked', title: snap.reschedule ? 'Termin per WhatsApp umgebucht' : 'Neuer Termin über WhatsApp gebucht', body: snap.reschedule ? `${snap.reschedule.label} → ${booking.slot.label}` : booking.slot.label, linkPath: `/leads/setter?c=${cur.id}`, dedupeKey: `wa-appt:${appointmentId}` });
        await enqueueJob(tx, 'crm.syncLead', { tenantId, payload: { leadId }, singletonKey: `crm-lead:${leadId}` });
        const ap = await appointmentPayload(tx, appointmentId);
        if (ap) await emitWebhookEvent(tx, tenantId, 'appointment.booked', ap);
        await cancelQueuedAiMessages(tx, [cur.id], 'booked', ['followup']);
        if (def.booking.reminderHoursBefore && def.booking.reminderTemplateId) {
          const runAt = new Date(new Date(booking.slot.start).getTime() - def.booking.reminderHoursBefore * 3600_000);
          if (runAt.getTime() > Date.now()) await enqueueJob(tx, 'setter.reminder', { tenantId, payload: { appointmentId }, runAt, singletonKey: `wa-reminder:${appointmentId}` });
        }
      }
    }

    const [newer] = await tx
      .select({ id: messages.id })
      .from(messages)
      // Vergleich in SQL (Mikrosekunden) – JavaScript-Zeitstempel haben nur Millisekunden
      .where(and(eq(messages.conversationId, cur.id), eq(messages.direction, 'in'), ne(messages.id, lastInbound.id), sql`${messages.createdAt} >= (select m2.created_at from messages m2 where m2.id = ${lastInbound.id})`))
      .limit(1);
    const stale = Boolean(newer);
    if (cur.aiState !== 'active' || cur.optOutAt) {
      return { skipped: 'ai_no_longer_active', appointmentId };
    }
    if (stale && !booking?.ok) {
      // Neue Nachricht während der Generierung → frische Antwort statt veralteter
      await enqueueJob(tx, 'setter.reply', { tenantId, payload: { conversationId: cur.id }, singletonKey: `wa-reply:${cur.id}`, maxAttempts: 3 });
      return { skipped: 'stale' };
    }

    // Übernommene Antworten und Qualifizierung (WA15, WA26)
    const collected = { ...cur.collected, ...plan.extracted };
    const scored = scoreFromAnswers(def, { ...Object.fromEntries(ctx.lead.answers.map((a) => [a.key, a.value])), ...collected });
    if (leadId && Object.keys(plan.extracted).length && scored) {
      const [l] = await tx.select({ q: leads.qualificationStatus, stage: leads.pipelineStage, details: leads.scoreDetails }).from(leads).where(eq(leads.id, leadId));
      const fromOthers = l?.details.some((d) => d.source !== 'setter') && l.q !== 'unknown' && l.q !== 'review';
      if (l && !fromOthers) {
        await tx
          .update(leads)
          .set({ score: scored.score, scoreDetails: scored.details.map((d) => ({ ...d, source: 'setter' as const })), qualificationStatus: scored.status === 'unknown' ? l.q : scored.status, updatedAt: new Date() })
          .where(eq(leads.id, leadId));
        if (scored.status !== 'unknown' && scored.status !== l.q) {
          await tx.insert(leadEvents).values({ tenantId, leadId, type: 'qualification_changed', actorType: 'ai', summary: `Setter-Qualifizierung: ${scored.status === 'qualified' ? 'qualifiziert' : 'nicht qualifiziert'} (Score ${scored.score ?? '–'})`, payload: { conversationId: cur.id } });
          if (scored.status === 'qualified' && ['new', 'qualifying'].includes(l.stage)) await tx.update(leads).set({ pipelineStage: 'qualified' }).where(eq(leads.id, leadId));
          await enqueueJob(tx, 'crm.syncLead', { tenantId, payload: { leadId }, singletonKey: `crm-lead:${leadId}` });
        }
      }
    }

    const queue = async (body: string, purpose: MessagePurpose, kind: 'text' | 'booking' = 'text', extraMeta: Record<string, unknown> = {}, key = `reply:${cur.id}:${lastInbound.id}`) => {
      const [m] = await tx
        .insert(messages)
        .values({ tenantId, conversationId: cur.id, direction: 'out', author: 'ai', body, kind, purpose, status: 'queued', idempotencyKey: key, meta: { ...meta, ...extraMeta } })
        .onConflictDoNothing()
        .returning({ id: messages.id });
      if (m) await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: m.id }, singletonKey: `wa-send:${m.id}`, maxAttempts: 6, priority: 5 });
      return m?.id ?? null;
    };

    if (plan.kind === 'opt_out') {
      await applyOptOut(tx, tenantId, cur);
      return { optOut: true };
    }

    // Hot Lead: qualifiziert, aber noch ohne Termin → markieren und dem Vertrieb melden (priorisiert nachfassen)
    if (leadId) {
      const [lq] = await tx.select({ q: leads.qualificationStatus, score: leads.score, assignee: leads.assigneeUserId }).from(leads).where(eq(leads.id, leadId));
      const [appt] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.leadId, leadId), eq(appointments.status, 'confirmed'), gt(appointments.startsAt, new Date()))).limit(1);
      const hasAppt = Boolean(appt) || Boolean(booking?.ok);
      const hot = lq ? isHotLead({ qualificationStatus: lq.q, hasConfirmedAppointment: hasAppt, optedOut: Boolean(cur.optOutAt) }) : false;
      if (hot && !cur.hotSince) {
        const reason = `Qualifiziert (Score ${lq!.score ?? '–'}), noch kein Termin`;
        await tx.update(conversations).set({ hotSince: new Date(), hotReason: reason }).where(eq(conversations.id, cur.id));
        await leadEvent(tx, tenantId, leadId, `Hot Lead: ${reason} – Vertrieb kann priorisiert nachfassen.`, { conversationId: cur.id }, 'ai');
        if (def.handoff?.notifyHotLeads ?? true) {
          await notify(tx, {
            tenantId,
            userId: cur.humanOwnerUserId ?? lq?.assignee ?? def.booking.staffUserId ?? null,
            type: 'hot_lead',
            title: `Hot Lead: ${ctx.lead.firstName ?? 'Lead'}${ctx.lead.company ? ` (${ctx.lead.company})` : ''}`,
            body: `${reason}. Jetzt priorisiert nachfassen.`,
            linkPath: `/leads/setter?c=${cur.id}`,
            dedupeKey: `hot:${cur.id}`,
          });
        }
      } else if (!hot && cur.hotSince && hasAppt) {
        await tx.update(conversations).set({ hotSince: null, hotReason: null }).where(eq(conversations.id, cur.id));
      }
      // Übergabepunkt: ab dem eingestellten Score übernimmt der Vertrieb (Closer), die KI pausiert bewusst
      if (lq && !booking?.ok && plan.kind !== 'handover' && handoffReached(def, lq.score, lq.q)) {
        await tx.update(conversations).set({ collected, ...phasePatch(cur, plan.phase), offeredSlots: [], updatedAt: new Date() }).where(eq(conversations.id, cur.id));
        const id = await queue(handoffText(def), 'handover');
        await handOver(tx, tenantId, cur, `Übergabepunkt erreicht (Score ${lq.score} von mindestens ${def.handoff!.atScore}) – Übergabe an den Vertrieb`);
        return { handover: true, handoffAtScore: true, messageId: id };
      }
    }
    if (plan.kind === 'book') {
      if (booking?.ok) {
        const sie = def.identity.address === 'sie';
        const text = snap.reschedule
          ? oldCancel?.ok
            ? `${sie ? 'Ihr Termin wurde verschoben' : 'Dein Termin wurde verschoben'}: ${booking.slot.label}. Der bisherige Termin am ${snap.reschedule.label} ist abgesagt.`
            : `${sie ? 'Ihr neuer Termin ist bestätigt' : 'Dein neuer Termin ist bestätigt'}: ${booking.slot.label}.`
          : `${sie ? 'Ihr Termin ist bestätigt' : 'Dein Termin ist bestätigt'}: ${booking.slot.label}. Wir freuen uns auf das Gespräch!`;
        await tx
          .update(conversations)
          .set({ collected, ...phasePatch(cur, def.phases.find((p) => p.key === 'closing' && p.enabled)?.key ?? plan.phase), offeredSlots: [], rescheduleAppointmentId: null, awaitingReplySince: null, updatedAt: new Date() })
          .where(eq(conversations.id, cur.id));
        const id = await queue(text, 'booking_confirmation', 'booking', { appointmentId, slot: booking.slot, ...(snap.reschedule ? { rescheduledFrom: snap.reschedule.id } : {}) }, `booked:${appointmentId ?? cur.id}`);
        if (snap.reschedule && !oldCancel?.ok) {
          // Neuer Termin steht, alter konnte nicht storniert werden → ehrlich an einen Menschen übergeben
          await handOver(tx, tenantId, cur, `Neuer Termin gebucht (${booking.slot.label}), der bisherige Termin am ${snap.reschedule.label} konnte nicht storniert werden${oldCancel && !oldCancel.ok ? `: ${oldCancel.error}` : ''} – bitte prüfen`);
        }
        return { booked: true, appointmentId, rescheduled: Boolean(snap.reschedule && oldCancel?.ok), messageId: id };
      }
      if (booking && booking.alternatives.length) {
        const intro = def.identity.address === 'sie' ? 'Dieser Termin ist leider gerade vergeben worden. Diese Alternativen sind frei:' : 'Dieser Termin ist leider gerade vergeben worden. Diese Alternativen sind frei:';
        await tx.update(conversations).set({ collected, ...phasePatch(cur, plan.phase), offeredSlots: booking.alternatives, updatedAt: new Date() }).where(eq(conversations.id, cur.id));
        const id = await queue(`${intro}\n${slotListText(def, booking.alternatives)}`, 'reply', 'text', { conflict: true });
        return { conflict: true, alternatives: booking.alternatives.length, messageId: id };
      }
      await tx.update(conversations).set({ collected, offeredSlots: [], updatedAt: new Date() }).where(eq(conversations.id, cur.id));
      const id = await queue(handoverText(def), 'handover');
      await handOver(tx, tenantId, cur, booking?.error ? `Buchung nicht möglich: ${booking.error}` : 'Kein freier Termin mehr verfügbar');
      return { handover: true, messageId: id };
    }
    if (plan.kind === 'handover') {
      await tx.update(conversations).set({ collected, ...phasePatch(cur, plan.phase), updatedAt: new Date() }).where(eq(conversations.id, cur.id));
      const id = plan.text ? await queue(plan.text, 'handover', 'text', { draft: plan.draft, claimIssues: plan.claimIssues }) : null;
      await handOver(tx, tenantId, cur, plan.handoverReason ?? 'Übergabe', plan.draft ? { draft: plan.draft, claimIssues: plan.claimIssues } : {});
      return { handover: true, messageId: id };
    }
    await tx
      .update(conversations)
      .set({ collected, ...phasePatch(cur, plan.phase), ...(plan.offer ? { offeredSlots: plan.offer } : {}), updatedAt: new Date() })
      .where(eq(conversations.id, cur.id));
    if (plan.kind === 'none' || !plan.text) return { skipped: 'empty_reply' };
    const id = await queue(plan.text, 'reply', 'text', plan.offer ? { offeredSlots: plan.offer.map((s) => s.id) } : {});
    return { queued: id };
  });
}

// ---------------------------------------------------------------- Erinnerung (WA25)

export async function sendReminder(deps: CoreDeps, tenantId: string, appointmentId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [appt] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
    if (!appt || appt.status !== 'confirmed' || appt.startsAt.getTime() < Date.now()) return { skipped: 'not_confirmed' };
    const [lead] = await tx.select().from(leads).where(eq(leads.id, appt.leadId));
    if (!lead || lead.contactStop) return { skipped: 'contact_stop' };
    const [conv] = await tx.select().from(conversations).where(and(eq(conversations.contactId, lead.contactId), eq(conversations.status, 'open'), eq(conversations.isSimulation, false)));
    if (!conv || conv.optOutAt) return { skipped: 'no_conversation' };
    const setter = await resolveSetter(tx, conv.campaignId);
    const def = setter.definition;
    if (!setter.active || !def?.booking.reminderTemplateId) return { skipped: 'setter_inactive' };
    const [tpl] = await tx.select().from(waTemplates).where(eq(waTemplates.id, def.booking.reminderTemplateId));
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, lead.contactId));
    const rendered = renderTemplate(tpl?.body ?? '', await templateValues(tx, tenantId, contact ?? null, conv.campaignId), def.firstMessage.fallbacks);
    const [m] = await tx
      .insert(messages)
      .values({ tenantId, conversationId: conv.id, direction: 'out', author: 'ai', body: rendered.text, kind: 'template', templateId: tpl?.id ?? null, templateParams: rendered.params, purpose: 'reminder', status: 'queued', idempotencyKey: `reminder:${appointmentId}`, meta: { appointmentId } })
      .onConflictDoNothing()
      .returning({ id: messages.id });
    if (m) await enqueueJob(tx, 'setter.send', { tenantId, payload: { messageId: m.id }, singletonKey: `wa-send:${m.id}`, maxAttempts: 6 });
    return { queued: m?.id ?? null };
  });
}

// ---------------------------------------------------------------- Vorlagen einreichen & synchronisieren (WA12)

const SAMPLE_VALUES: Record<string, string> = { vorname: 'Max', nachname: 'Mustermann', angebot: 'unser Angebot', kampagne: 'Frühjahrsaktion', unternehmen: 'Beispiel GmbH' };

export async function submitTemplateJob(deps: CoreDeps, tenantId: string, templateId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [tpl] = await tx.select().from(waTemplates).where(eq(waTemplates.id, templateId)).for('update');
    if (!tpl || tpl.status !== 'submitted' || tpl.externalId) return { skipped: 'not_pending' };
    const wa = await waConnection(deps, tx);
    const fail = async (reason: string) => {
      await tx.update(waTemplates).set({ status: 'draft', rejectionReason: `Einreichung fehlgeschlagen: ${reason}`, updatedAt: new Date() }).where(eq(waTemplates.id, tpl.id));
      return { failed: reason };
    };
    if (!wa) return fail('keine verbundene WhatsApp-Rufnummer');
    if (!wa.provider) return fail('WhatsApp-Live-Adapter ist nicht konfiguriert');
    const positional = toPositionalTemplate(tpl.body);
    const tenantName = await companyName(tx, tenantId);
    try {
      const res = await wa.provider.submitTemplate(wa.ctx, { name: tpl.name, language: tpl.language, category: tpl.category, body: positional.body, examples: positional.variables.map((v) => (v === 'unternehmen' && tenantName ? tenantName : (SAMPLE_VALUES[v] ?? v))) });
      await tx.update(waTemplates).set({ externalId: res.externalId, status: res.status, connectionId: wa.connectionId, rejectionReason: null, syncedAt: new Date(), updatedAt: new Date() }).where(eq(waTemplates.id, tpl.id));
      if (res.status === 'submitted') await enqueueJob(tx, 'setter.templateSync', { tenantId, payload: { templateId: tpl.id, attempt: 1 }, runAt: new Date(Date.now() + (wa.mode === 'sandbox' ? 2000 : 60_000)), singletonKey: `wa-tpl-sync:${tpl.id}` });
      return { submitted: res.externalId, status: res.status, mode: wa.mode };
    } catch (err) {
      if (err instanceof ExternalServiceError && err.retryable && !err.ambiguous) throw err;
      return fail(err instanceof Error ? err.message : 'unbekannter Fehler');
    }
  });
}

export async function syncTemplateJob(deps: CoreDeps, tenantId: string, templateId: string, attempt: number) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [tpl] = await tx.select().from(waTemplates).where(eq(waTemplates.id, templateId)).for('update');
    if (!tpl?.externalId) return { skipped: 'no_external_id' };
    const wa = await waConnection(deps, tx);
    if (!wa?.provider) return { skipped: 'no_connection' };
    const res = await wa.provider.fetchTemplateStatus(wa.ctx, { externalId: tpl.externalId });
    const changed = res.status !== tpl.status;
    await tx.update(waTemplates).set({ status: res.status, rejectionReason: res.reason, syncedAt: new Date(), updatedAt: new Date() }).where(eq(waTemplates.id, tpl.id));
    if (changed && res.status !== 'submitted') {
      const label = { approved: 'genehmigt', rejected: 'abgelehnt', paused: 'pausiert', disabled: 'deaktiviert' }[res.status as 'approved' | 'rejected' | 'paused' | 'disabled'];
      await notify(tx, { tenantId, type: res.status === 'approved' ? 'system' : 'integration_error', title: `WhatsApp-Vorlage „${tpl.name}“ ${label}`, body: res.reason ?? (wa.mode === 'sandbox' ? 'Testmodus – simulierte Plattformprüfung.' : ''), linkPath: '/leads/setter/automation', dedupeKey: `wa-tpl:${tpl.id}:${res.status}` });
    }
    if (res.status === 'submitted' && attempt < 30) {
      await enqueueJob(tx, 'setter.templateSync', { tenantId, payload: { templateId: tpl.id, attempt: attempt + 1 }, runAt: new Date(Date.now() + Math.min(3600_000, 60_000 * 2 ** Math.min(attempt, 6))), singletonKey: `wa-tpl-sync:${tpl.id}:${attempt + 1}` });
    }
    return { status: res.status };
  });
}

/** Ein Gespräch, an dem gerade niemand arbeitet, gilt nach 30 Tagen ohne Nachricht nicht als „offen“ im Sinne der Kennzahlen. */
export const OPEN_CONVERSATION_DAYS = 30;

/**
 * Periodische Absicherung (Zeitplan „setter-followups“, Systemrolle für den mandantenübergreifenden Lauf):
 * Nachrichten, die nach einem Abbruch im Zustand „wird gesendet“ hängen, werden als ungeklärt markiert –
 * sichtbar im Chat, ohne automatische Wiederholung (kein Doppelversand). Eine spätere Statusmeldung der
 * Plattform (Webhook) klärt sie auf.
 */
export async function setterMaintenance(deps: CoreDeps) {
  const stuck = await deps.db.system
    .update(messages)
    .set({ status: 'failed', error: 'Zustellstatus ungeklärt (Versand unterbrochen) – keine automatische Wiederholung. Bitte Chat prüfen.' })
    .where(and(eq(messages.status, 'sending'), sql`${messages.createdAt} < now() - interval '15 minutes'`))
    .returning({ id: messages.id });
  return { unclear: stuck.length };
}

registerJobHandlers((deps) => ({
  'setter.followups': async () => setterMaintenance(deps),
  'setter.leadReceived': async (job) => startSetterForLead(deps, String(job.tenantId), String(job.payload.leadId)),
  'setter.send': async (job) => {
    try {
      return await sendQueuedMessage(deps, String(job.tenantId), String(job.payload.messageId));
    } catch (err) {
      if (err instanceof SendRetry) throw new Error(err.message);
      throw err;
    }
  },
  'setter.reply': async (job) => processReply(deps, String(job.tenantId), String(job.payload.conversationId)),
  'setter.followup': async (job) => runFollowup(deps, String(job.tenantId), String(job.payload.conversationId), Number(job.payload.step), String(job.payload.since)),
  'setter.reminder': async (job) => sendReminder(deps, String(job.tenantId), String(job.payload.appointmentId)),
  'setter.templateSubmit': async (job) => submitTemplateJob(deps, String(job.tenantId), String(job.payload.templateId)),
  'setter.templateSync': async (job) => syncTemplateJob(deps, String(job.tenantId), String(job.payload.templateId), Number(job.payload.attempt ?? 1)),
}));

/** Mitglieder für die Zuweisung (Mitarbeiter-Auswahl). */
export async function assignableMembers(tx: Tx) {
  return tx.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(ne(memberships.role, 'viewer'));
}
