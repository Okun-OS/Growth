/**
 * Bearbeitungsfunktionen des Formular-Builders (F17–F24). Alle Funktionen sind rein: sie liefern eine neue
 * Definition und halten Regeln konsistent (gelöschte Fragen/Antworten/Schritte entfernen abhängige Regeln).
 */
import {
  DEFAULT_FORM_CONSENT_TEXT,
  DEFAULT_WHATSAPP_OPTIN_TEXT,
  FORM_CONTACT_FIELD_LABEL,
  formElementId,
  type FormContactField,
  type FormDefinition,
  type FormEndKey,
  type FormIssue,
  type FormQuestion,
  type FormQuestionType,
  type FormStep,
  type FormType,
  type Platform,
} from '@okun/shared';

export interface FormDetail {
  form: { id: string; name: string; type: FormType; status: 'draft' | 'publishing' | 'ready' | 'error' | 'archived'; revision: number; latestVersionNo: number; draft: FormDefinition; updatedAt: string; campaignId: string };
  campaign: { id: string; name: string; platforms: Platform[] } | null;
  issues: FormIssue[];
  versions: { id: string; versionNo: number; note: string; createdAt: string }[];
  live: { versionId: string; since: string; url: string; draftChanged: boolean } | null;
  usedBy: Platform[];
  templates: { id: string; name: string; goal: string; industry: string; createdAt: string }[];
  brandLogos: { id: string; usable: boolean }[];
  stats: { periodDays: number; views: number; starts: number; submits: number; leads: number; qualified: number; stepViews: { stepKey: string; sessions: number }[] };
  segments: import('../../../components/FunnelSegments').FunnelSegmentsData;
  testToken: string;
}

export const STEP_KIND_LABEL: Record<FormStep['kind'], string> = { intro: 'Einstieg & Nutzen', questions: 'Qualifizierungsfragen', contact: 'Kontaktdaten', end: 'Abschluss' };

const clone = <T,>(v: T): T => structuredClone(v);

export function contactIndex(def: FormDefinition) {
  return def.steps.findIndex((s) => s.kind === 'contact');
}

function insertIndexForQuestions(def: FormDefinition) {
  const c = contactIndex(def);
  if (c >= 0) return c;
  const end = def.steps.findIndex((s) => s.kind === 'end');
  return end >= 0 ? end : def.steps.length;
}

export function addQuestionStep(def: FormDefinition): { def: FormDefinition; index: number } {
  const next = clone(def);
  const at = insertIndexForQuestions(next);
  const n = next.steps.filter((s) => s.kind === 'questions').length + 1;
  next.steps.splice(at, 0, { id: formElementId('st'), kind: 'questions', title: `Fragen (Teil ${n})`, questions: [] });
  return { def: next, index: at };
}

/** Pflichtschritte (Einstieg, Kontakt, Abschluss) bleiben an ihrem Platz; Fragenschritte frei sortierbar. */
export function canMoveStep(def: FormDefinition, idx: number, dir: -1 | 1) {
  const s = def.steps[idx];
  const t = def.steps[idx + dir];
  if (!s || !t) return false;
  if (s.kind === 'intro' || s.kind === 'end' || t.kind === 'intro' || t.kind === 'end') return false;
  return true;
}

export function moveStep(def: FormDefinition, idx: number, dir: -1 | 1) {
  if (!canMoveStep(def, idx, dir)) return def;
  const next = clone(def);
  const [s] = next.steps.splice(idx, 1);
  next.steps.splice(idx + dir, 0, s!);
  return next;
}

export function duplicateStep(def: FormDefinition, idx: number): { def: FormDefinition; index: number } {
  const src = def.steps[idx];
  if (!src || src.kind !== 'questions') return { def, index: idx };
  const next = clone(def);
  const copy: FormStep = {
    ...clone(src),
    id: formElementId('st'),
    title: `${src.title} (Kopie)`.slice(0, 120),
    questions: src.questions.map((q) => ({ ...clone(q), id: formElementId('q'), key: uniqueKey(next, q.key), options: q.options.map((o) => ({ ...o, id: formElementId('o') })) })),
  };
  next.steps.splice(idx + 1, 0, copy);
  return { def: next, index: idx + 1 };
}

export function canRemoveStep(def: FormDefinition, idx: number) {
  const s = def.steps[idx];
  return Boolean(s && (s.kind === 'questions' || (s.kind === 'intro' && def.steps.length > 3)));
}

export function removeStep(def: FormDefinition, idx: number) {
  if (!canRemoveStep(def, idx)) return def;
  const next = clone(def);
  const [removed] = next.steps.splice(idx, 1);
  const qIds = new Set(removed!.questions.map((q) => q.id));
  next.rules = next.rules.filter((r) => !qIds.has(r.when.questionId) && r.then.targetStepId !== removed!.id);
  return next;
}

