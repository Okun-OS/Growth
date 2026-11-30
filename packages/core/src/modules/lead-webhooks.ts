/**
 * Lead-Eingang von Werbeplattformen (F31, LC33, API02, API03).
 *
 * Meta: leadgen-Webhook (Signatur X-Hub-Signature-256) liefert nur IDs → Zuordnung zum Mandanten über die
 *       verbundene Facebook-Seite (Systemrolle, nur Routing) → Abruf der Lead-Daten im Worker per Graph API.
 * Google: Lead-Formular-Webhook mit google_key je Verbindung (aus dem Server-Geheimnis abgeleitet) →
 *       Daten sind vollständig im Aufruf → direkte, mandantengebundene Übernahme.
 * Replay/Duplikate: eindeutige Ereignis-ID je Anbieter (inbound_webhook_events) und Lead-ID (ingestLead).
 * Gespeichert werden im Ereignisprotokoll nur IDs – keine Kontaktdaten.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ads, campaignPlatforms, inboundWebhookEvents, integrationConnections, integrationResources, withTenant, type FormDefinition, type LeadAnswer, type Tx } from '@okun/db';
import { PLATFORMS } from '@okun/shared';
import { ExternalServiceError, verifyMetaSignature, type MetaLead } from '@okun/integrations';
import { defineAction } from '../actions/framework.js';
import { AppError, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import type { CoreDeps } from '../deps.js';
import { ingestLead, type LeadIngestInput } from './leads.js';
import { nativeFormFor } from './ads.js';
import { connectionUsageAllowed } from './integrations.js';
import { markLiveConnectionExpired, receiveMetaBusinessIntegrationEvents } from './live-connect.js';

type Contact = LeadIngestInput['contact'];

// ---------------------------------------------------------------- Feldzuordnung

const META_CONTACT: Record<string, keyof Contact> = {
  full_name: 'fullName',
  first_name: 'firstName',
  last_name: 'lastName',
  email: 'email',
  work_email: 'email',
  phone_number: 'phone',
  work_phone_number: 'phone',
  company_name: 'company',
  job_title: 'jobTitle',
  city: 'city',
};

const GOOGLE_CONTACT: Record<string, keyof Contact> = {
  FULL_NAME: 'fullName',
  FIRST_NAME: 'firstName',
  LAST_NAME: 'lastName',
  EMAIL: 'email',
  WORK_EMAIL: 'email',
  PHONE_NUMBER: 'phone',
  WORK_PHONE: 'phone',
  COMPANY_NAME: 'company',
  JOB_TITLE: 'jobTitle',
  CITY: 'city',
};

/** Meta field_data → Kontakt + Antworten; Fragen des nativen Formulars liefern Beschriftungen (Schlüssel = Fragen-ID). */
export function mapMetaFields(fields: MetaLead['fields'], native?: FormDefinition | null) {
  const contact: Contact = {};
  const answers: LeadAnswer[] = [];
  const questions = native?.steps.flatMap((s) => s.questions) ?? [];
  for (const f of fields) {
    const key = f.name.toLowerCase();
    const value = f.values.join(', ').slice(0, 2000);
    const c = META_CONTACT[key];
    if (c) {
      if (!contact[c]) (contact as Record<string, string>)[c] = value.slice(0, 254);
      continue;
    }
    const q = questions.find((x) => x.key === f.name || x.id === f.name);
    answers.push({ questionId: q?.id, key: (q?.key ?? key).replace(/[^a-z0-9_]/g, '_').slice(0, 40) || 'antwort', label: q?.label ?? f.name.slice(0, 200), value: f.values.length > 1 ? f.values.map((v) => v.slice(0, 500)) : value });
  }
  return { contact, answers };
}

