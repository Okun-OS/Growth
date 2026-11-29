/**
 * Deterministische Kennzahlen (D13–D18, K02–K05, K15, C17–C23, LC01–LC05).
 * Regeln:
 *  - Leads: eindeutige Eintragungen im Zeitraum (Unternehmenszeitzone), ohne Testleads und Dubletten.
 *  - Termine: neu gebuchte, bestätigte, qualifizierte Termine nach Buchungsdatum; Stornos separat.
 *  - CPL: Summe zugeordneter Werbeausgaben / eindeutige zugeordnete Leads – nie gemittelte Einzel-CPLs;
 *    ohne Leads oder ohne Ausgabedaten kein CPL.
 *  - Neukunden: nur bei verlässlicher Quelle (CRM-Verbindung oder manuell bestätigte Abschlüsse), sonst „nicht verfügbar“.
 *  - Vergleich: gleich langer Vorzeitraum; ohne Basis keine Prozentangabe.
 *  - Tage vor Datenbeginn sind „keine Daten“ (null), nicht 0.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  appointments,
  campaigns,
  integrationConnections,
  leads,
  platformMetricsDaily,
  tenants,
  type Tx,
} from '@okun/db';
import { costPerLeadCents, listDays, percentChange, resolvePeriod, type DateRange, type PeriodPreset, type ResolvedPeriod } from '@okun/shared';

const CRM_PROVIDERS = ['okun_crm', 'hubspot', 'pipedrive', 'salesforce'] as const;

function inRange(col: SQL | unknown, tz: string, r: DateRange): SQL {
  return sql`(${col} at time zone ${tz})::date between ${r.from}::date and ${r.to}::date`;
}

function validLead(): SQL {
  return sql`${leads.isTest} = false and ${leads.duplicateOfLeadId} is null`;
}

export async function tenantTimezone(tx: Tx, tenantId: string): Promise<{ tz: string; createdAt: Date }> {
  const [t] = await tx.select({ tz: tenants.timezone, createdAt: tenants.createdAt }).from(tenants).where(eq(tenants.id, tenantId));
  return { tz: t?.tz ?? 'Europe/Berlin', createdAt: t?.createdAt ?? new Date() };
}

export async function resolveTenantPeriod(tx: Tx, tenantId: string, preset: PeriodPreset, custom?: Partial<DateRange>): Promise<ResolvedPeriod> {
  const { tz } = await tenantTimezone(tx, tenantId);
  return resolvePeriod(preset, tz, custom);
}

interface Scope {
  campaignIds?: string[] | null;
}

async function countLeads(tx: Tx, tz: string, r: DateRange, scope: Scope, attributableOnly = false): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .where(
      and(
        validLead(),
        inRange(leads.submittedAt, tz, r),
        scope.campaignIds ? inArray(leads.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined,
        attributableOnly ? isNotNull(leads.campaignId) : undefined,
      ),
    );
  return row?.n ?? 0;
}

async function countAppointments(tx: Tx, tz: string, r: DateRange, scope: Scope): Promise<{ qualified: number; cancelled: number; unqualifiedOrUnknown: number }> {
  const campaignFilter = scope.campaignIds ? inArray(appointments.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined;
  const [row] = await tx
    .select({
      qualified: sql<number>`count(*) filter (where ${appointments.qualified} and ${appointments.status} in ('confirmed','completed','no_show'))::int`,
      cancelled: sql<number>`count(*) filter (where ${appointments.status} = 'cancelled')::int`,
      other: sql<number>`count(*) filter (where not ${appointments.qualified} and ${appointments.status} in ('confirmed','completed','no_show'))::int`,
    })
    .from(appointments)
    .where(and(inRange(appointments.bookedAt, tz, r), campaignFilter));
  return { qualified: row?.qualified ?? 0, cancelled: row?.cancelled ?? 0, unqualifiedOrUnknown: row?.other ?? 0 };
}

async function sumSpend(tx: Tx, r: DateRange, scope: Scope): Promise<{ spendCents: number; days: number; lastSyncedAt: Date | null; partial: boolean }> {
  const [row] = await tx
    .select({
      spend: sql<number>`coalesce(sum(${platformMetricsDaily.spendCents}), 0)::bigint`,
      days: sql<number>`count(distinct ${platformMetricsDaily.date})::int`,
      synced: sql<Date | null>`max(${platformMetricsDaily.syncedAt})`,
      partial: sql<boolean>`coalesce(bool_or(${platformMetricsDaily.isPartial}), false)`,
    })
    .from(platformMetricsDaily)
    .where(
      and(
        sql`${platformMetricsDaily.date} between ${r.from}::date and ${r.to}::date`,
        scope.campaignIds ? inArray(platformMetricsDaily.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined,
        sql`${platformMetricsDaily.source} <> 'sandbox'`,
      ),
    );
  return { spendCents: Number(row?.spend ?? 0), days: row?.days ?? 0, lastSyncedAt: row?.synced ? new Date(row.synced) : null, partial: Boolean(row?.partial) };
}

async function customersAvailable(tx: Tx, scope: Scope): Promise<boolean> {
  const [crm] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, [...CRM_PROVIDERS]), eq(integrationConnections.status, 'connected')));
  if ((crm?.n ?? 0) > 0) return true;
  const [manual] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(isNotNull(leads.wonAt), scope.campaignIds ? inArray(leads.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined));
  return (manual?.n ?? 0) > 0;
}

async function countCustomers(tx: Tx, tz: string, r: DateRange, scope: Scope): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(distinct ${leads.contactId})::int` })
    .from(leads)
    .where(
      and(
        isNotNull(leads.wonAt),
        inRange(leads.wonAt, tz, r),
        or(eq(leads.revenueSource, 'crm'), eq(leads.revenueSource, 'manual'), isNull(leads.revenueSource)),
        scope.campaignIds ? inArray(leads.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined,
      ),
    );
  return row?.n ?? 0;
}

export interface Metric {
  current: number | null;
  previous: number | null;
  change: number | null;
}

function metric(current: number | null, previous: number | null): Metric {
  return { current, previous, change: percentChange(current, previous) };
}

export interface KpiBundle {
  period: ResolvedPeriod;
  leads: Metric;
  appointments: Metric & { cancelled: number; unqualified: number };
  cpl: Metric & { spendCents: number | null; attributableLeads: number; spendAvailable: boolean; partial: boolean };
  customers: Metric & { available: boolean };
  dataStartsOn: string;
  lastSyncedAt: string | null;
}

export async function computeKpis(tx: Tx, tenantId: string, period: ResolvedPeriod, scope: Scope = {}): Promise<KpiBundle> {
  const tz = period.timezone;
  const { createdAt } = await tenantTimezone(tx, tenantId);
  // Sequenziell: alle Abfragen laufen auf derselben Transaktionsverbindung (keine parallelen Queries je Client)
  const lc = await countLeads(tx, tz, period.current, scope);
  const lp = await countLeads(tx, tz, period.previous, scope);
  const ac = await countAppointments(tx, tz, period.current, scope);
  const ap = await countAppointments(tx, tz, period.previous, scope);
  const sc = await sumSpend(tx, period.current, scope);
  const sp = await sumSpend(tx, period.previous, scope);
  const attrC = await countLeads(tx, tz, period.current, scope, true);
  const attrP = await countLeads(tx, tz, period.previous, scope, true);
  const custAvail = await customersAvailable(tx, scope);
  const cc = custAvail ? await countCustomers(tx, tz, period.current, scope) : null;
  const cp = custAvail ? await countCustomers(tx, tz, period.previous, scope) : null;
  const dataStartsOn = createdAt.toISOString().slice(0, 10);
  // Vorzeitraum vor Datenbeginn → keine Vergleichsbasis
  const prevHasBase = period.previous.to >= dataStartsOn;
  const cplCurrent = sc.days > 0 ? costPerLeadCents(sc.spendCents, attrC) : null;
  const cplPrevious = sp.days > 0 ? costPerLeadCents(sp.spendCents, attrP) : null;
  return {
    period,
    leads: metric(lc, prevHasBase ? lp : null),
    appointments: { ...metric(ac.qualified, prevHasBase ? ap.qualified : null), cancelled: ac.cancelled, unqualified: ac.unqualifiedOrUnknown },
    cpl: { ...metric(cplCurrent, prevHasBase ? cplPrevious : null), spendCents: sc.days > 0 ? sc.spendCents : null, attributableLeads: attrC, spendAvailable: sc.days > 0, partial: sc.partial },
    customers: { ...metric(cc, prevHasBase ? cp : null), available: custAvail },
    dataStartsOn,
    lastSyncedAt: sc.lastSyncedAt?.toISOString() ?? null,
  };
}

/** Leads je Tag (D18). Tage vor Datenbeginn → null („keine Daten“), sonst echte Werte inkl. 0. */
export async function leadSeries(tx: Tx, tenantId: string, period: ResolvedPeriod, scope: Scope = {}) {
  const tz = period.timezone;
  const { createdAt } = await tenantTimezone(tx, tenantId);
  const dataStart = createdAt.toISOString().slice(0, 10);
  const rows = await tx
    .select({ day: sql<string>`to_char((${leads.submittedAt} at time zone ${tz})::date, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(validLead(), inRange(leads.submittedAt, tz, period.current), scope.campaignIds ? inArray(leads.campaignId, scope.campaignIds.length ? scope.campaignIds : ['00000000-0000-0000-0000-000000000000']) : undefined))
    .groupBy(sql`1`);
  const byDay = new Map(rows.map((r) => [r.day, r.n]));
  return listDays(period.current).map((date) => ({ date, value: date < dataStart && !byDay.has(date) ? null : (byDay.get(date) ?? 0) }));
}

/** Leads, Termine und CPL je Tag für den Kampagnen-Workspace (C22). CPL nur bei Ausgaben und Leads. */
export async function campaignSeries(tx: Tx, tenantId: string, campaignId: string, period: ResolvedPeriod) {
  const tz = period.timezone;
  const [c] = await tx.select({ createdAt: campaigns.createdAt }).from(campaigns).where(eq(campaigns.id, campaignId));
  const dataStart = (c?.createdAt ?? new Date()).toISOString().slice(0, 10);
  const leadRows = await tx
    .select({ day: sql<string>`to_char((${leads.submittedAt} at time zone ${tz})::date, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(validLead(), eq(leads.campaignId, campaignId), inRange(leads.submittedAt, tz, period.current)))
    .groupBy(sql`1`);
  const apptRows = await tx
    .select({ day: sql<string>`to_char((${appointments.bookedAt} at time zone ${tz})::date, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(and(eq(appointments.campaignId, campaignId), eq(appointments.qualified, true), inArray(appointments.status, ['confirmed', 'completed', 'no_show']), inRange(appointments.bookedAt, tz, period.current)))
    .groupBy(sql`1`);
  const spendRows = await tx
    .select({ day: sql<string>`to_char(${platformMetricsDaily.date}, 'YYYY-MM-DD')`, spend: sql<number>`sum(${platformMetricsDaily.spendCents})::bigint` })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), sql`${platformMetricsDaily.source} <> 'sandbox'`, sql`${platformMetricsDaily.date} between ${period.current.from}::date and ${period.current.to}::date`))
    .groupBy(sql`1`);
  const L = new Map(leadRows.map((r) => [r.day, r.n]));
  const A = new Map(apptRows.map((r) => [r.day, r.n]));
  const S = new Map(spendRows.map((r) => [r.day, Number(r.spend)]));
  return listDays(period.current).map((date) => {
    const before = date < dataStart;
    const leadsN = before && !L.has(date) ? null : (L.get(date) ?? 0);
    const spend = S.has(date) ? S.get(date)! : null;
    return { date, leads: leadsN, appointments: before && !A.has(date) ? null : (A.get(date) ?? 0), cplCents: spend !== null && leadsN ? Math.round(spend / leadsN) : null, spendCents: spend };
  });
}

/**
 * Kostenaufschlüsselung einer Kampagne (C20): Werbeausgaben je Plattform ÷ zugeordnete Leads je Plattform.
 * Keine Softwaregebühr im CPL, kein CPL bei null Leads oder ohne Ausgabedaten; Testmodus-Daten zählen nicht.
 */
export async function campaignCostBreakdown(tx: Tx, campaignId: string, period: ResolvedPeriod) {
  const tz = period.timezone;
  const spend = await tx
    .select({
      platform: platformMetricsDaily.platform,
      spend: sql<number>`coalesce(sum(${platformMetricsDaily.spendCents}), 0)::bigint`,
      days: sql<number>`count(distinct ${platformMetricsDaily.date})::int`,
      partial: sql<boolean>`coalesce(bool_or(${platformMetricsDaily.isPartial}), false)`,
      synced: sql<Date | null>`max(${platformMetricsDaily.syncedAt})`,
    })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), sql`${platformMetricsDaily.source} <> 'sandbox'`, sql`${platformMetricsDaily.date} between ${period.current.from}::date and ${period.current.to}::date`))
    .groupBy(platformMetricsDaily.platform);
  const leadRows = await tx
    .select({ platform: leads.platform, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(validLead(), eq(leads.campaignId, campaignId), inRange(leads.submittedAt, tz, period.current)))
    .groupBy(leads.platform);
  const platforms = Array.from(new Set([...spend.map((s) => s.platform as string), ...leadRows.map((l) => l.platform as string)])).sort();
  const rows = platforms.map((p) => {
    const s = spend.find((x) => x.platform === p);
    const n = leadRows.find((x) => x.platform === p)?.n ?? 0;
    const spendCents = s && s.days > 0 ? Number(s.spend) : null;
    return { platform: p, spendCents, leads: n, cplCents: spendCents === null ? null : costPerLeadCents(spendCents, n), partial: Boolean(s?.partial), lastSyncedAt: s?.synced ? new Date(s.synced).toISOString() : null };
  });
  const totalSpend = rows.some((r) => r.spendCents !== null) ? rows.reduce((a, r) => a + (r.spendCents ?? 0), 0) : null;
  const totalLeads = rows.reduce((a, r) => a + r.leads, 0);
  return { rows, total: { spendCents: totalSpend, leads: totalLeads, cplCents: totalSpend === null ? null : costPerLeadCents(totalSpend, totalLeads) } };
}
