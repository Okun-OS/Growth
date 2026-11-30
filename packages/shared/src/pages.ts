/**
 * KI-Landingpage-Builder (L01–L40): strukturiertes Seitendokument aus validierten Abschnitten –
 * kein frei erzeugtes HTML/JS (L01, L40). Gemeinsame Quelle für Server, Editor und Renderer.
 */

export type PageType = 'landing' | 'quiz' | 'appointment' | 'thank_you';
export const PAGE_TYPE_LABEL: Record<PageType, string> = { landing: 'Landingpage (Leadgenerierung)', quiz: 'Quiz-Funnel (mehrstufig)', appointment: 'Termin-Seite (Buchung)', thank_you: 'Danke-Seite (nach Conversion)' };

export type PageIcon = 'check' | 'target' | 'layers' | 'chart' | 'clock' | 'shield' | 'star' | 'users' | 'rocket' | 'spark' | 'phone' | 'calendar';
export const PAGE_ICONS: PageIcon[] = ['check', 'target', 'layers', 'chart', 'clock', 'shield', 'star', 'users', 'rocket', 'spark', 'phone', 'calendar'];

export type CtaAction = { type: 'form' } | { type: 'scroll'; target: string } | { type: 'link'; url: string };

export interface SectionPropsMap {
  hero: { eyebrow: string; headline: string; highlight: string; subline: string; bullets: string[]; ctaLabel: string; cta: CtaAction; imageAssetId?: string; imageAlt: string; layout: 'split' | 'centered' | 'background' };
  benefits: { title: string; subtitle: string; items: { icon: PageIcon; title: string; text: string }[] };
  process: { title: string; subtitle: string; steps: { title: string; text: string }[] };
  testimonials: { title: string; items: { quote: string; author: string; role: string; source: string; confirmed: boolean }[] };
  faq: { title: string; items: { q: string; a: string }[] };
  cta: { headline: string; text: string; ctaLabel: string; cta: CtaAction };
  form: { title: string; text: string; formId: string | null };
  text: { title: string; body: string; align: 'left' | 'center' };
  image: { assetId?: string; alt: string; caption: string; width: 'contained' | 'full' };
  video: { provider: 'youtube' | 'vimeo'; videoId: string; title: string };
  countdown: { title: string; endsAt: string; hideWhenEnded: boolean };
  booking: { title: string; text: string };
  divider: Record<string, never>;
  spacer: { size: 'sm' | 'md' | 'lg' };
  footer: { text: string };
}

export type PageSectionKind = keyof SectionPropsMap;
export type SectionBackground = 'default' | 'alt' | 'primary' | 'dark';

export type PageSection = {
  [K in PageSectionKind]: { id: string; kind: K; props: SectionPropsMap[K]; hidden?: { desktop?: boolean; mobile?: boolean }; background?: SectionBackground };
}[PageSectionKind];

export interface PageDocument {
  sections: PageSection[];
  theme: { primaryColor: string; background: 'dark' | 'light'; fontFamily: string; radius: number; logoAssetId?: string };
  meta: { title: string; description: string; indexable: boolean; language: string };
  legal: { imprintUrl: string; privacyUrl: string };
  tracking: { metaPixelId?: string; googleTagId?: string; consentRequired: boolean };
}

export const SECTION_LABEL: Record<PageSectionKind, string> = {
  hero: 'Hero',
  benefits: 'Vorteile',
  process: 'Ablauf',
  testimonials: 'Referenzen',
  faq: 'FAQ',
  cta: 'Call-to-Action',
  form: 'Formular / Quiz',
  text: 'Text',
  image: 'Bild',
  video: 'Video',
  countdown: 'Timer',
  booking: 'Terminbuchung',
  divider: 'Trenner',
  spacer: 'Abstand',
  footer: 'Footer',
};

export interface PageIssue {
  severity: 'blocker' | 'warning';
  message: string;
  sectionId?: string;
}

export interface PageCheckContext {
  /** Formulare der Kampagne: Status und Name (für Einbettung, L25) */
  forms: Record<string, { name: string; live: boolean }>;
  calendarConnected: boolean;
  now?: Date;
}

const HTTPS_RE = /^https:\/\/[^\s/]+\.[^\s]+$/;