export function updateStep(def: FormDefinition, idx: number, patch: Partial<Pick<FormStep, 'title' | 'description' | 'ctaLabel' | 'imageAssetId'>>) {
  const next = clone(def);
  const s = next.steps[idx]!;
  Object.assign(s, patch);
  for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined || patch[k] === '') delete s[k];
  if (patch.title !== undefined) s.title = patch.title;
  return next;
}

export function uniqueKey(def: FormDefinition, base: string) {
  const used = new Set(def.steps.flatMap((s) => s.questions.map((q) => q.key)));
  const clean = base.replace(/[^a-z0-9_]/g, '_').slice(0, 34) || 'frage';
  if (!used.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) if (!used.has(`${clean}_${i}`)) return `${clean}_${i}`;
  return `${clean}_${Date.now().toString(36)}`.slice(0, 40);
}

export function addQuestion(def: FormDefinition, stepIdx: number, type: FormQuestionType = 'single_choice', label = '') {
  const next = clone(def);
  const n = next.steps.reduce((sum, s) => sum + s.questions.filter((q) => q.type !== 'contact').length, 0) + 1;
  const q: FormQuestion = {
    id: formElementId('q'),
    type,
    label: label || '',
    required: true,
    options: type === 'single_choice' || type === 'multi_choice' ? [{ id: formElementId('o'), label: 'Antwort 1', points: 0 }, { id: formElementId('o'), label: 'Antwort 2', points: 0 }] : [],
    key: uniqueKey(next, `frage_${n}`),
  };
  next.steps[stepIdx]!.questions.push(q);
  return next;
}

export function updateQuestion(def: FormDefinition, stepIdx: number, qIdx: number, patch: Partial<FormQuestion>) {
  const next = clone(def);
  const q = next.steps[stepIdx]!.questions[qIdx]!;
  const wasChoice = q.type === 'single_choice' || q.type === 'multi_choice';
  Object.assign(q, patch);
  const isChoice = q.type === 'single_choice' || q.type === 'multi_choice';
  if (isChoice && q.options.length < 2) {
    while (q.options.length < 2) q.options.push({ id: formElementId('o'), label: `Antwort ${q.options.length + 1}`, points: 0 });
  }
  if (wasChoice && !isChoice) {
    q.options = [];
    next.rules = next.rules.filter((r) => r.when.questionId !== q.id);
  }
  if (patch.key !== undefined) q.key = patch.key.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
  return next;
}

export function moveQuestion(def: FormDefinition, stepIdx: number, qIdx: number, dir: -1 | 1) {
  const list = def.steps[stepIdx]?.questions;
  if (!list || qIdx + dir < 0 || qIdx + dir >= list.length) return def;
  const next = clone(def);
  const qs = next.steps[stepIdx]!.questions;
  const [q] = qs.splice(qIdx, 1);
  qs.splice(qIdx + dir, 0, q!);
  return next;
}

export function removeQuestion(def: FormDefinition, stepIdx: number, qIdx: number) {
  const next = clone(def);
  const [q] = next.steps[stepIdx]!.questions.splice(qIdx, 1);
  next.rules = next.rules.filter((r) => r.when.questionId !== q!.id);
  return next;
}

/** Zahl der Regeln, die beim Löschen einer Frage/Antwort mit entfernt bzw. angepasst würden (F20: warnen). */
export function dependentRules(def: FormDefinition, questionId: string, optionId?: string) {
  return def.rules.filter((r) => r.when.questionId === questionId && (!optionId || r.when.optionIds.includes(optionId))).length;
}

export function addOption(def: FormDefinition, stepIdx: number, qIdx: number) {
  const next = clone(def);
  const q = next.steps[stepIdx]!.questions[qIdx]!;
  if (q.options.length >= 12) return def;
  q.options.push({ id: formElementId('o'), label: `Antwort ${q.options.length + 1}`, points: 0 });
  return next;
}

export function updateOption(def: FormDefinition, stepIdx: number, qIdx: number, oIdx: number, patch: { label?: string; points?: number; imageAssetId?: string | null }) {
  const next = clone(def);
  const o = next.steps[stepIdx]!.questions[qIdx]!.options[oIdx]!;
  if (patch.label !== undefined) o.label = patch.label;
  if (patch.points !== undefined) o.points = Math.max(-100, Math.min(100, Math.round(patch.points || 0)));
  if (patch.imageAssetId === null) delete o.imageAssetId;
  else if (patch.imageAssetId) o.imageAssetId = patch.imageAssetId;
  return next;
}

