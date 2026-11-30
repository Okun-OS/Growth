export type IntegrationState = 'connected' | 'disturbed' | 'available' | 'unavailable';
export type IntegrationCategory = 'ads' | 'communication' | 'crm' | 'calendar' | 'tracking' | 'automation';

export interface ConnectionIssue {
  code: string;
  level: 'error' | 'warning' | 'info';
  message: string;
  solution: string;
}

export interface SyncRun {
  id: string;
  connectionId: string;
  kind: string;
  trigger: 'webhook' | 'schedule' | 'manual' | 'reconcile';
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  stats: Record<string, number>;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface Connection {
  id: string;
  mode: 'live' | 'sandbox';
  status: string;
  accountLabel: string;
  connectedAt: string | null;
  lastSuccessAt: string | null;
  lastError: { code: string; message: string; at: string } | null;
  scopes: string[];
  resources: { id: string; type: string; name: string; externalId: string; currency: string | null; paymentStatus: string; verificationStatus: string; permissionsOk: boolean; selected: boolean }[];
  health: {
    level: 'ok' | 'warning' | 'error';
    issues: ConnectionIssue[];
    affects: string[];
    lastRun: SyncRun | null;
    campaigns: { id: string; name: string; status: string }[];
    usage: { key: string; label: string; hint: string; allowed: boolean }[];
    fieldMapping: string[];
  };
}

export interface LibraryEntry {
  provider: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  dataTypes: string[];
  requirement: string;
  core: boolean;
  liveAvailable: boolean;
  sandboxAvailable: boolean;
  state: IntegrationState;
  connectVia: 'oauth' | 'webhooks';
  syncScope: string[];
  connections: Connection[];
}

export interface CenterOverview {
  counts: Record<IntegrationState, number>;
  sandboxConnectionsEnabled: boolean;
  library: LibraryEntry[];
  settings: { autoSync: boolean; notifyOnError: boolean; staleAfterHours: number; updatedAt: string | null };
  kpis: { connected: number; available: number; syncHealthPercent: number | null; issues: number };
  setup: { steps: { key: string; label: string; done: boolean; required: boolean; unavailable?: boolean }[]; percent: number };
}

export interface LogRow {
  id: string;
  provider: string;
  action: string;
  status: 'success' | 'failure' | 'info';
  message: string;
  actorType: string;
  createdAt: string;
}

export interface SyncRunRow {
  run: SyncRun;
  provider: string;
  mode: 'live' | 'sandbox';
  accountLabel: string;
}

export interface MappingRule {
  source: string;
  target: string;
  required: boolean;
  leading: 'okun' | 'external';
}

export interface MappingConfig {
  direction: 'to_external' | 'from_external' | 'bidirectional';
  conflictRule: 'leading_system_wins' | 'newest_wins' | 'manual_review';
  mappings: MappingRule[];
  statusMapping: Record<string, string>;
  saved: boolean;
}

export interface FieldMappingData {
  connection: { id: string; provider: string; mode: 'live' | 'sandbox'; accountLabel: string };
  contact: MappingConfig;
  deal: MappingConfig;
  sources: { contact: { key: string; label: string }[]; deal: { key: string; label: string }[] };
  stages: { key: string; label: string }[];
  sample: { kind: 'test_lead' | 'example'; contact: Record<string, string | number>; deal: Record<string, string | number> };
}
