/**
 * Lead Center (LC01–LC40) und zentraler Lead-Eingang (LC33, F31, I26).
 * Alle Quellen nutzen ingestLead(): Webhooks (Meta/Google), OKUN-Formulare/Landingpages,
 * manuelle Erfassung, CSV-Import und Testleads. Wiederholte Ereignisse erzeugen keine zweite Anfrage.
 */
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  assets,
  leadAttachments,
  appointments,
  billingLeadRecords,
  billingSettings,
  campaignPlatforms,
  campaigns,
  integrationConnections,
  contactConsents,
  contacts,
  conversations,
  leadCenterSettings,
  leadDisputes,
  leadEvents,
  leadNotes,
  leads,
  memberships,
  suppressionList,
  tariffContracts,
  users,
  messages,
  type LeadAnswer,
  type LeadConsent,
  type Tx,
  qcol,
} from '@okun/db';
import { PIPELINE_STAGES, QUALIFICATION_STATUSES, type ConversionPath, type LeadPlatform, type LeadSource, type PipelineStage, type QualificationStatus, type Tariff } from '@okun/shared';
import { defineAction, type ActionContext, CONTACT_PERSONAL_FIELDS } from '../actions/framework.js';
import { AppError, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { decideBilling, normalizeEmail, normalizePhone } from './billing-rules.js';
import { notify } from './notifications.js';
import { writeAudit } from '../audit.js';
import { emitWebhookEvent, leadPayload } from './api-access.js';

/** Kennung in utm_campaign, die OKUN Growth an Ziel-URLs verwalteter Anzeigen anhängt. */
export function trackingCampaignTag(campaignId: string) {
  return `okun-${campaignId.slice(0, 8).toLowerCase()}`;
}

export interface LeadIngestInput {
  platform: LeadPlatform;
  source: LeadSource;
  conversionPath?: ConversionPath | null;
  campaignId?: string | null;
  adId?: string | null;
  externalAdId?: string | null;
  formId?: string | null;
  formVersionId?: string | null;
  pageId?: string | null;
  pageVersionId?: string | null;
  externalLeadId?: string | null;
  externalEventId?: string | null;
  submittedAt: Date;
  contact: { firstName?: string; lastName?: string; fullName?: string; email?: string | null; phone?: string | null; company?: string; jobTitle?: string; city?: string };
  answers?: LeadAnswer[];
  consent?: LeadConsent;
  utm?: Record<string, string>;
  clickIds?: { fbclid?: string; gclid?: string; wbraid?: string; gbraid?: string };
  isTest?: boolean;
  spamSignals?: string[];
  score?: { points: number; threshold: number; details: { criterion: string; points: number }[] } | null;
  /** Ergebnis der Formularlogik (Endseite „qualifiziert“/„nicht qualifiziert“) */
  qualification?: 'qualified' | 'not_qualified' | null;
}

export interface LeadIngestResult {
  leadId: string;
  contactId: string;
  created: boolean;
  duplicateOfLeadId: string | null;
  billingStatus: string | null;
}

function splitName(fullName?: string): { first: string; last: string } {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] ?? '', last: '' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1]! };
}

async function activeTariffAt(tx: Tx, at: Date): Promise<{ tariff: Tariff | 'none'; contractId: string | null }> {
  const [c] = await tx
    .select()
    .from(tariffContracts)
    .where(and(inArray(tariffContracts.status, ['active', 'ended']), lte(tariffContracts.effectiveFrom, at), or(isNull(tariffContracts.effectiveTo), gt(tariffContracts.effectiveTo, at))))
    .limit(1);
  return c ? { tariff: c.tariff, contractId: c.id } : { tariff: 'none', contractId: null };
}

/** Akteur für Lead-Aktivitäten: Mensch, KI, System oder Integration (API-Schlüssel). */
export function eventActor(actor: { type: string }): 'user' | 'ai' | 'system' | 'integration' {
  return actor.type === 'ai' ? 'ai' : actor.type === 'integration' ? 'integration' : actor.type === 'system' ? 'system' : 'user';
}

/** Rundlauf-Zuweisung unter Zeilensperre; überspringt inaktive Mitglieder und Betrachter. */
async function autoAssign(tx: Tx, tenantId: string, leadId: string, hasCampaign: boolean) {
  const [cfg] = await tx.select().from(leadCenterSettings).where(eq(leadCenterSettings.tenantId, tenantId)).for('update');
  const a = cfg?.assignment;
  if (!a?.enabled || !a.userIds.length || (a.onlyCampaignLeads && !hasCampaign)) return;
  const active = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.status, 'active'), inArray(memberships.userId, a.userIds), sql`${memberships.role} <> 'viewer'`));
  const eligible = a.userIds.filter((u) => active.some((m) => m.userId === u));
  if (!eligible.length) return;
  const userId = eligible[a.cursor % eligible.length]!;
  await tx.update(leadCenterSettings).set({ assignment: { ...a, cursor: (a.cursor + 1) % 1_000_000 }, updatedAt: new Date() }).where(eq(leadCenterSettings.tenantId, tenantId));
  await tx.update(leads).set({ assigneeUserId: userId }).where(eq(leads.id, leadId));
  await tx.insert(leadEvents).values({ tenantId, leadId, type: 'assignment', actorType: 'system', summary: 'Automatisch zugewiesen (Rundlauf)', payload: { userId } });
  await notify(tx, { tenantId, userId, type: 'lead_new', title: 'Dir wurde ein neuer Lead zugewiesen', linkPath: `/leads?lead=${leadId}`, dedupeKey: `assign:${leadId}`, email: false });
}

