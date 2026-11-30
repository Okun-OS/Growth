import type { ResolvedPeriod, SetterDefinition, SetterIssue } from '@okun/shared';

export type AiState = 'active' | 'paused' | 'stopped';
export type ConfigStatus = 'draft' | 'active' | 'paused';
export type TemplateStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'paused' | 'disabled';
export type TemplatePurpose = 'first_message' | 'followup' | 'reminder' | 'booking_confirmation' | 'no_show' | 'reactivation';

export interface Rate {
  num: number;
  den: number;
  value: number | null;
}

export interface SetterKpis {
  from: string;
  to: string;
  conversations: number;
  contactAttempts: number;
  delivery: Rate;
  failed: number;
  responseRate: Rate;
  qualified: number;
  booked: number;
  appointmentRate: Rate;
  noShows: number;
  medianResponseSeconds: number | null;
  /** Alle gesendeten Nachrichten an Leads im Zeitraum */
  touchpoints: number;
  /** Median Eingang des Leads → Erstnachricht (Sekunden) */
  speedToLeadSeconds: number | null;
  /** Qualifiziert, aber (noch) ohne Termin */
  hotLeads: number;
  settingRate: Rate;
  showRate: Rate;
  definitions: Record<'cohort' | 'delivery' | 'responseRate' | 'appointmentRate' | 'responseTime' | 'touchpoints' | 'speedToLead' | 'hotLeads' | 'settingRate' | 'showRate', string>;
}

export interface WaTemplate {
  id: string;
  name: string;
  language: string;
  category: 'marketing' | 'utility' | 'authentication';
  purpose: TemplatePurpose;
  body: string;
  variables: string[];
  status: TemplateStatus;
  rejectionReason: string | null;
  version: number;
  syncedAt: string | null;
  updatedAt: string;
}

export interface SetterOverview {
  configs: {
    id: string;
    campaignId: string | null;
    campaignName: string | null;
    setterEnabled: boolean | null;
    status: ConfigStatus;
    publishedVersionNo: number | null;
    revision: number;
    draft: SetterDefinition;
    updatedAt: string;
    issues: SetterIssue[];
  }[];
  defaultConfigId: string | null;
  globalStatus: ConfigStatus;
  whatsapp: { connectionId: string; mode: 'live' | 'sandbox'; label: string; phone: string | null; liveReady: boolean } | null;
  calendars: number;
  calendarConnections: { id: string; provider: string; mode: string; label: string }[];
  templates: WaTemplate[];
  checklist: { automaticStart: boolean; booking: boolean; qualification: boolean; followups: boolean };
  sources: { source: string; n: number }[];
  campaigns: { id: string; name: string; status: string; setterEnabled: boolean }[];
  knowledge: { key: string; label: string; confirmedEntries: number; activeOffers: number; ready: boolean }[];
  publishedDefinition: SetterDefinition | null;
  readiness: SetterReadiness;
  kpis: SetterKpis;
  funnel: SetterFunnel;
  weakPoints: SetterWeakPoints;
  period: ResolvedPeriod;
}

/** WA36: Befunde aus echten Gesprächen – Datengrundlage, Nutzen, Vorschläge, Risiken; vorbereitet werden nur Entwürfe. */
export interface TemplateRevisionState {
  templateId: string;
  name: string;
  status: TemplateStatus;
  version: number;
  body: string;
}

export type SetterFindingAction =
  | { type: 'template_revision'; templateId: string; templateName: string; body: string; revision: TemplateRevisionState | null }
  | { type: 'guide_revision'; label: string; linkPath: string; prompt: string }
  | { type: 'link'; label: string; linkPath: string };

export interface SetterFinding {
  key: string;
  kind: 'template' | 'reply_rate' | 'phase' | 'opt_out' | 'handover';
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  evidence: string;
  benefit: string;
  suggestions: string[];
  risks: string[];
  action: SetterFindingAction | null;
}

export interface SetterWeakPoints {
  total: number;
  minConversations: number;
  sandbox: boolean;
  period: string;
  findings: SetterFinding[];
  note: string | null;
}

export interface TemplateRevisionProposal {
  templateId: string;
  templateName: string;
  before: string;
  after: string;
  changed: boolean;
  issues: { field: string; message: string }[];
  rationale: string;
  note: string;
  isSandbox: boolean;
  finding: { title: string; detail: string } | null;
}

export type FunnelDropReason = 'opt_out' | 'handover' | 'no_reply' | 'closed';

export interface SetterFunnel {
  from: string;
  to: string;
  total: number;
  outcomes: Record<'booked' | 'opt_out' | 'handover' | 'no_reply' | 'closed' | 'active', number>;
  phases: { key: string; label: string; reached: number; medianMinutes: number | null; transitions: number; dropped: Record<FunnelDropReason, number>; current: number }[];
  definitions: Record<'cohort' | 'reached' | 'duration' | 'dropped' | 'noReply', string>;
}