export function mapGoogleColumns(columns: { column_id?: string; column_name?: string; string_value?: string }[]) {
  const contact: Contact = {};
  const answers: LeadAnswer[] = [];
  for (const col of columns) {
    const value = (col.string_value ?? '').slice(0, 2000);
    const c = col.column_id ? GOOGLE_CONTACT[col.column_id] : undefined;
    if (c) {
      if (!contact[c]) (contact as Record<string, string>)[c] = value.slice(0, 254);
      continue;
    }
    const label = (col.column_name || col.column_id || 'Antwort').slice(0, 200);
    answers.push({ key: (col.column_id ?? label).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40) || 'antwort', label, value });
  }
  return { contact, answers };
}

/** Plattform-IDs → interne Kampagne/Anzeige (nur innerhalb des Mandanten). */
async function resolveTarget(tx: Tx, platform: 'meta' | 'google', ext: { adId?: string | null; campaignId?: string | null; connectionId?: string | null }) {
  // Google liefert numerische IDs; gespeichert sind Ressourcennamen (customers/…/adGroupAds/<Gruppe>~<Anzeige>,
  // customers/…/campaigns/<ID>). Vergleich daher zusätzlich über das Namensende – nur für reine Ziffernfolgen.
  const numeric = (v: string | null | undefined) => (platform === 'google' && v && /^\d{1,30}$/.test(v) ? v : null);
  if (ext.adId) {
    const n = numeric(ext.adId);
    const [ad] = await tx
      .select({ id: ads.id, campaignId: ads.campaignId })
      .from(ads)
      .where(and(eq(ads.platform, platform), n ? sql`(${ads.externalIds}->>'ad' = ${ext.adId} OR ${ads.externalIds}->>'ad' LIKE ${`%~${n}`})` : sql`${ads.externalIds}->>'ad' = ${ext.adId}`))
      .limit(1);
    if (ad) return { campaignId: ad.campaignId, adId: ad.id };
  }
  if (ext.campaignId) {
    const n = numeric(ext.campaignId);
    const [cp] = await tx
      .select({ campaignId: campaignPlatforms.campaignId })
      .from(campaignPlatforms)
      .where(
        and(
          eq(campaignPlatforms.platform, platform),
          n ? sql`(${campaignPlatforms.externalCampaignId} = ${ext.campaignId} OR ${campaignPlatforms.externalCampaignId} LIKE ${`%/campaigns/${n}`})` : eq(campaignPlatforms.externalCampaignId, ext.campaignId),
          ext.connectionId ? eq(campaignPlatforms.connectionId, ext.connectionId) : undefined,
        ),
      )
      .limit(1);
    if (cp) return { campaignId: cp.campaignId, adId: null };
  }
  return { campaignId: null, adId: null };
}

async function markEvent(deps: CoreDeps, id: string, status: 'processed' | 'failed' | 'ignored', error?: string) {
  await deps.db.system.update(inboundWebhookEvents).set({ status, error: error?.slice(0, 500) ?? null, processedAt: new Date() }).where(eq(inboundWebhookEvents.id, id));
}

// ---------------------------------------------------------------- Meta leadgen

const metaPayload = z.object({
  object: z.string().max(40),
  entry: z
    .array(z.object({ id: z.string().max(60), time: z.number().optional(), changes: z.array(z.object({ field: z.string().max(60), value: z.record(z.string(), z.unknown()) })).max(100).default([]) }))
    .max(100)
    .default([]),
});

export function metaVerifyChallenge(deps: CoreDeps, q: Record<string, unknown>): string | null {
  const token = deps.config.META_WEBHOOK_VERIFY_TOKEN;
  if (!token || q['hub.mode'] !== 'subscribe' || typeof q['hub.verify_token'] !== 'string' || typeof q['hub.challenge'] !== 'string') return null;
  const a = Buffer.from(q['hub.verify_token']);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return q['hub.challenge'].slice(0, 200);
}

