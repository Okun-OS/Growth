/**
 * API-Zugang und Webhooks (I03, I33, I34, I37, I38).
 *
 *  - API-Schlüssel: mandantengebunden, eingeschränkte Rechte, Ablauf, Rotation, Widerruf. Gespeichert wird
 *    nur ein HMAC-Hash; der Klartext wird genau einmal angezeigt (nicht im Ausführungs- oder Audit-Log).
 *    Testschlüssel („okg_test_…“) sehen und erzeugen ausschließlich Testleads (nie abrechenbar).
 *  - Ausgehende Webhooks: Ereignisse wählen, nur HTTPS-Ziele im öffentlichen Netz (Schutz vor Anfragen an
 *    interne Adressen), HMAC-Signatur mit Zeitstempel, Testereignis, Zustellprotokoll, Wiederholung mit
 *    Backoff, Nutzdaten nach Abschluss entfernt.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiKeys, appointments, campaigns, contacts, leads, webhookDeliveries, webhookEndpoints, type Tx } from '@okun/db';
import type { Permission } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import type { CoreDeps } from '../deps.js';
import { hmacHex, randomToken } from '../crypto.js';
import { AppError, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { withTenant } from '@okun/db';

// ---------------------------------------------------------------- API-Schlüssel (I33)

export const API_SCOPES = {
  'leads:read': { label: 'Leads lesen', permission: 'lead:read' },
  'leads:write': { label: 'Leads anlegen und Status aktualisieren', permission: 'lead:write' },
  'campaigns:read': { label: 'Kampagnen lesen', permission: 'campaign:read' },
} as const satisfies Record<string, { label: string; permission: Permission }>;
export type ApiScope = keyof typeof API_SCOPES;
const SCOPE_KEYS = Object.keys(API_SCOPES) as [ApiScope, ...ApiScope[]];

export interface ApiPrincipal {
  keyId: string;
  tenantId: string;
  name: string;
  scopes: ApiScope[];
  test: boolean;
  permissions: Permission[];
}

export const createApiKey = defineAction({
  name: 'apiKey.create',
  title: 'API-Schlüssel erstellen',
  description: 'Erstellt einen API-Schlüssel mit eingeschränkten Rechten und optionalem Ablaufdatum. Der Schlüssel wird nur einmal angezeigt.',
  input: z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.enum(SCOPE_KEYS)).min(1).max(SCOPE_KEYS.length), test: z.boolean().default(false), expiresInDays: z.number().int().min(1).max(730).nullable().default(365) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const prefix = `okg_${input.test ? 'test' : 'live'}_${randomToken(6).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase()}`;
    const secret = randomToken(32).replace(/[^A-Za-z0-9]/g, '');
    const key = `${prefix}_${secret}`;
    const scopes = [...new Set(input.scopes)];
    const [row] = await ctx.tx
      .insert(apiKeys)
      .values({ tenantId: ctx.tenantId, name: input.name, keyPrefix: prefix, keyHash: ctx.deps.crypto.hashToken(key), scopes: input.test ? [...scopes, 'test'] : scopes, expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86400_000) : null, createdBy: ctx.actor.userId })
      .returning({ id: apiKeys.id });
    return {
      data: { keyId: row!.id, prefix },
      summary: `API-Schlüssel „${input.name}“ erstellt${input.test ? ' (Testschlüssel – nur Testleads)' : ''} – jetzt kopieren, er wird nicht erneut angezeigt`,
      ephemeral: { key },
      object: { type: 'api_key', id: row!.id, linkPath: '/settings/api' },
    };
  },
});

export const revokeApiKey = defineAction({
  name: 'apiKey.revoke',
  title: 'API-Schlüssel widerrufen',
  description: 'Widerruft einen API-Schlüssel sofort. Anfragen damit werden abgewiesen.',
  input: z.object({ keyId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [k] = await ctx.tx.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, input.keyId), isNull(apiKeys.revokedAt))).returning({ name: apiKeys.name });
    if (!k) throw notFound('Der aktive API-Schlüssel');
    return { data: input, summary: `API-Schlüssel „${k.name}“ widerrufen` };
  },
});

export const rotateApiKey = defineAction({
  name: 'apiKey.rotate',
  title: 'API-Schlüssel rotieren',
  description: 'Erstellt einen neuen Schlüssel mit denselben Rechten und widerruft den alten sofort.',
  input: z.object({ keyId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [old] = await ctx.tx.select().from(apiKeys).where(and(eq(apiKeys.id, input.keyId), isNull(apiKeys.revokedAt))).for('update');
    if (!old) throw notFound('Der aktive API-Schlüssel');
    const test = old.scopes.includes('test');
    const prefix = `okg_${test ? 'test' : 'live'}_${randomToken(6).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase()}`;
    const key = `${prefix}_${randomToken(32).replace(/[^A-Za-z0-9]/g, '')}`;
    await ctx.tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, old.id));
    const remaining = old.expiresAt ? Math.max(1, Math.ceil((old.expiresAt.getTime() - Date.now()) / 86400_000)) : null;
    const [row] = await ctx.tx
      .insert(apiKeys)
      .values({ tenantId: ctx.tenantId, name: old.name, keyPrefix: prefix, keyHash: ctx.deps.crypto.hashToken(key), scopes: old.scopes, expiresAt: remaining ? new Date(Date.now() + remaining * 86400_000) : null, createdBy: ctx.actor.userId })
      .returning({ id: apiKeys.id });
    return { data: { keyId: row!.id, prefix }, summary: `Schlüssel „${old.name}“ rotiert – der alte ist widerrufen`, ephemeral: { key }, object: { type: 'api_key', id: row!.id, linkPath: '/settings/api' } };
  },
});

/** Prüft „Authorization: Bearer okg_…“ (Systemrolle nur für die Zuordnung des Schlüssels zum Mandanten). */
export async function authenticateApiKey(deps: CoreDeps, header: string | undefined): Promise<ApiPrincipal> {
  const m = /^Bearer\s+(okg_(?:live|test)_[a-z0-9]{4,12}_[A-Za-z0-9]{20,80})$/.exec(header?.trim() ?? '');
  if (!m) throw new AppError('unauthenticated', 'Fehlender oder ungültiger API-Schlüssel.');
  const [k] = await deps.db.system.select().from(apiKeys).where(eq(apiKeys.keyHash, deps.crypto.hashToken(m[1]!)));
  if (!k || k.revokedAt) throw new AppError('unauthenticated', 'Der API-Schlüssel ist ungültig oder widerrufen.');
  if (k.expiresAt && k.expiresAt < new Date()) throw new AppError('unauthenticated', 'Der API-Schlüssel ist abgelaufen.');
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) {
    await deps.db.system.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id));
  }
  const scopes = k.scopes.filter((s): s is ApiScope => s in API_SCOPES);
  return { keyId: k.id, tenantId: k.tenantId, name: k.name, scopes, test: k.scopes.includes('test'), permissions: scopes.map((s) => API_SCOPES[s].permission) };
}