export interface HandoverSummary {
  reason: string;
  createdAt: string;
  collected: { key: string; label: string; value: string }[];
  open: { key: string; label: string; required: boolean }[];
  qualification: { status: string; score: number | null };
  appointment: { id: string; startsAt: string; status: string } | null;
  lastMessages: { from: 'lead' | 'setter' | 'mitarbeiter'; text: string; at: string }[];
}

export interface ConversationRow {
  id: string;
  leadId: string | null;
  /** Hot Lead seit (qualifiziert, aber noch kein Termin) */
  hotSince?: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  campaignId: string | null;
  campaignName: string | null;
  source: string;
  aiState: AiState;
  phase: string;
  humanOwnerUserId: string | null;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string;
  lastInboundAt: string | null;
  qualificationStatus: string | null;
  createdAt: string;
}

export interface MessageRow {
  id: string;
  direction: 'in' | 'out';
  author: 'lead' | 'ai' | 'user' | 'system';
  authorUserId: string | null;
  body: string;
  kind: 'text' | 'template' | 'media' | 'booking';
  purpose: string;
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'cancelled' | 'blocked';
  blockReason: string | null;
  error: string | null;
  scheduledFor: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface ConversationDetail {
  conversation: {
    id: string;
    aiState: AiState;
    phase: string;
    status: 'open' | 'closed';
    source: string;
    humanOwnerUserId: string | null;
    handoverReason: string | null;
    handoverSummary: HandoverSummary | null;
    rescheduleAppointmentId: string | null;
    /** Hot Lead seit (qualifiziert, aber noch kein Termin) */
    hotSince?: string | null;
    hotReason?: string | null;
    optOutAt: string | null;
    lastInboundAt: string | null;
    awaitingReplySince: string | null;
    followupStep: number;
    collected: Record<string, string>;
    offeredSlots: { id: string; start: string; end: string; label?: string }[];
  };
  window: { open: boolean; endsAt: string | null };
  contact: { id: string; firstName: string; lastName: string; company: string; phone: string | null; email: string | null; jobTitle: string; city: string } | null;
  lead: {
    id: string;
    platform: string;
    source: string;
    answers: { key: string; label: string; value: unknown }[];
    consent: { whatsapp?: { granted: boolean; at: string; source: string; scope: string } };
    qualificationStatus: string;
    score: number | null;
    scoreDetails: { criterion: string; points: number; source: string }[];
    pipelineStage: string;
    contactStop: boolean;
    isTest: boolean;
    receivedAt: string;
  } | null;
  campaign: { id: string; name: string } | null;
  owner: { id: string; name: string; email: string } | null;
  messages: MessageRow[];
  appointments: { id: string; startsAt: string; endsAt: string; status: string; provider: string; bookedBy: string; timezone: string }[];
  notes: { id: string; body: string; createdAt: string; authorType: string }[];
  events: { id: string; type: string; summary: string; occurredAt: string; actorType: string }[];
  templates: { id: string; name: string; purpose: TemplatePurpose; body: string }[];
}

export interface ConfigDetail {
  config: { id: string; campaignId: string | null; status: ConfigStatus; revision: number; publishedVersionNo: number | null; updatedAt: string; draft: SetterDefinition };
  published: SetterDefinition | null;
  draftDiffersFromPublished: boolean;
  issues: SetterIssue[];
  versions: { versionNo: number; createdAt: string; publishedBy: string | null }[];
}

export interface SimulationRun {
  id: string;
  scenario: string;
  transcript: { role: 'lead' | 'setter' | 'system'; text: string; at: string; meta?: Record<string, unknown> }[];
  outcome: {
    turns?: number;
    optOut?: boolean;
    handover?: string | null;
    booked?: string | null;
    isSandbox?: boolean;
    state?: { stopped: boolean; source: 'draft' | 'published' };
    collected?: Record<string, string>;
  };
  rating: number | null;
  corrections: { turn: number; better: string }[];
  createdAt: string;
}

export interface KnowledgeEntry {
  id: string;
  title: string;
  body: string;
  status: 'draft' | 'confirmed' | 'outdated' | 'archived';
  sourceType: string;
  sourceUrl: string | null;
  campaignId: string | null;
  validUntil: string | null;
  version: number;
  updatedAt: string;
  lastReviewedAt: string | null;
  categoryKey: string | null;
  categoryName: string | null;
  expired: boolean;
}

export const SOURCE_LABEL: Record<string, string> = {
  meta: 'Meta Ads',
  google: 'Google Ads',
  okun: 'Landingpage / Quiz',
  crm: 'CRM / Import',
  inbound_whatsapp: 'Eingehend (WhatsApp)',
  manual: 'Manuell',
};

export interface SetterReadiness {
  items: { key: 'connection' | 'consent' | 'template' | 'first_message' | 'guidelines' | 'simulation' | 'active'; label: string; done: boolean; required: boolean; detail: string; linkPath: string }[];
  ready: boolean;
  active: boolean;
  simulated: boolean;
}
