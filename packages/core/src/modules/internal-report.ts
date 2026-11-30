/**
 * Interner Growth AI Assistant (SA36): regelbasierter Lagebericht aus Live-Daten für OKUN-Mitarbeitende.
 *
 *  - Analysiert aggregierte Geschäftsdaten, Fehler und Datenqualität mit Vergleich zum Vorzeitraum.
 *  - Erstellt einen Bericht (auch als Text) und je Befund einen Maßnahmenentwurf mit Verweis auf den bestehenden,
 *    berechtigten Vorgang. Ausgeführt wird nur dort – keine autonomen Vertrags-, Zahlungs- oder Rechteänderungen.
 *  - Nur Aggregate ohne personenbezogene Daten; Abschnitte je Rolle (z. B. Geschäftszahlen nur für Geschäftsführung
 *    und Finance). Ohne Sprachmodell regelbasiert formuliert – nichts wird geschätzt oder erfunden.
 */
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { aiUsageEvents, billingLeadRecords, billingSettings, featureFlags, inboundWebhookEvents, integrationConnections, jobs, leadDisputes, supportTickets, tenantClosures, tenants } from '@okun/db';
import { EXCLUSION_REASON_LABEL, type ExclusionReason } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';
import { DEFAULT_MONTHLY_AI_LIMIT_MICROS } from '../ai/gateway.js';
import { businessDevelopment } from './admin-support.js';
import { onboardingDropOffReport } from './onboarding-insights.js';

export type FindingSeverity = 'high' | 'medium' | 'info';

export interface ReportFinding {
  key: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  measure: string | null;
  link: { label: string; path: string } | null;
}

export interface ReportSection {
  key: 'operations' | 'customers' | 'business' | 'quality';
  title: string;
  findings: ReportFinding[];
}

const DAY = 86400_000;
const SEVERITY_ORDER: Record<FindingSeverity, number> = { high: 0, medium: 1, info: 2 };
const SEVERITY_LABEL: Record<FindingSeverity, string> = { high: 'Wichtig', medium: 'Beobachten', info: 'Info' };
const eur = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const pct = (v: number) => `${Math.round(v * 100)} %`;
const top = (rows: { k: string; n: number }[], max = 3) =>
  rows
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, max)
    .map((r) => `${r.k} (${r.n})`)
    .join(', ');
const trend = (cur: number, prev: number) => (prev === cur ? 'unverändert' : cur > prev ? `mehr als Vorzeitraum (${prev})` : `weniger als Vorzeitraum (${prev})`);

