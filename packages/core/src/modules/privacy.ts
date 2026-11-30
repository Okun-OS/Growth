/**
 * Datenschutz & Lebenszyklus (SA39, LC25, LC28, LC39, WA39, U39):
 *  - Datenauskunft je Kontakt (Art. 15/20 DSGVO) als maschinenlesbares JSON. Protokolliert wird nur, dass und
 *    von wem eine Auskunft erstellt wurde – nie eine Kopie der Daten.
 *  - Zulässige Löschung: alle personenbezogenen Inhalte eines Kontakts in OKUN werden anonymisiert. Der
 *    Abrechnungsnachweis bleibt ohne Personenbezug erhalten (Lead-ID, Zeitpunkte, Quelle, Status). Daten in
 *    verbundenen Systemen (CRM, Kalender, Werbeplattformen, WhatsApp) werden als manuelle Nacharbeit ausgewiesen –
 *    OKUN behauptet keine Löschung, die es nicht selbst ausgeführt hat.
 *  - Aufbewahrungsfristen legt der Kunde als Verantwortlicher fest. Ohne Festlegung wird nichts automatisch gelöscht.
 *  - Lead-Anhänge (LC28): Upload, Ansicht und Entfernen mit Rollenprüfung; Entfernen löscht die Datei endgültig.
 * Keine pauschale DSGVO-Konformitätsgarantie: Fristen und Rechtsgrundlagen bestimmt der Kunde.
 */
import { and, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  aiMessages,
  appointments,
  assets,
  campaigns,
  contactConsents,
  contacts,
  conversations,
  externalRefs,
  integrationConnections,
  integrationLogs,
  knowledgeSourceSegments,
  knowledgeSources,
  leadAttachments,
  leadDisputes,
  leadEvents,
  leadNotes,
  leads,
  messages,
  notifications,
  privacyRequests,
  privacySettings,
  qcol,
  suppressionList,
  tenants,
  users,
  webhookDeliveries,
  withTenant,
  type Tx,
} from '@okun/db';
import { ERASURE_REASON_LABEL, ERASURE_REASONS, LEAD_SOURCE_LABEL, PIPELINE_STAGE_LABEL, QUALIFICATION_LABEL, RETENTION_MONTH_OPTIONS, type ErasureReason } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { defineAction, type ActionContext } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import { AppError, notFound, precondition } from '../errors.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { sniffMimeType } from '@okun/integrations';
import { storeUpload } from './assets.js';
import { INTEGRATION_CATALOG } from './integrations.js';
import { notify } from './notifications.js';

const ERASED = '[gelöscht]';
/** Höchstens so viele Kontakte je Mandant und Lauf (kurze Transaktionen; der Rest folgt im nächsten Lauf). */
const RETENTION_BATCH = 200;

const providerName = (p: string) => INTEGRATION_CATALOG.find((c) => c.provider === p)?.name ?? p;

