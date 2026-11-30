/** Deutsche UI-Bezeichnungen (Du-Ansprache gemäß Konzept). */
import type {
  BillableStatus,
  CampaignGoal,
  CampaignStatus,
  ConversionPath,
  ExclusionReason,
  PipelineStage,
  PlatformStatus,
  TenantRole,
  AutomationMode,
  LeadSource,
  QualificationStatus,
  ConnectionStatus,
} from './domain.js';

export const CAMPAIGN_STATUS_LABEL: Record<CampaignStatus, string> = {
  draft: 'Entwurf',
  active: 'Aktiv',
  paused: 'Pausiert',
  archived: 'Archiviert',
};

export const PLATFORM_STATUS_LABEL: Record<PlatformStatus, string> = {
  draft: 'Entwurf',
  submitting: 'Wird übermittelt',
  in_review: 'In Prüfung',
  active: 'Aktiv',
  paused: 'Pausiert',
  rejected: 'Abgelehnt',
  error: 'Fehler',
  unknown: 'Unklar – Abgleich läuft',
};

export const CAMPAIGN_GOAL_LABEL: Record<CampaignGoal, string> = {
  leads: 'Neue Leads generieren',
  appointments: 'Vertriebstermine buchen',
  sales: 'Mehr Verkäufe erzielen',
  awareness: 'Bekanntheit steigern',
};

export const CAMPAIGN_GOAL_HINT: Record<CampaignGoal, string> = {
  leads: 'Interessenten für dein Angebot gewinnen.',
  appointments: 'Qualifizierte Gespräche direkt im Kalender.',
  sales: 'Neue Kunden für deine Produkte gewinnen.',
  awareness: 'Mehr Menschen mit deiner Marke erreichen.',
};

export const PIPELINE_STAGE_LABEL: Record<PipelineStage, string> = {
  new: 'Neu',
  qualifying: 'In Qualifizierung',
  qualified: 'Qualifiziert',
  appointment: 'Termin',
  offer: 'Angebot',
  customer: 'Kunde',
  lost: 'Verloren',
};

export const QUALIFICATION_LABEL: Record<QualificationStatus, string> = {
  unknown: 'Nicht bewertet',
  qualified: 'Qualifiziert',
  not_qualified: 'Nicht qualifiziert',
  review: 'Prüfung',
};

export const BILLABLE_STATUS_LABEL: Record<BillableStatus, string> = {
  billable: 'Abrechenbar',
  excluded: 'Ausgeschlossen',
  in_review: 'In Prüfung',
  credited: 'Gutgeschrieben',
};

export const EXCLUSION_REASON_LABEL: Record<ExclusionReason, string> = {
  duplicate: 'Dublette',
  incomplete_contact: 'Unvollständige Pflichtkontaktdaten',
  invalid_data: 'Nachweislich falsche Daten',
  spam: 'Spam',
  bot: 'Bot',
  test: 'Testlead',
  not_attributable: 'Keiner OKUN-Anzeige zuordenbar',
  not_managed_ad: 'Nicht über OKUN Growth verwaltete Anzeige',
};

/** Prüfschritte des Abrechnungsnachweises (B01–B06) in der Reihenfolge der Prüfung. */
export const BILLING_CHECK_LABEL: Record<string, string> = {
  testlead: 'Testkontakt',
  herkunft: 'Herkunft',
  zuordnung: 'Zuordnung zur Anzeige',
  pflichtfelder: 'Pflichtkontaktdaten',
  gueltigkeit: 'Gültigkeit der Daten',
  dublette: 'Dublette',
  spam: 'Spam-/Bot-Prüfung',
  vertrieb: 'Vertriebserfolg',
};

export const ROLE_LABEL: Record<TenantRole, string> = {
  owner: 'Inhaber:in',
  admin: 'Administration',
  marketing: 'Marketing',
  sales: 'Vertrieb',
  viewer: 'Nur Lesen',
};

export const AUTOMATION_MODE_LABEL: Record<AutomationMode, string> = {
  manual: 'Manuell',
  copilot: 'Copilot',
  autopilot: 'Autopilot',
};

export const AUTOMATION_MODE_HINT: Record<AutomationMode, string> = {
  manual: 'Du verwaltest deine Kampagnen selbst.',
  copilot: 'Die KI bereitet Änderungen vor. Du gibst sie frei.',
  autopilot: 'Die KI verwaltet und optimiert innerhalb deiner Vorgaben.',
};

export const CONVERSION_PATH_LABEL: Record<ConversionPath, string> = {
  meta_instant_form: 'Meta-Leadformular (nativ)',
  google_lead_form: 'Google-Leadformular (Lead Form Asset)',
  external_website: 'Bestehende Website',
  okun_landing_page: 'OKUN-Landingpage',
  okun_form: 'OKUN-Webformular / Quiz',
  appointment: 'Direkte Terminbuchung',
};

export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  meta_form: 'Meta-Leadformular',
  google_form: 'Google-Leadformular',
  okun_form: 'OKUN-Formular',
  okun_page: 'OKUN-Landingpage',
  external_site: 'Externe Website',
  manual: 'Manuell',
  import: 'Import',
  whatsapp: 'WhatsApp',
};

export const CONNECTION_STATUS_LABEL: Record<ConnectionStatus, string> = { pending: 'Ausstehend', connected: 'Verbunden', error: 'Fehler', expired: 'Autorisierung abgelaufen', disconnected: 'Getrennt' };

export const CRM_SYNC_STATUS_LABEL: Record<'not_connected' | 'pending' | 'synced' | 'error' | 'conflict', string> = { not_connected: 'Kein CRM verbunden', pending: 'Ausstehend', synced: 'Synchronisiert', error: 'Fehler', conflict: 'Konflikt' };

export const TENANT_STATUS_LABEL: Record<'pending' | 'active' | 'suspended' | 'cancelled', string> = { pending: 'Ausstehend', active: 'Aktiv', suspended: 'Gesperrt', cancelled: 'Gekündigt' };
