/**
 * KI-WhatsApp-Setter (WA01–WA40) – gemeinsame, reine Logik für Server und Oberfläche:
 * Definition, Vorlagenvariablen, 24-Stunden-Servicefenster, Geschäftszeiten in Zeitzonen,
 * freie Terminslots, Opt-out-Erkennung, Prüfung nicht freigegebener Aussagen und Simulationsszenarien.
 * Keine Datenbank-, Netzwerk- oder KI-Zugriffe.
 */

// ---------------------------------------------------------------- Definition

export const SETTER_TRIGGER_SOURCES = ['meta', 'google', 'okun', 'crm', 'inbound_whatsapp'] as const;
export type SetterTriggerSource = (typeof SETTER_TRIGGER_SOURCES)[number];

export const SETTER_TRIGGER_LABEL: Record<SetterTriggerSource, string> = {
  meta: 'Meta Ads (Sofortformular)',
  google: 'Google Ads (Lead-Formular)',
  okun: 'Eigene Funnels (Formular, Quiz, Landingpage)',
  crm: 'CRM / Import',
  inbound_whatsapp: 'Eingehende WhatsApp-Nachricht',
};

export interface BusinessHours {
  /** ISO-Wochentage 1 = Montag … 7 = Sonntag */
  days: number[];
  from: string;
  to: string;
}

export interface SetterQualificationQuestion {
  key: string;
  label: string;
  required: boolean;
  weight: number;
  answerType?: 'text' | 'number' | 'choice' | 'yes_no';
  options?: string[];
  /** Antworten, die einen Lead als unpassend kennzeichnen (WA15) */
  disqualifying?: string[];
}

export interface SetterDefinition {
  identity: { name: string; role: string; address: 'du' | 'sie'; language: string; emoji: 'none' | 'sparse' | 'normal'; maxLength: number; style: string; discloseAi: true };
  firstMessage: { mode: 'fixed' | 'personalized' | 'ai'; templateId: string | null; text: string; fallbacks: Record<string, string> };
  timing: {
    mode: 'immediate' | 'delay';
    delayMinutes: number;
    businessHours: BusinessHours;
    timezone: string;
    dailyLimit: number;
    /** Speed-to-Lead: Erstnachricht sofort nach Eingang, auch außerhalb der Geschäftszeiten – nur nicht in der Nachtruhe (22–7 Uhr) */
    firstMessageAnyTime?: boolean;
  };
  triggers: { sources: SetterTriggerSource[] };
  phases: { key: string; label: string; goal: string; enabled: boolean; condition?: string }[];
  rules: { mustAsk: string[]; allowed: string[]; forbidden: string[]; priceLimits: string; abortConditions: string[]; escalation: string[] };
  qualification: { questions: SetterQualificationQuestion[]; qualifiedThreshold: number };
  objections: { objection: string; response: string }[];
  followups: { afterHours: number; templateId: string | null; text: string }[];
  booking: {
    enabled: boolean;
    connectionId: string | null;
    durationMinutes: number;
    bufferMinutes: number;
    leadTimeHours: number;
    businessHours: BusinessHours;
    requireQualified: boolean;
    staffUserId: string | null;
    /** Wie viele freie Termine angeboten werden (Standard 3) */
    slotsToOffer?: number;
    /** Wie viele Tage im Voraus gesucht wird (Standard 14) */
    horizonDays?: number;
    confirmationTemplateId?: string | null;
    reminderHoursBefore?: number | null;
    reminderTemplateId?: string | null;
    /** Lead erhält eine Kalendereinladung per E-Mail (Standard: ja, sofern eine E-Mail-Adresse vorliegt) */
    inviteLead?: boolean;
  };
  /**
   * Übergabe an den Vertrieb (Closer): ab welchem Score ein Mensch übernimmt und ob Hot Leads (qualifiziert, aber noch
   * ohne Termin) sofort gemeldet werden.
   */
  handoff?: { atScore: number | null; notifyHotLeads: boolean };
  /** No-Show: nach einem verpassten Termin automatisch nachfassen und einen neuen Termin anbieten (Reterminierung) */
  noShow?: { enabled: boolean; delayHours: number; templateId: string | null; text: string };
}

/** Standardwerte für Erweiterungen, die ältere Setter-Versionen noch nicht enthalten */
export const DEFAULT_SETTER_HANDOFF: NonNullable<SetterDefinition['handoff']> = { atScore: null, notifyHotLeads: true };
export const DEFAULT_SETTER_NO_SHOW: NonNullable<SetterDefinition['noShow']> = {
  enabled: false,
  delayHours: 2,
  templateId: null,
  text: 'Hallo {{vorname}}, schade, dass es mit unserem Termin nicht geklappt hat. Sollen wir einen neuen Termin finden?',
};

/** Nachtruhe für Speed-to-Lead: keine Nachrichten zwischen 22 und 7 Uhr (lokale Zeit) */
export const QUIET_HOURS: BusinessHours = { days: [1, 2, 3, 4, 5, 6, 7], from: '07:00', to: '22:00' };

export const SETTER_AI_STATE_LABEL: Record<'active' | 'paused' | 'stopped', string> = {
  active: 'KI aktiv',
  paused: 'KI pausiert (Mensch übernimmt)',
  stopped: 'Gestoppt (Opt-out/Kontaktstopp)',
};

export const SETTER_CONFIG_STATUS_LABEL: Record<'draft' | 'active' | 'paused', string> = { draft: 'Entwurf – inaktiv', active: 'Aktiv', paused: 'Pausiert' };

export const MESSAGE_STATUS_LABEL: Record<'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'cancelled' | 'blocked', string> = {
  queued: 'Geplant',
  sending: 'Wird gesendet',
  sent: 'Gesendet',
  delivered: 'Zugestellt',
  read: 'Gelesen',
  failed: 'Fehlgeschlagen',
  cancelled: 'Storniert',
  blocked: 'Blockiert',
};

export const WA_TEMPLATE_STATUS_LABEL: Record<'draft' | 'submitted' | 'approved' | 'rejected' | 'paused' | 'disabled', string> = {
  draft: 'Entwurf',
  submitted: 'In Prüfung',
  approved: 'Genehmigt',
  rejected: 'Abgelehnt',
  paused: 'Pausiert',
  disabled: 'Deaktiviert',
};

export const WA_TEMPLATE_PURPOSES = ['first_message', 'followup', 'reminder', 'booking_confirmation', 'no_show', 'reactivation'] as const;
export type WaTemplatePurpose = (typeof WA_TEMPLATE_PURPOSES)[number];

export const WA_TEMPLATE_PURPOSE_LABEL: Record<WaTemplatePurpose, string> = {
  first_message: 'Erstnachricht',
  followup: 'Follow-up',
  reminder: 'Terminerinnerung',
  booking_confirmation: 'Terminbestätigung',
  no_show: 'No-Show-Nachfassen',
  reactivation: 'Reaktivierung',
};

export const MESSAGE_PURPOSES = ['first_message', 'followup', 'reply', 'manual', 'booking_confirmation', 'reminder', 'handover', 'inbound', 'no_show_followup', 'reactivation'] as const;
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];

export const MESSAGE_PURPOSE_LABEL: Record<MessagePurpose, string> = {
  first_message: 'Erstnachricht',
  followup: 'Follow-up',
  reply: 'KI-Antwort',
  manual: 'Manuelle Nachricht',
  booking_confirmation: 'Terminbestätigung',
  reminder: 'Erinnerung',
  handover: 'Übergabe an Mensch',
  inbound: 'Eingang',
  no_show_followup: 'No-Show-Nachfassen',
  reactivation: 'Reaktivierung',
};

/** Gründe, aus denen eine Nachricht nicht gesendet wird – jede Sperre ist nachvollziehbar (WA10, WA21, WA40). */
export const SEND_BLOCK_REASONS = {
  no_opt_in: 'Kein gültiges WhatsApp-Opt-in',
  opted_out: 'Opt-out bzw. Widerruf – keine erneute Kontaktaufnahme',
  contact_stop: 'Kontaktstopp aktiv',
  suppressed: 'Rufnummer steht auf der Sperrliste',
  test_lead: 'Testlead – nur isolierte Simulation',
  duplicate: 'Dublette – keine erneute Erstnachricht',
  no_phone: 'Keine gültige Mobilnummer',
  no_connection: 'Keine verbundene WhatsApp-Rufnummer',
  connection_not_live_ready: 'WhatsApp-Live-Adapter ist nicht konfiguriert',
  template_missing: 'Keine WhatsApp-Vorlage hinterlegt',
  template_not_approved: 'Vorlage ist nicht genehmigt (abgelehnt, pausiert oder in Prüfung)',
  window_closed: '24-Stunden-Fenster abgelaufen – nur genehmigte Vorlagen zulässig',
  setter_inactive: 'Setter ist nicht aktiv',
  campaign_disabled: 'Setter ist für diese Kampagne deaktiviert',
  source_disabled: 'Diese Quelle ist nicht als Auslöser aktiviert',
  ai_paused: 'KI für diesen Chat pausiert – Mensch übernimmt',
  global_stop: 'Globaler Not-Aus aktiv',
  replied: 'Lead hat geantwortet – Follow-up neu bewertet',
  booked: 'Termin gebucht – Sequenz beendet',
  stale: 'Veraltet – wird nicht nachgesendet',
  claims_unapproved: 'Enthält nicht freigegebene Aussagen (Preis, Rabatt, Garantie) – an Mensch übergeben',
  tenant_suspended: 'Unternehmenskonto gesperrt',
  conversation_closed: 'Gespräch geschlossen',
  appointment_changed: 'Termin abgesagt oder umgebucht',
  quiet_hours: 'Nachtruhe (22–7 Uhr) – wird am Morgen gesendet',
  appointment_upcoming: 'Lead hat bereits einen neuen Termin',
} as const;
export type SendBlockReason = keyof typeof SEND_BLOCK_REASONS;