/**
 * Zentraler Lead-Eingang. Muss innerhalb einer Mandantentransaktion (withTenant) laufen.
 */
export async function ingestLead(tx: Tx, tenantId: string, input: LeadIngestInput): Promise<LeadIngestResult> {
  // 1) Ereignis-Idempotenz (Webhook-Retry, Reconciliation)
  if (input.externalEventId || input.externalLeadId) {
    const [existing] = await tx
      .select({ id: leads.id, contactId: leads.contactId, dup: leads.duplicateOfLeadId })
      .from(leads)
      .where(
        or(
          input.externalEventId ? eq(leads.externalEventId, input.externalEventId) : undefined,
          input.externalLeadId ? and(eq(leads.platform, input.platform), eq(leads.externalLeadId, input.externalLeadId)) : undefined,
        ),
      )
      .limit(1);
    if (existing) {
      const [rec] = await tx.select({ status: billingLeadRecords.status }).from(billingLeadRecords).where(eq(billingLeadRecords.leadId, existing.id));
      return { leadId: existing.id, contactId: existing.contactId, created: false, duplicateOfLeadId: existing.dup, billingStatus: rec?.status ?? null };
    }
  }

  // 2) Kontakt normalisieren und Identität finden (LC34)
  const names = input.contact.fullName && !input.contact.firstName && !input.contact.lastName ? splitName(input.contact.fullName) : { first: input.contact.firstName ?? '', last: input.contact.lastName ?? '' };
  const emailNorm = normalizeEmail(input.contact.email);
  const phone = normalizePhone(input.contact.phone);
  const matchers: SQL[] = [];
  if (emailNorm) matchers.push(eq(contacts.emailNormalized, emailNorm));
  if (phone.e164) matchers.push(eq(contacts.phoneNormalized, phone.e164));
  let contact = matchers.length ? (await tx.select().from(contacts).where(and(isNull(contacts.mergedIntoId), or(...matchers))).orderBy(asc(contacts.createdAt)).limit(1))[0] : undefined;
  if (!contact) {
    [contact] = await tx
      .insert(contacts)
      .values({
        tenantId,
        firstName: names.first.slice(0, 120),
        lastName: names.last.slice(0, 120),
        company: (input.contact.company ?? '').slice(0, 200),
        jobTitle: (input.contact.jobTitle ?? '').slice(0, 200),
        email: input.contact.email?.trim() || null,
        emailNormalized: emailNorm,
        phone: input.contact.phone?.trim() || null,
        phoneNormalized: phone.e164,
        city: (input.contact.city ?? '').slice(0, 120),
      })
      .returning();
  } else {
    // Fehlende Felder ergänzen, vorhandene nicht still überschreiben
    await tx
      .update(contacts)
      .set({
        firstName: contact.firstName || names.first,
        lastName: contact.lastName || names.last,
        company: contact.company || input.contact.company || '',
        jobTitle: contact.jobTitle || input.contact.jobTitle || '',
        email: contact.email ?? (input.contact.email?.trim() || null),
        emailNormalized: contact.emailNormalized ?? emailNorm,
        phone: contact.phone ?? (input.contact.phone?.trim() || null),
        phoneNormalized: contact.phoneNormalized ?? phone.e164,
        updatedAt: new Date(),
      })
      .where(eq(contacts.id, contact.id));
  }
  const c = contact!;

  // 3) Dublette (parametrisierbare Frist, B05)
  const [settings] = await tx.select().from(billingSettings).where(eq(billingSettings.tenantId, tenantId));
  const windowDays = settings?.duplicateWindowDays ?? null;
  let duplicateOf: string | null = null;
  if (!input.isTest) {
    const [prev] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          eq(leads.contactId, c.id),
          eq(leads.isTest, false),
          isNull(leads.duplicateOfLeadId),
          windowDays ? gt(leads.submittedAt, new Date(input.submittedAt.getTime() - windowDays * 86400_000)) : undefined,
        ),
      )
      .orderBy(asc(leads.submittedAt))
      .limit(1);
    duplicateOf = prev?.id ?? null;
  }

  // 4) Kampagne prüfen (nur eigene Kampagnen – RLS)
  let campaignManaged = false;
  let campaignId = input.campaignId ?? null;
  let adId = input.adId ?? null;
  if (campaignId) {
    const [camp] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, campaignId));
    if (!camp) campaignId = null;
    else {
      // „Über OKUN Growth verwaltete Anzeige“ = über eine Live-Verbindung veröffentlichte Plattformkampagne.
      // Testveröffentlichungen (Sandbox) begründen nie eine Abrechnung.
      const [live] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(campaignPlatforms)
        .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
        .where(and(eq(campaignPlatforms.campaignId, campaignId), isNotNull(campaignPlatforms.externalCampaignId), eq(integrationConnections.mode, 'live')));
      campaignManaged = (live?.n ?? 0) > 0;
    }
  }
  // Anzeigen-ID nur übernehmen, wenn sie zu dieser Kampagne gehört (keine fremden Zuordnungen)
  let adPublished = false;
  if (adId) {
    const [ad] = campaignId ? await tx.select({ id: ads.id, publishedRevision: ads.publishedRevision }).from(ads).where(and(eq(ads.id, adId), eq(ads.campaignId, campaignId))) : [];
    if (!ad) adId = null;
    else adPublished = ad.publishedRevision !== null;
  }

  // 5) Qualifizierung (getrennt von Abrechnung)
  // Regelbasierte Endseite (Formularlogik) hat Vorrang vor der reinen Punkteschwelle
  const qualification = input.qualification ?? (input.score ? (input.score.points >= input.score.threshold ? 'qualified' : 'not_qualified') : 'unknown');

  const [lead] = await tx
    .insert(leads)
    .values({
      tenantId,
      contactId: c.id,
      campaignId,
      adId,
      platform: input.platform,
      source: input.source,
      conversionPath: input.conversionPath ?? null,
      formId: input.formId ?? null,
      formVersionId: input.formVersionId ?? null,
      pageId: input.pageId ?? null,
      pageVersionId: input.pageVersionId ?? null,
      externalLeadId: input.externalLeadId ?? null,
      externalEventId: input.externalEventId ?? null,
      externalAdId: input.externalAdId ?? null,
      answers: input.answers ?? [],
      consent: input.consent ?? {},
      submittedAt: input.submittedAt,
      isTest: input.isTest ?? false,
      utm: input.utm ?? {},
      clickIds: input.clickIds ?? {},
      qualificationStatus: qualification,
      score: input.score?.points ?? null,
      scoreDetails: (input.score?.details ?? []).map((d) => ({ ...d, source: 'form' as const })),
      duplicateOfLeadId: duplicateOf,
    })
    .returning();
  const l = lead!;

  await tx.insert(leadEvents).values({
    tenantId,
    leadId: l.id,
    type: 'received',
    actorType: input.source === 'manual' || input.source === 'import' ? 'user' : 'integration',
    summary: `Lead eingegangen (${input.source}${input.isTest ? ', Testlead' : ''})`,
    payload: { platform: input.platform, source: input.source, campaignId },
  });
  if (duplicateOf) {
    await tx.insert(leadEvents).values({ tenantId, leadId: l.id, type: 'duplicate_detected', actorType: 'system', summary: 'Dublette erkannt – Kontakt hat bereits eine gültige Eintragung', payload: { duplicateOf } });
  }

  // 6) Einwilligungen (WA39): WhatsApp-Opt-in getrennt dokumentieren
  if (input.consent?.whatsapp?.granted) {
    await tx.insert(contactConsents).values({
      tenantId,
      contactId: c.id,
      channel: 'whatsapp',
      status: 'granted',
      source: input.consent.whatsapp.source,
      scope: input.consent.whatsapp.scope,
      textVersion: input.consent.whatsapp.text.slice(0, 500),
      grantedAt: new Date(input.consent.whatsapp.at),
      evidence: { leadId: l.id, form: input.formVersionId ?? null, page: input.pageVersionId ?? null },
    });
  }

  // 7) Abrechnungsnachweis – genau einer je Lead (unique), nie erneut bei Retry
  const tariff = await activeTariffAt(tx, input.submittedAt);
  const decision = decideBilling(
    {
      source: input.source,
      campaignId,
      campaignManaged,
      // Nachweis der Anzeigenherkunft: native Plattformformulare, veröffentlichte Anzeige (oa-Parameter bzw.
      // Plattform-Anzeigen-ID), Klick-ID der Plattform oder die OKUN-Kampagnenkennung in utm_campaign.
      // Eine frei setzbare utm_source allein genügt nicht (offene Regel: docs/OFFENE_PUNKTE.md).
      attributionEvidence:
        input.source === 'meta_form' ||
        input.source === 'google_form' ||
        adPublished ||
        Boolean(input.externalAdId) ||
        Object.values(input.clickIds ?? {}).some(Boolean) ||
        Boolean(campaignId && input.utm?.utm_campaign?.toLowerCase().startsWith(trackingCampaignTag(campaignId))),
      isTest: input.isTest ?? false,
      duplicateOfLeadId: duplicateOf,
      contact: { firstName: c.firstName || names.first, lastName: c.lastName || names.last, email: input.contact.email ?? null, phone: input.contact.phone ?? null },
      spamSignals: input.spamSignals ?? [],
    },
    { requiredContactFields: settings?.requiredContactFields ?? [['email'], ['phone']], requireName: settings?.requireName ?? true },
    tariff.tariff,
  );
  const periodKey = input.submittedAt.toISOString().slice(0, 7);
  const [record] = await tx
    .insert(billingLeadRecords)
    .values({
      tenantId,
      leadId: l.id,
      campaignId,
      adId,
      platform: input.platform,
      source: input.source,
      enteredAt: input.submittedAt,
      tariffContractId: tariff.contractId,
      tariffAtEntry: tariff.tariff,
      status: decision.status,
      exclusionReason: decision.exclusionReason,
      priceCents: decision.priceCents,
      validation: decision.validation,
      rulesVersion: settings?.rulesVersion ?? 'vorschlag-2026-11',
      periodKey,
    })
    .onConflictDoNothing()
    .returning({ id: billingLeadRecords.id });
  if (record && decision.status === 'billable' && tariff.tariff === 'performance') {
    await enqueueJob(tx, 'billing.reportLead', { tenantId, payload: { recordId: record.id }, singletonKey: `billing:${record.id}` });
  }

  // 8) Automatische Zuweisung im Rundlauf (LC12) – nicht für Test-, Dubletten- oder Importleads
  if (!input.isTest && !duplicateOf && input.platform !== 'import') {
    await autoAssign(tx, tenantId, l.id, Boolean(campaignId));
  }

  // 9) Benachrichtigung, Setter und CRM anstoßen
  if (!input.isTest) {
    const who = `${c.firstName || names.first} ${c.lastName || names.last}`.trim() || c.email || 'Neuer Kontakt';
    await notify(tx, { tenantId, type: 'lead_new', title: `Neuer Lead: ${who}`, body: duplicateOf ? 'Dublette eines bestehenden Kontakts' : '', linkPath: `/leads?lead=${l.id}`, dedupeKey: `lead:${l.id}`, email: false });
  }
  await enqueueJob(tx, 'setter.leadReceived', { tenantId, payload: { leadId: l.id }, singletonKey: `setter-lead:${l.id}` });
  const payload = await leadPayload(tx, l.id);
  if (payload) await emitWebhookEvent(tx, tenantId, 'lead.created', payload);
  await enqueueJob(tx, 'crm.syncLead', { tenantId, payload: { leadId: l.id }, singletonKey: `crm-lead:${l.id}`, runAt: new Date(Date.now() + 5_000) });

  return { leadId: l.id, contactId: c.id, created: true, duplicateOfLeadId: duplicateOf, billingStatus: decision.status };
}

