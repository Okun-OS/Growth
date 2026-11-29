/**
 * Abrechnung & Preismodelle (B01–B12, O09–O13, SA17–SA20).
 * - Tarife sind Alternativen; die Datenbank verhindert überlappende Verträge (EXCLUDE-Constraint).
 * - Aktivierung erst nach bestätigter Rückmeldung des Zahlungsdienstleisters (O13).
 * - Werbeausgaben laufen nie über diese Abrechnung (P07, API05).
 */
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  billingLeadAdjustments,
  billingLeadRecords,
  billingSettings,
  contacts,
  invoices,
  leadDisputes,
  leads,
  legalAcceptances,
  paymentMethods,
  tariffContracts,
  tenants,
  users,
  withTenant,
  type Tx,
} from '@okun/db';
import { TARIFF_PRICES_CENTS, TARIFFS, type Tariff } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { AppError, isExclusionViolation, notFound, precondition } from '../errors.js';
import type { CoreDeps } from '../deps.js';
import { writeAudit } from '../audit.js';
import { notify } from './notifications.js';

export const TERMS_VERSION = 'tarifbedingungen-entwurf-2026-11';

async function currentContract(tx: Tx, at = new Date()) {
  const [c] = await tx
    .select()
    .from(tariffContracts)
    .where(and(inArray(tariffContracts.status, ['active', 'pending_payment_method']), sql`${tariffContracts.effectiveFrom} <= ${at}`, sql`(${tariffContracts.effectiveTo} is null or ${tariffContracts.effectiveTo} > ${at})`))
    .orderBy(desc(tariffContracts.effectiveFrom))
    .limit(1);
  return c ?? null;
}

async function customerIdFor(ctx: { tx: Tx; tenantId: string; deps: CoreDeps; actor: { userId: string | null } }): Promise<string> {
  const [existing] = await ctx.tx.select({ id: tariffContracts.providerCustomerId }).from(tariffContracts).where(sql`${tariffContracts.providerCustomerId} is not null`).limit(1);
  if (existing?.id) return existing.id;
  const [t] = await ctx.tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId));
  const [u] = ctx.actor.userId ? await ctx.tx.select().from(users).where(eq(users.id, ctx.actor.userId)) : [];
  const { customerId } = await ctx.deps.external.payments.createCustomer({ tenantId: ctx.tenantId, name: t?.name ?? 'Unbekannt', email: u?.email ?? '', idempotencyKey: `customer-${ctx.tenantId}` });
  return customerId;
}

/** O09–O12: Tarif wählen, Bedingungen bestätigen, Zahlungsmethode beim Zahlungsdienstleister erfassen. */
export const startTariffSelection = defineAction({
  name: 'billing.startTariffSelection',
  title: 'Tarif wählen',
  description: 'Startet die Tarifbuchung (Subscription 199 EUR/Monat ODER Performance 50 EUR je abrechenbarem Lead).',
  input: z.object({ tariff: z.enum(TARIFFS), acceptTerms: z.literal(true), returnPath: z.string().startsWith('/').max(200).default('/onboarding') }),
  permission: 'billing:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const cur = await currentContract(ctx.tx);
    if (cur && cur.status === 'active') throw precondition('Es ist bereits ein Tarif aktiv. Ein Tarifwechsel wird gesondert geplant.');
    const customerId = await customerIdFor(ctx);
    const base = ctx.deps.config.APP_BASE_URL;
    const session = await ctx.deps.external.payments.createSetupSession({
      customerId,
      successUrl: `${base}/billing/confirm?tariff=${input.tariff}&return=${encodeURIComponent(input.returnPath)}`,
      cancelUrl: `${base}${input.returnPath}?billing=cancelled`,
      idempotencyKey: `setup-${ctx.tenantId}-${ctx.executionId}`,
    });
    await ctx.tx.insert(legalAcceptances).values({
      tenantId: ctx.tenantId,
      userId: ctx.actor.userId!,
      document: 'tarif',
      version: TERMS_VERSION,
      context: { tariff: input.tariff, priceCents: TARIFF_PRICES_CENTS[input.tariff].amountCents, setupSessionId: session.sessionId },
    });
    return {
      data: { url: session.url, sessionId: session.sessionId, provider: ctx.deps.external.payments.id, customerId },
      summary: 'Weiterleitung zur sicheren Erfassung der Zahlungsmethode',
    };
  },
});