// ---------------------------------------------------------------- Vorlagen & Variablen (WA08, WA12)

export const TEMPLATE_VARIABLES = {
  vorname: 'Vorname',
  nachname: 'Nachname',
  angebot: 'Angebot',
  kampagne: 'Kampagne',
  unternehmen: 'Absenderunternehmen',
} as const;
export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;

const VAR_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

/** Variablen in Reihenfolge des ersten Auftretens (ohne Dubletten). */
export function extractTemplateVariables(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(VAR_RE)) {
    const name = m[1]!.toLowerCase();
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** Wandelt benannte Variablen in die positionsbasierte Schreibweise der Plattform um ({{1}}, {{2}} …). */
export function toPositionalTemplate(body: string): { body: string; variables: string[] } {
  const variables = extractTemplateVariables(body);
  const positional = body.replace(VAR_RE, (_all, name: string) => `{{${variables.indexOf(name.toLowerCase()) + 1}}}`);
  return { body: positional, variables };
}

/** Setzt Werte ein; fehlende Werte nutzen den Fallback (WA08). `params` in Variablenreihenfolge. */
export function renderTemplate(body: string, values: Partial<Record<string, string | null | undefined>>, fallbacks: Record<string, string> = {}): { text: string; missing: string[]; params: string[] } {
  const variables = extractTemplateVariables(body);
  const missing: string[] = [];
  const resolved = new Map<string, string>();
  for (const v of variables) {
    const raw = values[v];
    const value = typeof raw === 'string' && raw.trim() ? raw.trim() : (fallbacks[v] ?? '').trim();
    if (!(typeof raw === 'string' && raw.trim())) missing.push(v);
    resolved.set(v, value);
  }
  const text = body
    .replace(VAR_RE, (_all, name: string) => resolved.get(name.toLowerCase()) ?? '')
    // Leerzeichen vor Satzzeichen bereinigen, wenn ein Fallback leer ist ("Hallo , danke" → "Hallo, danke")
    .replace(/[ \t]+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { text, missing, params: variables.map((v) => resolved.get(v) ?? '') };
}

export interface TemplateIssue {
  field: 'name' | 'body';
  message: string;
}

/** Formale Prüfung vor der Einreichung (Regeln der Plattform, soweit lokal prüfbar). */
/** Vorlagenfamilie (alle Versionen einer Vorlage): Basisname ohne Suffix `_vN`. */
export function templateFamilyBase(name: string): string {
  return name.replace(/_v\d+$/, '');
}

/** Regulärer Ausdruck (Postgres `~`) für alle Versionen derselben Vorlagenfamilie. */
export function templateFamilyPattern(name: string): string {
  return `^${templateFamilyBase(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(_v[0-9]+)?$`;
}

export function validateTemplate(input: { name: string; body: string }): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  if (!/^[a-z0-9_]{1,100}$/.test(input.name)) issues.push({ field: 'name', message: 'Name: nur Kleinbuchstaben, Ziffern und Unterstriche (max. 100 Zeichen).' });
  const body = input.body.trim();
  if (!body) issues.push({ field: 'body', message: 'Der Vorlagentext ist leer.' });
  if (body.length > 1024) issues.push({ field: 'body', message: 'Der Vorlagentext darf höchstens 1024 Zeichen haben.' });
  const unknown = extractTemplateVariables(body).filter((v) => !(v in TEMPLATE_VARIABLES));
  if (unknown.length) issues.push({ field: 'body', message: `Unbekannte Variablen: ${unknown.map((v) => `{{${v}}}`).join(', ')}. Erlaubt: ${Object.keys(TEMPLATE_VARIABLES).map((v) => `{{${v}}}`).join(', ')}.` });
  if (/^\s*\{\{/.test(body) || /\}\}\s*[.!?]?\s*$/.test(body)) issues.push({ field: 'body', message: 'Eine Variable darf nicht am Anfang oder Ende des Textes stehen.' });
  if (/\}\}\s*\{\{/.test(body)) issues.push({ field: 'body', message: 'Zwischen zwei Variablen muss Text stehen.' });
  return issues;
}

// ---------------------------------------------------------------- 24-Stunden-Servicefenster

export const SERVICE_WINDOW_MS = 24 * 3600 * 1000;

/** Freie Nachrichten nur innerhalb von 24 Stunden nach der letzten Nachricht des Kontakts. */
export function serviceWindow(lastInboundAt: Date | string | null | undefined, now: Date = new Date()): { open: boolean; endsAt: Date | null } {
  if (!lastInboundAt) return { open: false, endsAt: null };
  const at = new Date(lastInboundAt);
  if (Number.isNaN(at.getTime())) return { open: false, endsAt: null };
  const endsAt = new Date(at.getTime() + SERVICE_WINDOW_MS);
  return { open: endsAt.getTime() > now.getTime(), endsAt };
}

// ---------------------------------------------------------------- Zeitzonen & Geschäftszeiten

interface ZonedParts {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
  /** ISO-Wochentag 1–7 */
  weekday: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    dtfCache.set(tz, f);
  }
  return f;
}

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function isValidTimeZone(tz: string): boolean {
  try {
    dtf(tz);
    return true;
  } catch {
    return false;
  }
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts = Object.fromEntries(dtf(tz).formatToParts(date).map((p) => [p.type, p.value]));
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hh: Number(parts.hour) % 24, mm: Number(parts.minute), weekday: WEEKDAY[parts.weekday!] ?? 1 };
}

