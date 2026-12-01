/**
 * Retargeting auf Meta (Stufe 1): Menschen erneut ansprechen, die mit der Facebook-Seite, dem Instagram-Profil oder dem
 * Sofortformular interagiert, aber noch keine Anfrage abgeschickt haben. Eigene Anzeigengruppe mit festem Anteil am
 * Meta-Budget; Interaktionszielgruppen entstehen beim Veröffentlichen bei Meta (keine personenbezogenen Daten bei OKUN).
 */
import { z } from 'zod';

export const RETARGETING_SOURCES = ['lead_form', 'facebook_page', 'instagram', 'website'] as const;
export type RetargetingSource = (typeof RETARGETING_SOURCES)[number];

export const RETARGETING_SOURCE_LABEL: Record<RetargetingSource, string> = {
  lead_form: 'Formular geöffnet, aber nicht abgeschickt',
  facebook_page: 'Interaktion mit deiner Facebook-Seite oder deinen Anzeigen',
  instagram: 'Interaktion mit deinem Instagram-Profil oder deinen Anzeigen',
  website: 'Besuch deiner OKUN-Landingpage ohne Anfrage (Meta-Pixel, nur mit Einwilligung)',
};
/** Meta: Website-Besucher (Pixel) höchstens 180 Tage */
export const META_WEBSITE_MAX_DAYS = 180;

export interface RetargetingSettings {
  enabled: boolean;
  /** Anteil am Meta-Budget der Kampagne für die Retargeting-Anzeigengruppe */
  sharePercent: number;
  /** Zeitfenster der Interaktionen in Tagen (Formular-Interaktionen bei Meta höchstens 90 Tage) */
  windowDays: number;
  sources: RetargetingSource[];
}

export const RETARGETING_SHARE_OPTIONS = [10, 15, 20, 25, 30, 40, 50] as const;
export const RETARGETING_WINDOW_OPTIONS = [7, 14, 30, 60, 90, 180] as const;
/** Meta: Formular-Interaktionen höchstens 90 Tage, Seite und Instagram höchstens 730 Tage */
export const META_LEAD_FORM_MAX_DAYS = 90;
/** Kleinstes Tagesbudget einer Anzeigengruppe, das OKUN zulässt (Meta verlangt ein Mindestbudget je Tag) */
export const RETARGETING_MIN_DAILY_CENTS = 100;

export const DEFAULT_RETARGETING: RetargetingSettings = { enabled: false, sharePercent: 20, windowDays: 30, sources: ['lead_form', 'facebook_page', 'instagram'] };

export const retargetingInput = z.object({
  enabled: z.boolean(),
  sharePercent: z.number().int().min(5).max(50),
  windowDays: z.number().int().min(1).max(180),
  sources: z.array(z.enum(RETARGETING_SOURCES)).min(1).max(4),
});
export type RetargetingInput = z.infer<typeof retargetingInput>;

export function retargetingOf(v: Partial<RetargetingSettings> | null | undefined): RetargetingSettings {
  return { ...DEFAULT_RETARGETING, ...(v ?? {}), sources: [...new Set(v?.sources?.length ? v.sources : DEFAULT_RETARGETING.sources)] };
}

/**
 * Aufteilung des Meta-Budgets: Retargeting erhält den Anteil (kaufmännisch gerundet), die Neukunden-Anzeigengruppe den
 * Rest. Summe = Gesamtbudget, es wird nie mehr ausgegeben als geplant.
 */
export function retargetingSplit(budgetCents: number, sharePercent: number): { mainCents: number; retargetingCents: number } {
  const retargetingCents = Math.round((budgetCents * sharePercent) / 100);
  return { mainCents: budgetCents - retargetingCents, retargetingCents };
}

/** Tage der Laufzeit (inklusive) für Gesamtbudgets; null ohne Enddatum */
export function runDays(start: string | null, end: string | null): number | null {
  if (!end) return null;
  const s = start ? Date.parse(`${start}T00:00:00Z`) : Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return null;
  return Math.round((e - s) / 86_400_000) + 1;
}

/** Zustand der Retargeting-Zielgruppe bei Meta (aus dem Statusabgleich) */
export interface RetargetingAudienceState {
  /** Größenspanne laut Meta; null, wenn (noch) nicht bekannt */
  sizeLower: number | null;
  sizeUpper: number | null;
  /** 'ready' = nutzbar, 'too_small' = noch zu klein, 'blocked' = nicht nutzbar, 'building' = wird befüllt, 'unknown' */
  status: 'ready' | 'too_small' | 'blocked' | 'building' | 'unknown' | 'sandbox';
  detail: string | null;
  checkedAt: string;
}

/** Bei Meta umgesetzte Retargeting-Einstellung einer Kampagne (für Folgeveröffentlichungen und Budgetänderungen) */
export interface RetargetingAppliedState {
  enabled: boolean;
  sharePercent: number;
  windowDays: number;
  sources: RetargetingSource[];
  mainCents: number;
  retargetingCents: number;
  /** Pixel und Seitenpfade der Quelle „Website-Besucher“ beim Übertragen (Änderung → Regel aktualisieren) */
  websiteKey?: string;
  appliedAt: string;
  audience?: RetargetingAudienceState | null;
}