// ---------------------------------------------------------------- Aktionen

const contactInput = z.object({
  firstName: z.string().trim().max(120).default(''),
  lastName: z.string().trim().max(120).default(''),
  email: z.string().trim().max(254).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  company: z.string().trim().max(200).default(''),
  jobTitle: z.string().trim().max(200).default(''),
  city: z.string().trim().max(120).default(''),
});

async function loadLead(tx: Tx, id: string) {
  const [l] = await tx.select().from(leads).where(eq(leads.id, id));
  if (!l) throw notFound('Lead');
  return l;
}

/** Nach einer Löschung (Anonymisierung) sind keine personenbezogenen Ergänzungen mehr möglich. */
function assertNotErased(l: { erasedAt: Date | null }) {
  if (l.erasedAt) throw precondition('Die personenbezogenen Daten dieses Leads wurden gelöscht. Bearbeiten ist nicht mehr möglich.');
}

export const createManualLead = defineAction({
  name: 'lead.createManual',
  title: 'Lead manuell anlegen',
  description: 'Erfasst einen Kontakt bzw. eine Anfrage manuell (z. B. Telefonanfrage). Manuelle Leads werden nicht automatisch abgerechnet.',
  input: contactInput.extend({ campaignId: z.string().uuid().nullable().optional(), note: z.string().trim().max(4000).optional(), isTest: z.boolean().default(false) }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: [...CONTACT_PERSONAL_FIELDS, 'note'],
  async handler(ctx, input) {
    if (!input.email && !input.phone && !input.firstName && !input.lastName) throw new AppError('validation', 'Bitte gib mindestens Name, E-Mail oder Telefon an.');
    const res = await ingestLead(ctx.tx, ctx.tenantId, {
      platform: 'manual',
      source: 'manual',
      campaignId: input.campaignId ?? null,
      submittedAt: new Date(),
      contact: input,
      isTest: input.isTest,
    });
    if (input.note) await ctx.tx.insert(leadNotes).values({ tenantId: ctx.tenantId, leadId: res.leadId, body: input.note, authorId: ctx.actor.userId, authorType: ctx.actor.type === 'ai' ? 'ai' : 'user' });
    return { data: res, summary: `Lead angelegt${res.duplicateOfLeadId ? ' (als Dublette eines bestehenden Kontakts erkannt)' : ''}`, object: { type: 'lead', id: res.leadId, linkPath: `/leads?lead=${res.leadId}` } };
  },
});

export const createTestLead = defineAction({
  name: 'lead.createTestLead',
  title: 'Testlead erzeugen',
  description: 'Erzeugt einen als Test markierten Lead für eine Kampagne (prüft Lead-Erfassung, CRM und Setter). Testleads werden nie abgerechnet und lösen keine externen Nachrichten aus.',
  input: z.object({ campaignId: z.string().uuid(), withWhatsappOptIn: z.boolean().default(false) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const stamp = Date.now().toString(36);
    const res = await ingestLead(ctx.tx, ctx.tenantId, {
      platform: 'okun',
      source: 'okun_form',
      campaignId: input.campaignId,
      submittedAt: new Date(),
      contact: { firstName: 'Test', lastName: `Lead ${stamp}`, email: `test+${stamp}@example.invalid`, phone: null, company: 'Testfirma' },
      answers: [{ key: 'test', label: 'Testeintrag', value: 'ja' }],
      consent: input.withWhatsappOptIn ? { whatsapp: { granted: true, at: new Date().toISOString(), source: 'testlead', scope: 'Test', text: 'Testeinwilligung' } } : {},
      isTest: true,
    });
    return { data: res, summary: 'Testlead erzeugt (nicht abrechenbar, keine externen Nachrichten)', object: { type: 'lead', id: res.leadId, linkPath: `/leads?lead=${res.leadId}` } };
  },
});

const importRow = z.object({
  firstName: z.string().max(120).optional(),
  lastName: z.string().max(120).optional(),
  fullName: z.string().max(240).optional(),
  email: z.string().max(254).optional(),
  phone: z.string().max(40).optional(),
  company: z.string().max(200).optional(),
  jobTitle: z.string().max(200).optional(),
  city: z.string().max(120).optional(),
  submittedAt: z.string().max(40).optional(),
});

export const importLeads = defineAction({
  name: 'lead.import',
  title: 'Leads importieren',
  description: 'Importiert Kontakte aus einer CSV (bereits zugeordnete Spalten). Dubletten werden erkannt; Importe werden nicht automatisch abgerechnet.',
  input: z.object({ rows: z.array(importRow).min(1).max(1000), campaignId: z.string().uuid().nullable().optional(), sourceLabel: z.string().max(120).default('CSV-Import') }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  personalData: ['rows'],
  async handler(ctx, input) {
    const errors: { row: number; message: string }[] = [];
    let created = 0;
    let duplicates = 0;
    for (const [i, row] of input.rows.entries()) {
      if (!row.email && !row.phone) {
        errors.push({ row: i + 1, message: 'Weder E-Mail noch Telefon' });
        continue;
      }
      const submittedAt = row.submittedAt && !Number.isNaN(Date.parse(row.submittedAt)) ? new Date(row.submittedAt) : new Date();
      const res = await ingestLead(ctx.tx, ctx.tenantId, {
        platform: 'import',
        source: 'import',
        campaignId: input.campaignId ?? null,
        submittedAt,
        contact: { ...row, email: row.email ?? null, phone: row.phone ?? null },
      });
      if (res.created) created++;
      if (res.duplicateOfLeadId) duplicates++;
    }
    return { data: { created, duplicates, errors }, summary: `${created} Leads importiert, ${duplicates} Dubletten erkannt, ${errors.length} Zeilen übersprungen` };
  },
});

export const updateLead = defineAction({
  name: 'lead.update',
  title: 'Lead bearbeiten',
  description: 'Ändert Kontaktdaten und Tags eines Leads.',
  input: contactInput.partial().extend({ leadId: z.string().uuid(), tags: z.array(z.string().trim().max(40)).max(20).optional() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: CONTACT_PERSONAL_FIELDS,
  async handler(ctx, input) {
    const l = await loadLead(ctx.tx, input.leadId);
    assertNotErased(l);
    const { leadId, tags, ...fields } = input;
    const set: Record<string, unknown> = { ...fields, updatedAt: new Date() };
    if (fields.email !== undefined) set.emailNormalized = normalizeEmail(fields.email);
    if (fields.phone !== undefined) set.phoneNormalized = normalizePhone(fields.phone).e164;
    if (tags) set.tags = tags;
    await ctx.tx.update(contacts).set(set).where(eq(contacts.id, l.contactId));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId, type: 'edited', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: 'Kontaktdaten bearbeitet', payload: { fields: Object.keys(fields) } });
    return { data: { leadId }, summary: 'Lead gespeichert', object: { type: 'lead', id: leadId, linkPath: `/leads?lead=${leadId}` } };
  },
});

export const setLeadStage = defineAction({
  name: 'lead.setStage',
  title: 'Pipeline-Status ändern',
  description: 'Verschiebt einen Lead in eine Pipeline-Stufe (Neu, In Qualifizierung, Qualifiziert, Termin, Angebot, Kunde, Verloren). Bucht keinen Termin und sendet keine Nachricht.',
  input: z.object({ leadId: z.string().uuid(), stage: z.enum(PIPELINE_STAGES), lostReason: z.string().trim().max(300).optional(), revenueCents: z.number().int().min(0).max(1_000_000_000).optional() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const l = await loadLead(ctx.tx, input.leadId);
    if (input.stage === 'lost' && !input.lostReason) throw new AppError('validation', 'Bitte gib einen Grund für „Verloren“ an.');
    const set: Partial<typeof leads.$inferInsert> = { pipelineStage: input.stage, updatedAt: new Date() };
    if (input.stage === 'lost') set.lostReason = input.lostReason ?? null;
    if (input.stage === 'customer') {
      set.wonAt = l.wonAt ?? new Date();
      set.revenueSource = 'manual';
      if (input.revenueCents !== undefined) {
        set.revenueCents = input.revenueCents;
        set.revenueCurrency = 'EUR';
      }
    } else if (l.pipelineStage === 'customer') {
      set.wonAt = null;
    }
    await ctx.tx.update(leads).set(set).where(eq(leads.id, l.id));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: l.id, type: 'stage_changed', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: `Status: ${l.pipelineStage} → ${input.stage}`, payload: { from: l.pipelineStage, to: input.stage } });
    await enqueueJob(ctx.tx, 'crm.syncLead', { tenantId: ctx.tenantId, payload: { leadId: l.id }, singletonKey: `crm-lead:${l.id}`, runAt: new Date(Date.now() + 5_000) });
    const payload = await leadPayload(ctx.tx, l.id);
    if (payload) await emitWebhookEvent(ctx.tx, ctx.tenantId, 'lead.updated', { ...payload, change: { stage: { from: l.pipelineStage, to: input.stage } } });
    return { data: { leadId: l.id, stage: input.stage }, summary: `Lead in „${input.stage}“ verschoben`, object: { type: 'lead', id: l.id, linkPath: `/leads?lead=${l.id}` } };
  },
});

export const setLeadQualification = defineAction({
  name: 'lead.setQualification',
  title: 'Qualifizierung korrigieren',
  description: 'Setzt Qualifizierungsstatus und optional Score manuell (protokolliert). Beeinflusst nie die Abrechnung.',
  input: z.object({ leadId: z.string().uuid(), status: z.enum(QUALIFICATION_STATUSES), score: z.number().int().min(0).max(100).nullable().optional(), reason: z.string().trim().max(500) }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: ['reason'],
  async handler(ctx, input) {
    const l = await loadLead(ctx.tx, input.leadId);
    const details = [...l.scoreDetails, { criterion: `Manuelle Korrektur: ${input.reason}`, points: 0, source: (ctx.actor.type === 'ai' ? 'ai' : 'manual') as 'ai' | 'manual', hypothesis: ctx.actor.type === 'ai' }];
    await ctx.tx.update(leads).set({ qualificationStatus: input.status, score: input.score === undefined ? l.score : input.score, scoreDetails: details, updatedAt: new Date() }).where(eq(leads.id, l.id));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: l.id, type: 'qualification_changed', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: `Qualifizierung: ${l.qualificationStatus} → ${input.status}`, payload: { reason: input.reason } });
    const payload = await leadPayload(ctx.tx, l.id);
    if (payload) await emitWebhookEvent(ctx.tx, ctx.tenantId, 'lead.updated', { ...payload, change: { qualificationStatus: { from: l.qualificationStatus, to: input.status } } });
    return { data: { leadId: l.id }, summary: 'Qualifizierung aktualisiert (Abrechnung unverändert)' };
  },
});

export const assignLead = defineAction({
  name: 'lead.assign',
  title: 'Lead zuweisen',
  description: 'Weist einen Lead einem Teammitglied zu.',
  input: z.object({ leadId: z.string().uuid(), userId: z.string().uuid().nullable() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const l = await loadLead(ctx.tx, input.leadId);
    if (input.userId) {
      const [u] = await ctx.tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId));
      if (!u) throw notFound('Teammitglied');
    }
    await ctx.tx.update(leads).set({ assigneeUserId: input.userId, updatedAt: new Date() }).where(eq(leads.id, l.id));
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: l.id, type: 'assignment', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: input.userId ? 'Zuständigkeit zugewiesen' : 'Zuständigkeit entfernt', payload: { userId: input.userId } });
    return { data: { leadId: l.id }, summary: 'Zuständigkeit gespeichert' };
  },
});