/** O13: Erst nach bestätigter Zahlungsmethode wird der Tarif aktiv. */
export const confirmTariff = defineAction({
  name: 'billing.confirmTariff',
  title: 'Tarif verbindlich aktivieren',
  description: 'Aktiviert den gewählten Tarif nach bestätigter Zahlungsmethode.',
  input: z.object({ tariff: z.enum(TARIFFS), sessionId: z.string().min(5).max(200) }),
  permission: 'billing:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const payments = ctx.deps.external.payments;
    const result = await payments.getSetupResult(input.sessionId);
    if (result.status !== 'complete' || !result.paymentMethod) {
      throw precondition('Die Zahlungsmethode wurde noch nicht bestätigt. Der Tarif ist nicht aktiviert.');
    }
    const [accepted] = await ctx.tx
      .select()
      .from(legalAcceptances)
      .where(and(eq(legalAcceptances.document, 'tarif'), sql`${legalAcceptances.context}->>'setupSessionId' = ${input.sessionId}`))
      .limit(1);
    if (!accepted || (accepted.context as { tariff?: string }).tariff !== input.tariff) throw precondition('Die Tarifzustimmung passt nicht zu dieser Zahlungssitzung.');
    const customerId = await customerIdFor(ctx);
    await ctx.tx.update(paymentMethods).set({ isDefault: false }).where(eq(paymentMethods.tenantId, ctx.tenantId));
    await ctx.tx.insert(paymentMethods).values({ tenantId: ctx.tenantId, provider: payments.id, providerPaymentMethodId: result.paymentMethod.id, type: result.paymentMethod.type, brand: result.paymentMethod.brand, last4: result.paymentMethod.last4, isDefault: true });
    const sub = await payments.createSubscription({ customerId, tariff: input.tariff, paymentMethodId: result.paymentMethod.id, idempotencyKey: `sub-${ctx.tenantId}-${input.sessionId}` });
    try {
      const [contract] = await ctx.tx
        .insert(tariffContracts)
        .values({
          tenantId: ctx.tenantId,
          tariff: input.tariff,
          status: 'active',
          priceCents: TARIFF_PRICES_CENTS[input.tariff].amountCents,
          effectiveFrom: new Date(),
          termsVersion: TERMS_VERSION,
          acceptedBy: ctx.actor.userId,
          acceptedAt: accepted.acceptedAt,
          paymentProvider: payments.id,
          providerCustomerId: customerId,
          providerSubscriptionId: sub.subscriptionId,
        })
        .returning();
      await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'billing.tariff_activated', targetType: 'tariff_contract', targetId: contract!.id, changes: { tariff: input.tariff, provider: payments.id } });
      return {
        data: { contractId: contract!.id, tariff: input.tariff, isSandbox: payments.mode === 'sandbox' },
        summary: `Tarif ${input.tariff === 'subscription' ? 'Growth Subscription (199 € / Monat)' : 'Growth Performance (50 € je abrechenbarem Lead)'} aktiv${payments.mode === 'sandbox' ? ' – Testmodus, keine echte Zahlung' : ''}`,
        object: { type: 'tariff_contract', id: contract!.id, linkPath: '/settings/billing' },
      };
    } catch (err) {
      if (isExclusionViolation(err)) throw precondition('Für diesen Zeitraum ist bereits ein Tarif wirksam. Beide Tarife können nie gleichzeitig gelten.');
      throw err;
    }
  },
});