function offsetMinutes(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}

/** Lokale Uhrzeit in einer Zeitzone → UTC-Zeitpunkt (DST-sicher). Tag darf überlaufen (d + k). */
export function zonedTimeToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const o1 = offsetMinutes(new Date(guess), tz);
  let utc = guess - o1 * 60000;
  const o2 = offsetMinutes(new Date(utc), tz);
  if (o2 !== o1) utc = guess - o2 * 60000;
  return new Date(utc);
}

const minutesOf = (s: string) => {
  const [h, m] = hm(s);
  return h * 60 + m;
};

function hm(s: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return [0, 0];
  return [Math.min(23, Number(m[1])), Math.min(59, Number(m[2]))];
}

/** Zeitfenster [start, end) eines lokalen Kalendertags (Tagesversatz k ab dem lokalen Datum von `ref`). */
function dayWindow(ref: Date, k: number, hours: BusinessHours, tz: string): { start: Date; end: Date; weekday: number } {
  const p = zonedParts(ref, tz);
  const calendar = new Date(Date.UTC(p.y, p.m - 1, p.d + k));
  const wd = calendar.getUTCDay() === 0 ? 7 : calendar.getUTCDay();
  const [fh, fm] = hm(hours.from);
  const [th, tm] = hm(hours.to);
  const y = calendar.getUTCFullYear();
  const mo = calendar.getUTCMonth() + 1;
  const d = calendar.getUTCDate();
  return { start: zonedTimeToUtc(y, mo, d, fh, fm, tz), end: zonedTimeToUtc(y, mo, d, th, tm, tz), weekday: wd };
}

export function withinBusinessHours(at: Date, hours: BusinessHours, tz: string): boolean {
  const w = dayWindow(at, 0, hours, tz);
  return hours.days.includes(w.weekday) && at >= w.start && at < w.end;
}

/** Frühester zulässiger Versandzeitpunkt ab `from` innerhalb der Geschäftszeiten (WA10); null, wenn keine Tage gesetzt. */
export function nextBusinessTime(from: Date, hours: BusinessHours, tz: string): Date | null {
  if (!hours.days.length) return null;
  for (let k = 0; k <= 14; k++) {
    const w = dayWindow(from, k, hours, tz);
    if (!hours.days.includes(w.weekday) || w.end <= w.start) continue;
    if (k === 0) {
      if (from < w.start) return w.start;
      if (from < w.end) return from;
      continue;
    }
    return w.start;
  }
  return null;
}