export const addLeadNote = defineAction({
  name: 'lead.addNote',
  title: 'Notiz hinzufügen',
  description: 'Fügt eine Notiz zum Lead hinzu.',
  input: z.object({ leadId: z.string().uuid(), body: z.string().trim().min(1).max(8000) }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  personalData: ['body'],
  async handler(ctx, input) {
    assertNotErased(await loadLead(ctx.tx, input.leadId));
    const [n] = await ctx.tx.insert(leadNotes).values({ tenantId: ctx.tenantId, leadId: input.leadId, body: input.body, authorId: ctx.actor.userId, authorType: ctx.actor.type === 'ai' ? 'ai' : 'user' }).returning();
    await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId: input.leadId, type: 'note', actorType: eventActor(ctx.actor), actorId: ctx.actor.userId, summary: 'Notiz hinzugefügt', payload: { noteId: n!.id } });
    return { data: n!, summary: 'Notiz gespeichert', object: { type: 'lead', id: input.leadId, linkPath: `/leads?lead=${input.leadId}` } };
  },
});

export const setLeadFavorite = defineAction({
  name: 'lead.setFavorite',
  title: 'Lead als Favorit markieren',
  description: 'Markiert oder entfernt einen Lead als Favorit.',
  input: z.object({ leadId: z.string().uuid(), favorite: z.boolean() }),
  permission: 'lead:read',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await ctx.tx.update(leads).set({ favorite: input.favorite }).where(eq(leads.id, input.leadId));
    return { data: input, summary: input.favorite ? 'Als Favorit markiert' : 'Favorit entfernt' };
  },
});