/** Unbelegte Werbeaussagen erkennen (L19: keine erfundenen Bewertungen, Kundenzahlen, Garantien). */
const CLAIM_RE = /(garantiert|garantie|100\s?%|nr\.?\s?1|marktführer|tausende zufriedene|\d[\d.]*\+?\s?(zufriedene )?kunden)/i;

function sectionText(s: PageSection): string {
  return JSON.stringify(s.props);
}

/** Startprüfung (L29) – Blocker verhindern die Veröffentlichung. */
export function validatePage(doc: PageDocument, ctx: PageCheckContext): PageIssue[] {
  const issues: PageIssue[] = [];
  const now = ctx.now ?? new Date();
  const ids = new Set(doc.sections.map((s) => s.id));
  if (!doc.sections.length) issues.push({ severity: 'blocker', message: 'Die Seite hat noch keine Abschnitte.' });
  if (!doc.meta.title.trim()) issues.push({ severity: 'blocker', message: 'Seitentitel fehlt (Einstellungen → SEO).' });
  if (!HTTPS_RE.test(doc.legal.imprintUrl)) issues.push({ severity: 'blocker', message: 'Impressum-Link fehlt oder ist keine https-Adresse (Einstellungen).' });
  if (!HTTPS_RE.test(doc.legal.privacyUrl)) issues.push({ severity: 'blocker', message: 'Datenschutz-Link fehlt oder ist keine https-Adresse (Einstellungen).' });
  if (!/^#[0-9a-fA-F]{6}$/.test(doc.theme.primaryColor)) issues.push({ severity: 'blocker', message: 'Primärfarbe ist ungültig (Design).' });
  if (doc.tracking.metaPixelId || doc.tracking.googleTagId) issues.push({ severity: 'warning', message: 'Meta Pixel und Google-Tag werden erst eingebunden, wenn das Consent-Konzept freigegeben ist – bis dahin misst OKUN nur eigene, anonyme Ereignisse.' });
  const hasConversion = doc.sections.some((s) => s.kind === 'form' || s.kind === 'booking' || ((s.kind === 'hero' || s.kind === 'cta') && s.props.ctaLabel.trim()));
  if (!hasConversion) issues.push({ severity: 'warning', message: 'Die Seite hat weder Formular noch Call-to-Action – Besucher können nicht konvertieren.' });
  const formSections = doc.sections.filter((s) => s.kind === 'form');
  for (const s of doc.sections) {
    const checkCta = (label: string, cta: CtaAction) => {
      if (!label.trim()) return;
      if (cta.type === 'link' && !HTTPS_RE.test(cta.url)) issues.push({ severity: 'blocker', message: `${SECTION_LABEL[s.kind]}: Der Button-Link braucht eine https-Adresse.`, sectionId: s.id });
      if (cta.type === 'scroll' && !ids.has(cta.target)) issues.push({ severity: 'blocker', message: `${SECTION_LABEL[s.kind]}: Der Button springt zu einem gelöschten Abschnitt.`, sectionId: s.id });
      if (cta.type === 'form' && !formSections.length) issues.push({ severity: 'blocker', message: `${SECTION_LABEL[s.kind]}: Der Button öffnet das Formular, aber die Seite enthält keinen Formular-Abschnitt.`, sectionId: s.id });
    };
    if (CLAIM_RE.test(sectionText(s)) && s.kind !== 'testimonials') issues.push({ severity: 'warning', message: `${SECTION_LABEL[s.kind]}: Enthält eine Aussage wie „Garantie“, „Nr. 1“ oder Kundenzahlen – nur verwenden, wenn sie belegbar ist.`, sectionId: s.id });
    switch (s.kind) {
      case 'hero':
        if (!s.props.headline.trim()) issues.push({ severity: 'blocker', message: 'Hero: Überschrift fehlt.', sectionId: s.id });
        if (s.props.imageAssetId && !s.props.imageAlt.trim()) issues.push({ severity: 'warning', message: 'Hero: Alternativtext für das Bild fehlt (Barrierefreiheit).', sectionId: s.id });
        checkCta(s.props.ctaLabel, s.props.cta);
        break;
      case 'cta':
        if (!s.props.ctaLabel.trim()) issues.push({ severity: 'blocker', message: 'Call-to-Action: Button-Beschriftung fehlt.', sectionId: s.id });
        checkCta(s.props.ctaLabel, s.props.cta);
        break;
      case 'testimonials':
        if (!s.props.items.length) issues.push({ severity: 'blocker', message: 'Referenzen: Der Abschnitt ist leer.', sectionId: s.id });
        for (const t of s.props.items)
          if (!t.confirmed || !t.source.trim() || !t.author.trim())
            issues.push({ severity: 'blocker', message: `Referenzen: „${t.quote.slice(0, 40)}…“ – nur echte, belegbare Referenzen mit Quelle und Bestätigung veröffentlichen.`, sectionId: s.id });
        break;
      case 'form': {
        const f = s.props.formId ? ctx.forms[s.props.formId] : undefined;
        if (!s.props.formId) issues.push({ severity: 'blocker', message: 'Formular-Abschnitt: Es ist kein Formular ausgewählt.', sectionId: s.id });
        else if (!f) issues.push({ severity: 'blocker', message: 'Formular-Abschnitt: Das Formular gehört nicht zu dieser Kampagne oder wurde gelöscht.', sectionId: s.id });
        else if (!f.live) issues.push({ severity: 'blocker', message: `Formular-Abschnitt: „${f.name}“ ist nicht veröffentlicht – bitte zuerst im Formular-Builder veröffentlichen.`, sectionId: s.id });
        break;
      }
      case 'image':
        if (!s.props.assetId) issues.push({ severity: 'blocker', message: 'Bild-Abschnitt: Kein Bild ausgewählt.', sectionId: s.id });
        else if (!s.props.alt.trim()) issues.push({ severity: 'warning', message: 'Bild-Abschnitt: Alternativtext fehlt (Barrierefreiheit).', sectionId: s.id });
        break;
      case 'video':
        if (!/^[A-Za-z0-9_-]{6,20}$/.test(s.props.videoId) || (s.props.provider === 'vimeo' && !/^\d{6,12}$/.test(s.props.videoId)))
          issues.push({ severity: 'blocker', message: 'Video: ungültige Video-ID.', sectionId: s.id });
        else issues.push({ severity: 'warning', message: 'Video: Wird erst nach Klick der Besucher geladen (Datenübertragung an den Videoanbieter, Hinweis wird angezeigt).', sectionId: s.id });
        break;
      case 'countdown': {
        const end = new Date(s.props.endsAt);
        if (Number.isNaN(end.getTime())) issues.push({ severity: 'blocker', message: 'Timer: Enddatum fehlt.', sectionId: s.id });
        else if (end <= now) issues.push({ severity: 'blocker', message: 'Timer: Das Enddatum liegt in der Vergangenheit – nur echte Fristen verwenden.', sectionId: s.id });
        break;
      }
      case 'booking':
        if (!ctx.calendarConnected) issues.push({ severity: 'blocker', message: 'Terminbuchung: Es ist kein Kalender verbunden (Integrationscenter) – Buchung nur mit echter Verfügbarkeit.', sectionId: s.id });
        break;
      case 'benefits':
        if (!s.props.items.length) issues.push({ severity: 'warning', message: 'Vorteile: Der Abschnitt ist leer.', sectionId: s.id });
        break;
      case 'faq':
        if (s.props.items.some((i) => !i.q.trim() || !i.a.trim())) issues.push({ severity: 'warning', message: 'FAQ: Eine Frage oder Antwort ist leer.', sectionId: s.id });
        break;
      default:
        break;
    }
  }
  if (doc.sections.filter((s) => s.kind === 'hero').length > 1) issues.push({ severity: 'warning', message: 'Mehrere Hero-Abschnitte – üblicherweise genügt einer am Seitenanfang.' });
  if (doc.sections.length && doc.sections[0]!.kind !== 'hero') issues.push({ severity: 'warning', message: 'Die Seite beginnt nicht mit einem Hero – der erste sichtbare Eindruck entscheidet über Absprünge.' });
  return issues;
}

let seq = 0;
export function pageElementId(prefix = 's') {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.slice(0, 40);
}

/** Neuer Abschnitt mit sinnvollen, neutralen Platzhaltern (keine erfundenen Belege). */
export function newSection(kind: PageSectionKind): PageSection {
  const id = pageElementId();
  switch (kind) {
    case 'hero':
      return { id, kind, props: { eyebrow: '', headline: 'Deine Überschrift mit klarem Nutzen', highlight: '', subline: 'Kurz erklären, was Besucher bekommen und wie es weitergeht.', bullets: [], ctaLabel: 'Jetzt anfragen', cta: { type: 'form' }, imageAlt: '', layout: 'split' } };
    case 'benefits':
      return { id, kind, props: { title: 'Deine Vorteile', subtitle: '', items: [{ icon: 'check', title: 'Vorteil', text: 'Kurz und konkret beschreiben.' }, { icon: 'clock', title: 'Vorteil', text: 'Kurz und konkret beschreiben.' }, { icon: 'shield', title: 'Vorteil', text: 'Kurz und konkret beschreiben.' }] } };
    case 'process':
      return { id, kind, props: { title: 'So läuft es ab', subtitle: '', steps: [{ title: 'Anfrage', text: 'Du schickst uns deine Anfrage.' }, { title: 'Gespräch', text: 'Wir klären gemeinsam die Details.' }, { title: 'Umsetzung', text: 'Wir setzen das Vereinbarte um.' }] } };
    case 'testimonials':
      return { id, kind, props: { title: 'Das sagen unsere Kunden', items: [] } };
    case 'faq':
      return { id, kind, props: { title: 'Häufige Fragen', items: [{ q: 'Frage', a: 'Antwort' }] } };
    case 'cta':
      return { id, kind, props: { headline: 'Bereit für den nächsten Schritt?', text: '', ctaLabel: 'Jetzt anfragen', cta: { type: 'form' } } };
    case 'form':
      return { id, kind, props: { title: 'Jetzt anfragen', text: '', formId: null } };
    case 'text':
      return { id, kind, props: { title: 'Überschrift', body: 'Text', align: 'left' } };
    case 'image':
      return { id, kind, props: { alt: '', caption: '', width: 'contained' } };
    case 'video':
      return { id, kind, props: { provider: 'youtube', videoId: '', title: 'Video' } };
    case 'countdown':
      return { id, kind, props: { title: 'Angebot endet in', endsAt: '', hideWhenEnded: true } };
    case 'booking':
      return { id, kind, props: { title: 'Termin buchen', text: 'Wähle einen freien Termin.' } };
    case 'divider':
      return { id, kind, props: {} };
    case 'spacer':
      return { id, kind, props: { size: 'md' } };
    case 'footer':
      return { id, kind, props: { text: '' } };
  }
}

export function defaultPageDocument(opts: { title: string; primaryColor?: string; logoAssetId?: string; privacyUrl?: string; imprintUrl?: string; pageType: PageType }): PageDocument {
  const sections: PageSection[] =
    opts.pageType === 'thank_you'
      ? [{ ...newSection('text'), props: { title: 'Vielen Dank!', body: 'Wir haben deine Anfrage erhalten und melden uns in Kürze.', align: 'center' } } as PageSection, newSection('footer')]
      : [newSection('hero'), newSection('benefits'), newSection('process'), newSection('form'), newSection('faq'), newSection('footer')];
  return {
    sections,
    theme: { primaryColor: opts.primaryColor ?? '#FF7900', background: 'light', fontFamily: 'Inter', radius: 14, ...(opts.logoAssetId ? { logoAssetId: opts.logoAssetId } : {}) },
    meta: { title: opts.title, description: '', indexable: false, language: 'de' },
    legal: { imprintUrl: opts.imprintUrl ?? '', privacyUrl: opts.privacyUrl ?? '' },
    tracking: { consentRequired: true },
  };
}

export function pageAssetIds(doc: PageDocument): string[] {
  const ids = new Set<string>();
  if (doc.theme.logoAssetId) ids.add(doc.theme.logoAssetId);
  for (const s of doc.sections) {
    if (s.kind === 'hero' && s.props.imageAssetId) ids.add(s.props.imageAssetId);
    if (s.kind === 'image' && s.props.assetId) ids.add(s.props.assetId);
  }
  return [...ids];
}

export function pageFormIds(doc: PageDocument): string[] {
  return [...new Set(doc.sections.flatMap((s) => (s.kind === 'form' && s.props.formId ? [s.props.formId] : [])))];
}

/** Reservierte Pfade unter /p (Formulare, Assets) – dürfen keine Mandanten-Slugs sein. */
export const RESERVED_PAGE_SLUGS = new Set(['f', 'a', '_assets', 'api', 'assets', 'p', 'www', 'admin', 'static', 'preview']);

export function pageSlugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'seite'
  );
}

