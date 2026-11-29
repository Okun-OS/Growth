/**
 * Lesende Analyse-Aktionen für Growth AI (D11, D12, D19, LC15, A09).
 * Zahlen und Signale werden deterministisch berechnet; das Sprachmodell erklärt sie nur.
 * Ohne ausreichende Datengrundlage wird der Grund genannt statt einer erfundenen Empfehlung.
 */
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appointments, campaigns, contacts, conversations, integrationConnections, leads, messages, setterConfigs } from '@okun/db';
import { CAMPAIGN_STATUS_LABEL, PIPELINE_STAGES } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { computeKpis, resolveTenantPeriod } from './kpis.js';

const MIN_LEADS_FOR_SIGNAL = 10;

export const listCampaignsAction = defineAction({
  name: 'campaign.list',
  title: 'Kampagnen auflisten',
  description: 'Liefert alle Kampagnen des Unternehmens mit Status, Ziel und Kennzahlen der letzten 30 Tage.',
  input: z.object({ includeArchived: z.boolean().default(false) }),
  permission: 'campaign:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    const rows = await ctx.tx.select().from(campaigns).where(input.includeArchived ? undefined : ne(campaigns.status, 'archived')).orderBy(desc(campaigns.updatedAt)).limit(50);
    const period = await resolveTenantPeriod(ctx.tx, ctx.tenantId, '30d');
    const out = [];
    for (const c of rows) {
      const k = await computeKpis(ctx.tx, ctx.tenantId, period, { campaignIds: [c.id] });
      out.push({ id: c.id, name: c.name, status: CAMPAIGN_STATUS_LABEL[c.status], goal: c.goalType, leads30d: k.leads.current, cplCents: k.cpl.current, appointments30d: k.appointments.current, link: `/campaigns/${c.id}` });
    }
    return { data: out, summary: `${out.length} Kampagnen gefunden` };
  },
});

export const searchLeadsAction = defineAction({
  name: 'lead.search',
  title: 'Leads suchen',
  description: 'Sucht Leads nach Name, Firma, E-Mail oder Telefon und optional nach Pipeline-Stufe. Liefert höchstens 20 Treffer.',
  input: z.object({ query: z.string().max(80).default(''), stage: z.enum(PIPELINE_STAGES).optional(), campaignId: z.string().uuid().optional() }),
  permission: 'lead:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    const q = input.query.trim();
    const rows = await ctx.tx
      .select({ id: leads.id, firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, stage: leads.pipelineStage, qualification: leads.qualificationStatus, submittedAt: leads.submittedAt, campaignId: leads.campaignId })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .where(
        and(
          isNull(leads.archivedAt),
          eq(leads.isTest, false),
          input.stage ? eq(leads.pipelineStage, input.stage) : undefined,
          input.campaignId ? eq(leads.campaignId, input.campaignId) : undefined,
          q ? or(ilike(contacts.firstName, `%${q}%`), ilike(contacts.lastName, `%${q}%`), ilike(contacts.company, `%${q}%`), ilike(contacts.emailNormalized, `%${q.toLowerCase()}%`)) : undefined,
        ),
      )
      .orderBy(desc(leads.submittedAt))
      .limit(20);
    return { data: rows.map((r) => ({ ...r, link: `/leads?lead=${r.id}` })), summary: `${rows.length} Leads gefunden` };
  },
});