export function requireScope(p: ApiPrincipal, scope: ApiScope) {
  if (!p.scopes.includes(scope)) throw new AppError('forbidden', `Der API-Schlüssel hat nicht das Recht „${API_SCOPES[scope].label}“.`);
}

// ---------------------------------------------------------------- Webhooks (I34)

export const WEBHOOK_EVENTS = {
  'lead.created': 'Neuer Lead',
  'lead.updated': 'Lead-Status oder Qualifizierung geändert',
  'appointment.booked': 'Termin gebucht',
  'appointment.updated': 'Termin geändert (stattgefunden, No-show, abgesagt, umgebucht)',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
const EVENT_KEYS = Object.keys(WEBHOOK_EVENTS) as [WebhookEvent, ...WebhookEvent[]];

/** Private, Loopback-, Link-Local-, CGNAT- und Multicast-Adressen sind als Ziel gesperrt. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff');
}

export async function assertWebhookTarget(url: string, allowPrivate: boolean): Promise<URL> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new AppError('validation', 'Die Webhook-Adresse ist ungültig.');
  }
  if (u.username || u.password) throw new AppError('validation', 'Zugangsdaten in der Adresse sind nicht erlaubt.');
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new AppError('validation', 'Webhooks werden nur an HTTPS-Adressen gesendet.');
  if (!allowPrivate) {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
    if (!addrs.length) throw new AppError('validation', 'Die Webhook-Adresse ist nicht erreichbar (DNS).');
    if (addrs.some((a) => isPrivateAddress(a.address))) throw new AppError('validation', 'Interne oder private Netzwerkadressen sind als Webhook-Ziel nicht erlaubt.');
  }
  return u;
}

export const createWebhook = defineAction({
  name: 'webhook.create',
  title: 'Webhook anlegen',
  description: 'Legt einen ausgehenden Webhook an (HTTPS-Ziel, gewählte Ereignisse). Das Signaturgeheimnis wird nur einmal angezeigt.',
  input: z.object({ name: z.string().trim().max(80).default(''), url: z.url().max(2000), events: z.array(z.enum(EVENT_KEYS)).min(1) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await assertWebhookTarget(input.url, ctx.deps.config.webhookPrivateTargets);
    const secret = `whsec_${randomToken(24).replace(/[^A-Za-z0-9]/g, '')}`;
    const [row] = await ctx.tx
      .insert(webhookEndpoints)
      .values({ tenantId: ctx.tenantId, name: input.name, url: input.url, events: [...new Set(input.events)], secretEncrypted: ctx.deps.crypto.encrypt(secret), createdBy: ctx.actor.userId })
      .returning({ id: webhookEndpoints.id });
    return { data: { endpointId: row!.id }, summary: 'Webhook angelegt – Signaturgeheimnis jetzt kopieren, es wird nicht erneut angezeigt', ephemeral: { secret }, object: { type: 'webhook', id: row!.id, linkPath: '/settings/api' } };
  },
});

export const updateWebhook = defineAction({
  name: 'webhook.update',
  title: 'Webhook ändern',
  description: 'Ändert Ereignisse oder Status (aktiv/deaktiviert) eines Webhooks.',
  input: z.object({ endpointId: z.uuid(), events: z.array(z.enum(EVENT_KEYS)).min(1).optional(), status: z.enum(['active', 'disabled']).optional() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [e] = await ctx.tx
      .update(webhookEndpoints)
      .set({ ...(input.events ? { events: [...new Set(input.events)] } : {}), ...(input.status ? { status: input.status } : {}) })
      .where(eq(webhookEndpoints.id, input.endpointId))
      .returning({ id: webhookEndpoints.id });
    if (!e) throw notFound('Der Webhook');
    return { data: input, summary: input.status === 'disabled' ? 'Webhook deaktiviert' : 'Webhook gespeichert' };
  },
});

export const rotateWebhookSecret = defineAction({
  name: 'webhook.rotateSecret',
  title: 'Webhook-Geheimnis erneuern',
  description: 'Erzeugt ein neues Signaturgeheimnis. Das alte ist sofort ungültig.',
  input: z.object({ endpointId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const secret = `whsec_${randomToken(24).replace(/[^A-Za-z0-9]/g, '')}`;
    const [e] = await ctx.tx.update(webhookEndpoints).set({ secretEncrypted: ctx.deps.crypto.encrypt(secret) }).where(eq(webhookEndpoints.id, input.endpointId)).returning({ id: webhookEndpoints.id });
    if (!e) throw notFound('Der Webhook');
    return { data: input, summary: 'Neues Signaturgeheimnis erzeugt – jetzt kopieren', ephemeral: { secret } };
  },
});

export const sendTestWebhook = defineAction({
  name: 'webhook.sendTest',
  title: 'Testereignis senden',
  description: 'Sendet ein klar gekennzeichnetes Testereignis an den Webhook.',
  input: z.object({ endpointId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [e] = await ctx.tx.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, input.endpointId));
    if (!e) throw notFound('Der Webhook');
    const id = await queueDelivery(ctx.tx, ctx.tenantId, e.id, 'webhook.test', { test: true, message: 'Testereignis von OKUN Growth – keine echten Daten.' });
    return { data: { deliveryId: id }, summary: 'Testereignis wird gesendet' };
  },
});

export const redeliverWebhook = defineAction({
  name: 'webhook.redeliver',
  title: 'Zustellung wiederholen',
  description: 'Stellt ein fehlgeschlagenes Ereignis erneut zu (gleiche Ereignis-ID, damit der Empfänger Dubletten erkennt).',
  input: z.object({ deliveryId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [d] = await ctx.tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, input.deliveryId)).for('update');
    if (!d) throw notFound('Die Zustellung');
    if (d.status !== 'failed') throw precondition('Nur fehlgeschlagene Zustellungen können wiederholt werden.');
    if (!d.payload) throw precondition('Die Nutzdaten dieser Zustellung wurden bereits entfernt.');
    await ctx.tx.update(webhookDeliveries).set({ status: 'pending', attempts: 0, lastError: null, nextRetryAt: new Date() }).where(eq(webhookDeliveries.id, d.id));
    await enqueueJob(ctx.tx, 'webhooks.deliver', { tenantId: ctx.tenantId, payload: { deliveryId: d.id }, singletonKey: `wh:${d.id}:${Date.now()}`, maxAttempts: 8 });
    return { data: input, summary: 'Zustellung wird wiederholt' };
  },
});

async function queueDelivery(tx: Tx, tenantId: string, endpointId: string, type: string, data: Record<string, unknown>) {
  const eventId = `evt_${randomToken(12).replace(/[^A-Za-z0-9]/g, '')}`;
  const [d] = await tx
    .insert(webhookDeliveries)
    .values({ tenantId, endpointId, eventType: type, eventId, status: 'pending', nextRetryAt: new Date(), payload: { id: eventId, type, createdAt: new Date().toISOString(), data } })
    .returning({ id: webhookDeliveries.id });
  await enqueueJob(tx, 'webhooks.deliver', { tenantId, payload: { deliveryId: d!.id }, singletonKey: `wh:${d!.id}`, maxAttempts: 8 });
  return d!.id;
}

/** Ereignis an alle aktiven, abonnierten Webhooks verteilen (in derselben Transaktion wie die Änderung). */
export async function emitWebhookEvent(tx: Tx, tenantId: string, type: WebhookEvent, data: Record<string, unknown>) {
  const endpoints = await tx.select({ id: webhookEndpoints.id, events: webhookEndpoints.events }).from(webhookEndpoints).where(eq(webhookEndpoints.status, 'active'));
  for (const e of endpoints) if (e.events.includes(type)) await queueDelivery(tx, tenantId, e.id, type, data);
}

async function deliver(deps: CoreDeps, tenantId: string, deliveryId: string, attempt: number, maxAttempts: number) {
  const prep = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [d] = await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
    if (!d || d.status !== 'pending' || !d.payload) return null;
    const [e] = await tx.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, d.endpointId));
    return { d, e };
  });
  if (!prep) return { skipped: 'not_pending' };
  const { d, e } = prep;
  const finish = (set: Partial<typeof webhookDeliveries.$inferInsert>) => withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.update(webhookDeliveries).set(set).where(eq(webhookDeliveries.id, d.id)));
  if (!e || e.status !== 'active') {
    await finish({ status: 'failed', lastError: 'Webhook deaktiviert oder gelöscht', payload: null });
    return { failed: 'endpoint_inactive' };
  }
  const body = JSON.stringify(d.payload);
  const ts = Math.floor(Date.now() / 1000);
  let code: number | null = null;
  let error: string | null = null;
  try {
    await assertWebhookTarget(e.url, deps.config.webhookPrivateTargets);
    const secret = deps.crypto.decrypt(e.secretEncrypted);
    const res = await fetch(e.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'content-type': 'application/json',
        'user-agent': 'OKUN-Growth-Webhooks/1.0',
        'x-okun-event': d.eventType,
        'x-okun-delivery': d.eventId,
        'x-okun-timestamp': String(ts),
        'x-okun-signature': `v1=${hmacHex(secret, `${ts}.${body}`)}`,
      },
      body,
    });
    code = res.status;
    if (res.status >= 200 && res.status < 300) {
      await finish({ status: 'delivered', responseCode: code, attempts: attempt, deliveredAt: new Date(), lastError: null, payload: null, nextRetryAt: null });
      return { delivered: true, code };
    }
    error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message.slice(0, 300) : 'Zustellung fehlgeschlagen';
  }
  if (attempt >= maxAttempts) {
    await finish({ status: 'failed', responseCode: code, attempts: attempt, lastError: error, nextRetryAt: null });
    return { failed: error };
  }
  await finish({ responseCode: code, attempts: attempt, lastError: error, nextRetryAt: new Date(Date.now() + Math.min(3600, 30 * 2 ** attempt) * 1000) });
  throw new Error(`Webhook-Zustellung fehlgeschlagen (${error}) – neuer Versuch folgt`);
}

