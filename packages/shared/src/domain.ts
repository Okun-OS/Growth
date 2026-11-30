/**
 * Zentrale Domänenkonstanten für OKUN Growth.
 * Werden von Datenbank, Backend, KI-Aktionen und Web gemeinsam genutzt,
 * damit keine parallelen, inkonsistenten Statusmodelle entstehen.
 */

// ---------------------------------------------------------------- Rollen
export const TENANT_ROLES = ['owner', 'admin', 'marketing', 'sales', 'viewer'] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const STAFF_ROLES = ['management', 'finance', 'support', 'tech', 'audit'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const PERMISSIONS = [
  'tenant:read',
  'tenant:manage', // Unternehmensdaten, Nutzer & Rechte
  'billing:read',
  'billing:manage', // Tarifwahl, Zahlungsmethoden (nur Owner/Admin)
  'profile:read',
  'profile:write', // Unternehmensprofil, Angebote, Zielgruppen, Wissen
  'brand:write', // globales Markenprofil (S37/U25)
  'campaign:read',
  'campaign:write', // interne Entwürfe
  'campaign:publish', // externe Veröffentlichung, Budget
  'creative:write',
  'creative:generate', // kostenpflichtige Generierung
  'lead:read',
  'lead:write',
  'lead:export',
  'setter:read',
  'setter:manage',
  'message:send', // externe Nachrichten (WhatsApp)
  'integration:read',
  'integration:manage',
  'automation:manage', // Autopilot-Regeln, Freigaben
  'ai:use',
  'privacy:manage', // Datenauskunft, Löschung, Aufbewahrungsfristen (nur Owner/Admin)
  'account:close', // Kontoschließung beantragen oder zurückziehen (nur Owner)
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Rollenmatrix (Vorschlag, in docs/ROLLENMATRIX.md dokumentiert; finale Freigabe offen). */
export const ROLE_PERMISSIONS: Record<TenantRole, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => p !== 'account:close'),
  marketing: [
    'tenant:read', 'billing:read', 'profile:read', 'profile:write', 'campaign:read', 'campaign:write',
    'campaign:publish', 'creative:write', 'creative:generate', 'lead:read', 'setter:read',
    'integration:read', 'automation:manage', 'ai:use',
  ],
  sales: [
    'tenant:read', 'profile:read', 'campaign:read', 'lead:read', 'lead:write', 'lead:export',
    'setter:read', 'setter:manage', 'message:send', 'integration:read', 'ai:use',
  ],
  viewer: ['tenant:read', 'profile:read', 'campaign:read', 'lead:read', 'setter:read', 'integration:read'],
};