/** Stark gekürzter Hinweis zur Wiedererkennung im Register – ohne vollständige Kontaktdaten. */
export function subjectHint(c: { email: string | null; phone: string | null; firstName: string; lastName: string }): string {
  if (c.email) {
    const [local = '', domain = ''] = c.email.split('@');
    const dot = domain.lastIndexOf('.');
    return `${local.slice(0, 1)}***@${domain.slice(0, 1)}***${dot > 0 ? domain.slice(dot) : ''}`;
  }
  if (c.phone) {
    const d = c.phone.replace(/\D/g, '');
    return `+${d.slice(0, 2)} *** ${d.slice(-2)}`;
  }
  const initials = `${c.firstName.slice(0, 1)}${c.lastName.slice(0, 1)}`.toUpperCase();
  return initials ? `Initialen ${initials}` : 'ohne Kontaktdaten';
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ersetzt bekannte Kontaktwerte (E-Mail, Telefon, vollständiger Name) in Freitexten. */
function makeRedactor(values: string[]) {
  const list = [...new Set(values.map((v) => v.trim()).filter((v) => v.length >= 5))].sort((a, b) => b.length - a.length);
  const re = list.length ? new RegExp(list.map(escapeRe).join('|'), 'gi') : null;
  return {
    values: list,
    text: (s: string) => (re ? s.replace(re, ERASED) : s),
    json: <T>(v: T): T => (re && v !== null && v !== undefined ? (JSON.parse(JSON.stringify(v).replace(re, ERASED)) as T) : v),
    matches: (col: SQL | Parameters<typeof ilike>[0]) => (list.length ? or(...list.map((v) => ilike(col as never, `%${escapeLike(v)}%`))) : undefined),
  };
}

// ---------------------------------------------------------------- Datenauskunft

/** Stellt alle in OKUN gespeicherten Daten zu einem Kontakt zusammen (ohne Protokollierung – siehe exportContactData). */
export async function contactDataExport(tx: Tx, contactId: string) {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c) throw notFound('Kontakt');
  const [tenant] = await tx.select({ name: tenants.name }).from(tenants);
  const contactIds = [c.id, ...(await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.mergedIntoId, c.id))).map((r) => r.id)];
  const ls = await tx
    .select({ l: leads, campaign: campaigns.name })
    .from(leads)
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(inArray(leads.contactId, contactIds))
    .orderBy(leads.submittedAt);
  const leadIds = ls.map((r) => r.l.id);
  const none = [] as never[];
  const notes = leadIds.length ? await tx.select().from(leadNotes).where(inArray(leadNotes.leadId, leadIds)).orderBy(leadNotes.createdAt) : none;
  const events = leadIds.length ? await tx.select().from(leadEvents).where(inArray(leadEvents.leadId, leadIds)).orderBy(leadEvents.occurredAt) : none;
  const appts = leadIds.length ? await tx.select().from(appointments).where(inArray(appointments.leadId, leadIds)).orderBy(appointments.startsAt) : none;
  const files = leadIds.length
    ? await tx.select({ name: assets.originalFilename, mimeType: assets.mimeType, sizeBytes: assets.sizeBytes, createdAt: leadAttachments.createdAt }).from(leadAttachments).innerJoin(assets, eq(assets.id, leadAttachments.assetId)).where(inArray(leadAttachments.leadId, leadIds))
    : [];
  const consents = await tx.select().from(contactConsents).where(inArray(contactConsents.contactId, contactIds)).orderBy(contactConsents.createdAt);
  const convs = await tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.isSimulation, false), or(inArray(conversations.contactId, contactIds), leadIds.length ? inArray(conversations.leadId, leadIds) : undefined)));
  const msgs = convs.length ? await tx.select().from(messages).where(inArray(messages.conversationId, convs.map((v) => v.id))).orderBy(messages.createdAt) : [];
  const values = [c.emailNormalized, c.phoneNormalized].filter((v): v is string => Boolean(v));
  const blocked = values.length ? await tx.select({ channel: suppressionList.channel, reason: suppressionList.reason, createdAt: suppressionList.createdAt }).from(suppressionList).where(inArray(suppressionList.valueNormalized, values)) : [];
  const refs = await tx
    .select({ provider: integrationConnections.provider, mode: integrationConnections.mode, objectType: externalRefs.objectType, externalId: externalRefs.externalId })
    .from(externalRefs)
    .innerJoin(integrationConnections, eq(integrationConnections.id, externalRefs.connectionId))
    .where(or(and(eq(externalRefs.objectType, 'contact'), inArray(externalRefs.localId, contactIds)), leadIds.length ? and(eq(externalRefs.objectType, 'deal'), inArray(externalRefs.localId, leadIds)) : undefined));
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  return {
    format: 'okun-growth/datenauskunft',
    version: 1,
    erstelltAm: new Date().toISOString(),
    verantwortlicher: tenant?.name ?? '',
    hinweis:
      'Diese Auskunft enthält alle in OKUN Growth zu dieser Person gespeicherten Daten. Daten in verbundenen Systemen (z. B. CRM, Kalender, Werbeplattformen, WhatsApp) sind dort separat zu prüfen.',
    geloeschtAm: iso(c.erasedAt),
    kontakt: { vorname: c.firstName, nachname: c.lastName, firma: c.company, position: c.jobTitle, email: c.email, telefon: c.phone, ort: c.city, land: c.country, schlagworte: c.tags, angelegtAm: iso(c.createdAt) },
    anfragen: ls.map(({ l, campaign }) => ({
      id: l.id,
      eingegangenAm: iso(l.submittedAt),
      quelle: LEAD_SOURCE_LABEL[l.source],
      kampagne: campaign ?? null,
      antworten: l.answers.map((a) => ({ frage: a.label, antwort: a.value })),
      einwilligungen: l.consent,
      kampagnenparameter: l.utm,
      klickKennungen: l.clickIds,
      phase: PIPELINE_STAGE_LABEL[l.pipelineStage],
      qualifizierung: QUALIFICATION_LABEL[l.qualificationStatus],
      score: l.score,
      bewertung: l.scoreDetails,
      naechsterSchritt: l.nextStep,
      umsatzCent: l.revenueCents,
      verlustgrund: l.lostReason,
      kontaktstopp: l.contactStop,
      archiviertAm: iso(l.archivedAt),
    })),
    einwilligungenJeKanal: consents.map((x) => ({ kanal: x.channel, status: x.status, quelle: x.source, umfang: x.scope, textversion: x.textVersion, nachweis: x.evidence, erteiltAm: iso(x.grantedAt), widerrufenAm: iso(x.revokedAt) })),
    notizen: notes.map((n) => ({ text: n.body, verfasstVon: n.authorType === 'ai' ? 'Growth AI' : 'Mitarbeiter:in', am: iso(n.createdAt) })),
    aktivitaeten: events.map((e) => ({ art: e.type, beschreibung: e.summary, am: iso(e.occurredAt) })),
    termine: appts.map((a) => ({ beginn: iso(a.startsAt), ende: iso(a.endsAt), zeitzone: a.timezone, status: a.status, gebuchtUeber: a.bookedBy })),
    dateien: files.map((f) => ({ name: f.name, typ: f.mimeType, groesseBytes: f.sizeBytes, hochgeladenAm: iso(f.createdAt), hinweis: 'Die Datei selbst kann im Lead Center heruntergeladen werden.' })),
    gespraeche: convs.map((v) => ({
      kanal: v.channel,
      begonnenAm: iso(v.createdAt),
      status: v.status,
      erfassteAngaben: v.collected,
      nachrichten: msgs.filter((m) => m.conversationId === v.id).map((m) => ({ richtung: m.direction === 'in' ? 'eingehend' : 'ausgehend', absender: m.author, text: m.body, status: m.status, am: iso(m.sentAt ?? m.createdAt) })),
    })),
    sperrvermerke: blocked.map((b) => ({ kanal: b.channel, grund: b.reason, seit: iso(b.createdAt) })),
    empfaenger: refs.map((r) => ({ system: providerName(r.provider), testverbindung: r.mode === 'sandbox', objekt: r.objectType === 'deal' ? 'Deal/Vorgang' : 'Kontakt', externeId: r.externalId })),
  };
}