export function moveOption(def: FormDefinition, stepIdx: number, qIdx: number, oIdx: number, dir: -1 | 1) {
  const opts = def.steps[stepIdx]?.questions[qIdx]?.options;
  if (!opts || oIdx + dir < 0 || oIdx + dir >= opts.length) return def;
  const next = clone(def);
  const list = next.steps[stepIdx]!.questions[qIdx]!.options;
  const [o] = list.splice(oIdx, 1);
  list.splice(oIdx + dir, 0, o!);
  return next;
}

export function removeOption(def: FormDefinition, stepIdx: number, qIdx: number, oIdx: number) {
  const next = clone(def);
  const q = next.steps[stepIdx]!.questions[qIdx]!;
  const [o] = q.options.splice(oIdx, 1);
  next.rules = next.rules
    .map((r) => (r.when.questionId === q.id ? { ...r, when: { ...r.when, optionIds: r.when.optionIds.filter((x) => x !== o!.id) } } : r))
    .filter((r) => r.when.optionIds.length > 0);
  return next;
}

// ---------------------------------------------------------------- Kontaktfelder (F02)

export const CONTACT_FIELDS: FormContactField[] = ['full_name', 'first_name', 'last_name', 'email', 'phone', 'company', 'job_title', 'city', 'zip'];

export function toggleContactField(def: FormDefinition, field: FormContactField, on: boolean) {
  const idx = contactIndex(def);
  if (idx < 0) return def;
  const next = clone(def);
  const qs = next.steps[idx]!.questions;
  const existing = qs.findIndex((q) => q.type === 'contact' && q.contactField === field);
  if (on && existing < 0) {
    const order = CONTACT_FIELDS.indexOf(field);
    const insertAt = qs.findIndex((q) => q.type === 'contact' && q.contactField && CONTACT_FIELDS.indexOf(q.contactField) > order);
    const q: FormQuestion = { id: field, type: 'contact', label: FORM_CONTACT_FIELD_LABEL[field], required: field === 'email' || field === 'full_name', options: [], contactField: field, key: uniqueKey(next, field) };
    if (insertAt < 0) qs.push(q);
    else qs.splice(insertAt, 0, q);
    // Vor- und Nachname getrennt ersetzen das kombinierte Feld (und umgekehrt)
    if (field === 'full_name') next.steps[idx]!.questions = qs.filter((x) => x.contactField !== 'first_name' && x.contactField !== 'last_name');
    if (field === 'first_name' || field === 'last_name') next.steps[idx]!.questions = qs.filter((x) => x.contactField !== 'full_name');
  }
  if (!on && existing >= 0) qs.splice(existing, 1);
  return next;
}

// ---------------------------------------------------------------- Regeln & Endseiten (F22–F24)

export function addRule(def: FormDefinition) {
  const q = def.steps.flatMap((s) => s.questions).find((x) => x.type === 'single_choice' || x.type === 'multi_choice');
  if (!q) return def;
  const next = clone(def);
  next.rules.push({ id: formElementId('r'), when: { questionId: q.id, optionIds: [q.options[0]!.id] }, then: { action: 'end', endKey: 'not_qualified' } });
  return next;
}

export function ensureEnding(def: FormDefinition, key: FormEndKey, on: boolean) {
  const next = clone(def);
  const has = next.endings.some((e) => e.key === key);
  if (on && !has) next.endings.push(key === 'qualified' ? { key, title: 'Das passt!', text: 'Wir melden uns zeitnah für ein kurzes Gespräch.' } : key === 'not_qualified' ? { key, title: 'Danke für dein Interesse!', text: 'Wir schicken dir passende Informationen.' } : { key, title: 'Vielen Dank!', text: 'Wir melden uns in Kürze.' });
  if (!on && has && key !== 'default') next.endings = next.endings.filter((e) => e.key !== key);
  return next;
}

/** Höchstmöglicher Score (Einzelwahl: beste Antwort, Mehrfachwahl: alle positiven). */
export function maxScore(def: FormDefinition) {
  let max = 0;
  for (const s of def.steps)
    for (const q of s.questions) {
      if (q.type === 'single_choice') max += Math.max(0, ...q.options.map((o) => o.points));
      if (q.type === 'multi_choice') max += q.options.reduce((sum, o) => sum + Math.max(0, o.points), 0);
    }
  return max;
}

// ---------------------------------------------------------------- Startvorlagen (F11)

export interface StarterTemplate {
  id: string;
  name: string;
  goal: string;
  industry: string;
  description: string;
  build: (current: FormDefinition) => FormDefinition;
}