async function operations(deps: CoreDeps, now: Date): Promise<ReportSection> {
  const db = deps.db.system;
  const d7 = new Date(now.getTime() - 7 * DAY);
  const d14 = new Date(now.getTime() - 14 * DAY);
  const findings: ReportFinding[] = [];
  const [stop] = await db.select({ on: featureFlags.defaultEnabled, at: featureFlags.updatedAt }).from(featureFlags).where(eq(featureFlags.key, 'global_job_stop'));
  if (stop?.on) {
    findings.push({ key: 'global_stop', severity: 'high', title: 'Globaler Stopp ist aktiv', detail: 'Eigene Hintergrundjobs laufen nicht (Veröffentlichung, Synchronisierung, Setter-Versand).', measure: 'Ursache klären und den Stopp bewusst aufheben, sobald der Betrieb sicher ist.', link: { label: 'Plattform-Status', path: '/admin/system' } });
  }
  const finishedAt = sql`coalesce(${jobs.finishedAt}, ${jobs.runAt}, ${jobs.createdAt})`;
  const dead = await db
    .select({ k: jobs.queue, cur: sql<number>`(count(*) filter (where ${finishedAt} >= ${d7}))::int`, prev: sql<number>`(count(*) filter (where ${finishedAt} < ${d7}))::int` })
    .from(jobs)
    .where(and(eq(jobs.status, 'dead'), gte(finishedAt, d14)))
    .groupBy(jobs.queue);
  const deadCur = dead.reduce((s, r) => s + r.cur, 0);
  const deadPrev = dead.reduce((s, r) => s + r.prev, 0);
  if (deadCur) {
    findings.push({
      key: 'dead_jobs',
      severity: deadCur > deadPrev ? 'high' : 'medium',
      title: `${deadCur} endgültig fehlgeschlagene Hintergrundjobs in 7 Tagen`,
      detail: `${trend(deadCur, deadPrev)}; Schwerpunkte: ${top(dead.map((r) => ({ k: r.k, n: r.cur })))}.`,
      measure: 'Ursache je Warteschlange prüfen, beheben und betroffene Jobs gezielt wiederholen (Wiederholung ist idempotent).',
      link: { label: 'Jobs öffnen', path: '/admin/system?tab=jobs' },
    });
  }
  const hooks = await db
    .select({ k: inboundWebhookEvents.provider, cur: sql<number>`(count(*) filter (where ${inboundWebhookEvents.receivedAt} >= ${d7}))::int`, prev: sql<number>`(count(*) filter (where ${inboundWebhookEvents.receivedAt} < ${d7}))::int` })
    .from(inboundWebhookEvents)
    .where(and(eq(inboundWebhookEvents.status, 'failed'), gte(inboundWebhookEvents.receivedAt, d14)))
    .groupBy(inboundWebhookEvents.provider);
  const hookCur = hooks.reduce((s, r) => s + r.cur, 0);
  if (hookCur) {
    findings.push({
      key: 'webhooks',
      severity: 'high',
      title: `${hookCur} eingehende Webhooks konnten nicht verarbeitet werden`,
      detail: `${trend(hookCur, hooks.reduce((s, r) => s + r.prev, 0))}; nach Anbieter: ${top(hooks.map((r) => ({ k: r.k, n: r.cur })))}. Betroffen können Leads aus Plattformformularen sein.`,
      measure: 'Fehlermeldungen prüfen und fehlende Leads über den Abgleich nachladen, sobald die Ursache behoben ist.',
      link: { label: 'Integrationsmonitor', path: '/admin/system?tab=integrations' },
    });
  }
  const integ = await db
    .select({ k: integrationConnections.provider, n: sql<number>`count(*)::int`, tenants: sql<number>`count(distinct ${integrationConnections.tenantId})::int` })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.status, ['error', 'expired']), eq(integrationConnections.mode, 'live')))
    .groupBy(integrationConnections.provider);
  const integN = integ.reduce((s, r) => s + r.n, 0);
  if (integN) {
    findings.push({
      key: 'integrations',
      severity: 'high',
      title: `${integN} Live-Verbindungen mit Fehler oder abgelaufenen Rechten`,
      detail: `Bei ${integ.reduce((s, r) => s + r.tenants, 0)} Kunden; nach Anbieter: ${top(integ.map((r) => ({ k: r.k, n: r.n })))}. Abhängige Optimierung ist pausiert.`,
      measure: 'Betroffene Kunden informieren: Verbindung im Integrationscenter erneuern; bei wiederkehrenden Fehlern Anbieterstatus prüfen.',
      link: { label: 'Integrationsmonitor', path: '/admin/system?tab=integrations' },
    });
  }
  if (!findings.length) findings.push({ key: 'ops_ok', severity: 'info', title: 'Keine Auffälligkeiten im Betrieb', detail: 'In den letzten 7 Tagen keine endgültig fehlgeschlagenen Jobs, keine fehlerhaften Webhooks und keine gestörten Live-Verbindungen.', measure: null, link: null });
  return { key: 'operations', title: 'Betrieb & Fehler', findings };
}