/** Datenauskunft mit Nachweis im Register und Audit-Log (keine Kopie der Daten im Protokoll). */
export async function exportContactData(tx: Tx, tenantId: string, userId: string, leadId: string) {
  const [l] = await tx.select({ contactId: leads.contactId }).from(leads).where(eq(leads.id, leadId));
  if (!l) throw notFound('Lead');
  const data = await contactDataExport(tx, l.contactId);
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, l.contactId));
  const [req] = await tx
    .insert(privacyRequests)
    .values({ tenantId, kind: 'access', contactId: l.contactId, subjectHint: subjectHint(c!), requestedBy: userId, result: { counts: { anfragen: data.anfragen.length, nachrichten: data.gespraeche.reduce((n, g) => n + g.nachrichten.length, 0), notizen: data.notizen.length } } })
    .returning({ id: privacyRequests.id });
  await writeAudit(tx, { tenantId, actorType: 'user', actorId: userId, action: 'privacy.access_export', targetType: 'contact', targetId: l.contactId, changes: { requestId: req!.id, anfragen: data.anfragen.length } });
  return { data, requestId: req!.id };
}

// ---------------------------------------------------------------- Löschung (Anonymisierung)

export interface ErasureResult {
  contactId: string;
  leads: number;
  counts: Record<string, number>;
  manualFollowUps: { system: string; detail: string }[];
}

const KEEP_SUMMARY = new Set(['received', 'stage_changed', 'billing', 'crm_sync', 'assignment', 'contact_stop']);
const EVENT_LABEL: Record<string, string> = {
  duplicate_detected: 'Dublette erkannt',
  qualification_changed: 'Qualifizierung geändert',
  note: 'Notiz',
  message: 'Nachricht',
  appointment: 'Termin',
  ai_action: 'KI-Aktion',
  edited: 'Daten bearbeitet',
  file: 'Datei',
  privacy: 'Datenschutz',
};

/**
 * Anonymisiert einen Kontakt mit allen Anfragen. Läuft in der übergebenen Mandanten-Transaktion; Dateien werden
 * zuletzt aus dem Speicher entfernt (schlägt das fehl, holt der Bereinigungsjob es nach).
 */