function base(current: FormDefinition, title: string, description: string): FormDefinition {
  return {
    steps: [
      { id: 'intro', kind: 'intro', title, description, questions: [], ctaLabel: 'Los geht’s' },
      { id: 'contact', kind: 'contact', title: 'Wohin dürfen wir uns melden?', ctaLabel: 'Absenden', questions: [
        { id: 'full_name', type: 'contact', label: 'Vor- und Nachname', required: true, options: [], contactField: 'full_name', key: 'full_name' },
        { id: 'email', type: 'contact', label: 'E-Mail', required: true, options: [], contactField: 'email', key: 'email' },
        { id: 'phone', type: 'contact', label: 'Telefon', required: false, options: [], contactField: 'phone', key: 'phone' },
      ] },
      { id: 'end', kind: 'end', title: 'Abschluss', questions: [] },
    ],
    rules: [],
    scoring: { qualifiedThreshold: 0, maxScore: 0 },
    endings: [{ key: 'default', title: 'Vielen Dank!', text: 'Wir haben deine Anfrage erhalten und melden uns in Kürze.' }],
    design: current.design,
    settings: { ...current.settings, consentText: current.settings.consentText || DEFAULT_FORM_CONSENT_TEXT, whatsappOptInText: current.settings.whatsappOptInText || DEFAULT_WHATSAPP_OPTIN_TEXT },
  };
}

const opt = (label: string, points = 0) => ({ id: formElementId('o'), label, points });

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'b2b-beratung',
    name: 'Erstgespräch B2B',
    goal: 'Termine',
    industry: 'Beratung & Dienstleistung',
    description: 'Unternehmensgröße, Anliegen und Zeitrahmen – kurze Qualifizierung vor dem Erstgespräch.',
    build: (cur) => {
      const def = base(cur, 'Kostenloses Erstgespräch anfragen', 'Beantworte drei kurze Fragen – wir melden uns mit einem Terminvorschlag.');
      def.steps.splice(1, 0, {
        id: formElementId('st'),
        kind: 'questions',
        title: 'Kurz zu deinem Unternehmen',
        questions: [
          { id: formElementId('q'), type: 'single_choice', label: 'Wie viele Mitarbeiter beschäftigt dein Unternehmen?', required: true, key: 'mitarbeiter', options: [opt('1–5'), opt('6–20'), opt('21–50'), opt('51–200'), opt('mehr als 200')] },
          { id: formElementId('q'), type: 'single_choice', label: 'Wann möchtest du starten?', required: true, key: 'start', options: [opt('Sofort'), opt('In 1–3 Monaten'), opt('Später'), opt('Noch unklar')] },
          { id: formElementId('q'), type: 'short_text', label: 'Worum geht es dir? (optional)', required: false, key: 'anliegen', options: [] },
        ],
      });
      def.steps[2]!.questions.splice(1, 0, { id: 'company', type: 'contact', label: 'Unternehmen', required: false, options: [], contactField: 'company', key: 'company' });
      return def;
    },
  },
  {
    id: 'angebot-handwerk',
    name: 'Angebotsanfrage',
    goal: 'Leads',
    industry: 'Handwerk & lokale Dienstleistung',
    description: 'Leistung, Ort und gewünschter Zeitraum – ideal für Anfragen mit Rückruf.',
    build: (cur) => {
      const def = base(cur, 'Unverbindliches Angebot anfragen', 'Sag uns kurz, was du brauchst – wir melden uns mit einem Angebot.');
      def.steps.splice(1, 0, {
        id: formElementId('st'),
        kind: 'questions',
        title: 'Dein Vorhaben',
        questions: [
          { id: formElementId('q'), type: 'single_choice', label: 'Was ist geplant?', required: true, key: 'vorhaben', options: [opt('Neuanlage'), opt('Reparatur'), opt('Wartung'), opt('Beratung')] },
          { id: formElementId('q'), type: 'single_choice', label: 'Wann soll es losgehen?', required: true, key: 'zeitraum', options: [opt('So schnell wie möglich'), opt('In den nächsten Wochen'), opt('Flexibel')] },
        ],
      });
      def.steps[2]!.questions.push({ id: 'zip', type: 'contact', label: 'PLZ', required: true, options: [], contactField: 'zip', key: 'zip' });
      def.steps[2]!.questions = def.steps[2]!.questions.map((q) => (q.contactField === 'phone' ? { ...q, required: true } : q));
      return def;
    },
  },
  {
    id: 'kontakt-kurz',
    name: 'Kurzes Kontaktformular',
    goal: 'Leads',
    industry: 'Alle Branchen',
    description: 'Nur Name, E-Mail und Telefon – möglichst wenig Hürden.',
    build: (cur) => base(cur, 'Jetzt Kontakt aufnehmen', 'Hinterlasse deine Kontaktdaten – wir melden uns in Kürze bei dir.'),
  },
];