/** Einheitliche Lead-Darstellung für API und Webhooks (keine internen Abrechnungsdetails). */
export async function leadPayload(tx: Tx, leadId: string) {
  const [r] = await tx
    .select({ lead: leads, contact: contacts, campaignName: campaigns.name })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(campaigns, eq(campaigns.id, leads.campaignId))
    .where(eq(leads.id, leadId));
  if (!r) return null;
  const l = r.lead;
  return {
    id: l.id,
    receivedAt: l.receivedAt.toISOString(),
    isTest: l.isTest,
    platform: l.platform,
    source: l.source,
    campaign: l.campaignId ? { id: l.campaignId, name: r.campaignName } : null,
    contact: { firstName: r.contact.firstName, lastName: r.contact.lastName, email: r.contact.email, phone: r.contact.phone, company: r.contact.company, jobTitle: r.contact.jobTitle, city: r.contact.city },
    answers: l.answers.map((a) => ({ key: a.key, label: a.label, value: a.value })),
    consent: { whatsapp: Boolean(l.consent.whatsapp?.granted), marketing: Boolean(l.consent.marketing?.granted) },
    stage: l.pipelineStage,
    qualificationStatus: l.qualificationStatus,
    score: l.score,
    duplicateOfLeadId: l.duplicateOfLeadId,
    contactStop: l.contactStop,
    revenueCents: l.revenueCents,
    updatedAt: l.updatedAt.toISOString(),
  };
}

