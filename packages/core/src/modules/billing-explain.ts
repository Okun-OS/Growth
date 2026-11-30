/**
 * Kosten und Abrechnungsnachweise verständlich erklärt (B12). Rein lesend und deterministisch aus den gespeicherten
 * Nachweisen: Die Growth AI darf erklären und umformulieren, aber nichts entscheiden – kein KI-Werkzeug ändert den
 * Abrechnungsstatus eines Leads oder reicht eine Reklamation ein (Test in billing-explain.test.ts).
 *
 * Grundsätze: genau ein Tarif je Zeitraum (Subscription ODER Performance), alle Beträge netto (Steuerdarstellung
 * offen), Werbebudget nie Teil der OKUN-Gebühr, Vertriebserfolg nie Voraussetzung der Abrechnung (S. 99–101).
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { billingLeadRecords, billingSettings, leadDisputes, leads, tariffContracts, type Tx } from '@okun/db';
import { BILLING_CHECK_LABEL, EXCLUSION_REASON_LABEL, formatCurrencyCents, formatDateDe, TARIFF_PRICES_CENTS, type ExclusionReason, type Tariff } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { notFound } from '../errors.js';

const TARIFF_NAME: Record<Tariff, string> = { subscription: 'Growth Subscription', performance: 'Growth Performance' };
const DISPUTE_REASON_LABEL: Record<string, string> = { duplicate: 'Dublette', incomplete_contact: 'Unvollständige Pflichtkontaktdaten', invalid_data: 'Nachweislich falsche Daten', spam: 'Spam', bot: 'Bot', test: 'Testeintrag' };
const DISPUTE_GROUNDS = 'Dublette, unvollständige Pflichtkontaktdaten, nachweislich falsche Daten, Spam/Bot oder Testeintrag – nicht wegen fehlenden Vertriebserfolgs';

export type ExplanationTone = 'info' | 'success' | 'neutral' | 'warning' | 'sandbox';
export interface BillingStatement {
  key: string;
  tone: ExplanationTone;
  text: string;
}

const eur = (cents: number) => formatCurrencyCents(cents, 'EUR', cents % 100 === 0 ? 0 : 2);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function periodBounds(periodKey: string) {
  const [y, m] = periodKey.split('-').map(Number) as [number, number];
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

export function monthLabel(periodKey: string) {
  return new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(periodBounds(periodKey).start);
}

/** Erklärung eines Abrechnungsmonats aus Verträgen, Nachweisen und Reklamationen. */
export async function explainBilling(tx: Tx, tenantId: string, periodKey: string, now = new Date()) {
  const { start, end } = periodBounds(periodKey);
  const current = now >= start && now < end;
  const contracts = await tx
    .select({ tariff: tariffContracts.tariff, status: tariffContracts.status, from: tariffContracts.effectiveFrom, to: tariffContracts.effectiveTo, provider: tariffContracts.paymentProvider })
    .from(tariffContracts)
    .where(and(inArray(tariffContracts.status, ['active', 'pending_payment_method', 'ended']), sql`${tariffContracts.effectiveFrom} < ${end}`, sql`(${tariffContracts.effectiveTo} is null or ${tariffContracts.effectiveTo} > ${start})`))
    .orderBy(tariffContracts.effectiveFrom);
  const counts = await tx
    .select({ status: billingLeadRecords.status, n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}),0)::int` })
    .from(billingLeadRecords)
    .where(eq(billingLeadRecords.periodKey, periodKey))
    .groupBy(billingLeadRecords.status);
  const exclusions = await tx
    .select({ reason: billingLeadRecords.exclusionReason, n: sql<number>`count(*)::int` })
    .from(billingLeadRecords)
    .where(and(eq(billingLeadRecords.periodKey, periodKey), eq(billingLeadRecords.status, 'excluded')))
    .groupBy(billingLeadRecords.exclusionReason)
    .orderBy(desc(sql`count(*)`));
  const disputeRows = await tx
    .select({ status: leadDisputes.status, n: sql<number>`count(*)::int` })
    .from(leadDisputes)
    .innerJoin(billingLeadRecords, eq(billingLeadRecords.id, leadDisputes.recordId))
    .where(eq(billingLeadRecords.periodKey, periodKey))
    .groupBy(leadDisputes.status);
  const [settings] = await tx.select({ disputeWindowDays: billingSettings.disputeWindowDays }).from(billingSettings).where(eq(billingSettings.tenantId, tenantId));

  const c = (s: string) => counts.find((x) => x.status === s) ?? { n: 0, cents: 0 };
  const billable = c('billable');
  const credited = c('credited');
  const totals = { billable: billable.n, excluded: c('excluded').n, inReview: c('in_review').n, credited: credited.n, leadFeesCents: billable.cents, creditedCents: credited.cents };
  const d = (s: string) => disputeRows.filter((x) => s.split('|').includes(x.status)).reduce((sum, x) => sum + x.n, 0);
  const disputes = { open: d('open|in_review'), accepted: d('accepted'), rejected: d('rejected') };
  const hasSubscription = contracts.some((k) => k.tariff === 'subscription');
  const statements: BillingStatement[] = [];

  // Tarif im Zeitraum
  if (!contracts.length) {
    statements.push({ key: 'tariff', tone: 'neutral', text: `Im ${monthLabel(periodKey)} war kein Tarif aktiv – Leads werden nachgewiesen, aber nicht berechnet.` });
  } else if (contracts.length === 1) {
    const k = contracts[0]!;
    const price = TARIFF_PRICES_CENTS[k.tariff];
    statements.push({
      key: 'tariff',
      tone: 'info',
      text: `Tarif ${TARIFF_NAME[k.tariff]}: ${eur(price.amountCents)} netto ${k.tariff === 'performance' ? 'je abrechenbarem Lead, keine Grundgebühr' : 'pro Monat, keine Gebühr je Lead'}.${k.status === 'pending_payment_method' ? ' Der Tarif wartet noch auf eine bestätigte Zahlungsmethode.' : ''}`,
    });
  } else {
    const parts = contracts.map((k, i) => (i < contracts.length - 1 && k.to ? `${TARIFF_NAME[k.tariff]} bis ${formatDateDe(k.to.toISOString().slice(0, 10))}` : `danach ${TARIFF_NAME[k.tariff]}`));
    statements.push({ key: 'tariff', tone: 'warning', text: `Tarifwechsel in diesem Monat: ${parts.join(', ')}. Wie ein Wechsel innerhalb eines Monats berechnet wird, ist noch festzulegen – die Tarife gelten nie gleichzeitig.` });
  }

  // Kosten aus den Nachweisen
  if (totals.leadFeesCents > 0) {
    const perLead = TARIFF_PRICES_CENTS.performance.amountCents;
    const uniform = totals.leadFeesCents === billable.n * perLead;
    statements.push({
      key: 'lead_fees',
      tone: 'success',
      text: `${current ? 'Bisher' : 'Im Monat'} ${plural(billable.n, 'abrechenbarer Lead', 'abrechenbare Leads')}${uniform ? ` × ${eur(perLead)}` : ''} = ${eur(totals.leadFeesCents)} netto Leadgebühren${current ? ' (vorläufig bis zum Monatsabschluss)' : ''}.`,
    });
  } else if (contracts.some((k) => k.tariff === 'performance')) {
    statements.push({ key: 'lead_fees', tone: 'neutral', text: `${current ? 'Bisher' : 'Im Monat'} keine abrechenbaren Leads – keine Leadgebühren.` });
  }
  if (hasSubscription) {
    statements.push({ key: 'software_fee', tone: 'info', text: `Softwaregebühr Growth Subscription: ${eur(TARIFF_PRICES_CENTS.subscription.amountCents)} netto für den Monat – unabhängig von der Zahl der Leads (${plural(billable.n, 'gültiger Lead', 'gültige Leads')} nachgewiesen).` });
  }
  if (totals.excluded) {
    const reasons = exclusions.map((e) => `${e.n} × ${e.reason ? EXCLUSION_REASON_LABEL[e.reason as ExclusionReason] : 'ohne Grund'}`).join(' · ');
    statements.push({ key: 'excluded', tone: 'neutral', text: `${plural(totals.excluded, 'Eintragung wird', 'Eintragungen werden')} nicht berechnet: ${reasons}.` });
  }
  if (totals.inReview) {
    statements.push({ key: 'in_review', tone: 'warning', text: `${plural(totals.inReview, 'Eintragung ist', 'Eintragungen sind')} in Prüfung (z. B. wegen Spam-Verdacht) – berechnet wird erst, wenn die Prüfung sie als gültig bestätigt.` });
  }
  if (totals.credited) {
    statements.push({ key: 'credited', tone: 'success', text: `${plural(totals.credited, 'Lead wurde', 'Leads wurden')} nach anerkannter Reklamation gutgeschrieben${totals.creditedCents ? ` (${eur(totals.creditedCents)} netto)` : ''}.` });
  }
  if (disputes.open) {
    statements.push({ key: 'disputes_open', tone: 'warning', text: `${plural(disputes.open, 'Reklamation ist', 'Reklamationen sind')} offen – OKUN entscheidet nachvollziehbar; bis dahin bleibt der Lead abrechenbar.` });
  }
  if (disputes.rejected) {
    statements.push({ key: 'disputes_rejected', tone: 'neutral', text: `${plural(disputes.rejected, 'Reklamation wurde', 'Reklamationen wurden')} abgelehnt – die Begründung steht im jeweiligen Lead.` });
  }
  statements.push({
    key: 'disputes_rule',
    tone: 'info',
    text: settings?.disputeWindowDays ? `Reklamieren kannst du innerhalb von ${settings.disputeWindowDays} Tagen nach Eingang, bei ${DISPUTE_GROUNDS}.` : `Reklamieren kannst du bei ${DISPUTE_GROUNDS}. Eine Frist ist derzeit nicht festgelegt.`,
  });
  statements.push({ key: 'sales', tone: 'info', text: 'Erreichbarkeit, Bedarf, Budget, Qualifizierung, Termin oder Abschluss sind keine Voraussetzung der Abrechnung und ändern sie auch nachträglich nicht.' });
  statements.push({ key: 'ad_spend', tone: 'info', text: 'Dein Werbebudget zahlst du direkt an Meta bzw. Google – es ist nicht Teil der OKUN-Gebühr. Alle Beträge sind netto; die Steuerdarstellung ist noch festzulegen.' });
  const sandbox = contracts.length > 0 && contracts.every((k) => k.provider === 'sandbox');
  if (sandbox) statements.unshift({ key: 'sandbox', tone: 'sandbox', text: 'Testmodus: Der Tarif läuft über den Test-Zahlungsdienst – es wird kein echtes Geld berechnet.' });

  return {
    periodKey,
    monthLabel: monthLabel(periodKey),
    current,
    tariffs: contracts.map((k) => ({ tariff: k.tariff, status: k.status, from: k.from, to: k.to })),
    totals: { ...totals, softwareFeeCents: hasSubscription ? TARIFF_PRICES_CENTS.subscription.amountCents : 0 },
    exclusions: exclusions.map((e) => ({ reason: e.reason, label: e.reason ? EXCLUSION_REASON_LABEL[e.reason as ExclusionReason] : 'ohne Grund', n: e.n })),
    disputes,
    sandbox,
    statements,
  };
}

/** Erklärung des Abrechnungsnachweises eines einzelnen Leads (ohne personenbezogene Daten). */
export async function explainLeadBilling(tx: Tx, tenantId: string, leadId: string, now = new Date()) {
  const [lead] = await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId));
  if (!lead) throw notFound('Der Lead');
  const [rec] = await tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, leadId));
  if (!rec) {
    return { leadId, status: null, summary: 'Für diesen Lead gibt es keinen Abrechnungsnachweis (z. B. vor Einführung der Abrechnung angelegt) – er wird nicht berechnet.', steps: [], dispute: null, canDispute: false, disputeUntil: null };
  }
  const steps = rec.validation.map((v) => ({ check: v.check, label: BILLING_CHECK_LABEL[v.check] ?? v.check, result: v.result, detail: v.detail }));
  const [dispute] = await tx.select().from(leadDisputes).where(eq(leadDisputes.recordId, rec.id)).orderBy(desc(leadDisputes.createdAt)).limit(1);
  const [settings] = await tx.select({ disputeWindowDays: billingSettings.disputeWindowDays }).from(billingSettings).where(eq(billingSettings.tenantId, tenantId));
  const disputeUntil = settings?.disputeWindowDays ? new Date(rec.enteredAt.getTime() + settings.disputeWindowDays * 86400_000) : null;
  const openDispute = Boolean(dispute && (dispute.status === 'open' || dispute.status === 'in_review'));
  const canDispute = rec.status === 'billable' && rec.priceCents > 0 && !openDispute && (!disputeUntil || disputeUntil > now);
  const failed = steps.find((s) => s.result === 'fail');
  const review = steps.find((s) => s.result === 'review');
  const reason = rec.exclusionReason ? EXCLUSION_REASON_LABEL[rec.exclusionReason] : null;
  const summary =
    rec.status === 'billable'
      ? rec.priceCents > 0
        ? `Abrechenbar mit ${eur(rec.priceCents)} netto (Tarif Growth Performance): Alle Prüfungen sind erfüllt – Vertriebserfolg spielt keine Rolle.`
        : `Gültiger Lead ohne Leadgebühr (${rec.tariffAtEntry === 'subscription' ? 'Tarif Growth Subscription' : 'bei Eingang kein Tarif aktiv'}).`
      : rec.status === 'excluded'
        ? `Nicht berechnet: ${reason ?? 'ausgeschlossen'}${failed ? ` – ${failed.detail}` : '.'}`
        : rec.status === 'in_review'
          ? `In Prüfung${review ? `: ${review.detail}` : '.'} Berechnet wird erst nach der Prüfung.`
          : `Gutgeschrieben nach anerkannter Reklamation${reason ? ` (${reason})` : ''}.`;
  return {
    leadId,
    status: rec.status,
    exclusionReason: rec.exclusionReason,
    priceCents: rec.priceCents,
    tariffAtEntry: rec.tariffAtEntry,
    enteredAt: rec.enteredAt,
    rulesVersion: rec.rulesVersion,
    summary,
    steps,
    dispute: dispute ? { status: dispute.status, reason: DISPUTE_REASON_LABEL[dispute.reason] ?? dispute.reason, decisionReason: dispute.decisionReason, createdAt: dispute.createdAt, decidedAt: dispute.decidedAt } : null,
    canDispute,
    disputeUntil,
  };
}

type ExplainData = Awaited<ReturnType<typeof explainLeadBilling>> | Awaited<ReturnType<typeof explainBilling>>;

export const explainBillingAction = defineAction({
  name: 'billing.explain',
  title: 'Kosten und Abrechnungsnachweise erklären',
  description:
    'Erklärt Tarif, Kosten eines Monats und die Abrechnungsnachweise (abrechenbar, nicht berechnet mit Grund, in Prüfung, gutgeschrieben, Reklamationen) – mit leadId für einen einzelnen Lead mit allen Prüfschritten. Rein lesend: ändert keinen Abrechnungsstatus und reicht keine Reklamation ein (das macht nur der Nutzer im Lead).',
  input: z.object({ periodKey: z.string().regex(/^\d{4}-\d{2}$/).optional(), leadId: z.uuid().optional() }),
  permission: 'billing:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    if (input.leadId) {
      const r = await explainLeadBilling(ctx.tx, ctx.tenantId, input.leadId);
      return { data: r as ExplainData, summary: r.summary, object: { type: 'lead', id: input.leadId, linkPath: `/leads?lead=${input.leadId}` } };
    }
    const periodKey = input.periodKey ?? new Date().toISOString().slice(0, 7);
    const r = await explainBilling(ctx.tx, ctx.tenantId, periodKey);
    const main = r.statements.filter((s) => ['sandbox', 'tariff', 'lead_fees', 'software_fee', 'excluded', 'in_review', 'credited', 'disputes_open'].includes(s.key));
    return { data: r as ExplainData, summary: `${r.monthLabel}: ${main.map((s) => s.text).join(' ')}`.slice(0, 900), object: { type: 'billing', id: periodKey, linkPath: '/settings/billing' } };
  },
});