async function customers(deps: CoreDeps, staff: StaffSession, now: Date): Promise<ReportSection> {
  const db = deps.db.system;
  const findings: ReportFinding[] = [];
  const d30 = new Date(now.getTime() - 30 * DAY);
  const d60 = new Date(now.getTime() - 60 * DAY);
  const [nt] = await db
    .select({ cur: sql<number>`(count(*) filter (where ${tenants.createdAt} >= ${d30}))::int`, prev: sql<number>`(count(*) filter (where ${tenants.createdAt} >= ${d60} and ${tenants.createdAt} < ${d30}))::int` })
    .from(tenants);
  findings.push({ key: 'new_tenants', severity: 'info', title: `${nt?.cur ?? 0} neue Kundenkonten in 30 Tagen`, detail: `${trend(nt?.cur ?? 0, nt?.prev ?? 0)}.`, measure: null, link: { label: 'Kundenunternehmen', path: '/admin/tenants' } });
  const ob = await onboardingDropOffReport(deps, staff, 90);
  const stalled = ob.steps.map((x) => ({ k: x.label, n: x.stalled }));
  const stalledN = stalled.reduce((s, r) => s + r.n, 0);
  if (stalledN) {
    findings.push({
      key: 'onboarding',
      severity: 'medium',
      title: `${stalledN} Kunden stocken im Onboarding`,
      detail: `Seit mindestens ${ob.stallDays} Tagen kein Fortschritt; am häufigsten bei: ${top(stalled)}.`,
      measure: 'Im Kundendetail einen passenden Onboarding-Hinweis senden; bei gehäuften Abbrüchen an einem Schritt den Ablauf prüfen.',
      link: { label: 'Berichte & Exporte', path: '/admin/reports' },
    });
  }
  const [cl] = await db.select({ n: sql<number>`count(*)::int` }).from(tenantClosures).where(eq(tenantClosures.status, 'requested'));
  if (cl?.n) findings.push({ key: 'closures', severity: 'medium', title: `${cl.n} Kontoschließung(en) beantragt`, detail: 'Vertrag, offene Abrechnung und Exporte prüfen, bevor die Schließung ausgeführt wird.', measure: 'Anträge in der Schließungs-Warteschlange bearbeiten (Ausführung nur mit Bestätigung).', link: { label: 'Kundenunternehmen', path: '/admin/tenants' } });
  const [tk] = await db
    .select({ n: sql<number>`count(*)::int`, oldest: sql<string | null>`min(${supportTickets.createdAt})` })
    .from(supportTickets)
    .where(and(inArray(supportTickets.status, ['open', 'in_progress']), inArray(supportTickets.priority, ['high', 'urgent'])));
  if (tk?.n) {
    const days = tk.oldest ? Math.floor((now.getTime() - new Date(tk.oldest).getTime()) / DAY) : 0;
    findings.push({ key: 'tickets', severity: days >= 2 ? 'high' : 'medium', title: `${tk.n} dringende Supportfälle offen`, detail: `Der älteste ist ${days} Tag(e) offen.`, measure: 'Zuständigkeit klären und den ältesten Fall zuerst bearbeiten.', link: { label: 'Supportfälle', path: '/admin/support' } });
  }
  return { key: 'customers', title: 'Kunden & Onboarding', findings };
}

