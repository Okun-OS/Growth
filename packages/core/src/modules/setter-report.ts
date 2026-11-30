/**
 * Wöchentliches Reporting des KI-Setters: Montags ab 7 Uhr (Zeitzone des Setters) erhält das Team eine Zusammenfassung
 * der Vorwoche – bearbeitete Leads, Touchpoints, Speed-to-Lead, Hot Leads, gebuchte Termine, Setting- und Show-Rate.
 * Nur echte Gesprächsdaten (ohne Simulation), jede Quote mit Zähler und Nenner; ohne Aktivität kein Bericht.
 * Systemrolle nur für den Fan-out über Mandanten, die Auswertung selbst läuft mandantengebunden.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { setterConfigs, withTenant } from '@okun/db';
import { formatNumber, formatPercent, zonedParts, zonedTimeToUtc } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { resolveSetter } from './setter-runtime.js';
import { setterKpis } from './setter.js';

/** ISO-Kalenderwoche eines Datums (für Titel und Duplikatschutz) */
export function isoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return { year: t.getUTCFullYear(), week: Math.ceil(((t.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7) };
}

const pct = (r: { value: number | null; num: number; den: number }) => (r.value === null ? '–' : `${formatPercent(r.value * 100)} (${r.num}/${r.den})`);
const duration = (secs: number | null) => (secs === null ? '–' : secs < 90 ? `${Math.round(secs)} Sek.` : secs < 5400 ? `${Math.round(secs / 60)} Min.` : `${(secs / 3600).toFixed(1).replace('.', ',')} Std.`);

/** Bericht für ein Unternehmen, falls fällig (Montag ab 7 Uhr lokal) und noch nicht versendet. */
export async function sendSetterWeeklyReport(deps: CoreDeps, tenantId: string, now = new Date()) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const setter = await resolveSetter(tx, null);
    if (!setter.active || !setter.definition) return { skipped: 'setter_inactive' };
    const tz = setter.definition.timing.timezone;
    const p = zonedParts(now, tz);
    if (p.weekday !== 1 || p.hh < 7) return { skipped: 'not_due' };
    // Vorwoche: Montag 00:00 bis Montag 00:00 (lokal)
    const to = zonedTimeToUtc(p.y, p.m, p.d, 0, 0, tz);
    const from = zonedTimeToUtc(p.y, p.m, p.d - 7, 0, 0, tz);
    const k = await setterKpis(tx, from, to);
    if (!k.conversations && !k.touchpoints) return { skipped: 'no_activity' };
    const { year, week } = isoWeek(new Date(from.getTime() + 3 * 86400_000));
    const lines = [
      `Bearbeitete Leads: ${formatNumber(k.conversations)}`,
      `Touchpoints: ${formatNumber(k.touchpoints)}`,
      `Speed-to-Lead (Median): ${duration(k.speedToLeadSeconds)}`,
      `Antwortquote: ${pct(k.responseRate)}`,
      `Qualifiziert: ${formatNumber(k.qualified)} · Hot Leads ohne Termin: ${formatNumber(k.hotLeads)}`,
      `Gebuchte Termine: ${formatNumber(k.booked)} · Setting-Rate: ${pct(k.settingRate)}`,
      `Show-Rate: ${pct(k.showRate)} · No-Shows: ${formatNumber(k.noShows)}`,
      `Reaktionszeit (Median): ${duration(k.medianResponseSeconds)}`,
    ];
    const id = await notify(tx, {
      tenantId,
      type: 'setter_report',
      title: `KI-Setter Wochenbericht KW ${week}/${year}`,
      body: lines.join('\n'),
      linkPath: '/leads/setter',
      dedupeKey: `setter-report:${year}-W${week}`,
    });
    return id ? { sent: true, week, year } : { skipped: 'already_sent' };
  });
}

/** Zeitplan (stündlich): fällige Wochenberichte aller Unternehmen mit aktivem Standard-Setter */
export async function setterWeeklyReports(deps: CoreDeps, now = new Date()) {
  const rows = await deps.db.system.select({ tenantId: setterConfigs.tenantId }).from(setterConfigs).where(and(isNull(setterConfigs.campaignId), eq(setterConfigs.status, 'active')));
  let sent = 0;
  for (const r of rows) {
    const res = await sendSetterWeeklyReport(deps, r.tenantId, now);
    if ('sent' in res) sent++;
  }
  return { checked: rows.length, sent };
}

registerJobHandlers((deps) => ({
  'setter.weeklyReport': async () => setterWeeklyReports(deps),
}));
