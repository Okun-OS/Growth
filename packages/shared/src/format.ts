/**
 * Formatierung und Zeitraumlogik (D17, K-Zeitraum, C04).
 * Deterministisch, ohne KI. Fehlende Werte bleiben `null` und werden nie als 0 dargestellt.
 */

export const LOCALE = 'de-DE';

export function formatCurrencyCents(cents: number | null | undefined, currency = 'EUR', digits = 2): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return '–';
  return new Intl.NumberFormat(LOCALE, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '–';
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return `${new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)} %`;
}

/** Vorzeichenbehaftete Veränderung, z. B. "+24 %". `null` wenn keine Vergleichsbasis existiert (D17). */
export function formatChange(change: number | null | undefined): string | null {
  if (change === null || change === undefined || !Number.isFinite(change)) return null;
  const rounded = Math.round(change);
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '±';
  return `${sign}${Math.abs(rounded)} %`;
}

/**
 * Prozentuale Veränderung gegenüber Vorzeitraum.
 * Ohne Basis (Vorwert 0 oder unbekannt) gibt es keine Prozentangabe (D17).
 */
export function percentChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null) return null;
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/** CPL aus Summen, nie aus gemittelten Einzel-CPLs (D15, C20). Ohne Leads kein CPL. */
export function costPerLeadCents(spendCents: number | null, leads: number | null): number | null {
  if (spendCents === null || leads === null || leads === 0) return null;
  return Math.round(spendCents / leads);
}

// ---------------------------------------------------------------- Zeiträume
export const PERIOD_PRESETS = ['7d', '30d', '90d', 'custom'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export interface DateRange {
  /** Inklusiver Starttag im Format YYYY-MM-DD (Unternehmenszeitzone) */
  from: string;
  /** Inklusiver Endtag im Format YYYY-MM-DD (Unternehmenszeitzone) */
  to: string;
}

export interface ResolvedPeriod {
  preset: PeriodPreset;
  current: DateRange;
  previous: DateRange;
  days: number;
  timezone: string;
}

/** Liefert das heutige Datum (YYYY-MM-DD) in der angegebenen Zeitzone. */
export function todayInTimezone(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetweenInclusive(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

export function listDays(range: DateRange): string[] {
  const out: string[] = [];
  const n = daysBetweenInclusive(range.from, range.to);
  for (let i = 0; i < n; i++) out.push(addDays(range.from, i));
  return out;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Zeitraum auflösen: 7/30/90 Tage enden "heute" (inkl.) in der Unternehmenszeitzone.
 * Vergleich immer mit gleich langem Vorzeitraum (D17).
 */
export function resolvePeriod(
  preset: PeriodPreset,
  timezone: string,
  custom?: Partial<DateRange>,
  now: Date = new Date(),
): ResolvedPeriod {
  let current: DateRange;
  if (preset === 'custom') {
    if (!custom?.from || !custom?.to || !ISO_DATE.test(custom.from) || !ISO_DATE.test(custom.to) || custom.from > custom.to) {
      throw new Error('Ungültiger benutzerdefinierter Zeitraum');
    }
    if (daysBetweenInclusive(custom.from, custom.to) > 731) {
      throw new Error('Zeitraum darf höchstens zwei Jahre umfassen');
    }
    current = { from: custom.from, to: custom.to };
  } else {
    const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
    const to = todayInTimezone(timezone, now);
    current = { from: addDays(to, -(days - 1)), to };
  }
  const days = daysBetweenInclusive(current.from, current.to);
  const previous = { from: addDays(current.from, -days), to: addDays(current.from, -1) };
  return { preset, current, previous, days, timezone };
}

export function formatDateDe(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}.${m}.${y}`;
}

export function formatDayShort(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
}

export function formatDateTimeDe(value: string | Date, timezone = 'Europe/Berlin'): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  return new Intl.DateTimeFormat(LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(d);
}

/** Relative Zeitangabe wie „vor 12 Min.“ für Listen. */
export function formatRelative(value: string | Date, now: Date = new Date()): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  const diff = Math.round((now.getTime() - d.getTime()) / 1000);
  if (diff < 60) return 'gerade eben';
  if (diff < 3600) return `vor ${Math.floor(diff / 60)} Min.`;
  if (diff < 86400) return `vor ${Math.floor(diff / 3600)} Std.`;
  if (diff < 86400 * 7) return `vor ${Math.floor(diff / 86400)} Tg.`;
  return formatDateTimeDe(d);
}