async function business(deps: CoreDeps, staff: StaffSession, now: Date): Promise<ReportSection> {
  const db = deps.db.system;
  const findings: ReportFinding[] = [];
  const bd = await businessDevelopment(deps, staff, 3);
  const [prev, cur] = bd.rows.slice(-2);
  if (cur) {
    findings.push({
      key: 'customers_active',
      severity: cur.churned > cur.newCustomers ? 'medium' : 'info',
      title: `${cur.activeCustomers} aktive Kunden im laufenden Monat`,
      detail: `${cur.newCustomers} neue Kundenkonten, ${cur.churned} Abgänge${prev ? `; Vormonat ${prev.activeCustomers} aktiv` : ''}. Abo-MRR ${eur(cur.subscriptionMrrCents)}${prev ? ` (Vormonat ${eur(prev.subscriptionMrrCents)})` : ''}.`,
      measure: cur.churned > cur.newCustomers ? 'Abgänge nachvollziehen (Schließungsgründe, Supportverlauf) und Muster mit Customer Success besprechen.' : null,
      link: { label: 'Berichte & Exporte', path: '/admin/reports' },
    });
  }
  const [dp] = await db.select({ n: sql<number>`count(*)::int`, oldest: sql<string | null>`min(${leadDisputes.createdAt})` }).from(leadDisputes).where(inArray(leadDisputes.status, ['open', 'in_review']));
  if (dp?.n) {
    const days = dp.oldest ? Math.floor((now.getTime() - new Date(dp.oldest).getTime()) / DAY) : 0;
    findings.push({ key: 'disputes', severity: days >= 7 ? 'high' : 'medium', title: `${dp.n} Lead-Reklamationen warten auf Entscheidung`, detail: `Die älteste wartet seit ${days} Tag(en).`, measure: 'Reklamationen entscheiden – Gutschrift nur mit Begründung; bis dahin bleiben Leads abrechenbar.', link: { label: 'Lead-Abrechnungen', path: '/admin/billing?tab=disputes' } });
  }
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const usage = await db
    .select({ tenantId: aiUsageEvents.tenantId, micros: sql<number>`coalesce(sum(${aiUsageEvents.costUsdMicros}), 0)::bigint` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, monthStart))
    .groupBy(aiUsageEvents.tenantId);
  const limits = usage.length ? await db.select({ tenantId: billingSettings.tenantId, limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(inArray(billingSettings.tenantId, usage.map((u) => u.tenantId))) : [];
  const near = usage.filter((u) => Number(u.micros) >= 0.8 * Number(limits.find((l) => l.tenantId === u.tenantId)?.limit ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS)).length;
  if (near) findings.push({ key: 'ai_limit', severity: 'medium', title: `${near} Kunden bei mindestens 80 % des KI-Kostenlimits`, detail: 'Bei Erreichen des Limits werden kostenpflichtige KI-Aufgaben gestoppt.', measure: 'Nutzung prüfen; ein höheres Limit nur mit Begründung festlegen.', link: { label: 'KI-Kosten & Limits', path: '/admin/ai' } });
  return { key: 'business', title: 'Geschäft & Abrechnung', findings };
}

async function quality(deps: CoreDeps, now: Date): Promise<ReportSection> {
  const db = deps.db.system;
  const findings: ReportFinding[] = [];
  const curKey = now.toISOString().slice(0, 7);
  const prevKey = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const rows = await db
    .select({ period: billingLeadRecords.periodKey, status: billingLeadRecords.status, reason: billingLeadRecords.exclusionReason, n: sql<number>`count(*)::int` })
    .from(billingLeadRecords)
    .where(inArray(billingLeadRecords.periodKey, [curKey, prevKey]))
    .groupBy(billingLeadRecords.periodKey, billingLeadRecords.status, billingLeadRecords.exclusionReason);
  const sum = (p: string, f: (r: (typeof rows)[number]) => boolean = () => true) => rows.filter((r) => r.period === p && f(r)).reduce((s, r) => s + r.n, 0);
  const totalCur = sum(curKey);
  const totalPrev = sum(prevKey);
  // Testleads, manuelle und nicht verwaltete Eintragungen sind kein Qualitätsproblem der Anzeigen
  const qualityReason = (r: (typeof rows)[number]) => r.status === 'excluded' && ['duplicate', 'incomplete_contact', 'invalid_data', 'spam', 'bot'].includes(r.reason ?? '');
  const shareCur = totalCur ? sum(curKey, qualityReason) / totalCur : null;
  const sharePrev = totalPrev ? sum(prevKey, qualityReason) / totalPrev : null;
  if (shareCur !== null && totalCur >= 30) {
    const reasons = rows.filter((r) => r.period === curKey && qualityReason(r)).map((r) => ({ k: EXCLUSION_REASON_LABEL[r.reason as ExclusionReason] ?? String(r.reason), n: r.n }));
    const rising = sharePrev !== null && totalPrev >= 30 && shareCur - sharePrev >= 0.05;
    findings.push({
      key: 'lead_quality',
      severity: rising ? 'medium' : 'info',
      title: `${pct(shareCur)} der Eintragungen plattformweit wegen Datenqualität nicht berechnet`,
      detail: `${sum(curKey, qualityReason)} von ${totalCur} im laufenden Monat${sharePrev !== null ? ` (Vormonat ${pct(sharePrev)})` : ''}${reasons.length ? `; Gründe: ${top(reasons)}` : ''}.`,
      measure: rising ? 'Kunden mit hohem Anteil identifizieren und Formulare prüfen (Pflichtfelder, Spam-Schutz, Dublettenhinweise).' : null,
      link: { label: 'Lead-Abrechnungen', path: '/admin/billing' },
    });
  } else {
    findings.push({ key: 'lead_quality', severity: 'info', title: 'Zu wenig Eintragungen für eine Qualitätsaussage', detail: `${totalCur} Eintragung(en) im laufenden Monat (Mindeststichprobe 30).`, measure: null, link: null });
  }
  const review = sum(curKey, (r) => r.status === 'in_review');
  if (review) findings.push({ key: 'in_review', severity: 'medium', title: `${review} Eintragungen in Abrechnungsprüfung`, detail: 'Auffällige Eintragungen (z. B. Spam-Verdacht) werden erst nach Prüfung berechnet oder ausgeschlossen.', measure: 'Prüffälle entscheiden, damit die Monatsabrechnung vollständig ist.', link: { label: 'Lead-Abrechnungen', path: '/admin/billing?status=in_review' } });
  return { key: 'quality', title: 'Leadqualität (plattformweit)', findings };
}

function renderText(generatedAt: Date, sections: ReportSection[], measures: { severity: FindingSeverity; measure: string; link: { label: string; path: string } | null }[]) {
  const lines = [`OKUN Growth – Interner Lagebericht`, `Stand: ${generatedAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} (regelbasiert aus Live-Daten, nur Aggregate)`, ''];
  for (const s of sections) {
    lines.push(`## ${s.title}`);
    for (const f of s.findings) lines.push(`- [${SEVERITY_LABEL[f.severity]}] ${f.title}: ${f.detail}`);
    lines.push('');
  }
  if (measures.length) {
    lines.push('## Maßnahmenentwürfe');
    measures.forEach((m, i) => lines.push(`${i + 1}. ${m.measure}${m.link ? ` (${m.link.label})` : ''}`));
    lines.push('');
  }
  lines.push('Hinweis: Entwürfe – ausgeführt wird nur über die bestehenden Vorgänge mit den dort verlangten Bestätigungen.');
  return lines.join('\n');
}

export async function internalStatusReport(deps: CoreDeps, staff: StaffSession | null) {
  const s = requireStaffRole(staff, STAFF_READ_ROLES);
  const has = (...roles: string[]) => s.roles.some((r) => roles.includes(r));
  const now = new Date();
  const sections: ReportSection[] = [];
  if (has('management', 'tech', 'audit', 'support')) sections.push(await operations(deps, now));
  if (has('management', 'support', 'audit')) sections.push(await customers(deps, s, now));
  if (has('management', 'finance')) sections.push(await business(deps, s, now));
  if (has('management', 'finance', 'audit')) sections.push(await quality(deps, now));
  const measures = sections
    .flatMap((x) => x.findings.filter((f) => f.measure).map((f) => ({ section: x.title, key: f.key, severity: f.severity, title: f.title, measure: f.measure!, link: f.link })))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { generatedAt: now.toISOString(), sections, measures, text: renderText(now, sections, measures), llm: false };
}

