import type { Platform, PlatformStatus } from '@okun/shared';

export interface AdIssue {
  field: string;
  severity: 'blocker' | 'warning';
  message: string;
}

export interface PreflightIssue {
  code: string;
  message: string;
  severity: 'blocker' | 'warning';
  fixPath?: string;
}

export interface AdContent {
  headlines: string[];
  descriptions: string[];
  primaryText: string;
  cta: string;
  displayUrl?: string;
  keywords: { text: string; match: 'broad' | 'phrase' | 'exact' }[];
  negativeKeywords: string[];
}

export interface AdRow {
  id: string;
  platform: Platform;
  name: string;
  format: string;
  status: PlatformStatus | 'ready' | 'archived';
  content: AdContent;
  creativeVersionIds: string[];
  destination: string | null;
  destinationUrl: string | null;
  revision: number;
  publishedRevision: number | null;
  externalIds: Record<string, string>;
  reviewStatus: string | null;
  statusConfirmedAt: string | null;
  updatedAt: string;
  issues: AdIssue[];
}

export interface PublishStep {
  key: string;
  status: 'pending' | 'done' | 'failed' | 'skipped';
  externalId?: string;
  error?: string;
  at?: string;
}

export interface PublishingData {
  preflight: {
    campaignIssues: PreflightIssue[];
    tariff: 'subscription' | 'performance' | null;
    platforms: {
      platform: Platform;
      mode: 'live' | 'sandbox' | null;
      account: { connectionId: string; resourceId: string; name: string; externalId: string; currency: string | null; paymentStatus: string } | null;
      budgetCents: number | null;
      ads: { id: string; name: string; revision: number; publishedRevision: number | null; status: string; issues: AdIssue[] }[];
      retargeting: RetargetingPreflight | null;
      issues: PreflightIssue[];
      ready: boolean;
    }[];
  };
  ads: AdRow[];
  nativeForm: {
    id: string;
    revision: number;
    status: string;
    draft: {
      steps: { id: string; kind: string; title: string; description?: string; questions: { id: string; label: string; contactField?: string; options: { label: string }[] }[] }[];
      settings: { privacyUrl: string };
      endings: { title: string }[];
    };
  } | null;
  latestRequest: { id: string; status: string; platforms: Platform[]; createdAt: string; finishedAt: string | null } | null;
  jobs: { id: string; platform: Platform; mode: 'live' | 'sandbox'; status: string; steps: PublishStep[]; attempt: number; lastError: { code: string; message: string; retryable: boolean } | null; updatedAt: string }[];
  pendingApproval: { id: string; snapshotHash: string; createdAt: string; requestedByType: string; snapshot: Snapshot } | null;
  platformRows: { id: string; platform: Platform; status: PlatformStatus; statusDetail: string | null; statusConfirmedAt: string | null; lastSyncedAt: string | null; externalCampaignId: string | null; budgetCents: number | null; lastError: { message: string; at: string } | null }[];
}

export interface Snapshot {
  campaignId: string;
  budgetType: 'daily' | 'total' | null;
  startDate: string | null;
  endDate: string | null;
  hardSpendLimitCents: number | null;
  tariff: string | null;
  platforms: { platform: Platform; accountResourceId: string | null; mode: 'live' | 'sandbox' | null; budgetCents: number | null; ads: { id: string; revision: number }[]; retargeting?: RetargetingPreflight }[];
}

/** Retargeting (nur Meta) in Startprüfung und Freigabeübersicht */
export interface RetargetingPreflight {
  active: boolean;
  pending: boolean;
  sharePercent: number;
  split: { mainCents: number; retargetingCents: number } | null;
  missingRtAds: number;
}

/** Kurztext für Startprüfung und Freigabe */
export function retargetingLine(r: RetargetingPreflight | null | undefined, unit: string): string | null {
  if (!r) return null;
  if (!r.active) return r.pending ? 'Retargeting wird ausgeschaltet (Retargeting-Anzeigengruppe pausiert, volles Budget für neue Interessenten)' : null;
  const split = r.split ? ` – ${(r.split.retargetingCents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' })} ${unit}` : '';
  return `Retargeting: ${r.sharePercent} % des Budgets${split}${r.pending ? ' (wird mit dieser Veröffentlichung übertragen)' : ''}${r.missingRtAds ? ` · ${r.missingRtAds} laufende Anzeige(n) erhalten eine Retargeting-Variante` : ''}`;
}

export const NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };
