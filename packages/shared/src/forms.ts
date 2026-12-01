/**
 * Leadformular- & Quiz-Definition (F02, F03, F16–F26) und die reine Ablauflogik.
 * Eine Quelle für Server (Einreichung, Veröffentlichungsprüfung), Builder (Live-Prüfung, Vorschau-Score)
 * und den öffentlichen Formular-Renderer – damit Vorschau und echtes Formular nie auseinanderlaufen.
 */

export type FormQuestionType = 'single_choice' | 'multi_choice' | 'short_text' | 'long_text' | 'number' | 'date' | 'contact';
export type FormContactField = 'first_name' | 'last_name' | 'full_name' | 'email' | 'phone' | 'company' | 'job_title' | 'city' | 'zip';
export type FormEndKey = 'qualified' | 'not_qualified' | 'default';
export type FormType = 'contact' | 'quiz' | 'appointment';

export interface FormOption {
  id: string;
  label: string;
  points: number;
  imageAssetId?: string;
}

export interface FormQuestion {
  id: string;
  type: FormQuestionType;
  label: string;
  description?: string;
  required: boolean;
  options: FormOption[];
  contactField?: FormContactField;
  /** Schlüssel, unter dem die Antwort in Lead/Setter übernommen wird (WA15: nicht doppelt fragen) */
  key: string;
}

export interface FormStep {
  id: string;
  kind: 'intro' | 'questions' | 'contact' | 'end';
  title: string;
  description?: string;
  imageAssetId?: string;
  questions: FormQuestion[];
  ctaLabel?: string;
}

export interface FormRule {
  id: string;
  /** Wenn Antwort auf questionId eine der optionIds enthält … */
  when: { questionId: string; optionIds: string[] };
  /** … dann zu Schritt springen bzw. Endseite wählen */
  then: { action: 'goto_step' | 'end'; targetStepId?: string; endKey?: FormEndKey };
}

export interface FormEnding {
  key: FormEndKey;
  title: string;
  text: string;
  ctaLabel?: string;
  ctaUrl?: string;
  bookingEnabled?: boolean;
}

export interface FormDefinition {
  steps: FormStep[];
  rules: FormRule[];
  scoring: { qualifiedThreshold: number; maxScore: number };
  endings: FormEnding[];
  design: { primaryColor: string; logoAssetId?: string; backgroundAssetId?: string; fontFamily: string; theme: 'dark' | 'light' };
  settings: {
    language: string;
    privacyUrl: string;
    consentText: string;
    whatsappOptInText: string;
    whatsappOptInEnabled: boolean;
    /** Freiwillige Werbe-Einwilligung (Kundenlisten bei Meta/Google), nicht vorausgewählt */
    adConsentEnabled?: boolean;
    adConsentText?: string;
    ownerUserId?: string;
  };
}

export type FormAnswers = Record<string, string | string[]>;

export interface FormIssue {
  severity: 'blocker' | 'warning';
  message: string;
  stepId?: string;
  questionId?: string;
  ruleId?: string;
}

export const FORM_TYPE_LABEL: Record<FormType, string> = { contact: 'Leadformular (einstufig)', quiz: 'Quiz-Funnel (mehrstufig)', appointment: 'Terminformular (mit Buchung)' };
export const FORM_QUESTION_TYPE_LABEL: Record<FormQuestionType, string> = {
  single_choice: 'Einfachauswahl',
  multi_choice: 'Mehrfachauswahl',
  short_text: 'Freitext (kurz)',
  long_text: 'Freitext (lang)',
  number: 'Zahl',
  date: 'Datum',
  contact: 'Kontaktfeld',
};
export const FORM_CONTACT_FIELD_LABEL: Record<FormContactField, string> = {
  first_name: 'Vorname',
  last_name: 'Nachname',
  full_name: 'Vor- und Nachname',
  email: 'E-Mail',
  phone: 'Telefon',
  company: 'Unternehmen',
  job_title: 'Position',
  city: 'Ort',
  zip: 'PLZ',
};
export const FORM_END_LABEL: Record<FormEndKey, string> = { default: 'Standard-Abschluss', qualified: 'Qualifiziert', not_qualified: 'Nicht qualifiziert' };

/** Besonders schützenswerte Kategorien (Art. 9/10 DSGVO) – keine Erhebung über Leadformulare (F04, F23, F36). */
export const SENSITIVE_DATA_RE = /(gesundheit|krankheit|diagnose|behinderung|schwanger|religion|konfession|glaube|sexuell|orientierung|ethnisch|herkunft|rasse|hautfarbe|gewerkschaft|partei|politisch|vorstrafe|straftat|biometr|genetisch)/i;

const FORM_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** Formale Prüfung im Formular (Client und Server). Die abrechnungsrelevante Gültigkeit prüft der Server separat. */
export function formContactValueError(field: FormContactField, value: string): string | null {
  const v = value.trim();
  if (field === 'email') return FORM_EMAIL_RE.test(v) ? null : 'Bitte gib eine gültige E-Mail-Adresse ein.';
  if (field === 'phone') return /^\+?[\d\s()/-]{6,24}$/.test(v) && v.replace(/\D/g, '').length >= 6 ? null : 'Bitte gib eine gültige Telefonnummer ein.';
  if (field === 'zip') return /^[A-Za-z0-9 -]{3,10}$/.test(v) ? null : 'Bitte gib eine gültige Postleitzahl ein.';
  if (/https?:\/\/|www\./i.test(v)) return 'Bitte keine Links in dieses Feld eingeben.';
  return v.length <= 120 ? null : 'Die Eingabe ist zu lang.';
}

function selected(answers: FormAnswers, questionId: string): string[] {
  const a = answers[questionId];
  return Array.isArray(a) ? a : a ? [a] : [];
}

function isEmpty(a: string | string[] | undefined) {
  return a === undefined || (typeof a === 'string' && !a.trim()) || (Array.isArray(a) && a.length === 0);
}

/** Pflicht- und Formatfehler eines Schritts: { questionId: Meldung } */
export function stepAnswerErrors(step: FormStep, answers: FormAnswers): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const q of step.questions) {
    const a = answers[q.id];
    if (isEmpty(a)) {
      if (q.required) errors[q.id] = q.type === 'single_choice' || q.type === 'multi_choice' ? 'Bitte wähle eine Antwort.' : 'Bitte fülle dieses Feld aus.';
      continue;
    }
    if (q.type === 'single_choice' || q.type === 'multi_choice') {
      const ids = selected(answers, q.id);
      if (ids.some((id) => !q.options.some((o) => o.id === id)) || (q.type === 'single_choice' && ids.length > 1)) errors[q.id] = 'Ungültige Antwort.';
    } else if (typeof a !== 'string') errors[q.id] = 'Ungültige Antwort.';
    else if (q.type === 'contact' && q.contactField) {
      const e = formContactValueError(q.contactField, a);
      if (e) errors[q.id] = e;
    } else if (q.type === 'number' && !/^-?\d{1,12}([.,]\d{1,4})?$/.test(a.trim())) errors[q.id] = 'Bitte gib eine Zahl ein.';
    else if (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(a.trim())) errors[q.id] = 'Bitte gib ein Datum ein.';
    else if (q.type === 'short_text' && a.length > 300) errors[q.id] = 'Die Antwort ist zu lang (max. 300 Zeichen).';
    else if (q.type === 'long_text' && a.length > 2000) errors[q.id] = 'Die Antwort ist zu lang (max. 2.000 Zeichen).';
  }
  return errors;
}

export type FormTransition = { kind: 'step'; index: number } | { kind: 'end'; endKey: FormEndKey | null };

/**
 * Nächster Schritt nach Schritt `index`: Regeln der Fragen dieses Schritts in Reihenfolge; die erste
 * zutreffende Regel gewinnt. Ohne Regel geht es linear weiter; der Endschritt beendet das Formular.
 */
export function nextTransition(def: FormDefinition, index: number, answers: FormAnswers): FormTransition {
  const step = def.steps[index];
  if (!step) return { kind: 'end', endKey: null };
  const qIds = new Set(step.questions.map((q) => q.id));
  for (const r of def.rules) {
    if (!qIds.has(r.when.questionId)) continue;
    const sel = selected(answers, r.when.questionId);
    if (!r.when.optionIds.some((o) => sel.includes(o))) continue;
    if (r.then.action === 'end') return { kind: 'end', endKey: r.then.endKey ?? null };
    const target = def.steps.findIndex((s) => s.id === r.then.targetStepId);
    if (target > index) return def.steps[target]!.kind === 'end' ? { kind: 'end', endKey: null } : { kind: 'step', index: target };
  }
  const next = index + 1;
  if (next >= def.steps.length || def.steps[next]!.kind === 'end') return { kind: 'end', endKey: null };
  return { kind: 'step', index: next };
}

/** Tatsächlich durchlaufener Pfad für eine Antwortmenge (Server-Prüfung, Vorschau). */
export function formPath(def: FormDefinition, answers: FormAnswers): { visited: number[]; endKey: FormEndKey | null } {
  const visited: number[] = [];
  let i = def.steps.findIndex((s) => s.kind !== 'end');
  let guard = 0;
  while (i >= 0 && guard++ < 50) {
    visited.push(i);
    const t = nextTransition(def, i, answers);
    if (t.kind === 'end') return { visited, endKey: t.endKey };
    i = t.index;
  }
  return { visited, endKey: null };
}

export function hasScoring(def: FormDefinition) {
  return def.steps.some((s) => s.questions.some((q) => q.options.some((o) => o.points !== 0)));
}

/** Punkte aus den Antworten der durchlaufenen Schritte (F23). */
export function scoreAnswers(def: FormDefinition, answers: FormAnswers, visited?: number[]) {
  const details: { criterion: string; points: number }[] = [];
  let points = 0;
  def.steps.forEach((s, idx) => {
    if (visited && !visited.includes(idx)) return;
    for (const q of s.questions) {
      if (q.type !== 'single_choice' && q.type !== 'multi_choice') continue;
      const sel = selected(answers, q.id);
      for (const o of q.options)
        if (sel.includes(o.id) && o.points) {
          points += o.points;
          details.push({ criterion: `${q.label}: ${o.label}`, points: o.points });
        }
    }
  });
  return { points, threshold: def.scoring.qualifiedThreshold, details };
}

/** Endseite: Regel-Ende hat Vorrang, sonst Score-Schwelle (wenn Scoring aktiv), sonst Standard (F22–F24). */
export function resolveEnding(def: FormDefinition, answers: FormAnswers, ruleEndKey: FormEndKey | null, visited?: number[]): { ending: FormEnding; qualified: boolean | null; score: ReturnType<typeof scoreAnswers> | null } {
  const scoring = hasScoring(def);
  const score = scoring ? scoreAnswers(def, answers, visited) : null;
  let key: FormEndKey = ruleEndKey ?? 'default';
  if (!ruleEndKey && score) key = score.points >= def.scoring.qualifiedThreshold ? 'qualified' : 'not_qualified';
  const ending = def.endings.find((e) => e.key === key) ?? def.endings.find((e) => e.key === 'default') ?? def.endings[0] ?? { key: 'default', title: 'Vielen Dank!', text: '' };
  const qualified = key === 'qualified' ? true : key === 'not_qualified' ? false : null;
  return { ending, qualified, score };
}

export function contactStepIndex(def: FormDefinition) {
  return def.steps.findIndex((s) => s.questions.some((q) => q.type === 'contact'));
}

