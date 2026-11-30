/**
 * Bearbeitungsfunktionen und Vorlagen des Landingpage-Builders (L09, L16, L18, L22, L23).
 * Rein funktional; Verweise (Scroll-Ziele) bleiben beim Löschen konsistent.
 */
import { newSection, pageElementId, type PageDocument, type PageIssue, type PageSection, type PageSectionKind, type PageType, type Platform } from '@okun/shared';

export interface PageDetail {
  page: { id: string; name: string; pageType: PageType; status: 'draft' | 'published' | 'unpublished' | 'archived'; slug: string; revision: number; latestVersionNo: number; draft: PageDocument; updatedAt: string; campaignId: string };
  campaign: { id: string; name: string; platforms: Platform[] } | null;
  url: string;
  live: { versionId: string; versionNo: number; since: string | null; draftChanged: boolean } | null;
  versions: { id: string; versionNo: number; note: string; createdAt: string; publishedAt: string | null }[];
  issues: PageIssue[];
  forms: { id: string; name: string; live: boolean }[];
  calendarConnected: boolean;
  recommendation: { platform: Platform; path: string; reasons: string[]; risks: string[]; uncertainty: string }[];
  usedBy: Platform[];
  company: string;
  brand: { primaryColor: string | null; logos: { id: string; usable: boolean }[] };
  stats: { periodDays: number; views: number; sessions: number; ctaClicks: number; leads: number; qualified: number };
  segments: import('../../../components/FunnelSegments').FunnelSegmentsData;
}

export interface PageSnap {
  doc: PageDocument;
  name: string;
  pageType: PageType;
}

const clone = <T,>(v: T): T => structuredClone(v);

export function insertSection(doc: PageDocument, section: PageSection, afterId: string | null): { doc: PageDocument; id: string } {
  const next = clone(doc);
  const footer = next.sections.findIndex((s) => s.kind === 'footer');
  let at = afterId ? next.sections.findIndex((s) => s.id === afterId) + 1 : footer >= 0 ? footer : next.sections.length;
  if (at <= 0) at = footer >= 0 ? footer : next.sections.length;
  // Nichts hinter den Footer einfügen
  if (footer >= 0 && at > footer && section.kind !== 'footer') at = footer;
  next.sections.splice(at, 0, section);
  return { doc: next, id: section.id };
}

export function moveSection(doc: PageDocument, id: string, dir: -1 | 1) {
  const i = doc.sections.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= doc.sections.length) return doc;
  const next = clone(doc);
  const [s] = next.sections.splice(i, 1);
  next.sections.splice(j, 0, s!);
  return next;
}

export function duplicateSection(doc: PageDocument, id: string): { doc: PageDocument; id: string } {
  const src = doc.sections.find((s) => s.id === id);
  if (!src) return { doc, id };
  const copy = { ...clone(src), id: pageElementId() } as PageSection;
  return insertSection(doc, copy, id);
}

export function removeSection(doc: PageDocument, id: string) {
  const next = clone(doc);
  next.sections = next.sections.filter((s) => s.id !== id);
  // Buttons, die zum gelöschten Abschnitt sprangen, öffnen stattdessen das Formular
  for (const s of next.sections) {
    if ((s.kind === 'hero' || s.kind === 'cta') && s.props.cta.type === 'scroll' && s.props.cta.target === id) s.props.cta = { type: 'form' };
  }
  return next;
}

export function patchSection<K extends PageSectionKind>(doc: PageDocument, id: string, patch: (s: Extract<PageSection, { kind: K }>) => void) {
  const next = clone(doc);
  const s = next.sections.find((x) => x.id === id) as Extract<PageSection, { kind: K }> | undefined;
  if (s) patch(s);
  return next;
}

// ---------------------------------------------------------------- Elemente (L22)

export interface ElementDef {
  key: string;
  label: string;
  kind: PageSectionKind;
  build: () => PageSection;
}