export async function eraseContactData(
  deps: CoreDeps,
  tx: Tx,
  tenantId: string,
  contactId: string,
  opts: { actor: { type: 'user' | 'system'; id: string | null }; reason: ErasureReason | 'retention'; keepSuppression: boolean },
): Promise<ErasureResult> {
  const locked = await tx.execute(sql`select id from contacts where id = ${contactId} for update`);
  if (!locked.rows.length) throw notFound('Kontakt');
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c) throw notFound('Kontakt');
  if (c.erasedAt) throw precondition('Die Daten dieses Kontakts wurden bereits gelöscht.');
  const related = await tx.select().from(contacts).where(and(eq(contacts.mergedIntoId, contactId), isNull(contacts.erasedAt)));
  const all = [c, ...related];
  const contactIds = all.map((x) => x.id);
  const ls = await tx.select().from(leads).where(inArray(leads.contactId, contactIds));
  const leadIds = ls.map((l) => l.id);
  if (leadIds.length) {
    const open = await tx.select({ id: leadDisputes.id }).from(leadDisputes).where(and(inArray(leadDisputes.leadId, leadIds), inArray(leadDisputes.status, ['open', 'in_review'])));
    if (open.length) throw precondition('Für diesen Kontakt läuft eine Reklamation. Die Löschung ist nach der Entscheidung möglich – bis dahin dient der Datensatz als Nachweis.');
  }
  const now = new Date();
  const hint = subjectHint(c);
  const redact = makeRedactor(
    all.flatMap((x) => [x.email ?? '', x.emailNormalized ?? '', x.phone ?? '', x.phoneNormalized ?? '', x.phoneNormalized?.replace(/^\+/, '') ?? '', x.firstName && x.lastName ? `${x.firstName} ${x.lastName}` : '']),
  );
  const counts: Record<string, number> = { leads: leadIds.length };
  const followUps: { system: string; detail: string }[] = [];
  let storageKeys: { id: string; key: string }[] = [];

  // Sperrvermerk: nur normalisierte Telefonnummer/E-Mail, damit die Person nicht erneut angesprochen wird
  const phones = [...new Set(all.map((x) => x.phoneNormalized).filter((v): v is string => Boolean(v)))];
  const emails = [...new Set(all.map((x) => x.emailNormalized).filter((v): v is string => Boolean(v)))];
  if (opts.keepSuppression) {
    for (const p of phones) await tx.insert(suppressionList).values({ tenantId, channel: 'whatsapp', valueNormalized: p, reason: 'legal' }).onConflictDoNothing();
    for (const e of emails) await tx.insert(suppressionList).values({ tenantId, channel: 'email', valueNormalized: e, reason: 'legal' }).onConflictDoNothing();
  } else if (phones.length || emails.length) {
    await tx.delete(suppressionList).where(inArray(suppressionList.valueNormalized, [...phones, ...emails]));
  }

  // Gespräche und Nachrichten
  const convs = await tx
    .select({ id: conversations.id, connectionId: conversations.connectionId, isSimulation: conversations.isSimulation })
    .from(conversations)
    .where(or(inArray(conversations.contactId, contactIds), leadIds.length ? inArray(conversations.leadId, leadIds) : undefined));
  const convIds = convs.map((v) => v.id);
  if (convIds.length) {
    const cancelled = await tx.update(messages).set({ status: 'cancelled', blockReason: 'Kontakt gelöscht' }).where(and(inArray(messages.conversationId, convIds), eq(messages.status, 'queued'))).returning({ id: messages.id });
    const scrubbed = await tx.update(messages).set({ body: ERASED, templateParams: null, meta: {}, error: null }).where(inArray(messages.conversationId, convIds)).returning({ id: messages.id });
    await tx
      .update(conversations)
      .set({ lastMessagePreview: '', collected: {}, offeredSlots: [], status: 'closed', aiState: 'stopped', optOutAt: sql`coalesce(${conversations.optOutAt}, now())`, handoverReason: null, unreadCount: 0 })
      .where(inArray(conversations.id, convIds));
    counts.messages = scrubbed.length;
    counts.cancelledMessages = cancelled.length;
    const live = convs.filter((v) => !v.isSimulation && v.connectionId);
    if (live.length) {
      const conns = await tx.select({ id: integrationConnections.id, mode: integrationConnections.mode }).from(integrationConnections).where(inArray(integrationConnections.id, live.map((v) => v.connectionId!)));
      if (conns.some((x) => x.mode !== 'sandbox')) followUps.push({ system: 'WhatsApp', detail: 'Nachrichten bleiben auf den Geräten der Beteiligten und ggf. bei Meta gespeichert; OKUN kann sie dort nicht löschen.' });
    }
  }

  if (leadIds.length) {
    // Notizen, Anhänge
    counts.notes = (await tx.delete(leadNotes).where(inArray(leadNotes.leadId, leadIds)).returning({ id: leadNotes.id })).length;
    const files = await tx.select({ id: leadAttachments.id, assetId: leadAttachments.assetId }).from(leadAttachments).where(inArray(leadAttachments.leadId, leadIds));
    if (files.length) {
      await tx.delete(leadAttachments).where(inArray(leadAttachments.id, files.map((f) => f.id)));
      storageKeys = await tx.update(assets).set({ archivedAt: now, purgeAt: now, originalFilename: ERASED }).where(inArray(assets.id, files.map((f) => f.assetId))).returning({ id: assets.id, key: assets.storageKey });
    }
    counts.files = files.length;

    // Aktivitäten: Inhalte entfernen, generische Einträge (Status, Abrechnung) bleiben nachvollziehbar
    const evs = await tx.select({ id: leadEvents.id, type: leadEvents.type }).from(leadEvents).where(inArray(leadEvents.leadId, leadIds));
    for (const e of evs) {
      await tx
        .update(leadEvents)
        .set(KEEP_SUMMARY.has(e.type) ? { payload: {} } : { summary: `${EVENT_LABEL[e.type] ?? 'Aktivität'} (Inhalt gelöscht)`, payload: {} })
        .where(eq(leadEvents.id, e.id));
    }
    counts.activities = evs.length;

    // Termine: künftige in OKUN absagen; externe Kalendereinträge bleiben → Nacharbeit
    const appts = await tx.select().from(appointments).where(inArray(appointments.leadId, leadIds));
    const future = appts.filter((a) => a.status === 'confirmed' && a.startsAt > now);
    if (future.length) await tx.update(appointments).set({ status: 'cancelled', cancelledAt: now }).where(inArray(appointments.id, future.map((a) => a.id)));
    counts.cancelledAppointments = future.length;
    const calendarProviders = [...new Set(appts.filter((a) => a.externalEventId && !['manual', 'sandbox'].includes(a.provider)).map((a) => a.provider))];
    for (const p of calendarProviders) followUps.push({ system: providerName(p), detail: 'Kalendereinträge zu diesem Kontakt bitte im Kalender selbst löschen.' });

    // Abgeschlossene Reklamationen: Freitexte bereinigen (Entscheidung bleibt erhalten)
    const disputes = await tx.select({ id: leadDisputes.id, description: leadDisputes.description, evidence: leadDisputes.evidence, decisionReason: leadDisputes.decisionReason }).from(leadDisputes).where(inArray(leadDisputes.leadId, leadIds));
    for (const d of disputes) {
      await tx
        .update(leadDisputes)
        .set({ description: redact.text(d.description), evidence: d.evidence.map((x) => ({ kind: x.kind, value: ERASED })), decisionReason: d.decisionReason ? redact.text(d.decisionReason) : null })
        .where(eq(leadDisputes.id, d.id));
    }

    // Benachrichtigungen zu diesen Leads/Gesprächen
    const links = [...leadIds.map((id) => `/leads?lead=${id}`)];
    const noteConds = [inArray(notifications.linkPath, links), ...convIds.map((id) => sql`${notifications.linkPath} like ${`/leads/setter?c=${id}%`}`)];
    counts.notifications = (await tx.delete(notifications).where(or(...noteConds)).returning({ id: notifications.id })).length;

    // Ausstehende oder fehlgeschlagene Webhook-Zustellungen mit diesen Leads
    const whConds = leadIds.map((id) => sql`${webhookDeliveries.payload}::text like ${`%${id}%`}`);
    counts.webhookPayloads = (
      await tx
        .update(webhookDeliveries)
        .set({ payload: null, status: sql`case when ${webhookDeliveries.status} = 'pending' then 'failed' else ${webhookDeliveries.status} end`, lastError: 'Nutzdaten wegen Löschung des Kontakts entfernt' })
        .where(and(isNotNull(webhookDeliveries.payload), or(...whConds)))
        .returning({ id: webhookDeliveries.id })
    ).length;

    // Integrationsprotokolle zu diesen Leads
    const logs = await tx
      .select({ id: integrationLogs.id, message: integrationLogs.message })
      .from(integrationLogs)
      .where(or(inArray(integrationLogs.refId, leadIds), redact.matches(integrationLogs.message)));
    for (const g of logs) {
      const next = redact.text(g.message);
      if (next !== g.message) await tx.update(integrationLogs).set({ message: next }).where(eq(integrationLogs.id, g.id));
    }

    // Anfragen anonymisieren; Abrechnungsnachweis (billing_lead_records) bleibt unverändert ohne Personenbezug
    await tx
      .update(leads)
      .set({ answers: [], consent: {}, clickIds: {}, scoreDetails: [], nextStep: null, lostReason: null, favorite: false, contactStop: true, archivedAt: sql`coalesce(${leads.archivedAt}, now())`, erasedAt: now })
      .where(inArray(leads.id, leadIds));
    for (const id of leadIds) {
      await tx.insert(leadEvents).values({ tenantId, leadId: id, type: 'privacy', actorType: opts.actor.type, actorId: opts.actor.id, summary: `Personenbezogene Daten gelöscht – ${ERASURE_REASON_LABEL[opts.reason]}` });
    }
  }

  // Einwilligungen: Nachweise entfernen, Status widerrufen (Zeitpunkte bleiben als Nachweis der Rechtmäßigkeit)
  await tx.update(contactConsents).set({ evidence: {}, status: 'revoked', revokedAt: sql`coalesce(${contactConsents.revokedAt}, now())` }).where(inArray(contactConsents.contactId, contactIds));

  // Growth-AI-Verläufe: bekannte Kontaktwerte ersetzen (Freitexte und Werkzeugergebnisse)
  const aiConds = [redact.matches(aiMessages.content), redact.matches(sql`${aiMessages.providerBlocks}::text`)].filter(Boolean) as SQL[];
  if (aiConds.length) {
    const rows = await tx.select({ id: aiMessages.id, content: aiMessages.content, providerBlocks: aiMessages.providerBlocks }).from(aiMessages).where(or(...aiConds));
    for (const r of rows) await tx.update(aiMessages).set({ content: redact.text(r.content), providerBlocks: redact.json(r.providerBlocks) }).where(eq(aiMessages.id, r.id));
    counts.aiMessages = rows.length;
  }

  // Externe Systeme: OKUN löscht dort nicht automatisch – ausdrücklich ausweisen
  const refs = await tx
    .select({ provider: integrationConnections.provider, mode: integrationConnections.mode })
    .from(externalRefs)
    .innerJoin(integrationConnections, eq(integrationConnections.id, externalRefs.connectionId))
    .where(or(and(eq(externalRefs.objectType, 'contact'), inArray(externalRefs.localId, contactIds)), leadIds.length ? and(eq(externalRefs.objectType, 'deal'), inArray(externalRefs.localId, leadIds)) : undefined));
  for (const p of [...new Set(refs.filter((r) => r.mode !== 'sandbox').map((r) => r.provider))]) followUps.push({ system: providerName(p), detail: 'Der übertragene Kontakt bzw. Deal muss im CRM separat gelöscht werden.' });
  const platforms = [...new Set(ls.filter((l) => !l.isTest && (l.platform === 'meta' || l.platform === 'google')).map((l) => l.platform))];
  for (const p of platforms) followUps.push({ system: p === 'meta' ? 'Meta' : 'Google Ads', detail: 'Die Plattform speichert Leadformular-Eintragungen eigenständig. Prüfe die Löschung im Werbekonto.' });

  // Kontakt anonymisieren
  await tx
    .update(contacts)
    .set({ firstName: '', lastName: '', company: '', jobTitle: '', email: null, emailNormalized: null, phone: null, phoneNormalized: null, city: '', country: '', tags: [], erasedAt: now })
    .where(inArray(contacts.id, contactIds));

  await writeAudit(tx, {
    tenantId,
    actorType: opts.actor.type,
    actorId: opts.actor.id,
    action: 'privacy.erasure',
    targetType: 'contact',
    targetId: contactId,
    changes: { reason: opts.reason, keepSuppression: opts.keepSuppression, counts, manualFollowUps: followUps.map((f) => f.system) },
  });
  if (opts.reason !== 'retention') {
    await tx.insert(privacyRequests).values({ tenantId, kind: 'erasure', trigger: 'manual', contactId, subjectHint: hint, reason: opts.reason, requestedBy: opts.actor.id, result: { counts, manualFollowUps: followUps } });
  }

  // Dateien zuletzt endgültig entfernen; Fehler holt der Bereinigungsjob nach (purgeAt ist gesetzt)
  for (const f of storageKeys) {
    try {
      await deps.storage.delete(f.key);
      await tx.update(assets).set({ storageKey: `purged/${f.id}` }).where(eq(assets.id, f.id));
    } catch (err) {
      deps.log.warn('Datei konnte nicht sofort gelöscht werden – Bereinigungsjob holt es nach', { assetId: f.id, error: String(err) });
    }
  }
  return { contactId, leads: leadIds.length, counts, manualFollowUps: followUps };
}