export async function appointmentPayload(tx: Tx, appointmentId: string) {
  const [a] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
  if (!a) return null;
  return { id: a.id, leadId: a.leadId, startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString(), timezone: a.timezone, status: a.status, bookedBy: a.bookedBy, qualified: a.qualified, rescheduledFromId: a.rescheduledFromId };
}

/** Lead über die API anlegen (I33): gleiche Prüfungen wie jeder Lead-Eingang (Dubletten, Abrechnung, Setter). */
export const createLeadViaApi = defineAction({
  name: 'lead.createViaApi',
  title: 'Lead über die API anlegen',
  description: 'Legt einen Lead aus einem externen System an (z. B. eigene Website). Abrechenbar nur mit nachweisbarem Bezug zu einer über OKUN veröffentlichten Anzeige.',
  input: z.object({
    firstName: z.string().trim().max(80).optional(),
    lastName: z.string().trim().max(80).optional(),
    fullName: z.string().trim().max(160).optional(),
    email: z.email().max(254).optional(),
    phone: z.string().trim().max(40).optional(),
    company: z.string().trim().max(160).optional(),
    jobTitle: z.string().trim().max(120).optional(),
    city: z.string().trim().max(120).optional(),
    campaignId: z.uuid().optional(),
    externalId: z.string().trim().min(1).max(120).optional(),
    submittedAt: z.iso.datetime({ offset: true }).optional(),
    answers: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().trim().max(200), value: z.union([z.string().max(2000), z.number(), z.array(z.string().max(200)).max(20), z.null()]) })).max(30).default([]),
    consent: z
      .object({
        whatsapp: z.object({ granted: z.boolean(), at: z.iso.datetime({ offset: true }), source: z.string().max(120), scope: z.string().max(300), text: z.string().max(2000) }).optional(),
        marketing: z.object({ granted: z.boolean(), at: z.iso.datetime({ offset: true }), source: z.string().max(120) }).optional(),
      })
      .default({}),
    utm: z.record(z.string().regex(/^utm_[a-z]{1,20}$/), z.string().max(200)).default({}),
    clickIds: z.object({ fbclid: z.string().max(500).optional(), gclid: z.string().max(500).optional(), wbraid: z.string().max(500).optional(), gbraid: z.string().max(500).optional() }).default({}),
  }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    if (!input.email && !input.phone) throw new AppError('validation', 'E-Mail oder Telefon ist erforderlich.');
    if (input.campaignId) {
      const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
      if (!c) throw notFound('Die Kampagne');
    }
    const { ingestLead } = await import('./leads.js');
    const res = await ingestLead(ctx.tx, ctx.tenantId, {
      platform: 'external',
      source: 'external_site',
      campaignId: input.campaignId ?? null,
      externalEventId: input.externalId ? `api:${input.externalId}` : null,
      submittedAt: input.submittedAt ? new Date(input.submittedAt) : new Date(),
      contact: { firstName: input.firstName, lastName: input.lastName, fullName: input.fullName, email: input.email ?? null, phone: input.phone ?? null, company: input.company, jobTitle: input.jobTitle, city: input.city },
      answers: input.answers,
      consent: input.consent,
      utm: input.utm,
      clickIds: input.clickIds,
      isTest: ctx.actor.apiTest === true,
    });
    return { data: res, summary: res.created ? `Lead angelegt${ctx.actor.apiTest ? ' (Testlead)' : ''}` : 'Lead bereits vorhanden (gleiche externe ID)', object: { type: 'lead', id: res.leadId, linkPath: `/leads?lead=${res.leadId}` } };
  },
});