export function roleHas(role: TenantRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

// ---------------------------------------------------------------- Automatisierung
export const AUTOMATION_MODES = ['manual', 'copilot', 'autopilot'] as const;
export type AutomationMode = (typeof AUTOMATION_MODES)[number];

// ---------------------------------------------------------------- Kampagnen
export const CAMPAIGN_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_GOALS = ['leads', 'appointments', 'sales', 'awareness'] as const;
export type CampaignGoal = (typeof CAMPAIGN_GOALS)[number];

export const PLATFORMS = ['meta', 'google'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Status je Plattform – nur extern bestätigte Zustände (P30, E20). */
export const PLATFORM_STATUSES = [
  'draft', 'submitting', 'in_review', 'active', 'paused', 'rejected', 'error', 'unknown',
] as const;
export type PlatformStatus = (typeof PLATFORM_STATUSES)[number];

export const PLATFORM_CAMPAIGN_TYPES = ['meta_leads', 'meta_traffic', 'google_search', 'google_demand_gen', 'google_pmax'] as const;
export type PlatformCampaignType = (typeof PLATFORM_CAMPAIGN_TYPES)[number];

export const WIZARD_STEPS = ['goal', 'offer_audience', 'budget', 'strategy_creatives', 'lead_process', 'review'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const STEP_STATES = ['open', 'in_progress', 'complete', 'review_required'] as const;
export type StepState = (typeof STEP_STATES)[number];

export const CONVERSION_PATHS = ['meta_instant_form', 'google_lead_form', 'external_website', 'okun_landing_page', 'okun_form', 'appointment'] as const;
export type ConversionPath = (typeof CONVERSION_PATHS)[number];

// ---------------------------------------------------------------- Leads
export const PIPELINE_STAGES = ['new', 'qualifying', 'qualified', 'appointment', 'offer', 'customer', 'lost'] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const LEAD_SOURCES = ['meta_form', 'google_form', 'okun_form', 'okun_page', 'external_site', 'manual', 'import', 'whatsapp'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_PLATFORMS = ['meta', 'google', 'okun', 'external', 'manual', 'import'] as const;
export type LeadPlatform = (typeof LEAD_PLATFORMS)[number];

export const QUALIFICATION_STATUSES = ['unknown', 'qualified', 'not_qualified', 'review'] as const;
export type QualificationStatus = (typeof QUALIFICATION_STATUSES)[number];

// ---------------------------------------------------------------- Abrechnung (S. 99–101 verbindlich)
export const TARIFFS = ['subscription', 'performance'] as const;
export type Tariff = (typeof TARIFFS)[number];

/** Verbindliche Grundpreise laut Auftraggeber (B01). Keine weiteren Preise erfinden. */
export const TARIFF_PRICES_CENTS: Record<Tariff, { amountCents: number; unit: 'month' | 'billable_lead' }> = {
  subscription: { amountCents: 19900, unit: 'month' },
  performance: { amountCents: 5000, unit: 'billable_lead' },
};

/** Abrechnungsstatus – strikt getrennt vom Qualifizierungsstatus (B06, LC40). */
export const BILLABLE_STATUSES = ['billable', 'excluded', 'in_review', 'credited'] as const;
export type BillableStatus = (typeof BILLABLE_STATUSES)[number];

export const EXCLUSION_REASONS = [
  'duplicate', 'incomplete_contact', 'invalid_data', 'spam', 'bot', 'test', 'not_attributable', 'not_managed_ad',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

// ---------------------------------------------------------------- Setter
export const SETTER_AI_STATES = ['active', 'paused', 'stopped'] as const;
export type SetterAiState = (typeof SETTER_AI_STATES)[number];

export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled', 'blocked'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const WA_TEMPLATE_STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'paused', 'disabled'] as const;
export type WaTemplateStatus = (typeof WA_TEMPLATE_STATUSES)[number];

// ---------------------------------------------------------------- Integrationen
export const INTEGRATION_PROVIDERS = [
  'meta_ads', 'google_ads', 'whatsapp', 'google_calendar', 'microsoft_calendar', 'calcom', 'okun_crm', 'hubspot',
  'pipedrive', 'salesforce', 'gtm', 'ga4', 'make', 'zapier', 'custom_api',
] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const CONNECTION_MODES = ['live', 'sandbox'] as const;
export type ConnectionMode = (typeof CONNECTION_MODES)[number];

export const CONNECTION_STATUSES = ['pending', 'connected', 'error', 'expired', 'disconnected'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

// ---------------------------------------------------------------- KI
export const AI_TASKS = [
  'chat', 'planning', 'strategy', 'copy', 'setter', 'classification', 'image_premium', 'image_fast', 'video',
  'transcription', 'embedding',
] as const;
export type AiTask = (typeof AI_TASKS)[number];

export const ACTOR_TYPES = ['user', 'ai', 'system', 'staff', 'integration'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Wirkungsklasse einer Aktion – steuert Freigabe- und Kostenprüfung (D08.4, AI02). */
export const ACTION_EFFECTS = ['read', 'internal', 'cost', 'external'] as const;
export type ActionEffect = (typeof ACTION_EFFECTS)[number];

export const NOTIFICATION_TYPES = [
  'lead_new', 'appointment_booked', 'approval_required', 'ai_activity', 'ad_rejected', 'budget_alert',
  'integration_error', 'billing', 'publish_status', 'system',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