export async function receiveMetaLeadgenWebhook(deps: CoreDeps, rawBody: string, signature: string | undefined) {
  const secret = deps.config.META_APP_SECRET;
  if (!secret) throw new AppError('not_configured', 'Meta-Webhooks sind nicht konfiguriert.');
  if (!verifyMetaSignature(secret, rawBody, signature)) throw new AppError('unauthenticated', 'Ungültige Signatur.');
  let parsed: z.infer<typeof metaPayload>;
  try {
    parsed = metaPayload.parse(JSON.parse(rawBody));
  } catch {
    throw new AppError('validation', 'Unbekanntes Webhook-Format.');
  }
  // Facebook Login for Business: Deinstallation bzw. geänderte Freigaben (Thema „Application“)
  if (parsed.object === 'application') return receiveMetaBusinessIntegrationEvents(deps, parsed.entry);
  const result = { accepted: 0, duplicates: 0, ignored: 0 };
  for (const entry of parsed.entry)
    for (const change of entry.changes) {
      if (change.field !== 'leadgen') continue;
      const v = change.value;
      const leadgenId = String(v.leadgen_id ?? '');
      if (!/^\d{1,30}$/.test(leadgenId)) {
        result.ignored++;
        continue;
      }
      const pageId = String(v.page_id ?? entry.id);
      // Routing: verbundene Seite einer LIVE-Verbindung (Systemrolle nur zur Zuordnung)
      const [route] = await deps.db.system
        .select({ tenantId: integrationResources.tenantId, connectionId: integrationResources.connectionId })
        .from(integrationResources)
        .innerJoin(integrationConnections, eq(integrationConnections.id, integrationResources.connectionId))
        .where(and(eq(integrationResources.resourceType, 'meta_page'), eq(integrationResources.externalId, pageId), eq(integrationConnections.status, 'connected'), eq(integrationConnections.mode, 'live')))
        .limit(1);
      const [ev] = await deps.db.system
        .insert(inboundWebhookEvents)
        .values({
          provider: 'meta_leadgen',
          externalEventId: leadgenId,
          tenantId: route?.tenantId ?? null,
          eventType: 'leadgen',
          signatureValid: true,
          status: route ? 'received' : 'ignored',
          error: route ? null : 'Seite keiner aktiven Verbindung zugeordnet',
          payloadRedacted: { pageId, leadgenId, formId: v.form_id ?? null, adId: v.ad_id ?? null, createdTime: v.created_time ?? null },
        })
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
      await enqueueJob(deps.db.system, 'leads.fetchMeta', {
        tenantId: route.tenantId,
        payload: { eventId: ev.id, leadgenId, connectionId: route.connectionId, adId: v.ad_id ? String(v.ad_id) : null },
        singletonKey: `meta-lead:${leadgenId}`,
        maxAttempts: 8,
      });
      result.accepted++;
    }
  return result;
}

/** Gemeinsame Übernahme eines Meta-Leads (Live-Abruf und Testmodus-Simulation nutzen denselben Weg). */
async function ingestMetaLead(tx: Tx, tenantId: string, lead: MetaLead, opts: { connectionId: string | null; isTest: boolean }) {
  const target = lead.isOrganic ? { campaignId: null, adId: null } : await resolveTarget(tx, 'meta', { adId: lead.adId, campaignId: lead.campaignId, connectionId: opts.connectionId });
  const native = target.campaignId ? await nativeFormFor(tx, target.campaignId) : null;
  const mapped = mapMetaFields(lead.fields, native?.draft);
  const at = new Date(lead.createdTime);
  const submittedAt = Number.isNaN(at.getTime()) ? new Date() : at;
  return ingestLead(tx, tenantId, {
    platform: 'meta',
    source: 'meta_form',
    conversionPath: 'meta_instant_form',
    campaignId: target.campaignId,
    adId: target.adId,
    externalAdId: lead.isOrganic ? null : lead.adId,
    externalLeadId: lead.id,
    externalEventId: `meta_leadgen:${lead.id}`,
    formId: native?.id ?? null,
    submittedAt,
    contact: mapped.contact,
    answers: mapped.answers,
    consent: { privacy: { accepted: true, textVersion: `meta_form:${lead.formId ?? 'unbekannt'}`, at: submittedAt.toISOString() } },
    isTest: opts.isTest,
  });
}