export const apiAccessActions = [createLeadViaApi, createApiKey, revokeApiKey, rotateApiKey, createWebhook, updateWebhook, rotateWebhookSecret, sendTestWebhook, redeliverWebhook];

// ---------------------------------------------------------------- Abfragen

export async function apiAccessOverview(tx: Tx) {
  const keys = await tx
    .select({ id: apiKeys.id, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, scopes: apiKeys.scopes, expiresAt: apiKeys.expiresAt, revokedAt: apiKeys.revokedAt, lastUsedAt: apiKeys.lastUsedAt, createdAt: apiKeys.createdAt })
    .from(apiKeys)
    .orderBy(desc(apiKeys.createdAt))
    .limit(100);
  const endpoints = await tx
    .select({ id: webhookEndpoints.id, name: webhookEndpoints.name, url: webhookEndpoints.url, events: webhookEndpoints.events, status: webhookEndpoints.status, createdAt: webhookEndpoints.createdAt })
    .from(webhookEndpoints)
    .orderBy(desc(webhookEndpoints.createdAt));
  const deliveries = endpoints.length
    ? await tx
        .select({ id: webhookDeliveries.id, endpointId: webhookDeliveries.endpointId, eventType: webhookDeliveries.eventType, eventId: webhookDeliveries.eventId, status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, responseCode: webhookDeliveries.responseCode, lastError: webhookDeliveries.lastError, createdAt: webhookDeliveries.createdAt, deliveredAt: webhookDeliveries.deliveredAt, hasPayload: sql<boolean>`${webhookDeliveries.payload} is not null` })
        .from(webhookDeliveries)
        .where(inArray(webhookDeliveries.endpointId, endpoints.map((e) => e.id)))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(100)
    : [];
  return { keys, endpoints, deliveries, scopes: API_SCOPES, events: WEBHOOK_EVENTS };
}

registerJobHandlers((deps) => ({
  'webhooks.deliver': async (job) => deliver(deps, String(job.tenantId), String(job.payload.deliveryId), job.attempts, job.maxAttempts),
}));