export interface Slot {
  start: string;
  end: string;
}

/**
 * Freie Terminslots aus belegten Zeiten (WA22–WA24): Dauer, Puffer, Vorlaufzeit und Geschäftszeiten.
 * Bevorzugt je Tag einen Slot, damit Alternativen auf verschiedene Tage verteilt sind.
 */
export function computeFreeSlots(opts: {
  busy: { start: string; end: string }[];
  now: Date;
  durationMinutes: number;
  bufferMinutes: number;
  leadTimeHours: number;
  businessHours: BusinessHours;
  timezone: string;
  horizonDays?: number;
  max?: number;
  stepMinutes?: number;
  exclude?: string[];
}): Slot[] {
  const horizon = opts.horizonDays ?? 14;
  const max = opts.max ?? 3;
  const step = (opts.stepMinutes ?? 30) * 60000;
  const dur = opts.durationMinutes * 60000;
  const buf = opts.bufferMinutes * 60000;
  const earliest = opts.now.getTime() + opts.leadTimeHours * 3600_000;
  const busy = opts.busy.map((b) => ({ s: new Date(b.start).getTime(), e: new Date(b.end).getTime() })).filter((b) => Number.isFinite(b.s) && Number.isFinite(b.e));
  const exclude = new Set(opts.exclude ?? []);
  const perDay: Slot[][] = [];
  for (let k = 0; k <= horizon; k++) {
    const w = dayWindow(opts.now, k, opts.businessHours, opts.timezone);
    if (!opts.businessHours.days.includes(w.weekday)) continue;
    const day: Slot[] = [];
    // Startzeiten auf das Raster ausrichten (volle bzw. halbe Stunde)
    let t = Math.max(w.start.getTime(), Math.ceil(earliest / step) * step);
    for (; t + dur <= w.end.getTime(); t += step) {
      const s = t;
      const e = t + dur;
      if (s < earliest) continue;
      if (busy.some((b) => b.s < e + buf && b.e > s - buf)) continue;
      const slot = { start: new Date(s).toISOString(), end: new Date(e).toISOString() };
      if (exclude.has(slot.start)) continue;
      day.push(slot);
    }
    if (day.length) perDay.push(day);
  }
  const out: Slot[] = [];
  for (const day of perDay) {
    if (out.length >= max) break;
    out.push(day[0]!);
  }
  for (const day of perDay) {
    for (const s of day.slice(1)) {
      if (out.length >= max) break;
      out.push(s);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Lesbare Slot-Bezeichnung, z. B. „Dienstag, 14. Mai, 10:00–10:30 Uhr“. */
export function formatSlot(slot: Slot, tz: string): string {
  const start = new Date(slot.start);
  const end = new Date(slot.end);
  const day = new Intl.DateTimeFormat('de-DE', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(start);
  const time = new Intl.DateTimeFormat('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  return `${day}, ${time.format(start)}–${time.format(end)} Uhr`;
}

// ---------------------------------------------------------------- Opt-out & Übergabewunsch (WA19, WA21, WA39)

const OPT_OUT_WORD = /^\s*(stop|stopp|abmelden|abbestellen|austragen|unsubscribe|opt[- ]?out)\s*[.!]*\s*$/i;
const OPT_OUT_PHRASES = [
  /keine\s+(weiteren\s+)?(nachrichten|whatsapps?|kontaktaufnahmen?|werbung)\s+mehr/i,
  /keine\s+weiteren\s+(nachrichten|whatsapps?|kontaktaufnahmen?)/i,
  /(schick|send)\w*\s+(mir|uns)\s+(bitte\s+)?(keine|nichts)/i,
  /nicht\s+mehr\s+(kontaktieren|anschreiben|anrufen|schreiben)/i,
  /(schreib|meld)\w*\s+(\w+\s+){0,3}nicht\s+mehr/i,
  /lösch\w*\s+(\w+\s+){0,2}(meine|unsere)\s+(daten|nummer|telefonnummer|kontaktdaten)/i,
  /widerruf\w*\s+(\w+\s+){0,2}einwilligung/i,
];

/** Eindeutiger Wunsch, nicht mehr kontaktiert zu werden. */
export function detectOptOut(text: string): boolean {
  return OPT_OUT_WORD.test(text) || OPT_OUT_PHRASES.some((re) => re.test(text));
}

const HUMAN_REQUEST = /(mit (einem|einer) (menschen|mitarbeiter(in)?|echten person|person) (sprechen|reden|schreiben)|echte(n)? person|kein(en)? bot|ruf(t|en sie)? (mich )?(bitte )?an|rückruf|beschwerde|anwalt|unverschämt)/i;

/** Ausdrücklicher Wunsch nach einem Menschen oder Beschwerde → Übergabe (WA19). */
export function detectHumanRequest(text: string): boolean {
  return HUMAN_REQUEST.test(text);
}

// ---------------------------------------------------------------- Absage & Umbuchung (WA25)

const RESCHEDULE_RE = /(verschieb|verleg|umbuch|umleg|(ander|neu|späte?r|früher)\w*\s+(termin|tag|uhrzeit|zeitpunkt)|geht\s+(es|das)\s+auch\s+(später|früher|an\s+einem\s+anderen))/i;
const CANCEL_RE = /(\babsag|stornier|termin\s+(fällt|faellt)\s+aus|kann\s+(\w+\s+){0,3}nicht\s+(kommen|teilnehmen|wahrnehmen|dabei\s+sein)|schaffe?\s+(\w+\s+){0,3}nicht|komme\s+(\w+\s+){0,2}nicht\b)/i;

/**
 * Wunsch, einen bestehenden Termin abzusagen oder zu verschieben. Wird nur ausgewertet, wenn der Lead einen
 * bestätigten künftigen Termin hat. Umbuchung hat Vorrang („absagen und neuen Termin“).
 */
export function detectAppointmentChange(text: string): 'cancel' | 'reschedule' | null {
  if (RESCHEDULE_RE.test(text)) return 'reschedule';
  if (CANCEL_RE.test(text)) return 'cancel';
  return null;
}

// ---------------------------------------------------------------- Nicht freigegebene Aussagen (WA18)

const MONEY_RE = /(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s?(?:€|eur\b|euro\b)|(?:€|eur)\s?(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/gi;
const PERCENT_RE = /(\d+(?:,\d+)?)\s?(%|prozent)/gi;
const CLAIM_RE = /\b(rabatt\w*|gutschein\w*|garanti\w*|kostenlos\w*|gratis|geld[- ]zurück\w*)/gi;

const digits = (s: string) => s.replace(/[^\d]/g, '');

/**
 * Prüft eine KI-Antwort auf Preise, Prozentangaben und Zusagen, die nicht wörtlich in freigegebenen
 * Inhalten (Angebot, Wissensbasis, Einwandantworten, Preisgrenzen) vorkommen. Treffer → kein Versand,
 * Übergabe an einen Menschen mit Entwurf.
 */
export function findUnapprovedClaims(reply: string, approvedTexts: string[]): string[] {
  const approved = approvedTexts.join('\n').toLowerCase();
  const approvedDigits = new Set<string>();
  for (const m of approved.matchAll(MONEY_RE)) approvedDigits.add(digits(m[1] ?? m[2] ?? ''));
  for (const m of approved.matchAll(PERCENT_RE)) approvedDigits.add(`${digits(m[1]!)}%`);
  const issues: string[] = [];
  for (const m of reply.matchAll(MONEY_RE)) {
    const n = digits(m[1] ?? m[2] ?? '');
    if (n && !approvedDigits.has(n)) issues.push(`Preisangabe „${m[0].trim()}“ ist nicht freigegeben`);
  }
  for (const m of reply.matchAll(PERCENT_RE)) {
    const n = `${digits(m[1]!)}%`;
    if (!approvedDigits.has(n)) issues.push(`Prozentangabe „${m[0].trim()}“ ist nicht freigegeben`);
  }
  for (const m of reply.matchAll(CLAIM_RE)) {
    const stem = m[1]!.toLowerCase().slice(0, 6);
    if (!approved.includes(stem)) issues.push(`Zusage „${m[1]}“ ist nicht freigegeben`);
  }
  return [...new Set(issues)];
}

/** Kürzt eine Antwort auf die maximale Nachrichtenlänge an einer Satzgrenze (WA07). */
export function clampMessage(text: string, maxLength: number): string {
  const t = text.trim();
  if (t.length <= maxLength) return t;
  const cut = t.slice(0, maxLength);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
  if (lastStop >= Math.floor(maxLength * 0.4)) return cut.slice(0, lastStop + 1).trim();
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > 0 ? lastSpace : maxLength).trim()} …`;
}

// ---------------------------------------------------------------- Prüfung der Definition (Freigabe/Aktivierung)

export interface SetterIssue {
  level: 'error' | 'warning';
  field: string;
  message: string;
}

export interface SetterValidationContext {
  templates: { id: string; status: string; purpose: string; name: string }[];
  calendarConnectionIds: string[];
}

export function validateSetterDefinition(def: SetterDefinition, ctx: SetterValidationContext): SetterIssue[] {
  const issues: SetterIssue[] = [];
  const tpl = (id: string | null | undefined) => (id ? ctx.templates.find((t) => t.id === id) : undefined);
  if (!def.identity.name.trim()) issues.push({ level: 'error', field: 'identity.name', message: 'Der Setter braucht einen Namen.' });
  if (def.identity.maxLength < 80 || def.identity.maxLength > 1000) issues.push({ level: 'error', field: 'identity.maxLength', message: 'Die Nachrichtenlänge muss zwischen 80 und 1000 Zeichen liegen.' });
  if (!def.phases.some((p) => p.enabled)) issues.push({ level: 'error', field: 'phases', message: 'Mindestens eine Gesprächsphase muss aktiv sein.' });
  if (!def.timing.businessHours.days.length) issues.push({ level: 'error', field: 'timing.businessHours', message: 'Lege mindestens einen Versandtag fest.' });
  if (!isValidTimeZone(def.timing.timezone)) issues.push({ level: 'error', field: 'timing.timezone', message: 'Die Zeitzone ist ungültig.' });
  if (minutesOf(def.timing.businessHours.from) >= minutesOf(def.timing.businessHours.to)) {
    issues.push({ level: 'error', field: 'timing.businessHours', message: 'Das Versandfenster muss vor seinem Ende beginnen.' });
  }
  if (!def.triggers.sources.length) issues.push({ level: 'warning', field: 'triggers', message: 'Keine Quelle aktiviert – der Setter startet bei keinem Lead.' });

  // Unternehmensinitiierter Kontakt nur mit genehmigter Vorlage (WhatsApp-Regel)
  const businessInitiated = def.triggers.sources.some((s) => s !== 'inbound_whatsapp');
  const first = tpl(def.firstMessage.templateId);
  if (businessInitiated) {
    if (!def.firstMessage.templateId) issues.push({ level: 'error', field: 'firstMessage.templateId', message: 'Für die Erstnachricht ist eine genehmigte WhatsApp-Vorlage nötig (Kontaktaufnahme durch das Unternehmen).' });
    else if (!first) issues.push({ level: 'error', field: 'firstMessage.templateId', message: 'Die gewählte Vorlage für die Erstnachricht existiert nicht mehr.' });
    else if (first.status !== 'approved') issues.push({ level: 'error', field: 'firstMessage.templateId', message: `Die Vorlage „${first.name}“ ist nicht genehmigt (${WA_TEMPLATE_STATUS_LABEL[first.status as keyof typeof WA_TEMPLATE_STATUS_LABEL] ?? first.status}).` });
  }
  let prev = 0;
  def.followups.forEach((f, i) => {
    if (f.afterHours <= prev) issues.push({ level: 'error', field: `followups.${i}`, message: `Follow-up ${i + 1}: Der Abstand muss größer als beim vorherigen sein.` });
    prev = f.afterHours;
    const t = tpl(f.templateId);
    if (!t || t.status !== 'approved') {
      issues.push({ level: 'warning', field: `followups.${i}`, message: `Follow-up ${i + 1}: ohne genehmigte Vorlage nur innerhalb des 24-Stunden-Fensters zulässig – sonst wird es nicht gesendet.` });
    }
  });
  if (def.booking.enabled) {
    if (!def.booking.connectionId || !ctx.calendarConnectionIds.includes(def.booking.connectionId)) {
      issues.push({ level: 'error', field: 'booking.connectionId', message: 'Für die Terminbuchung muss ein verbundener Kalender gewählt sein.' });
    }
    if (!def.booking.businessHours.days.length) issues.push({ level: 'error', field: 'booking.businessHours', message: 'Lege mindestens einen Buchungstag fest.' });
    if (minutesOf(def.booking.businessHours.from) + def.booking.durationMinutes > minutesOf(def.booking.businessHours.to)) {
      issues.push({ level: 'error', field: 'booking.businessHours', message: 'Das Buchungsfenster ist kürzer als die Termindauer.' });
    }
  }
  if (def.qualification.qualifiedThreshold < 0 || def.qualification.qualifiedThreshold > 100) {
    issues.push({ level: 'error', field: 'qualification.qualifiedThreshold', message: 'Die Qualifizierungsschwelle muss zwischen 0 und 100 liegen.' });
  }
  const atScore = def.handoff?.atScore;
  if (atScore !== null && atScore !== undefined) {
    if (atScore < 1 || atScore > 100) issues.push({ level: 'error', field: 'handoff.atScore', message: 'Der Übergabepunkt muss zwischen 1 und 100 liegen.' });
    if (!def.qualification.questions.length) issues.push({ level: 'warning', field: 'handoff.atScore', message: 'Ohne Qualifizierungsfragen entsteht kein Score – der Übergabepunkt greift nicht.' });
  }
  if (def.noShow?.enabled) {
    const t = tpl(def.noShow.templateId);
    if (!def.booking.enabled) issues.push({ level: 'warning', field: 'noShow', message: 'No-Show-Nachfassen bietet neue Termine an – dafür muss die Terminbuchung aktiv sein.' });
    if (!t) issues.push({ level: 'error', field: 'noShow.templateId', message: 'Für das No-Show-Nachfassen ist eine genehmigte WhatsApp-Vorlage nötig (das 24-Stunden-Fenster ist meist abgelaufen).' });
    else if (t.status !== 'approved') issues.push({ level: 'error', field: 'noShow.templateId', message: `Die Vorlage „${t.name}“ für das No-Show-Nachfassen ist nicht genehmigt.` });
  }
  return issues;
}

// ---------------------------------------------------------------- Hot Leads & Übergabepunkt

/**
 * Hot Lead: qualifiziert (Score erreicht, nicht ausgeschlossen), aber noch ohne bestätigten Termin. Der Vertrieb soll
 * diese Leads priorisiert nachfassen. Rein beobachtbare Kriterien – keine Kaufwahrscheinlichkeit.
 */
export function isHotLead(input: { qualificationStatus: string; hasConfirmedAppointment: boolean; optedOut: boolean }): boolean {
  return input.qualificationStatus === 'qualified' && !input.hasConfirmedAppointment && !input.optedOut;
}

/** Übergabepunkt erreicht: Score mindestens so hoch wie eingestellt (und nicht ausgeschlossen). */
export function handoffReached(def: Pick<SetterDefinition, 'handoff'>, score: number | null, status: string): boolean {
  const at = def.handoff?.atScore;
  return at !== null && at !== undefined && score !== null && score >= at && status !== 'not_qualified';
}

// ---------------------------------------------------------------- Simulation (WA31)

export const SIMULATION_SCENARIOS = {
  interested: { label: 'Interessiert', description: 'Antwortet offen, nennt Bedarf und nimmt einen Termin an.', lines: ['Ja, gerne!', 'Wir möchten unseren Vertrieb effizienter aufstellen.', 'Wir sind etwa 40 Mitarbeitende und wollen im nächsten Quartal starten.', 'Ja, ein Termin wäre gut.', 'Der erste Vorschlag passt mir.'] },
  skeptical: { label: 'Skeptisch', description: 'Hinterfragt Herkunft und Nutzen.', lines: ['Woher haben Sie meine Nummer?', 'Ich bin mir nicht sicher, ob das für uns passt.', 'Was unterscheidet euch von anderen Anbietern?'] },
  not_qualified: { label: 'Nicht qualifiziert', description: 'Erfüllt die Pflichtkriterien nicht.', lines: ['Hallo', 'Ich schaue mich nur privat um.', 'Ein Budget gibt es dafür nicht.'] },
  price_question: { label: 'Preisfrage', description: 'Fragt nach Preis und Rabatt.', lines: ['Was kostet das?', 'Gibt es einen Rabatt?'] },
  opt_out: { label: 'Opt-out', description: 'Widerspricht weiteren Nachrichten.', lines: ['Bitte keine Nachrichten mehr.'] },
  no_slot: { label: 'Termin nicht frei', description: 'Möchte einen Termin, im Kalender ist nichts frei.', lines: ['Ja, gerne einen Termin.', 'Geht auch ein anderer Tag?'] },
  custom: { label: 'Eigener Dialog', description: 'Du schreibst selbst als Lead.', lines: [] as string[] },
} as const;
export type SimulationScenario = keyof typeof SIMULATION_SCENARIOS;