/** Kontaktstopp sofort anwenden: Sperrliste, Einwilligung widerrufen, geplante Nachrichten stoppen (LC25, WA21). */
export async function applyContactStop(ctx: Pick<ActionContext, 'tx' | 'tenantId' | 'actor'>, leadId: string, reason: 'opt_out' | 'manual') {
  const l = await loadLead(ctx.tx, leadId);
  const [c] = await ctx.tx.select().from(contacts).where(eq(contacts.id, l.contactId));
  await ctx.tx.update(leads).set({ contactStop: true, updatedAt: new Date() }).where(eq(leads.contactId, l.contactId));
  if (c?.phoneNormalized) {
    await ctx.tx.insert(suppressionList).values({ tenantId: ctx.tenantId, channel: 'whatsapp', valueNormalized: c.phoneNormalized, reason }).onConflictDoNothing();
  }
  if (c?.emailNormalized) {
    await ctx.tx.insert(suppressionList).values({ tenantId: ctx.tenantId, channel: 'email', valueNormalized: c.emailNormalized, reason }).onConflictDoNothing();
  }
  await ctx.tx.update(contactConsents).set({ status: 'revoked', revokedAt: new Date() }).where(and(eq(contactConsents.contactId, l.contactId), eq(contactConsents.status, 'granted')));
  const convs = await ctx.tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.contactId, l.contactId));
  if (convs.length) {
    const ids = convs.map((x) => x.id);
    await ctx.tx.update(conversations).set({ aiState: 'stopped', optOutAt: new Date(), updatedAt: new Date() }).where(inArray(conversations.id, ids));
    await ctx.tx
      .update(messages)
      .set({ status: 'cancelled', blockReason: 'Kontaktstopp' })
      .where(and(inArray(messages.conversationId, ids), eq(messages.status, 'queued')));
  }
  await ctx.tx.insert(leadEvents).values({ tenantId: ctx.tenantId, leadId, type: 'contact_stop', actorType: ctx.actor.type === 'ai' ? 'ai' : ctx.actor.type === 'system' ? 'system' : 'user', actorId: ctx.actor.userId, summary: reason === 'opt_out' ? 'Opt-out: keine weitere Kontaktaufnahme' : 'Kontaktstopp gesetzt', payload: { reason } });
  return l;
}