export const performanceAnalysisAction = defineAction({
  name: 'insights.performanceAnalysis',
  title: 'Performance analysieren',
  description:
    'Analysiert Kampagnen-Performance anhand echter Daten (Leads, CPL, Termine, Ausgaben) im Vergleich zum Vorzeitraum, mit Datengrundlage, Signalen und Unsicherheit. Für kampagnenübergreifende Analysen scope = tenant.',
  input: z.object({ scope: z.enum(['tenant', 'campaign']).default('tenant'), campaignId: z.string().uuid().optional(), period: z.enum(['7d', '30d', '90d']).default('30d') }),
  permission: 'campaign:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    const period = await resolveTenantPeriod(ctx.tx, ctx.tenantId, input.period);
    const ids = input.scope === 'campaign' && input.campaignId ? [input.campaignId] : (await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(inArray(campaigns.status, ['active', 'paused']))).map((r) => r.id);
    const total = await computeKpis(ctx.tx, ctx.tenantId, period, ids.length ? { campaignIds: ids } : {});
    const perCampaign = [];
    const signals: { severity: 'info' | 'warn'; campaignId: string | null; text: string }[] = [];
    for (const id of ids) {
      const [c] = await ctx.tx.select({ name: campaigns.name, status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
      const k = await computeKpis(ctx.tx, ctx.tenantId, period, { campaignIds: [id] });
      perCampaign.push({ id, name: c?.name, status: c?.status, leads: k.leads, cplCents: k.cpl.current, appointments: k.appointments.current, spendAvailable: k.cpl.spendAvailable });
      if (!k.cpl.spendAvailable) signals.push({ severity: 'warn', campaignId: id, text: `„${c?.name}“: keine Ausgabedaten von den Werbeplattformen – Tracking/Synchronisierung prüfen, bevor Optimierungen bewertet werden.` });
      if ((k.leads.current ?? 0) >= MIN_LEADS_FOR_SIGNAL && k.cpl.change !== null && k.cpl.change > 20) signals.push({ severity: 'warn', campaignId: id, text: `„${c?.name}“: Kosten pro Lead +${Math.round(k.cpl.change)} % gegenüber dem Vorzeitraum.` });
      if ((k.leads.current ?? 0) > 0 && (k.leads.current ?? 0) < MIN_LEADS_FOR_SIGNAL) signals.push({ severity: 'info', campaignId: id, text: `„${c?.name}“: erst ${k.leads.current} Leads – zu wenig für belastbare Aussagen (Mindestdatenmenge ${MIN_LEADS_FOR_SIGNAL}).` });
    }
    const enoughData = (total.leads.current ?? 0) >= MIN_LEADS_FOR_SIGNAL && total.cpl.spendAvailable;
    return {
      data: {
        period: period.current,
        comparison: period.previous,
        dataBasis: { campaigns: ids.length, leads: total.leads.current, spendAvailable: total.cpl.spendAvailable, lastSyncedAt: total.lastSyncedAt },
        totals: { leads: total.leads, cplCents: total.cpl.current, appointments: total.appointments.current, customers: total.customers.available ? total.customers.current : 'nicht verfügbar' },
        perCampaign,
        signals,
        enoughData,
        uncertainty: enoughData ? 'mittel – Attribution und Datenlatenz der Plattformen beachten' : 'hoch – zu wenig Daten für belastbare Empfehlungen',
      },
      summary: ids.length === 0 ? 'Keine veröffentlichten Kampagnen – noch keine Leistungsdaten vorhanden' : `Analyse über ${ids.length} Kampagne(n) erstellt (${signals.length} Signale)`,
    };
  },
});

export const appointmentFunnelAction = defineAction({
  name: 'insights.appointmentFunnel',
  title: 'Strecke Lead → Termin analysieren',
  description: 'Berechnet Kontaktquote, Qualifizierung, Termine und Engpässe der letzten 30 Tage sowie ob Setter und Kalender eingerichtet sind.',
  input: z.object({ period: z.enum(['7d', '30d', '90d']).default('30d') }),
  permission: 'lead:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    const period = await resolveTenantPeriod(ctx.tx, ctx.tenantId, input.period);
    const tz = period.timezone;
    const inRange = (col: unknown) => sql`(${col} at time zone ${tz})::date between ${period.current.from}::date and ${period.current.to}::date`;
    const [l] = await ctx.tx.select({ n: sql<number>`count(*)::int`, qualified: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'qualified')::int` }).from(leads).where(and(eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), inRange(leads.submittedAt)));
    const [contacted] = await ctx.tx
      .select({ n: sql<number>`count(distinct ${conversations.contactId})::int` })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.direction, 'out'), inArray(messages.status, ['sent', 'delivered', 'read']), eq(messages.isSimulation, false), inRange(messages.createdAt)));
    const [replied] = await ctx.tx
      .select({ n: sql<number>`count(distinct ${conversations.contactId})::int` })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.direction, 'in'), eq(messages.isSimulation, false), inRange(messages.createdAt)));
    const [appts] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(appointments).where(and(inArray(appointments.status, ['confirmed', 'completed', 'no_show']), inRange(appointments.bookedAt)));
    const [setter] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(setterConfigs).where(eq(setterConfigs.status, 'active'));
    const [calendar] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(integrationConnections).where(and(inArray(integrationConnections.provider, ['google_calendar', 'microsoft_calendar', 'calcom']), eq(integrationConnections.status, 'connected')));
    const rate = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
    const leadsN = l?.n ?? 0;
    const bottlenecks: string[] = [];
    if (!setter?.n) bottlenecks.push('Kein aktiver WhatsApp-Setter – Kontaktaufnahme erfolgt manuell.');
    if (!calendar?.n) bottlenecks.push('Kein Kalender verbunden – direkte Terminbuchung nicht möglich.');
    if (leadsN > 0 && (contacted?.n ?? 0) / leadsN < 0.5) bottlenecks.push('Weniger als die Hälfte der Leads wurde kontaktiert.');
    return {
      data: {
        period: period.current,
        leads: leadsN,
        contacted: contacted?.n ?? 0,
        replied: replied?.n ?? 0,
        qualified: l?.qualified ?? 0,
        appointments: appts?.n ?? 0,
        rates: { contactRate: rate(contacted?.n ?? 0, leadsN), replyRate: rate(replied?.n ?? 0, contacted?.n ?? 0), appointmentRateOfQualified: rate(appts?.n ?? 0, l?.qualified ?? 0) },
        setterActive: Boolean(setter?.n),
        calendarConnected: Boolean(calendar?.n),
        bottlenecks,
        definitions: 'Kontaktquote = kontaktierte Leads / Leads; Terminquote = bestätigte Termine / qualifizierte Leads (gleiche Kohorte, Zeitraum nach Eingang bzw. Buchung).',
      },
      summary: `Strecke Lead → Termin analysiert (${leadsN} Leads, ${appts?.n ?? 0} Termine)`,
    };
  },
});

export const insightActions = [listCampaignsAction, searchLeadsAction, performanceAnalysisAction, appointmentFunnelAction];