/** Prüfung des Entwurfs (F17, F20, F22, F23, F28). Blocker verhindern die Veröffentlichung. */
export function validateFormDefinition(def: FormDefinition): FormIssue[] {
  const issues: FormIssue[] = [];
  const steps = def.steps;
  const questions = steps.flatMap((s, stepIdx) => s.questions.map((q) => ({ ...q, stepId: s.id, stepIdx })));
  const contactFields = questions.filter((q) => q.type === 'contact').map((q) => q.contactField);
  if (!contactFields.includes('email') && !contactFields.includes('phone')) issues.push({ severity: 'blocker', message: 'Das Formular fragt weder E-Mail noch Telefon ab – ohne Kontaktgrundlage entsteht kein Lead.' });
  else if (!questions.some((q) => q.type === 'contact' && (q.contactField === 'email' || q.contactField === 'phone') && q.required)) issues.push({ severity: 'blocker', message: 'E-Mail oder Telefon muss ein Pflichtfeld sein.' });
  const endIdx = steps.findIndex((s) => s.kind === 'end');
  if (endIdx < 0) issues.push({ severity: 'blocker', message: 'Es fehlt eine Abschlussseite.' });
  else if (endIdx !== steps.length - 1) issues.push({ severity: 'blocker', message: 'Die Abschlussseite muss der letzte Schritt sein.', stepId: steps[endIdx]!.id });
  if (steps.filter((s) => s.kind === 'end').length > 1) issues.push({ severity: 'blocker', message: 'Es darf nur eine Abschlussseite geben – alternative Endseiten legst du unter „Logik & Scoring“ an.' });
  if (steps[0]?.kind === 'end') issues.push({ severity: 'blocker', message: 'Das Formular darf nicht mit der Abschlussseite beginnen.' });
  const stepIds = new Set<string>();
  for (const s of steps) {
    if (stepIds.has(s.id)) issues.push({ severity: 'blocker', message: `Die Schritt-ID „${s.id}“ ist doppelt vergeben.`, stepId: s.id });
    stepIds.add(s.id);
    if ((s.kind === 'questions' || s.kind === 'contact') && !s.questions.length) issues.push({ severity: 'blocker', message: `Der Schritt „${s.title || 'ohne Titel'}“ enthält keine Fragen.`, stepId: s.id });
    if (s.kind === 'intro' && s.questions.length) issues.push({ severity: 'blocker', message: 'Der Einstieg enthält keine Fragen – bitte in einen Fragenschritt verschieben.', stepId: s.id });
  }
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const q of questions) {
    if (keys.has(q.key)) issues.push({ severity: 'blocker', message: `Der Schlüssel „${q.key}“ ist doppelt vergeben.`, stepId: q.stepId, questionId: q.id });
    keys.add(q.key);
    if (ids.has(q.id)) issues.push({ severity: 'blocker', message: `Die Frage-ID „${q.id}“ ist doppelt vergeben.`, stepId: q.stepId, questionId: q.id });
    ids.add(q.id);
    if (!q.label.trim()) issues.push({ severity: 'blocker', message: 'Eine Frage hat keinen Text.', stepId: q.stepId, questionId: q.id });
    if (q.type === 'contact' && !q.contactField) issues.push({ severity: 'blocker', message: `„${q.label}“: Kontaktfeld-Art fehlt.`, stepId: q.stepId, questionId: q.id });
    if ((q.type === 'single_choice' || q.type === 'multi_choice') && q.options.length < 2) issues.push({ severity: 'blocker', message: `„${q.label}“: mindestens zwei Antwortoptionen.`, stepId: q.stepId, questionId: q.id });
    if (q.options.some((o) => !o.label.trim())) issues.push({ severity: 'blocker', message: `„${q.label}“: eine Antwortoption ist leer.`, stepId: q.stepId, questionId: q.id });
    if (SENSITIVE_DATA_RE.test(q.label) || q.options.some((o) => SENSITIVE_DATA_RE.test(o.label)) || SENSITIVE_DATA_RE.test(q.description ?? ''))
      issues.push({ severity: 'blocker', message: `„${q.label}“ betrifft besonders schützenswerte Daten (z. B. Gesundheit, Religion, Herkunft) – solche Fragen sind nicht zulässig.`, stepId: q.stepId, questionId: q.id });
  }
  const contactCount = new Map<string, number>();
  for (const f of contactFields) if (f) contactCount.set(f, (contactCount.get(f) ?? 0) + 1);
  for (const [f, n] of contactCount) if (n > 1) issues.push({ severity: 'blocker', message: `Das Kontaktfeld „${FORM_CONTACT_FIELD_LABEL[f as FormContactField]}“ wird mehrfach abgefragt.` });

  const contactIdx = contactStepIndex(def);
  for (const r of def.rules) {
    const q = questions.find((x) => x.id === r.when.questionId);
    if (!q) {
      issues.push({ severity: 'blocker', message: 'Eine Regel verweist auf eine gelöschte Frage.', ruleId: r.id });
      continue;
    }
    if (q.type !== 'single_choice' && q.type !== 'multi_choice') issues.push({ severity: 'blocker', message: `Regeln sind nur für Auswahlfragen möglich („${q.label}“).`, ruleId: r.id, questionId: q.id });
    if (r.when.optionIds.some((o) => !q.options.some((x) => x.id === o))) issues.push({ severity: 'blocker', message: `Eine Regel zu „${q.label}“ verweist auf eine gelöschte Antwort.`, ruleId: r.id, questionId: q.id });
    if (r.then.action === 'goto_step') {
      const to = steps.findIndex((s) => s.id === r.then.targetStepId);
      if (to < 0) issues.push({ severity: 'blocker', message: `Eine Regel zu „${q.label}“ springt zu einem nicht vorhandenen Schritt.`, ruleId: r.id, questionId: q.id });
      else if (to <= q.stepIdx) issues.push({ severity: 'blocker', message: `Regel zu „${q.label}“ springt zurück – Schleifen sind nicht erlaubt.`, ruleId: r.id, questionId: q.id });
      else if (contactIdx > q.stepIdx && contactIdx < to) issues.push({ severity: 'blocker', message: `Regel zu „${q.label}“ überspringt die Kontaktdaten – so entstünde kein Lead.`, ruleId: r.id, questionId: q.id });
    } else if (contactIdx > q.stepIdx) {
      issues.push({ severity: 'warning', message: `Regel zu „${q.label}“ beendet das Formular vor den Kontaktdaten – es entsteht bewusst kein Lead (Ausschluss).`, ruleId: r.id, questionId: q.id });
    }
    if (r.then.action === 'end' && r.then.endKey && !def.endings.some((e) => e.key === r.then.endKey)) issues.push({ severity: 'warning', message: `Für „${FORM_END_LABEL[r.then.endKey]}“ gibt es keine eigene Endseite – es wird die Standard-Endseite gezeigt.`, ruleId: r.id });
  }
  // Erreichbarkeit: Schritte, die durch Sprünge immer übersprungen werden
  const reachable = new Set<number>([0]);
  steps.forEach((s, idx) => {
    if (!reachable.has(idx)) return;
    const qIds = new Set(s.questions.map((q) => q.id));
    const rules = def.rules.filter((r) => qIds.has(r.when.questionId));
    for (const r of rules) {
      if (r.then.action === 'goto_step') {
        const to = steps.findIndex((x) => x.id === r.then.targetStepId);
        if (to > idx) reachable.add(to);
      }
    }
    // linear weiter, wenn nicht jede Antwort der einzigen Auswahlfrage per Regel umgeleitet wird
    const choice = s.questions.filter((q) => q.type === 'single_choice' && q.required);
    const allRedirected = choice.some((q) => q.options.every((o) => rules.some((r) => r.when.questionId === q.id && r.when.optionIds.includes(o.id))));
    if (!allRedirected) reachable.add(idx + 1);
  });
  steps.forEach((s, idx) => {
    if (s.kind !== 'end' && !reachable.has(idx)) issues.push({ severity: 'warning', message: `Der Schritt „${s.title || 'ohne Titel'}“ ist über keinen Pfad erreichbar.`, stepId: s.id });
  });
  if (contactIdx >= 0 && !reachable.has(contactIdx)) issues.push({ severity: 'blocker', message: 'Der Kontaktschritt ist über keinen Pfad erreichbar.' });

  if (!/^https:\/\/[^\s/]+\.[^\s]+/.test(def.settings.privacyUrl)) issues.push({ severity: 'blocker', message: 'Datenschutz-URL fehlt oder ist keine https-Adresse (Einstellungen).' });
  if (!def.settings.consentText.trim()) issues.push({ severity: 'blocker', message: 'Der Hinweis zur Einwilligung/Datenschutz fehlt (Einstellungen).' });
  if (def.settings.whatsappOptInEnabled && !def.settings.whatsappOptInText.trim()) issues.push({ severity: 'blocker', message: 'Für das WhatsApp-Opt-in fehlt der Einwilligungstext.' });
  if (def.settings.adConsentEnabled && !def.settings.adConsentText?.trim()) issues.push({ severity: 'blocker', message: 'Für die Werbe-Einwilligung fehlt der Einwilligungstext.' });
  if (!def.endings.some((e) => e.key === 'default') && !(def.endings.some((e) => e.key === 'qualified') && def.endings.some((e) => e.key === 'not_qualified'))) issues.push({ severity: 'blocker', message: 'Es fehlt eine Standard-Endseite.' });
  if (hasScoring(def)) {
    if (def.scoring.qualifiedThreshold <= 0) issues.push({ severity: 'warning', message: 'Scoring ist aktiv, aber die Schwelle für „qualifiziert“ liegt bei 0 – jede Eintragung gilt als qualifiziert.' });
    if (!def.endings.some((e) => e.key === 'not_qualified')) issues.push({ severity: 'warning', message: 'Scoring ist aktiv, aber es gibt keine eigene Endseite für nicht qualifizierte Kontakte.' });
  }
  const visibleQuestions = questions.filter((q) => q.type !== 'contact').length;
  if (visibleQuestions > 8) issues.push({ severity: 'warning', message: 'Mehr als 8 Fragen erhöhen erfahrungsgemäß die Abbruchrate.' });
  for (const e of def.endings) {
    if (!e.title.trim()) issues.push({ severity: 'blocker', message: `Die Endseite „${FORM_END_LABEL[e.key]}“ hat keinen Titel.` });
    if (e.ctaUrl && !/^https:\/\/[^\s/]+\.[^\s]+/.test(e.ctaUrl)) issues.push({ severity: 'blocker', message: `Der Button der Endseite „${FORM_END_LABEL[e.key]}“ braucht eine https-Adresse.` });
    if (e.ctaUrl && !e.ctaLabel?.trim()) issues.push({ severity: 'warning', message: `Der Button der Endseite „${FORM_END_LABEL[e.key]}“ hat keine Beschriftung.` });
  }
  if (def.endings.some((e) => e.bookingEnabled)) issues.push({ severity: 'warning', message: 'Terminbuchung braucht einen verbundenen Kalender (Integrationscenter). Bis dahin zeigt die Endseite keinen Buchungskalender.' });
  return issues;
}

let idCounter = 0;
/** Kurze, stabile IDs für Schritte, Fragen, Optionen und Regeln. */
export function formElementId(prefix: string) {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.slice(0, 40);
}

export const DEFAULT_FORM_CONSENT_TEXT = 'Ich habe die Datenschutzhinweise gelesen und bin einverstanden, dass meine Angaben zur Bearbeitung meiner Anfrage verwendet werden.';
export const DEFAULT_WHATSAPP_OPTIN_TEXT = 'Ich möchte zu meiner Anfrage auch per WhatsApp kontaktiert werden. Diese Einwilligung kann ich jederzeit widerrufen.';
/** Vorschlag – vor dem Livebetrieb rechtlich prüfen (OFFENE_PUNKTE) */
export const DEFAULT_AD_CONSENT_TEXT =
  'Ich bin einverstanden, dass meine E-Mail-Adresse und Telefonnummer verschlüsselt (gehasht) an Meta und Google übermittelt werden, um mir dort passende Werbung zu zeigen bzw. mich von Werbung auszunehmen. Diese Einwilligung kann ich jederzeit widerrufen.';

export function defaultFormDefinition(type: FormType, name: string, opts: { primaryColor?: string; privacyUrl?: string; logoAssetId?: string } = {}): FormDefinition {
  const contact: FormQuestion[] = [
    { id: 'full_name', type: 'contact', label: 'Vor- und Nachname', required: true, options: [], contactField: 'full_name', key: 'full_name' },
    { id: 'email', type: 'contact', label: 'E-Mail', required: true, options: [], contactField: 'email', key: 'email' },
    { id: 'phone', type: 'contact', label: 'Telefon', required: false, options: [], contactField: 'phone', key: 'phone' },
  ];
  const steps: FormStep[] = [{ id: 'intro', kind: 'intro', title: name, description: '', questions: [], ctaLabel: 'Los geht’s' }];
  if (type === 'quiz') steps.push({ id: 'q1', kind: 'questions', title: 'Ein paar kurze Fragen', questions: [] });
  steps.push({ id: 'contact', kind: 'contact', title: 'Wohin dürfen wir uns melden?', questions: contact, ctaLabel: 'Absenden' });
  steps.push({ id: 'end', kind: 'end', title: 'Abschluss', questions: [] });
  return {
    steps,
    rules: [],
    scoring: { qualifiedThreshold: 0, maxScore: 0 },
    endings: [{ key: 'default', title: 'Vielen Dank!', text: 'Wir haben deine Anfrage erhalten und melden uns in Kürze bei dir.', bookingEnabled: type === 'appointment' }],
    design: { primaryColor: opts.primaryColor ?? '#FF7900', fontFamily: 'Inter', theme: 'light', ...(opts.logoAssetId ? { logoAssetId: opts.logoAssetId } : {}) },
    settings: { language: 'de', privacyUrl: opts.privacyUrl ?? '', consentText: DEFAULT_FORM_CONSENT_TEXT, whatsappOptInText: DEFAULT_WHATSAPP_OPTIN_TEXT, whatsappOptInEnabled: false },
  };
}

/** Asset-IDs, die eine Definition öffentlich referenziert (für die öffentliche Auslieferung). */
export function formAssetIds(def: FormDefinition): string[] {
  const ids = new Set<string>();
  if (def.design.logoAssetId) ids.add(def.design.logoAssetId);
  if (def.design.backgroundAssetId) ids.add(def.design.backgroundAssetId);
  for (const s of def.steps) {
    if (s.imageAssetId) ids.add(s.imageAssetId);
    for (const q of s.questions) for (const o of q.options) if (o.imageAssetId) ids.add(o.imageAssetId);
  }
  return [...ids];
}
