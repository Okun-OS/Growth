/**
 * Tracking auf OKUN-Seiten und -Formularen (L04, L33, I22, API02): Einstellungen je Unternehmen, Konfiguration für den
 * Browser (Einwilligungsbanner, Meta-Pixel, Google-Tag mit Consent Mode v2) und serverseitige Anfrage-Ereignisse über
 * die Meta Conversions API – ausschließlich mit Marketing-Einwilligung des Besuchers und mit derselben Ereignis-ID wie
 * im Browser (Meta zählt das Ereignis einmal).
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { contacts, leads, trackingSettings, withTenant, type Tx } from '@okun/db';
import { ExternalServiceError } from '@okun/integrations';
import { trackingInput, type PublicTrackingConfig, type SubmissionTracking } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { AppError } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';

export async function trackingRow(tx: Tx) {
  const [row] = await tx.select().from(trackingSettings).limit(1);
  return row ?? null;
}

/** Ansicht für die Einstellungen – ohne Schlüssel */
export async function trackingView(tx: Tx) {
  const r = await trackingRow(tx);
  return {
    enabled: r?.enabled ?? false,
    metaPixelId: r?.metaPixelId ?? null,
    hasCapiToken: Boolean(r?.metaCapiTokenEncrypted),
    metaTestEventCode: r?.metaTestEventCode ?? null,
    googleTagId: r?.googleTagId ?? null,
    googleAdsSendTo: r?.googleAdsSendTo ?? null,
    consentVersion: r?.consentVersion ?? 1,
    lastCapiAt: r?.lastCapiAt?.toISOString() ?? null,
    lastCapiError: r?.lastCapiError ?? null,
    updatedAt: r?.updatedAt?.toISOString() ?? null,
  };
}

/** Welche Dienste aktiv sind – ändert sich das, wird die Einwilligung neu eingeholt */
function servicesKey(r: { enabled: boolean; metaPixelId: string | null; metaCapiTokenEncrypted: string | null; googleTagId: string | null; googleAdsSendTo: string | null }) {
  return [r.enabled, Boolean(r.metaPixelId), Boolean(r.metaCapiTokenEncrypted), r.googleTagId?.slice(0, 2) ?? '', Boolean(r.googleAdsSendTo)].join('|');
}

export const saveTracking = defineAction({
  name: 'tracking.save',
  title: 'Tracking auf OKUN-Seiten einstellen',
  description: 'Meta-Pixel mit Conversions API und Google-Tag für OKUN-Landingpages und -Formulare – nur nach Einwilligung der Besucher.',
  input: trackingInput,
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, i) {
    if (i.enabled && !i.metaPixelId && !i.googleTagId) throw new AppError('validation', 'Bitte mindestens eine Meta-Pixel-ID oder eine Google-Tag-ID angeben.');
    if (i.metaCapiToken && !i.metaPixelId) throw new AppError('validation', 'Die Conversions API braucht die Pixel-ID.');
    if (i.googleAdsSendTo && !i.googleTagId) throw new AppError('validation', 'Für die Google-Ads-Conversion bitte auch die Google-Tag-ID angeben.');
    const prev = await trackingRow(ctx.tx);
    const tokenEncrypted = i.metaCapiToken === undefined ? (prev?.metaCapiTokenEncrypted ?? null) : i.metaCapiToken ? ctx.deps.crypto.encrypt(i.metaCapiToken) : null;
    const values = {
      enabled: i.enabled,
      metaPixelId: i.metaPixelId,
      metaCapiTokenEncrypted: i.metaPixelId ? tokenEncrypted : null,
      metaTestEventCode: i.metaTestEventCode === undefined ? (prev?.metaTestEventCode ?? null) : i.metaTestEventCode,
      googleTagId: i.googleTagId,
      googleAdsSendTo: i.googleAdsSendTo === undefined ? (prev?.googleAdsSendTo ?? null) : i.googleAdsSendTo,
    };
    // Neue bzw. weggefallene Dienste → Besucher werden erneut gefragt
    const version = !prev ? 1 : servicesKey(prev) === servicesKey(values) ? prev.consentVersion : prev.consentVersion + 1;
    await ctx.tx
      .insert(trackingSettings)
      .values({ tenantId: ctx.tenantId, ...values, consentVersion: version, updatedBy: ctx.actor.userId })
      .onConflictDoUpdate({ target: trackingSettings.tenantId, set: { ...values, consentVersion: version, updatedBy: ctx.actor.userId, updatedAt: new Date(), ...(i.metaCapiToken !== undefined ? { lastCapiError: null } : {}) } });
    await writeAudit(ctx.tx, {
      tenantId: ctx.tenantId,
      actorType: 'user',
      actorId: ctx.actor.userId,
      action: 'tracking.saved',
      targetType: 'tracking_settings',
      targetId: ctx.tenantId,
      // Schlüssel nie im Protokoll – nur, ob einer hinterlegt ist
      changes: { enabled: values.enabled, metaPixel: Boolean(values.metaPixelId), capi: Boolean(values.metaCapiTokenEncrypted), google: values.googleTagId?.slice(0, 3) ?? null, adsConversion: Boolean(values.googleAdsSendTo), consentVersion: version },
    });
    const parts = [values.metaPixelId ? `Meta-Pixel${values.metaCapiTokenEncrypted ? ' + Conversions API' : ''}` : null, values.googleTagId ? 'Google-Tag' : null].filter(Boolean);
    return {
      data: { consentVersion: version },
      summary: values.enabled ? `Tracking aktiv: ${parts.join(', ')} – nur nach Einwilligung der Besucher` : 'Tracking ausgeschaltet – keine Dienste auf OKUN-Seiten',
      object: { type: 'tracking_settings', id: ctx.tenantId, linkPath: '/settings/integrations?provider=tracking' },
    };
  },
});

