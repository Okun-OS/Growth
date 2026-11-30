/** Datenschutz & Lebenszyklus (SA39, LC25, LC39, WA39, U39) – gemeinsame Bezeichnungen für Backend und Web. */

export const ERASURE_REASONS = ['subject_request', 'objection', 'no_longer_needed', 'other'] as const;
export type ErasureReason = (typeof ERASURE_REASONS)[number];

export const ERASURE_REASON_LABEL: Record<ErasureReason | 'retention', string> = {
  subject_request: 'Löschanfrage der betroffenen Person',
  objection: 'Widerspruch gegen die Verarbeitung',
  no_longer_needed: 'Nicht mehr erforderlich',
  other: 'Sonstiger Grund',
  retention: 'Aufbewahrungsfrist abgelaufen',
};

/** Auswählbare Fristen in Monaten; `null` = nicht festgelegt (keine automatische Löschung). */
export const RETENTION_MONTH_OPTIONS = [3, 6, 12, 18, 24, 36, 60, 120] as const;

export function retentionLabel(months: number | null | undefined): string {
  if (!months) return 'Nicht festgelegt – keine automatische Löschung';
  if (months % 12 === 0) return months === 12 ? '1 Jahr' : `${months / 12} Jahre`;
  return `${months} Monate`;
}

export const PRIVACY_REQUEST_KIND_LABEL = { access: 'Datenauskunft', erasure: 'Löschung' } as const;