export const eraseContact = defineAction({
  name: 'privacy.eraseContact',
  title: 'Personenbezogene Daten löschen',
  description: 'Löscht (anonymisiert) alle personenbezogenen Daten eines Kontakts in OKUN. Nicht durch Growth AI ausführbar.',
  input: z.object({ leadId: z.uuid(), reason: z.enum(ERASURE_REASONS), keepSuppression: z.boolean().default(true), confirm: z.literal(true) }),
  permission: 'privacy:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [l] = await ctx.tx.select({ contactId: leads.contactId }).from(leads).where(eq(leads.id, input.leadId));
    if (!l) throw notFound('Lead');
    const res = await eraseContactData(ctx.deps, ctx.tx, ctx.tenantId, l.contactId, { actor: { type: 'user', id: ctx.actor.userId }, reason: input.reason, keepSuppression: input.keepSuppression });
    const follow = res.manualFollowUps.length ? ` Bitte prüfe zusätzlich: ${res.manualFollowUps.map((f) => f.system).join(', ')}.` : '';
    return { data: res, summary: `Personenbezogene Daten gelöscht (${res.leads} Anfrage${res.leads === 1 ? '' : 'n'}).${follow}`, object: { type: 'lead', id: input.leadId, linkPath: '/settings/privacy' } };
  },
});