/** Speicher-Schlüssel der Einwilligung im Browser (je Unternehmen; keine interne ID im Klartext) */
export function consentKey(tenantId: string) {
  return createHash('sha256').update(`okun-consent:${tenantId}`).digest('hex').slice(0, 16);
}

/** Browser-Konfiguration für eine öffentliche Seite bzw. ein Formular (null = kein Tracking, kein Banner) */
export async function publicTrackingFor(deps: CoreDeps, tenantId: string, opts: { privacyUrl: string; company: string }): Promise<PublicTrackingConfig | null> {
  const r = await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => trackingRow(tx));
  if (!r?.enabled || (!r.metaPixelId && !r.googleTagId) || !/^https:\/\//.test(opts.privacyUrl)) return null;
  return {
    key: consentKey(tenantId),
    version: r.consentVersion,
    company: opts.company,
    privacyUrl: opts.privacyUrl,
    meta: r.metaPixelId ? { pixelId: r.metaPixelId } : null,
    google: r.googleTagId ? { tagId: r.googleTagId, adsSendTo: r.googleAdsSendTo } : null,
  };
}

/**
 * Nach einer Anfrage: Einwilligung am Lead festhalten (wird mit ingestLead gespeichert) und – nur mit Marketing-
 * Einwilligung, aktuellem Banner-Stand und hinterlegtem Schlüssel – das Ereignis für die Conversions API einplanen.
 */
export async function scheduleLeadConversion(deps: CoreDeps, tx: Tx, tenantId: string, i: { leadId: string; tracking: SubmissionTracking | undefined; ip: string | null; userAgent: string | null; created: boolean; isTest: boolean; spam: boolean }) {
  const t = i.tracking;
  if (!t?.marketing || !i.created || i.isTest || i.spam) return false;
  const r = await trackingRow(tx);
  if (!r?.enabled || !r.metaPixelId || !r.metaCapiTokenEncrypted || t.version !== r.consentVersion) return false;
  const sealed = deps.crypto.encrypt(JSON.stringify({ ip: i.ip, ua: i.userAgent, fbp: t.fbp ?? null, fbc: t.fbc ?? null }));
  await enqueueJob(tx, 'tracking.metaCapi', { tenantId, payload: { leadId: i.leadId, eventId: t.eventId, url: t.url ?? null, sealed }, singletonKey: `capi:${t.eventId}` });
  return true;
}

/** Einwilligung des Banners in der Form, wie sie am Lead gespeichert wird */
export function trackingConsentRecord(t: SubmissionTracking | undefined, cfgVersion: number | null) {
  if (!t || cfgVersion === null || t.version !== cfgVersion) return undefined;
  return { statistics: t.statistics, marketing: t.marketing, version: t.version, at: new Date().toISOString(), source: 'okun_consent_banner' };
}

async function sendLeadToCapi(deps: CoreDeps, tenantId: string, p: { leadId: string; eventId: string; url: string | null; sealed: string }) {
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const r = await trackingRow(tx);
    const [lead] = await tx.select({ id: leads.id, contactId: leads.contactId, submittedAt: leads.submittedAt, consent: leads.consent, erasedAt: leads.erasedAt }).from(leads).where(eq(leads.id, p.leadId));
    const [contact] = lead ? await tx.select().from(contacts).where(eq(contacts.id, lead.contactId)) : [];
    return { r, lead, contact };
  });
  const { r, lead, contact } = data;
  // Einstellungen inzwischen geändert, Lead gelöscht oder ohne Marketing-Einwilligung → nichts senden
  if (!r?.enabled || !r.metaPixelId || !r.metaCapiTokenEncrypted || !lead || lead.erasedAt || !contact || contact.erasedAt || !lead.consent.tracking?.marketing) return { skipped: 'not_allowed' };
  const sealed = JSON.parse(deps.crypto.decrypt(p.sealed)) as { ip: string | null; ua: string | null; fbp: string | null; fbc: string | null };
  try {
    const res = await deps.external.metaCapi.send(
      r.metaPixelId,
      deps.crypto.decrypt(r.metaCapiTokenEncrypted),
      [
        {
          eventName: 'Lead',
          eventTime: Math.floor((lead.submittedAt ?? new Date()).getTime() / 1000),
          eventId: p.eventId,
          eventSourceUrl: p.url,
          user: { email: contact.email ? String(contact.email) : null, phone: contact.phoneNormalized, firstName: contact.firstName, lastName: contact.lastName, city: contact.city, country: contact.country || null, externalId: lead.id, ip: sealed.ip, userAgent: sealed.ua, fbp: sealed.fbp, fbc: sealed.fbc },
        },
      ],
      r.metaTestEventCode,
    );
    await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.update(trackingSettings).set({ lastCapiAt: new Date(), lastCapiError: null }).where(eq(trackingSettings.tenantId, tenantId)));
    return { sent: res.eventsReceived, test: Boolean(r.metaTestEventCode) };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unbekannter Fehler';
    await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.update(trackingSettings).set({ lastCapiError: { message: message.slice(0, 500), at: new Date().toISOString() } }).where(eq(trackingSettings.tenantId, tenantId)));
    if (err instanceof ExternalServiceError && err.retryable) throw err;
    return { failed: err instanceof ExternalServiceError ? err.code : 'error' };
  }
}

registerJobHandlers((deps) => ({
  'tracking.metaCapi': async (job) => sendLeadToCapi(deps, String(job.tenantId), job.payload as { leadId: string; eventId: string; url: string | null; sealed: string }),
}));

export const trackingActions = [saveTracking];