registerJobHandlers((deps) => ({
  'leads.fetchMeta': async (job, h) => {
    const tenantId = String(job.tenantId ?? '');
    const p = job.payload as { eventId: string; leadgenId: string; connectionId: string };
    const conn = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
      const [c] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, p.connectionId));
      return c ?? null;
    });
    if (!conn || conn.status !== 'connected' || conn.mode !== 'live') {
      await markEvent(deps, p.eventId, 'failed', 'Verbindung nicht (mehr) aktiv');
      h.fatal('Meta-Verbindung nicht aktiv');
    }
    if (!connectionUsageAllowed(conn!, 'leadImport')) {
      await markEvent(deps, p.eventId, 'failed', 'Lead-Übernahme ist für diese Verbindung unter „Zugriffsrechte“ deaktiviert');
      h.fatal('Lead-Übernahme deaktiviert');
    }
    if (!deps.external.metaLeads) {
      await markEvent(deps, p.eventId, 'failed', 'Lead-Abruf bei Meta ist nicht konfiguriert');
      h.fatal('Meta-Leadabruf nicht konfiguriert');
    }
    let token: string | null = null;
    try {
      token = conn!.credentialsEncrypted ? ((JSON.parse(deps.crypto.decrypt(conn!.credentialsEncrypted)) as { accessToken?: string }).accessToken ?? null) : null;
    } catch {
      token = null;
    }
    if (!token) {
      await markEvent(deps, p.eventId, 'failed', 'Kein gültiges Zugriffstoken – bitte Meta neu verbinden');
      h.fatal('Kein Zugriffstoken');
    }
    let lead: MetaLead;
    try {
      lead = await deps.external.metaLeads!.fetchLead(token!, p.leadgenId); // sonstige Fehler → Wiederholung mit Backoff
    } catch (err) {
      if (err instanceof ExternalServiceError && err.code === 'token_invalid') {
        await markLiveConnectionExpired(deps, tenantId, conn!.id, 'meta_ads', err.message);
        await markEvent(deps, p.eventId, 'failed', 'Meta-Anmeldung abgelaufen – bitte erneut anmelden');
        h.fatal('Meta-Anmeldung abgelaufen');
      }
      throw err;
    }
    const res = await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => ingestMetaLead(tx, tenantId, lead, { connectionId: conn!.id, isTest: false }));
    await markEvent(deps, p.eventId, 'processed');
    return { leadId: res.leadId, created: res.created };
  },
}));

// ---------------------------------------------------------------- Google Lead-Formular

/** google_key je Verbindung: aus dem Server-Geheimnis abgeleitet – ein Schlüssel öffnet nie fremde Mandanten. */
export function googleLeadWebhookKey(deps: CoreDeps, connectionId: string): string | null {
  // Eigener Schlüssel optional; sonst aus dem Signaturgeheimnis abgeleitet (eigener Zweck-Präfix, ein Schlüssel je Verbindung)
  const secret = deps.config.GOOGLE_LEAD_FORM_WEBHOOK_KEY ?? deps.config.URL_SIGNING_SECRET;
  if (!secret) return null;
  return createHmac('sha256', secret).update(`google-lead:${connectionId}`).digest('base64url').slice(0, 40);
}

export function googleLeadWebhookUrl(deps: CoreDeps, connectionId: string) {
  return `${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/webhooks/google-leads/${connectionId}`;
}

const idLike = z.union([z.string().max(60), z.number()]).transform(String);
export const googleLeadPayload = z.object({
  lead_id: z.string().min(1).max(200),
  api_version: z.string().max(10).optional(),
  form_id: idLike.optional(),
  campaign_id: idLike.optional(),
  adgroup_id: idLike.optional(),
  creative_id: idLike.optional(),
  gcl_id: z.string().max(500).optional(),
  google_key: z.string().max(200),
  is_test: z.boolean().optional(),
  user_column_data: z.array(z.object({ column_id: z.string().max(100).optional(), column_name: z.string().max(300).optional(), string_value: z.string().max(2000).optional() })).max(60).default([]),
});