// ---------------------------------------------------------------- Aufbewahrungsfristen

const monthsField = z.union([z.null(), z.number().int().refine((v) => (RETENTION_MONTH_OPTIONS as readonly number[]).includes(v), 'Bitte wähle eine der angebotenen Fristen.')]);
export const privacySettingsInput = z.object({
  leadRetentionMonths: monthsField,
  excludeCustomers: z.boolean(),
  messageRetentionMonths: monthsField,
  importRetentionMonths: monthsField,
});
export type PrivacySettingsInput = z.infer<typeof privacySettingsInput>;

const monthsAgo = (m: number) => {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - m);
  return d;
};

/** Kontakte, deren gesamte Aktivität älter als die Frist ist (ohne offene Reklamation, optional ohne Kunden). */
async function eligibleContacts(tx: Tx, months: number, excludeCustomers: boolean, limit: number): Promise<string[]> {
  const cutoff = monthsAgo(months);
  const rows = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        isNull(contacts.erasedAt),
        isNull(contacts.mergedIntoId),
        sql`exists (select 1 from leads l where l.contact_id = ${qcol(contacts.id)})`,
        sql`not exists (
          select 1 from leads l where l.contact_id = ${qcol(contacts.id)} and (
            l.received_at >= ${cutoff} or l.updated_at >= ${cutoff}
            ${excludeCustomers ? sql`or l.pipeline_stage = 'customer' or l.won_at is not null` : sql``}
            or exists (select 1 from lead_events e where e.lead_id = l.id and e.occurred_at >= ${cutoff})
            or exists (select 1 from lead_disputes d where d.lead_id = l.id and d.status in ('open','in_review'))
            or exists (select 1 from appointments a where a.lead_id = l.id and a.starts_at >= ${cutoff})
          )
        )`,
        sql`not exists (select 1 from conversations v join messages m on m.conversation_id = v.id where v.contact_id = ${qcol(contacts.id)} and m.created_at >= ${cutoff})`,
      ),
    )
    .limit(limit);
  return rows.map((r) => r.id);
}

async function countMessageBodies(tx: Tx, months: number) {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(lt(messages.createdAt, monthsAgo(months)), eq(messages.isSimulation, false), sql`${messages.body} not like '[%]'`));
  return r?.n ?? 0;
}

/** Archivierte Importquellen, deren Rohtexte oder Originaldatei noch gespeichert sind. */
async function archivedImports(tx: Tx, months: number) {
  return tx
    .select({ id: knowledgeSources.id, assetId: knowledgeSources.assetId })
    .from(knowledgeSources)
    .where(
      and(
        isNotNull(knowledgeSources.archivedAt),
        lt(knowledgeSources.archivedAt, monthsAgo(months)),
        sql`(exists (select 1 from knowledge_source_segments s where s.source_id = ${qcol(knowledgeSources.id)}) or exists (select 1 from assets a where a.id = ${qcol(knowledgeSources.assetId)} and a.purge_at is null))`,
      ),
    );
}

export async function privacyOverview(tx: Tx) {
  const [s] = await tx.select().from(privacySettings);
  const requests = await tx
    .select({ id: privacyRequests.id, kind: privacyRequests.kind, trigger: privacyRequests.trigger, subjectHint: privacyRequests.subjectHint, reason: privacyRequests.reason, status: privacyRequests.status, result: privacyRequests.result, createdAt: privacyRequests.createdAt, requestedBy: sql<string | null>`(select u.display_name from users u where u.id = ${qcol(privacyRequests.requestedBy)})` })
    .from(privacyRequests)
    .orderBy(desc(privacyRequests.createdAt))
    .limit(100);
  const [erased] = await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(isNotNull(contacts.erasedAt));
  return {
    settings: {
      leadRetentionMonths: s?.leadRetentionMonths ?? null,
      excludeCustomers: s?.excludeCustomers ?? true,
      messageRetentionMonths: s?.messageRetentionMonths ?? null,
      importRetentionMonths: s?.importRetentionMonths ?? null,
      lastRunAt: s?.lastRunAt ?? null,
      lastRunResult: s?.lastRunResult ?? null,
      updatedAt: s?.updatedAt ?? null,
    },
    requests,
    erasedContacts: erased?.n ?? 0,
  };
}