export const billingRulesInput = z.object({
  requiredContactFields: z.array(z.array(z.enum(['email', 'phone'])).min(1)).min(1).max(3).optional(),
  requireName: z.boolean().optional(),
  duplicateWindowDays: z.number().int().min(1).max(3650).nullable().optional(),
  disputeWindowDays: z.number().int().min(1).max(365).nullable().optional(),
  rulesVersion: z.string().trim().min(3).max(60).optional(),
});

/**
 * Abrechnungsparameter (Pflichtfelder, Dubletten- und Reklamationsfrist) sind kommerzielle Regeln von OKUN
 * und werden ausschließlich durch berechtigte OKUN-Mitarbeitende (Superadmin) festgelegt – nie durch den
 * Kunden selbst. Änderungen gelten nur für neue Eintragungen; bestehende Nachweise bleiben unverändert.
 */
export async function setTenantBillingRules(deps: CoreDeps, staffUserId: string, tenantId: string, input: z.infer<typeof billingRulesInput>) {
  const parsed = billingRulesInput.parse(input);
  await deps.db.system.transaction(async (tx) => {
    await tx.update(billingSettings).set({ ...parsed, updatedAt: new Date() }).where(eq(billingSettings.tenantId, tenantId));
    await writeAudit(tx, { tenantId, actorType: 'staff', actorId: staffUserId, action: 'billing.rules_changed', targetType: 'billing_settings', targetId: tenantId, changes: parsed });
  });
}

// ---------------------------------------------------------------- Abfragen

