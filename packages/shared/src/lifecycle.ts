/** Kontoschließung (SA39): gemeinsame Bezeichnungen für Kundenbereich, Superadmin und Backend. */

export const CLOSURE_REASONS = ['no_longer_needed', 'switching_provider', 'too_expensive', 'missing_features', 'business_closed', 'other'] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];

export const CLOSURE_REASON_LABEL: Record<ClosureReason, string> = {
  no_longer_needed: 'Kein Bedarf mehr',
  switching_provider: 'Wechsel zu einem anderen Anbieter',
  too_expensive: 'Zu teuer',
  missing_features: 'Fehlende Funktionen',
  business_closed: 'Geschäftsaufgabe',
  other: 'Sonstiger Grund',
};

export const CLOSURE_STATUSES = ['requested', 'withdrawn', 'declined', 'closed', 'reverted', 'purged'] as const;
export type ClosureStatus = (typeof CLOSURE_STATUSES)[number];

export const CLOSURE_STATUS_LABEL: Record<ClosureStatus, string> = {
  requested: 'Beantragt',
  withdrawn: 'Zurückgezogen',
  declined: 'Nicht ausgeführt',
  closed: 'Geschlossen – Löschung geplant',
  reverted: 'Wieder aktiviert',
  purged: 'Daten gelöscht',
};