/** Vorschau: wie viele Datensätze wären bei diesen Fristen heute betroffen (kein Schreibzugriff). */
export async function retentionPreview(tx: Tx, input: PrivacySettingsInput) {
  const contactsAffected = input.leadRetentionMonths ? (await eligibleContacts(tx, input.leadRetentionMonths, input.excludeCustomers, 10_000)).length : 0;
  const messageBodies = input.messageRetentionMonths ? await countMessageBodies(tx, input.messageRetentionMonths) : 0;
  const importSources = input.importRetentionMonths ? (await archivedImports(tx, input.importRetentionMonths)).length : 0;
  return { contacts: contactsAffected, messageBodies, importSources, capped: contactsAffected >= 10_000 };
}

export const savePrivacySettings = defineAction({
  name: 'privacy.saveSettings',
  title: 'Aufbewahrungsfristen speichern',
  description: 'Legt fest, nach welcher Frist OKUN personenbezogene Daten automatisch löscht. Nicht durch Growth AI ausführbar.',
  input: privacySettingsInput,
  permission: 'privacy:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const values = { ...input, updatedBy: ctx.actor.userId, updatedAt: new Date() };
    await ctx.tx.insert(privacySettings).values({ tenantId: ctx.tenantId, ...values }).onConflictDoUpdate({ target: privacySettings.tenantId, set: values });
    const active = [input.leadRetentionMonths, input.messageRetentionMonths, input.importRetentionMonths].filter(Boolean).length;
    return { data: input, summary: active ? `Aufbewahrungsfristen gespeichert – der tägliche Lauf wendet sie ab sofort an` : 'Keine Fristen festgelegt – es wird nichts automatisch gelöscht', object: { type: 'privacy_settings', id: ctx.tenantId, linkPath: '/settings/privacy' } };
  },
});

/** Wendet die Fristen eines Mandanten an (Worker; begrenzte Stapel je Lauf). */
export async function applyRetention(deps: CoreDeps, tenantId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [s] = await tx.select().from(privacySettings);
    const result = { contacts: 0, messageBodies: 0, importSources: 0, skipped: 0 };
    if (!s) return result;
    if (s.leadRetentionMonths) {
      for (const id of await eligibleContacts(tx, s.leadRetentionMonths, s.excludeCustomers, RETENTION_BATCH)) {
        try {
          await tx.transaction(async (sp) => {
            await eraseContactData(deps, sp as unknown as Tx, tenantId, id, { actor: { type: 'system', id: null }, reason: 'retention', keepSuppression: true });
          });
          result.contacts++;
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          result.skipped++;
        }
      }
    }
    if (s.messageRetentionMonths) {
      const cutoff = monthsAgo(s.messageRetentionMonths);
      const done = await tx
        .update(messages)
        .set({ body: '[nach Ablauf der Aufbewahrungsfrist entfernt]', templateParams: null, meta: {} })
        .where(and(lt(messages.createdAt, cutoff), eq(messages.isSimulation, false), sql`${messages.body} not like '[%]'`))
        .returning({ id: messages.id });
      await tx.update(conversations).set({ lastMessagePreview: '' }).where(and(lt(conversations.lastMessageAt, cutoff), sql`${conversations.lastMessagePreview} <> ''`));
      result.messageBodies = done.length;
    }
    if (s.importRetentionMonths) {
      const srcs = await archivedImports(tx, s.importRetentionMonths);
      for (const src of srcs) {
        await tx.delete(knowledgeSourceSegments).where(eq(knowledgeSourceSegments.sourceId, src.id));
        if (src.assetId) await tx.update(assets).set({ purgeAt: new Date(), archivedAt: sql`coalesce(${assets.archivedAt}, now())` }).where(and(eq(assets.id, src.assetId), isNull(assets.purgeAt)));
      }
      result.importSources = srcs.length;
    }
    const total = result.contacts + result.messageBodies + result.importSources;
    await tx.update(privacySettings).set({ lastRunAt: new Date(), lastRunResult: result }).where(eq(privacySettings.tenantId, tenantId));
    if (total) {
      await tx.insert(privacyRequests).values({ tenantId, kind: 'erasure', trigger: 'retention', reason: 'retention', result: { counts: result } });
      await writeAudit(tx, { tenantId, actorType: 'system', action: 'privacy.retention_run', targetType: 'privacy_settings', targetId: tenantId, changes: result });
      await notify(tx, {
        tenantId,
        type: 'system',
        title: 'Aufbewahrungsfristen angewendet',
        body: [result.contacts ? `${result.contacts} Kontakt(e) anonymisiert` : '', result.messageBodies ? `${result.messageBodies} Nachrichteninhalt(e) entfernt` : '', result.importSources ? `${result.importSources} archivierte Importquelle(n) bereinigt` : ''].filter(Boolean).join(' · '),
        linkPath: '/settings/privacy',
        dedupeKey: `privacy-retention:${new Date().toISOString().slice(0, 10)}`,
        email: false,
      });
    }
    return result;
  });
}