export const setContactStop = defineAction({
  name: 'lead.setContactStop',
  title: 'Kontaktstopp setzen',
  description: 'Stoppt sofort jede weitere Kontaktaufnahme (WhatsApp, E-Mail) für diesen Kontakt; geplante Nachrichten werden storniert.',
  input: z.object({ leadId: z.string().uuid() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    await applyContactStop(ctx, input.leadId, 'manual');
    return { data: { leadId: input.leadId }, summary: 'Kontaktstopp aktiv – keine weiteren Nachrichten an diesen Kontakt', object: { type: 'lead', id: input.leadId, linkPath: `/leads?lead=${input.leadId}` } };
  },
});

export const archiveLead = defineAction({
  name: 'lead.archive',
  title: 'Lead archivieren',
  description: 'Archiviert einen Lead (Historie und Abrechnungsnachweis bleiben erhalten).',
  input: z.object({ leadId: z.string().uuid() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await ctx.tx.update(leads).set({ archivedAt: new Date() }).where(eq(leads.id, input.leadId));
    return { data: input, summary: 'Lead archiviert' };
  },
});

export const disputeLead = defineAction({
  name: 'lead.dispute',
  title: 'Lead reklamieren',
  description: 'Meldet einen abgerechneten Lead zur Prüfung (nur Dublette, unvollständige Pflichtkontakte, nachweislich falsche Daten, Spam/Bot oder Testeintrag – nicht wegen fehlenden Vertriebserfolgs).',
  input: z.object({
    leadId: z.string().uuid(),
    reason: z.enum(['duplicate', 'incomplete_contact', 'invalid_data', 'spam', 'bot', 'test']),
    description: z.string().trim().min(10).max(2000),
    evidence: z.array(z.object({ kind: z.string().max(60), value: z.string().max(500) })).max(10).default([]),
  }),
  permission: 'billing:read',
  effect: 'internal',
  aiExposed: false,
  personalData: ['description', 'evidence'],
  async handler(ctx, input) {
    const [rec] = await ctx.tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, input.leadId));
    if (!rec) throw notFound('Abrechnungsnachweis');
    if (rec.status !== 'billable') throw precondition('Nur abrechenbare Leads können reklamiert werden.');
    const [settings] = await ctx.tx.select().from(billingSettings).where(eq(billingSettings.tenantId, ctx.tenantId));
    if (settings?.disputeWindowDays && Date.now() - rec.enteredAt.getTime() > settings.disputeWindowDays * 86400_000) {
      throw precondition(`Die Reklamationsfrist von ${settings.disputeWindowDays} Tagen ist abgelaufen.`);
    }
    const [d] = await ctx.tx
      .insert(leadDisputes)
      .values({ tenantId: ctx.tenantId, leadId: input.leadId, recordId: rec.id, reason: input.reason, description: input.description, evidence: input.evidence, createdBy: ctx.actor.userId })
      .onConflictDoNothing()
      .returning();
    if (!d) throw precondition('Für diesen Lead läuft bereits eine Reklamation.');
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'billing.dispute_opened', targetType: 'billing_record', targetId: rec.id, changes: { reason: input.reason } });
    return { data: d, summary: 'Reklamation eingereicht – die Entscheidung wird nachvollziehbar protokolliert' };
  },
});

