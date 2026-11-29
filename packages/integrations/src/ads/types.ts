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
}
