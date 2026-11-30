/**
 * Versionsvergleich für Unternehmensprofil und Angebote (U37): feldweise Änderungen zwischen zwei Ständen.
 * Reine Funktion – von Backend (Tests) und Web (Verlaufsansicht) gemeinsam genutzt.
 */

export interface VersionFieldSpec {
  key: string;
  label: string;
  kind: 'text' | 'list' | 'claims';
}

export const PROFILE_VERSION_FIELDS: VersionFieldSpec[] = [
  { key: 'legalName', label: 'Unternehmensname', kind: 'text' },
  { key: 'legalForm', label: 'Rechtsform', kind: 'text' },
  { key: 'industry', label: 'Branche', kind: 'text' },
  { key: 'website', label: 'Website', kind: 'text' },
  { key: 'location', label: 'Standort', kind: 'text' },
  { key: 'sizeRange', label: 'Unternehmensgröße', kind: 'text' },
  { key: 'contactEmail', label: 'Kontakt-E-Mail', kind: 'text' },
  { key: 'contactPhone', label: 'Kontakttelefon', kind: 'text' },
  { key: 'responsiblePerson', label: 'Ansprechperson', kind: 'text' },
  { key: 'description', label: 'Beschreibung', kind: 'text' },
  { key: 'usps', label: 'Alleinstellungsmerkmale', kind: 'claims' },
  { key: 'references', label: 'Referenzen', kind: 'claims' },
];

export const OFFER_VERSION_FIELDS: VersionFieldSpec[] = [
  { key: 'name', label: 'Name', kind: 'text' },
  { key: 'description', label: 'Beschreibung', kind: 'text' },
  { key: 'services', label: 'Leistungen', kind: 'list' },
  { key: 'benefits', label: 'Nutzen', kind: 'list' },
  { key: 'priceText', label: 'Preis', kind: 'text' },
  { key: 'conditions', label: 'Konditionen', kind: 'text' },
  { key: 'targetAudienceText', label: 'Zielgruppe', kind: 'text' },
  { key: 'exclusions', label: 'Ausschlüsse', kind: 'text' },
  { key: 'sellingPoints', label: 'Verkaufsargumente', kind: 'list' },
];

export interface FieldChange {
  key: string;
  label: string;
  kind: VersionFieldSpec['kind'];
  before: string;
  after: string;
  added: string[];
  removed: string[];
}

function items(v: unknown, kind: VersionFieldSpec['kind']): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (kind === 'claims' && x && typeof x === 'object' ? [(x as { title?: string }).title, (x as { text?: string }).text].filter(Boolean).join(': ') : String(x ?? '')))
    .map((s) => s.trim())
    .filter(Boolean);
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();

/** Änderungen von `before` nach `after`; ohne Vorgänger gelten alle belegten Felder als neu. */
export function diffSnapshots(before: Record<string, unknown> | null, after: Record<string, unknown>, fields: VersionFieldSpec[]): FieldChange[] {
  const out: FieldChange[] = [];
  for (const f of fields) {
    if (f.kind === 'text') {
      const a = text(before?.[f.key]);
      const b = text(after[f.key]);
      if (a !== b) out.push({ key: f.key, label: f.label, kind: f.kind, before: a, after: b, added: [], removed: [] });
    } else {
      const a = items(before?.[f.key], f.kind);
      const b = items(after[f.key], f.kind);
      const added = b.filter((x) => !a.includes(x));
      const removed = a.filter((x) => !b.includes(x));
      if (added.length || removed.length) out.push({ key: f.key, label: f.label, kind: f.kind, before: a.join(' · '), after: b.join(' · '), added, removed });
    }
  }
  return out;
}