export async function billingOverview(tx: Tx, tenantId: string, periodKey: string) {
  const contract = await currentContract(tx);
  const history = await tx.select().from(tariffContracts).orderBy(desc(tariffContracts.effectiveFrom)).limit(20);
  const counts = await tx
    .select({ status: billingLeadRecords.status, n: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}),0)::int` })
    .from(billingLeadRecords)
    .where(eq(billingLeadRecords.periodKey, periodKey))
    .groupBy(billingLeadRecords.status);
  const exclusions = await tx
    .select({ reason: billingLeadRecords.exclusionReason, n: sql<number>`count(*)::int` })
    .from(billingLeadRecords)
    .where(and(eq(billingLeadRecords.periodKey, periodKey), eq(billingLeadRecords.status, 'excluded')))
    .groupBy(billingLeadRecords.exclusionReason);
  const by = (s: string) => counts.find((c) => c.status === s);
  const billableCount = by('billable')?.n ?? 0;
  const leadFeesCents = contract?.tariff === 'performance' ? (by('billable')?.amount ?? 0) : 0;
  const softwareFeeCents = contract?.tariff === 'subscription' ? TARIFF_PRICES_CENTS.subscription.amountCents : 0;
  const methods = await tx.select().from(paymentMethods).where(sql`${paymentMethods.removedAt} is null`).orderBy(desc(paymentMethods.isDefault));
  const invs = await tx.select().from(invoices).orderBy(desc(invoices.periodStart)).limit(24);
  const [settings] = await tx.select().from(billingSettings).where(eq(billingSettings.tenantId, tenantId));
  const nextBilling = contract?.tariff === 'subscription' ? nextMonthlyDate(contract.effectiveFrom) : contract ? firstOfNextMonth() : null;
  return {
    contract,
    history,
    periodKey,
    leads: {
      billable: billableCount,
      excluded: by('excluded')?.n ?? 0,
      inReview: by('in_review')?.n ?? 0,
      credited: by('credited')?.n ?? 0,
      exclusions: exclusions.map((e) => ({ reason: e.reason, n: e.n })),
    },
    // Softwarekosten nie addieren: genau EIN Tarif je Zeitraum (B07)
    software: { tariff: contract?.tariff ?? null, softwareFeeCents, leadFeesCents, totalCents: softwareFeeCents + leadFeesCents, taxNote: 'Steuerdarstellung noch festzulegen (offener Punkt)' },
    nextBillingDate: nextBilling,
    paymentMethods: methods,
    invoices: invs,
    settings: settings ?? null,
  };
}

function nextMonthlyDate(from: Date): string {
  const now = new Date();
  const d = new Date(from);
  while (d <= now) d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

function firstOfNextMonth(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export async function listBillingRecords(tx: Tx, f: { periodKey?: string; status?: string; page?: number }) {
  const pageSize = 50;
  const page = Math.max(1, f.page ?? 1);
  const where = and(f.periodKey ? eq(billingLeadRecords.periodKey, f.periodKey) : undefined, f.status ? eq(billingLeadRecords.status, f.status as never) : undefined);
  const rows = await tx
    .select({
      id: billingLeadRecords.id,
      leadId: billingLeadRecords.leadId,
      status: billingLeadRecords.status,
      exclusionReason: billingLeadRecords.exclusionReason,
      priceCents: billingLeadRecords.priceCents,
      enteredAt: billingLeadRecords.enteredAt,
      platform: billingLeadRecords.platform,
      source: billingLeadRecords.source,
      tariffAtEntry: billingLeadRecords.tariffAtEntry,
      validation: billingLeadRecords.validation,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      campaignId: billingLeadRecords.campaignId,
    })
    .from(billingLeadRecords)
    .innerJoin(leads, eq(leads.id, billingLeadRecords.leadId))
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(where)
    .orderBy(desc(billingLeadRecords.enteredAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [total] = await tx.select({ n: sql<number>`count(*)::int` }).from(billingLeadRecords).where(where);
  return { items: rows, total: total?.n ?? 0, page, pageSize };
}

// ---------------------------------------------------------------- Hintergrund: Meldung abrechenbarer Leads

/** Meldet einen abrechenbaren Performance-Lead idempotent an den Zahlungsdienstleister (B06: keine Doppelmeldung). */
export async function reportBillableLead(deps: CoreDeps, tenantId: string, recordId: string): Promise<'reported' | 'skipped'> {
  return withTenant(deps.db.app, { tenantId }, async (tx) => {
    const [rec] = await tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.id, recordId));
    if (!rec || rec.status !== 'billable' || rec.tariffAtEntry !== 'performance' || rec.reportedAt) return 'skipped';
    const [contract] = rec.tariffContractId ? await tx.select().from(tariffContracts).where(eq(tariffContracts.id, rec.tariffContractId)) : [];
    if (!contract?.providerCustomerId) return 'skipped';
    const { usageId } = await deps.external.payments.reportBillableLead({ customerId: contract.providerCustomerId, recordId: rec.id, occurredAt: rec.enteredAt, idempotencyKey: `lead-${rec.id}` });
    await tx.update(billingLeadRecords).set({ reportedAt: new Date(), providerUsageId: usageId, updatedAt: new Date() }).where(eq(billingLeadRecords.id, rec.id));
    return 'reported';
  });
}

// ---------------------------------------------------------------- Reklamationen (SA19)

/** Entscheidung über eine Reklamation durch OKUN (Superadmin). Gutschrift als neue, nachvollziehbare Buchung. */
export async function decideDispute(deps: CoreDeps, staffId: string, disputeId: string, accept: boolean, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new AppError('validation', 'Bitte begründe die Entscheidung.');
  const [d] = await deps.db.system.select().from(leadDisputes).where(eq(leadDisputes.id, disputeId));
  if (!d) throw notFound('Reklamation');
  if (!['open', 'in_review'].includes(d.status)) throw precondition('Diese Reklamation wurde bereits entschieden.');
  await withTenant(deps.db.app, { tenantId: d.tenantId }, async (tx) => {
    const [rec] = await tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.id, d.recordId));
    if (!rec) throw notFound('Abrechnungsnachweis');
    await tx.update(leadDisputes).set({ status: accept ? 'accepted' : 'rejected', decisionReason: reason, decidedByStaffId: staffId, decidedAt: new Date() }).where(eq(leadDisputes.id, d.id));
    if (accept && rec.status === 'billable') {
      let creditId: string | null = null;
      const [contract] = rec.tariffContractId ? await tx.select().from(tariffContracts).where(eq(tariffContracts.id, rec.tariffContractId)) : [];
      if (rec.priceCents > 0 && rec.reportedAt && contract?.providerCustomerId) {
        const credit = await deps.external.payments.creditBillableLead({ customerId: contract.providerCustomerId, recordId: rec.id, reason, idempotencyKey: `credit-${rec.id}` });
        creditId = credit.creditId;
      }
      await tx.insert(billingLeadAdjustments).values({
        tenantId: d.tenantId,
        recordId: rec.id,
        fromStatus: 'billable',
        toStatus: 'credited',
        reason,
        exclusionReason: d.reason,
        amountCents: -rec.priceCents,
        disputeId: d.id,
        decidedByType: 'staff',
        decidedBy: staffId,
      });
      await tx.update(billingLeadRecords).set({ status: 'credited', exclusionReason: d.reason, updatedAt: new Date(), providerUsageId: creditId ?? rec.providerUsageId }).where(eq(billingLeadRecords.id, rec.id));
    } else if (accept && rec.status === 'in_review') {
      // Noch nicht berechneter, geprüfter Datensatz: Ausschluss als eigene Buchung (kein Betrag)
      await tx.insert(billingLeadAdjustments).values({ tenantId: d.tenantId, recordId: rec.id, fromStatus: 'in_review', toStatus: 'excluded', reason, exclusionReason: d.reason === 'bot' ? 'spam' : d.reason, amountCents: 0, disputeId: d.id, decidedByType: 'staff', decidedBy: staffId });
      await tx.update(billingLeadRecords).set({ status: 'excluded', exclusionReason: d.reason === 'bot' ? 'spam' : d.reason, updatedAt: new Date() }).where(eq(billingLeadRecords.id, rec.id));
    }
    await writeAudit(tx, { tenantId: d.tenantId, actorType: 'staff', actorId: staffId, action: accept ? 'billing.dispute_accepted' : 'billing.dispute_rejected', targetType: 'lead_dispute', targetId: d.id, changes: { reason } });
    await notify(tx, { tenantId: d.tenantId, type: 'billing', title: accept ? 'Reklamation anerkannt – Gutschrift erstellt' : 'Reklamation abgelehnt', body: reason, linkPath: '/settings/billing?tab=leads' });
  });
}

/** Monatsrechnungen als Sandbox-Beleg (bei Stripe erzeugt Stripe die Rechnung; hier nur Nachvollziehbarkeit). */
export async function sandboxMonthlyInvoices(deps: CoreDeps, tenantId: string, periodKey: string) {
  return withTenant(deps.db.app, { tenantId }, async (tx) => {
    const [y, m] = periodKey.split('-').map(Number);
    const start = new Date(Date.UTC(y!, m! - 1, 1));
    const end = new Date(Date.UTC(y!, m!, 1));
    const [contract] = await tx.select().from(tariffContracts).where(and(lt(tariffContracts.effectiveFrom, end), sql`(${tariffContracts.effectiveTo} is null or ${tariffContracts.effectiveTo} > ${start})`)).limit(1);
    if (!contract) return null;
    let quantity = 1;
    let net = TARIFF_PRICES_CENTS.subscription.amountCents;
    if (contract.tariff === 'performance') {
      const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(billingLeadRecords).where(and(eq(billingLeadRecords.periodKey, periodKey), eq(billingLeadRecords.status, 'billable'), eq(billingLeadRecords.tariffAtEntry, 'performance'), gte(billingLeadRecords.enteredAt, start)));
      quantity = r?.n ?? 0;
      net = quantity * TARIFF_PRICES_CENTS.performance.amountCents;
    }
    const [inv] = await tx
      .insert(invoices)
      .values({ tenantId, kind: contract.tariff, periodStart: start, periodEnd: end, quantity, netCents: net, taxCents: null, grossCents: null, status: 'draft', provider: 'sandbox', idempotencyKey: `inv-${periodKey}-${contract.id}` })
      .onConflictDoNothing()
      .returning();
    return inv ?? null;
  });
}

export const billingActions = [startTariffSelection, confirmTariff];
export type { Tariff };