// ---------------------------------------------------------------- Abfragen

export interface LeadFilters {
  stage?: PipelineStage;
  platform?: LeadPlatform;
  source?: LeadSource;
  conversionPath?: ConversionPath;
  campaignId?: string;
  q?: string;
  from?: string;
  to?: string;
  tz?: string;
  appointments?: 'booked' | 'qualified_booked';
  customers?: boolean;
  favorite?: boolean;
  qualification?: QualificationStatus;
  assigneeUserId?: string;
  includeTests?: boolean;
  sort?: 'newest' | 'oldest' | 'score' | 'name';
  page?: number;
  pageSize?: number;
}

function leadConditions(f: LeadFilters, opts: { ignoreStage?: boolean } = {}): SQL | undefined {
  const tz = f.tz ?? 'Europe/Berlin';
  const parts: (SQL | undefined)[] = [
    isNull(leads.archivedAt),
    f.includeTests ? undefined : eq(leads.isTest, false),
    !opts.ignoreStage && f.stage ? eq(leads.pipelineStage, f.stage) : undefined,
    f.platform ? eq(leads.platform, f.platform) : undefined,
    f.source ? eq(leads.source, f.source) : undefined,
    f.conversionPath ? eq(leads.conversionPath, f.conversionPath) : undefined,
    f.campaignId ? eq(leads.campaignId, f.campaignId) : undefined,
    f.favorite ? eq(leads.favorite, true) : undefined,
    f.qualification ? eq(leads.qualificationStatus, f.qualification) : undefined,
    f.assigneeUserId ? eq(leads.assigneeUserId, f.assigneeUserId) : undefined,
    f.from ? sql`(${leads.submittedAt} at time zone ${tz})::date >= ${f.from}::date` : undefined,
    f.to ? sql`(${leads.submittedAt} at time zone ${tz})::date <= ${f.to}::date` : undefined,
    f.customers ? isNotNull(leads.wonAt) : undefined,
    f.appointments
      ? sql`exists (select 1 from appointments a where a.lead_id = ${qcol(leads.id)} and a.status in ('confirmed','completed','no_show') ${f.appointments === 'qualified_booked' ? sql`and a.qualified` : sql``})`
      : undefined,
    f.q
      ? or(
          ilike(contacts.firstName, `%${f.q}%`),
          ilike(contacts.lastName, `%${f.q}%`),
          ilike(contacts.company, `%${f.q}%`),
          ilike(contacts.emailNormalized, `%${f.q.toLowerCase()}%`),
          ilike(contacts.phoneNormalized, `%${f.q.replace(/\s/g, '')}%`),
        )
      : undefined,
  ];
  return and(...parts);
}