export const ELEMENTS: ElementDef[] = [
  { key: 'heading', label: 'Überschrift', kind: 'text', build: () => ({ ...newSection('text'), props: { title: 'Neue Überschrift', body: '', align: 'center' } }) as PageSection },
  { key: 'text', label: 'Text', kind: 'text', build: () => newSection('text') },
  { key: 'image', label: 'Bild', kind: 'image', build: () => newSection('image') },
  { key: 'video', label: 'Video', kind: 'video', build: () => newSection('video') },
  { key: 'button', label: 'Button', kind: 'cta', build: () => newSection('cta') },
  { key: 'form', label: 'Formular', kind: 'form', build: () => newSection('form') },
  { key: 'quiz', label: 'Quiz', kind: 'form', build: () => ({ ...newSection('form'), props: { title: 'Finde heraus, was zu dir passt', text: 'Ein paar kurze Fragen – dauert weniger als eine Minute.', formId: null } }) as PageSection },
  { key: 'timer', label: 'Timer', kind: 'countdown', build: () => newSection('countdown') },
  { key: 'reviews', label: 'Bewertungen', kind: 'testimonials', build: () => newSection('testimonials') },
  { key: 'icons', label: 'Icons', kind: 'benefits', build: () => newSection('benefits') },
  { key: 'divider', label: 'Trenner', kind: 'divider', build: () => newSection('divider') },
  { key: 'spacer', label: 'Abstand', kind: 'spacer', build: () => newSection('spacer') },
];

// ---------------------------------------------------------------- Abschnittsvorlagen (L23)

export interface SectionTemplate {
  key: string;
  label: string;
  build: () => PageSection;
}

export const SECTION_TEMPLATES: SectionTemplate[] = [
  { key: 'hero-split', label: 'Hero mit Bild', build: () => newSection('hero') },
  {
    key: 'hero-centered',
    label: 'Hero zentriert',
    build: () => {
      const s = newSection('hero') as Extract<PageSection, { kind: 'hero' }>;
      s.props.layout = 'centered';
      return s;
    },
  },
  { key: 'benefits', label: 'Vorteile (3 Spalten)', build: () => newSection('benefits') },
  { key: 'process', label: 'Ablauf in Schritten', build: () => newSection('process') },
  { key: 'faq', label: 'FAQ', build: () => newSection('faq') },
  {
    key: 'cta-band',
    label: 'CTA-Band',
    build: () => ({ ...newSection('cta'), background: 'primary' }) as PageSection,
  },
  { key: 'booking', label: 'Terminbuchung', build: () => newSection('booking') },
  { key: 'footer', label: 'Footer', build: () => newSection('footer') },
];

// ---------------------------------------------------------------- Seitenvorlagen (L09)

export interface PageTemplate {
  key: string;
  name: string;
  goal: string;
  industry: string;
  description: string;
  build: (cur: PageDocument) => PageDocument;
}

function withSections(cur: PageDocument, sections: PageSection[]): PageDocument {
  const formSection = cur.sections.find((s) => s.kind === 'form');
  const next = clone(cur);
  next.sections = sections.map((s) => (s.kind === 'form' && formSection && formSection.kind === 'form' ? ({ ...s, props: { ...s.props, formId: formSection.props.formId } } as PageSection) : s));
  return next;
}

export const PAGE_TEMPLATES: PageTemplate[] = [
  {
    key: 'lead-b2b',
    name: 'Leadgenerierung B2B',
    goal: 'Leads / Erstgespräche',
    industry: 'Beratung & Dienstleistung',
    description: 'Hero mit Bild, drei Vorteile, Ablauf, Formular, FAQ und Abschluss-CTA.',
    build: (cur) => withSections(cur, [newSection('hero'), newSection('benefits'), newSection('process'), newSection('form'), newSection('faq'), { ...newSection('cta'), background: 'primary' } as PageSection, newSection('footer')]),
  },
  {
    key: 'local',
    name: 'Lokale Dienstleistung',
    goal: 'Anfragen / Rückrufe',
    industry: 'Handwerk & lokale Anbieter',
    description: 'Zentrierter Hero, Leistungen, Formular direkt darunter, FAQ.',
    build: (cur) => {
      const hero = newSection('hero') as Extract<PageSection, { kind: 'hero' }>;
      hero.props.layout = 'centered';
      return withSections(cur, [hero, newSection('form'), newSection('benefits'), newSection('faq'), newSection('footer')]);
    },
  },
  {
    key: 'quiz',
    name: 'Quiz-Funnel',
    goal: 'Qualifizierte Leads',
    industry: 'Alle Branchen',
    description: 'Kurzer Hero, eingebettetes Quiz als Hauptelement, Ablauf und FAQ.',
    build: (cur) => {
      const hero = newSection('hero') as Extract<PageSection, { kind: 'hero' }>;
      hero.props.layout = 'centered';
      hero.props.ctaLabel = 'Quiz starten';
      const quiz = { ...newSection('form'), props: { title: 'Finde heraus, was zu dir passt', text: 'Ein paar kurze Fragen – dauert weniger als eine Minute.', formId: null } } as PageSection;
      return withSections(cur, [hero, quiz, newSection('process'), newSection('faq'), newSection('footer')]);
    },
  },
];