export async function receiveGoogleLeadWebhook(deps: CoreDeps, connectionId: string, body: unknown) {
  const expected = googleLeadWebhookKey(deps, connectionId);
  if (!expected) throw new AppError('not_configured', 'Google-Lead-Webhooks sind nicht konfiguriert.');
  const parsed = googleLeadPayload.safeParse(body);
  if (!parsed.success) throw new AppError('validation', 'Unbekanntes Webhook-Format.');
  const p = parsed.data;
  const a = Buffer.from(p.google_key);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError('unauthenticated', 'Ungültiger Schlüssel.');
  const [conn] = await deps.db.system
    .select({ id: integrationConnections.id, tenantId: integrationConnections.tenantId, mode: integrationConnections.mode, status: integrationConnections.status, settings: integrationConnections.settings })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.id, connectionId), eq(integrationConnections.provider, 'google_ads')));
  if (!conn || conn.status !== 'connected') throw new AppError('not_found', 'Verbindung nicht gefunden.');
  if (!connectionUsageAllowed(conn, 'leadImport')) throw new AppError('precondition_failed', 'Die Lead-Übernahme ist für diese Verbindung deaktiviert.');
  const [ev] = await deps.db.system
    .insert(inboundWebhookEvents)
    .values({ provider: 'google_leadform', externalEventId: p.lead_id, tenantId: conn.tenantId, eventType: p.is_test ? 'lead_test' : 'lead', signatureValid: true, status: 'received', payloadRedacted: { leadId: p.lead_id, formId: p.form_id ?? null, campaignId: p.campaign_id ?? null, creativeId: p.creative_id ?? null, isTest: Boolean(p.is_test) } })
    .onConflictDoNothing()
    .returning({ id: inboundWebhookEvents.id });
  if (!ev) return { duplicate: true as const };
  try {
    const res = await withTenant(deps.db.app, { tenantId: conn.tenantId, userId: null }, (tx) => ingestGoogleLead(tx, conn.tenantId, p, { connectionId: conn.id, isTest: Boolean(p.is_test) || conn.mode !== 'live' }));
    await markEvent(deps, ev.id, 'processed');
    return { duplicate: false as const, leadId: res.leadId };
  } catch (err) {
    await markEvent(deps, ev.id, 'failed', (err as Error).message);
    throw err;
  }
}

async function ingestGoogleLead(tx: Tx, tenantId: string, p: z.infer<typeof googleLeadPayload>, opts: { connectionId: string; isTest: boolean }) {
  const target = await resolveTarget(tx, 'google', { adId: p.creative_id ?? null, campaignId: p.campaign_id ?? null, connectionId: opts.connectionId });
  const native = target.campaignId ? await nativeFormFor(tx, target.campaignId) : null;
  const mapped = mapGoogleColumns(p.user_column_data);
  const now = new Date();
  return ingestLead(tx, tenantId, {
    platform: 'google',
    source: 'google_form',
    conversionPath: 'google_lead_form',
    campaignId: target.campaignId,
    adId: target.adId,
    externalAdId: p.creative_id ?? null,
    externalLeadId: p.lead_id,
    externalEventId: `google_lead:${p.lead_id}`,
    formId: native?.id ?? null,
    submittedAt: now,
    contact: mapped.contact,
    answers: mapped.answers,
    clickIds: p.gcl_id ? { gclid: p.gcl_id } : {},
    consent: { privacy: { accepted: true, textVersion: `google_lead_form:${p.form_id ?? 'unbekannt'}`, at: now.toISOString() } },
    isTest: opts.isTest,
  });
}

// ---------------------------------------------------------------- Testmodus: Plattform-Lead simulieren

/**
 * Erzeugt für eine über eine TESTVERBINDUNG veröffentlichte Kampagne einen Lead, wie ihn Meta bzw. Google
 * über die Schnittstelle liefern würde – über dieselbe Zuordnung und Übernahme wie im Live-Betrieb.
 * Immer als Test gekennzeichnet, nie abrechenbar, keine externen Nachrichten.
 */
