/**
 * Publishing-Adapter je Werbeplattform (P02, P29–P34, API01–API04).
 * Die Publishing Engine im Core zerlegt eine Veröffentlichung in idempotente Einzelschritte;
 * Adapter führen genau einen Schritt aus und können bei unklarem Ergebnis (Timeout) per
 * `findExisting` abgleichen, bevor erneut gesendet wird (keine doppelten Anzeigen).
 */
import type { AdapterMode } from '../types.js';

export interface AdsConnectionContext {
  connectionId: string;
  mode: AdapterMode;
  accessToken: string | null;
  /** Meta: act_<id>; Google: Kunden-ID ohne Bindestriche */
  adAccountId: string;
  pageId?: string | null;
  instagramActorId?: string | null;
  loginCustomerId?: string | null;
  currency: string;
  timezone: string;
  /** Google: Refresh-Token der Verbindung (Zugriffs-Token erzeugt der Adapter selbst) */
  refreshToken?: string | null;
  /** Google: Zustellung der Lead-Formular-Leads an OKUN (URL und google_key der Verbindung) */
  leadWebhook?: { url: string; secret: string } | null;
  /** Lädt eine Bilddatei des Mandanten für den Upload (nur im Veröffentlichungsauftrag gesetzt) */
  loadAsset?: (assetId: string) => Promise<{ data: Buffer; mimeType: string; filename: string } | null>;
}

export type PublishStepKind =
  | 'campaign'
  | 'adset'
  | 'lead_form'
  | 'image_asset'
  | 'creative'
  | 'ad'
  | 'ad_group'
  | 'keywords'
  | 'responsive_search_ad'
  | 'lead_form_asset'
  /** Meta: Interaktionszielgruppe (Retargeting) anlegen bzw. ihre Regel aktualisieren */
  | 'custom_audience'
  /** Meta: bestehende Anzeigengruppe ändern (Budget, Status) – z. B. Budgetaufteilung beim Einschalten des Retargetings */
  | 'adset_update'
  | 'activate';

export interface PublishStepSpec {
  key: string;
  kind: PublishStepKind;
  /** Eindeutige Kennung, die bei der Plattform im Namen/Label hinterlegt wird (Abgleich nach Timeout) */
  idempotencyLabel: string;
  payload: Record<string, unknown>;
  /** Schlüssel vorheriger Schritte, deren externe IDs benötigt werden */
  dependsOn: string[];
}

export interface PlatformStatusSnapshot {
  campaignStatus: 'in_review' | 'active' | 'paused' | 'rejected' | 'error' | 'unknown';
  detail: string | null;
  ads: Record<string, { status: 'in_review' | 'active' | 'paused' | 'rejected' | 'error' | 'unknown'; reviewFeedback?: string | null }>;
  checkedAt: string;
}

export interface PlatformMetricRow {
  date: string;
  externalAdId: string | null;
  impressions: number;
  clicks: number;
  spendCents: number;
  leads: number | null;
}

export interface PreflightIssue {
  code: string;
  message: string;
  severity: 'blocker' | 'warning';
  fixPath?: string;
}

export interface AdsPublisher {
  readonly platform: 'meta' | 'google';
  readonly mode: AdapterMode;
  /** Technische Startprüfung (P25): Rechte, Zahlung, Verifizierung, Seite, Formate. */
  preflight(ctx: AdsConnectionContext, steps: PublishStepSpec[]): Promise<PreflightIssue[]>;
  executeStep(ctx: AdsConnectionContext, step: PublishStepSpec, refs: Record<string, string>): Promise<{ externalId: string }>;
  findExisting(ctx: AdsConnectionContext, step: PublishStepSpec): Promise<string | null>;
  setDelivery(ctx: AdsConnectionContext, externalId: string, level: 'campaign' | 'ad', state: 'active' | 'paused'): Promise<void>;
  fetchStatus(ctx: AdsConnectionContext, externalCampaignId: string, externalAdIds: string[]): Promise<PlatformStatusSnapshot>;
  fetchMetrics(ctx: AdsConnectionContext, externalCampaignId: string, from: string, to: string): Promise<PlatformMetricRow[]>;
  /**
   * Budget einer laufenden Kampagne ändern (C16). Die Budgetart (Tag/Gesamt) bleibt unverändert – ein Wechsel
   * erfordert bei den Plattformen neue Anzeigengruppen. `target.externalIds` enthält alle bekannten externen IDs
   * (z. B. Meta-Anzeigengruppen), damit Live-Adapter das richtige Objekt ändern.
   */
  updateBudget(ctx: AdsConnectionContext, target: CampaignTarget, budget: { type: 'daily' | 'total'; amountCents: number }): Promise<void>;
  /** Laufzeitende setzen oder entfernen (`endDate` als YYYY-MM-DD in der Zeitzone des Werbekontos). */
  updateSchedule(ctx: AdsConnectionContext, target: CampaignTarget, schedule: { endDate: string | null }): Promise<void>;
  /** Größe und Nutzbarkeit von Zielgruppen laut Plattform (Retargeting); nur Meta */
  audienceStatus?(ctx: AdsConnectionContext, audienceIds: string[]): Promise<Record<string, AudienceStatus>>;
}

export interface AudienceStatus {
  sizeLower: number | null;
  sizeUpper: number | null;
  status: 'ready' | 'too_small' | 'blocked' | 'building' | 'unknown' | 'sandbox';
  detail: string | null;
}

export interface CampaignTarget {
  externalCampaignId: string;
  externalIds: Record<string, string>;
  /** Retargeting aktiv: Anteil der Retargeting-Anzeigengruppe (externalIds.adset_rt) am Budget */
  retargetingSharePercent?: number | null;
}