export async function listLeads(tx: Tx, f: LeadFilters) {
  const pageSize = Math.min(100, f.pageSize ?? 25);
  const page = Math.max(1, f.page ?? 1);
  const order =
    f.sort === 'oldest' ? asc(leads.submittedAt) : f.sort === 'score' ? sql`${leads.score} desc nulls last` : f.sort === 'name' ? asc(contacts.lastName) : desc(leads.submittedAt);
  const rows = await tx
    .select({
      id: leads.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      company: contacts.company,
      jobTitle: contacts.jobTitle,
      email: contacts.email,
      phone: contacts.phone,
      campaignId: leads.campaignId,
      campaignName: campaigns.name,
      platform: leads.platform,
      source: leads.source,
      conversionPath: leads.conversionPath,
      stage: leads.pipelineStage,
      qualification: leads.qualificationStatus,
      score: leads.score,
      submittedAt: leads.submittedAt,
      favorite: leads.favorite,
      isTest: leads.isTest,
      duplicateOfLeadId: leads.duplicateOfLeadId,
      contactStop: leads.contactStop,
      erasedAt: leads.erasedAt,
      billingStatus: billingLeadRecords.status,
      assigneeUserId: leads.assigneeUserId,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .leftJoin(billingLeadRecords, eq(billingLeadRecords.leadId, leads.id))
    .where(leadConditions(f))
    .orderBy(order)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [total] = await tx.select({ n: sql<number>`count(*)::int` }).from(leads).innerJoin(contacts, eq(contacts.id, leads.contactId)).where(leadConditions(f));
  // Disjunkte Stufenbestände im aktuellen Filterkontext (LC16, LC18)
  const stageCounts = await tx
    .select({ stage: leads.pipelineStage, n: sql<number>`count(*)::int` })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(leadConditions(f, { ignoreStage: true }))
    .groupBy(leads.pipelineStage);
  const sourceCounts = await tx
    .select({ platform: leads.platform, n: sql<number>`count(*)::int` })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(leadConditions({ ...f, platform: undefined }, { ignoreStage: false }))
    .groupBy(leads.platform);
  return {
    items: rows,
    total: total?.n ?? 0,
    page,
    pageSize,
    stageCounts: Object.fromEntries(PIPELINE_STAGES.map((s) => [s, stageCounts.find((x) => x.stage === s)?.n ?? 0])),
    sourceCounts: Object.fromEntries(sourceCounts.map((s) => [s.platform, s.n])),
  };
}

/** Anhänge eines Leads (LC28) – Datei selbst über /api/assets/:id mit Rollenprüfung. */
export async function leadAttachmentList(tx: Tx, leadId: string) {
  return tx
    .select({ id: leadAttachments.id, assetId: assets.id, name: assets.originalFilename, mimeType: assets.mimeType, sizeBytes: assets.sizeBytes, scanStatus: assets.scanStatus, createdAt: leadAttachments.createdAt, uploadedBy: users.displayName })
    .from(leadAttachments)
    .innerJoin(assets, eq(assets.id, leadAttachments.assetId))
    .leftJoin(users, eq(users.id, leadAttachments.uploadedBy))
    .where(eq(leadAttachments.leadId, leadId))
    .orderBy(desc(leadAttachments.createdAt));
}

export async function getLeadDetail(tx: Tx, id: string) {
  const l = await loadLead(tx, id);
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, l.contactId));
  const [campaign] = l.campaignId ? await tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.id, l.campaignId)) : [];
  const events = await tx.select().from(leadEvents).where(eq(leadEvents.leadId, id)).orderBy(desc(leadEvents.occurredAt)).limit(100);
  const notes = await tx.select().from(leadNotes).where(eq(leadNotes.leadId, id)).orderBy(desc(leadNotes.createdAt));
  const appts = await tx.select().from(appointments).where(eq(appointments.leadId, id)).orderBy(desc(appointments.startsAt));
  const [billing] = await tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, id));
  const disputes = await tx.select().from(leadDisputes).where(eq(leadDisputes.leadId, id));
  const consents = await tx.select().from(contactConsents).where(eq(contactConsents.contactId, l.contactId)).orderBy(desc(contactConsents.createdAt));
  const [conversation] = await tx.select().from(conversations).where(and(eq(conversations.contactId, l.contactId), eq(conversations.isSimulation, false))).orderBy(desc(conversations.updatedAt)).limit(1);
  const otherInquiries = await tx.select({ id: leads.id, submittedAt: leads.submittedAt, campaignId: leads.campaignId }).from(leads).where(and(eq(leads.contactId, l.contactId), ne(leads.id, id)));
  const attachments = await leadAttachmentList(tx, id);
  return { lead: l, contact: contact!, campaign: campaign ?? null, events, notes, appointments: appts, billing: billing ?? null, disputes, consents, conversation: conversation ?? null, otherInquiries, attachments };
}

export const leadActions = [
  createManualLead,
  createTestLead,
  importLeads,
  updateLead,
  setLeadStage,
  setLeadQualification,
  assignLead,
  addLeadNote,
  setLeadFavorite,
  setContactStop,
  archiveLead,
  disputeLead,
];