export const simulatePlatformLead = defineAction({
  name: 'lead.simulatePlatformLead',
  title: 'Plattform-Lead simulieren (Testmodus)',
  description: 'Testmodus: erzeugt einen Lead über die simulierte Meta- bzw. Google-Schnittstelle für eine über eine Testverbindung veröffentlichte Kampagne. Immer Testlead, nie abrechenbar.',
  input: z.object({ campaignId: z.uuid(), platform: z.enum(PLATFORMS) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [row] = await ctx.tx
      .select({ connectionId: campaignPlatforms.connectionId, mode: integrationConnections.mode, externalCampaignId: campaignPlatforms.externalCampaignId })
      .from(campaignPlatforms)
      .innerJoin(integrationConnections, eq(integrationConnections.id, campaignPlatforms.connectionId))
      .where(and(eq(campaignPlatforms.campaignId, input.campaignId), eq(campaignPlatforms.platform, input.platform), isNotNull(campaignPlatforms.externalCampaignId)));
    if (!row || row.mode !== 'sandbox') throw precondition('Die Simulation ist nur für Kampagnen verfügbar, die über eine Testverbindung veröffentlicht wurden.');
    const [ad] = await ctx.tx
      .select({ id: ads.id, externalIds: ads.externalIds })
      .from(ads)
      .where(and(eq(ads.campaignId, input.campaignId), eq(ads.platform, input.platform), sql`${ads.externalIds}->>'ad' is not null`))
      .limit(1);
    const native = await nativeFormFor(ctx.tx, input.campaignId);
    const stamp = randomUUID().slice(0, 8);
    const questions = native?.draft.steps.flatMap((s) => s.questions.filter((q) => q.type !== 'contact')) ?? [];
    let res;
    if (input.platform === 'meta') {
      const lead: MetaLead = {
        id: `sbx${Date.now()}${Math.floor(Math.random() * 1000)}`,
        createdTime: new Date().toISOString(),
        adId: ad?.externalIds.ad ?? null,
        formId: native ? `sbx_form_${native.id.slice(0, 8)}` : null,
        campaignId: row.externalCampaignId,
        isOrganic: false,
        fields: [
          { name: 'full_name', values: [`Testkontakt ${stamp}`] },
          { name: 'email', values: [`test+meta-${stamp}@example.invalid`] },
          { name: 'phone_number', values: ['+49 30 000000'] },
          ...questions.map((q) => ({ name: q.key, values: [q.options[0]?.label ?? 'Testantwort'] })),
        ],
      };
      res = await ingestMetaLead(ctx.tx, ctx.tenantId, lead, { connectionId: row.connectionId, isTest: true });
    } else {
      res = await ingestGoogleLead(
        ctx.tx,
        ctx.tenantId,
        {
          lead_id: `sbx-${randomUUID()}`,
          campaign_id: row.externalCampaignId ?? undefined,
          creative_id: ad?.externalIds.ad ?? undefined,
          google_key: 'testmodus',
          is_test: true,
          user_column_data: [
            { column_id: 'FULL_NAME', string_value: `Testkontakt ${stamp}` },
            { column_id: 'EMAIL', string_value: `test+google-${stamp}@example.invalid` },
            ...questions.map((q) => ({ column_id: q.key, column_name: q.label, string_value: q.options[0]?.label ?? 'Testantwort' })),
          ],
        },
        { connectionId: row.connectionId!, isTest: true },
      );
    }
    return {
      data: res,
      summary: `Testmodus: ${input.platform === 'meta' ? 'Meta' : 'Google'}-Lead über die simulierte Schnittstelle übernommen (Testlead, nie abrechenbar)`,
      object: { type: 'lead', id: res.leadId, linkPath: `/leads?lead=${res.leadId}` },
    };
  },
});

export const leadWebhookActions = [simulatePlatformLead];