registerJobHandlers((deps) => ({
  'privacy.retention': async () => {
    const list = await deps.db.system
      .select({ tenantId: privacySettings.tenantId })
      .from(privacySettings)
      .innerJoin(tenants, eq(tenants.id, privacySettings.tenantId))
      .where(and(or(isNotNull(privacySettings.leadRetentionMonths), isNotNull(privacySettings.messageRetentionMonths), isNotNull(privacySettings.importRetentionMonths)), inArray(tenants.status, ['active', 'suspended'])));
    const totals = { tenants: list.length, contacts: 0, messageBodies: 0, importSources: 0 };
    for (const t of list) {
      const r = await applyRetention(deps, t.tenantId);
      totals.contacts += r.contacts;
      totals.messageBodies += r.messageBodies;
      totals.importSources += r.importSources;
    }
    return totals;
  },
}));

// ---------------------------------------------------------------- Lead-Anhänge (LC28)

const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain'];
const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;

/** Speichert einen Lead-Anhang: nur erlaubte Typen (Magic Bytes), Größenlimit, Prüfung auf Schadsoftware. */
export async function storeLeadAttachment(deps: CoreDeps, scope: { tenantId: string; userId: string }, input: { buffer: Buffer; filename: string; declaredMime: string }) {
  if (!input.buffer.length) throw new AppError('validation', 'Die Datei ist leer.');
  let mime = sniffMimeType(input.buffer);
  if (!mime && input.declaredMime === 'text/plain' && !input.buffer.subarray(0, 4096).includes(0)) mime = 'text/plain';
  if (!mime || !ATTACHMENT_TYPES.includes(mime)) throw new AppError('validation', 'Als Anhang erlaubt sind PDF, PNG, JPG, WebP und TXT.');
  if (input.buffer.length > ATTACHMENT_MAX_BYTES) throw new AppError('validation', 'Die Datei ist zu groß (max. 15 MB).');
  let clean = false;
  if (deps.external.scanner) {
    const res = await deps.external.scanner.scan(input.buffer);
    if (!res.clean) throw new AppError('validation', 'Die Datei wurde wegen Verdacht auf Schadsoftware abgelehnt.');
    clean = true;
  } else if (deps.config.isProduction && !mime.startsWith('image/')) {
    throw new AppError('not_configured', 'Dokumente können erst angehängt werden, wenn die Prüfung auf Schadsoftware eingerichtet ist.');
  }
  const row = await storeUpload(deps, scope, { buffer: input.buffer, filename: input.filename, declaredMime: mime, purpose: 'lead_attachment' });
  if (clean) await withTenant(deps.db.app, scope, (tx) => tx.update(assets).set({ scanStatus: 'clean' }).where(eq(assets.id, row.id)));
  return row;
}

async function loadActiveLead(ctx: ActionContext, leadId: string) {
  const [l] = await ctx.tx.select({ id: leads.id, erasedAt: leads.erasedAt }).from(leads).where(eq(leads.id, leadId));
  if (!l) throw notFound('Lead');
  if (l.erasedAt) throw precondition('Die personenbezogenen Daten dieses Leads wurden gelöscht.');
  return l;
}

export const attachLeadFile = defineAction({
  name: 'lead.attachFile',
  title: 'Datei an Lead anhängen',
  description: 'Hängt eine zuvor hochgeladene Datei (Zweck „lead_attachment“) an einen Lead.',
  input: z.object({ leadId: z.uuid(), assetId: z.uuid() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await loadActiveLead(ctx, input.leadId);
    const [a] = await ctx.tx.select().from(assets).where(eq(assets.id, input.assetId));
    if (!a || a.purpose !== 'lead_attachment' || a.archivedAt) throw notFound('Datei');
    const [dup] = await ctx.tx.select({ id: leadAttachments.id }).from(leadAttachments).where(eq(leadAttachments.assetId, a.id));
    if (dup) throw precondition('Diese Datei ist bereits angehängt.');
    const [row] = await ctx.tx.insert(leadAttachments).values({ tenantId: ctx.tenantId, leadId: input.leadId, assetId: a.id, uploadedBy: ctx.actor.userId }).returning();
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: input.leadId, type: 'file', actorType: 'user', actorId: ctx.actor.userId, summary: `Datei angehängt: ${a.originalFilename}`, payload: { attachmentId: row!.id } });
    return { data: { attachmentId: row!.id }, summary: `„${a.originalFilename}“ angehängt`, object: { type: 'lead', id: input.leadId, linkPath: `/leads?lead=${input.leadId}` } };
  },
});

export const removeLeadFile = defineAction({
  name: 'lead.removeFile',
  title: 'Anhang entfernen',
  description: 'Entfernt einen Anhang vom Lead und löscht die Datei endgültig.',
  input: z.object({ attachmentId: z.uuid() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [att] = await ctx.tx.select().from(leadAttachments).where(eq(leadAttachments.id, input.attachmentId));
    if (!att) throw notFound('Anhang');
    const [a] = await ctx.tx.select().from(assets).where(eq(assets.id, att.assetId));
    await ctx.tx.delete(leadAttachments).where(eq(leadAttachments.id, att.id));
    if (a) await ctx.tx.update(assets).set({ archivedAt: new Date(), purgeAt: new Date() }).where(eq(assets.id, a.id));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: att.leadId, type: 'file', actorType: 'user', actorId: ctx.actor.userId, summary: 'Anhang entfernt' });
    return { data: { attachmentId: att.id }, summary: 'Anhang entfernt – die Datei wird endgültig gelöscht', object: { type: 'lead', id: att.leadId, linkPath: `/leads?lead=${att.leadId}` } };
  },
});

export const privacyActions = [eraseContact, savePrivacySettings, attachLeadFile, removeLeadFile];
