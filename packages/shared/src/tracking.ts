/**
 * Tracking auf OKUN-Seiten und -Formularen (L04, L33, I22, API02): Einwilligungsbanner, Meta-Pixel + Conversions API,
 * Google-Tag (GA4 bzw. Google Ads, Consent Mode v2). Nichts wird vor der Einwilligung geladen oder übertragen.
 */
import { z } from 'zod';

export const META_PIXEL_RE = /^\d{5,20}$/;
/** G-… (Google Analytics 4), AW-… (Google Ads), GT-… (Google-Tag) */
export const GOOGLE_TAG_RE = /^(G|AW|GT)-[A-Z0-9]{4,20}$/;
/** Google-Ads-Conversion: AW-<Konto>/<Label> */
export const GOOGLE_ADS_SEND_TO_RE = /^AW-\d{6,15}\/[A-Za-z0-9_-]{4,40}$/;
export const META_TEST_CODE_RE = /^TEST[A-Z0-9]{2,20}$/;

/** Konfiguration, die eine öffentliche Seite bzw. ein Formular im Browser erhält (keine Geheimnisse) */
export interface PublicTrackingConfig {
  /** Speicher-Schlüssel der Einwilligung je Unternehmen (Hash, keine interne ID) */
  key: string;
  /** Version der eingesetzten Dienste – bei Änderung wird erneut gefragt */
  version: number;
  company: string;
  privacyUrl: string;
  meta: { pixelId: string } | null;
  google: { tagId: string; adsSendTo: string | null } | null;
}

/** Einwilligung, wie sie im Browser gespeichert und mit einer Anfrage übermittelt wird */
export interface ConsentDecision {
  v: number;
  statistics: boolean;
  marketing: boolean;
  at: number;
}

/** Welche Kategorie ein Dienst braucht: GA4 → Statistik, Meta und Google Ads → Marketing */
export function trackingCategories(cfg: Pick<PublicTrackingConfig, 'meta' | 'google'>) {
  const google = cfg.google?.tagId ?? '';
  return {
    statistics: google.startsWith('G-') || google.startsWith('GT-'),
    marketing: Boolean(cfg.meta) || google.startsWith('AW-') || Boolean(cfg.google?.adsSendTo),
  };
}

/** Eingabe der Einstellungen (Integrationscenter). Der Conversions-API-Schlüssel ist nur schreibbar. */
export const trackingInput = z.object({
  enabled: z.boolean(),
  metaPixelId: z.string().trim().regex(META_PIXEL_RE, 'Pixel-ID: nur Ziffern (Events Manager → Datenquellen)').nullable(),
  /** undefined = unverändert, null = entfernen */
  metaCapiToken: z.string().trim().min(20).max(1000).nullable().optional(),
  metaTestEventCode: z.string().trim().toUpperCase().regex(META_TEST_CODE_RE, 'Test-Code im Format TEST…').nullable().optional(),
  googleTagId: z.string().trim().toUpperCase().regex(GOOGLE_TAG_RE, 'Google-Tag-ID im Format G-…, AW-… oder GT-…').nullable(),
  googleAdsSendTo: z.string().trim().regex(GOOGLE_ADS_SEND_TO_RE, 'Conversion im Format AW-123456789/Label').nullable().optional(),
});
export type TrackingInput = z.infer<typeof trackingInput>;

/** Tracking-Angaben einer Formular-Einreichung (nur mit Einwilligung gesetzt) */
export const submissionTrackingSchema = z.object({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  statistics: z.boolean(),
  marketing: z.boolean(),
  version: z.number().int().min(1).max(1_000_000),
  fbp: z.string().regex(/^fb\.\d\.\d{10,16}\.\d{1,30}$/).optional(),
  fbc: z.string().regex(/^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,500}$/).optional(),
  url: z.string().url().max(2000).optional(),
});
export type SubmissionTracking = z.infer<typeof submissionTrackingSchema>;
