import type { AutomationMode, Platform, PlatformStatus, ResolvedPeriod, RetargetingAppliedState, RetargetingSettings } from '@okun/shared';
import type { CampaignDetail } from '../CampaignSetupPage';

export interface Metric {
  current: number | null;
  previous: number | null;
  change: number | null;
}

export interface WorkspaceData extends CampaignDetail {
  platforms: {
    id: string;
    platform: Platform;
    status: PlatformStatus;
    statusDetail: string | null;
    campaignType: string | null;
    budgetCents: number | null;
    connectionId: string | null;
    adAccountResourceId: string | null;
    externalCampaignId: string | null;
    statusConfirmedAt: string | null;
    lastSyncedAt: string | null;
    lastError: { code: string; message: string; at: string } | null;
    mode: 'live' | 'sandbox' | null;
  }[];
  tasks: { id: string; title: string; kind: 'manual' | 'system' | 'ai'; status: 'open' | 'done'; linkPath: string | null; systemRef: { type: string; id: string } | null; createdAt: string; completedAt: string | null }[];
  personas: { id: string; name: string }[];
  automationPolicy: {
    mode: AutomationMode;
    allowedActions: string[];
    maxBudgetShiftPercent: number;
    maxDailyChangeCents: number;
    cooldownHours: number;
    minClicks: number;
    minLeads: number;
    learningPhaseDays: number;
    maxActionsPerDay: number;
    emergencyStop: boolean;
    confirmedAt: string | null;
  } | null;
  period: ResolvedPeriod;
  kpis: {
    leads: Metric;
    appointments: Metric & { cancelled: number; unqualified: number };
    cpl: Metric & { spendCents: number | null; attributableLeads: number; spendAvailable: boolean; partial: boolean };
    customers: Metric & { available: boolean };
    dataStartsOn: string;
    lastSyncedAt: string | null;
  };
  series: { date: string; leads: number | null; appointments: number | null; cplCents: number | null; spendCents: number | null }[];
  activeCreatives: { id: string; name: string; status: string; format: string; previewAssetId: string | null }[];
  recommendations: {
    id: string;
    title: string;
    summary: string;
    expectedImpact: string;
    risks: string[];
    costImpactCents: number | null;
    rationale: { period: { from: string; to: string }; dataBasis: string[]; hypotheses: string[]; assumptions: string[]; uncertainty: string; alternatives: string[]; dataFreshness: string };
  }[];
  goalProgress: { target: number; actual: number; from: string | null; to: string | null } | null;
  costBreakdown: {
    rows: { platform: string; spendCents: number | null; leads: number; cplCents: number | null; partial: boolean; lastSyncedAt: string | null }[];
    total: { spendCents: number | null; leads: number; cplCents: number | null };
  };
  /** Retargeting auf Meta: Einstellung, umgesetzter Stand, Ergebnisse der Retargeting-Anzeigengruppe */
  retargeting: {
    available: boolean;
    settings: RetargetingSettings;
    plannedSplit: { mainCents: number; retargetingCents: number; budgetType: 'daily' | 'total' } | null;
    applied: RetargetingAppliedState | null;
    pending: boolean;
    sandbox: boolean;
    websiteAvailable: boolean;
    metrics: { spendCents: number; impressions: number; clicks: number; platformLeads: number; days: number } | null;
  } | null;
}

export const TABS = [
  { key: 'performance', label: 'Performance' },
  { key: 'strategy', label: 'Strategie' },
  { key: 'creatives', label: 'Creatives' },
  { key: 'ads', label: 'Anzeigen' },
  { key: 'leads', label: 'Leads' },
  { key: 'automation', label: 'Automatisierung' },
  { key: 'settings', label: 'Einstellungen' },
] as const;
export type TabKey = (typeof TABS)[number]['key'];

export const PLATFORM_NAME: Record<string, string> = { meta: 'Meta', google: 'Google', okun: 'OKUN', manual: 'Manuell', import: 'Import' };