// ---------------------------------------------------------------- KI-Bearbeitung einzelner Abschnitte (L24)

/** Abschnitte, deren Texte die KI umformulieren darf. Kundenstimmen (echte Zitate), Rechtstexte und Medien nie. */
export const REWRITABLE_SECTION_KINDS: PageSectionKind[] = ['hero', 'benefits', 'process', 'faq', 'cta', 'form', 'text', 'booking', 'image', 'countdown'];

const FIELD_LABEL: Record<string, string> = {
  eyebrow: 'Dachzeile',
  headline: 'Überschrift',
  highlight: 'Hervorhebung',
  subline: 'Unterzeile',
  ctaLabel: 'Button-Text',
  title: 'Titel',
  subtitle: 'Untertitel',
  text: 'Text',
  body: 'Text',
  caption: 'Bildunterschrift',
};

export interface RewritableText {
  path: string;
  label: string;
  text: string;
}

/** Alle umformulierbaren Texte eines Abschnitts mit stabilem Pfad (z. B. „items.2.text“). */
export function rewritableTexts(s: PageSection): RewritableText[] {
  if (!REWRITABLE_SECTION_KINDS.includes(s.kind)) return [];
  const p = s.props as Record<string, unknown>;
  const out: RewritableText[] = [];
  const add = (path: string, label: string, v: unknown) => {
    if (typeof v === 'string' && v.trim()) out.push({ path, label, text: v });
  };
  for (const key of ['eyebrow', 'headline', 'highlight', 'subline', 'title', 'subtitle', 'text', 'body', 'caption']) add(key, FIELD_LABEL[key]!, p[key]);
  if (Array.isArray(p.bullets)) (p.bullets as unknown[]).forEach((b, i) => add(`bullets.${i}`, `Stichpunkt ${i + 1}`, b));
  if (s.kind === 'benefits' || s.kind === 'process') {
    const list = (s.kind === 'benefits' ? s.props.items : s.props.steps) as { title: string; text: string }[];
    const key = s.kind === 'benefits' ? 'items' : 'steps';
    const noun = s.kind === 'benefits' ? 'Vorteil' : 'Schritt';
    list.forEach((it, i) => {
      add(`${key}.${i}.title`, `${noun} ${i + 1}: Titel`, it.title);
      add(`${key}.${i}.text`, `${noun} ${i + 1}: Text`, it.text);
    });
  }
  if (s.kind === 'faq') {
    s.props.items.forEach((it, i) => {
      add(`items.${i}.q`, `Frage ${i + 1}`, it.q);
      add(`items.${i}.a`, `Antwort ${i + 1}`, it.a);
    });
  }
  add('ctaLabel', FIELD_LABEL.ctaLabel!, p.ctaLabel);
  return out;
}

/** Wendet Texte auf genau die angegebenen Pfade an (andere Felder und Abschnitte bleiben unverändert). */
export function applyRewrite<S extends PageSection>(s: S, changes: { path: string; text: string }[]): S {
  const allowed = new Set(rewritableTexts(s).map((t) => t.path));
  const next = structuredClone(s);
  for (const c of changes) {
    if (!allowed.has(c.path)) throw new Error(`Feld „${c.path}“ ist in diesem Abschnitt nicht umformulierbar.`);
    const parts = c.path.split('.');
    let target: Record<string, unknown> | unknown[] = next.props as Record<string, unknown>;
    for (let i = 0; i < parts.length - 1; i++) target = (target as Record<string, unknown>)[parts[i]!] as Record<string, unknown> | unknown[];
    (target as Record<string, unknown>)[parts[parts.length - 1]!] = c.text;
  }
  return next;
}
