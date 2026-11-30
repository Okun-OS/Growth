/**
 * Abrechnung & Preismodelle (B01–B12, S. 99–101 verbindlich; SA17–SA24).
 *
 * Grundregeln:
 *  - Subscription 199 EUR/Monat ODER Performance 50 EUR je abrechenbarem Lead – nie beide für denselben Zeitraum.
 *  - Abrechnungsstatus strikt getrennt vom Qualifizierungsstatus.
 *  - Pro Lead genau ein unveränderlicher Abrechnungsdatensatz; Korrekturen als neue Buchung.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { BillableStatus, ExclusionReason, Tariff } from '@okun/shared';
import { createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';
import { leads } from './leads.js';

/** Tarifvertrag mit Wirksamkeitszeitraum. Überschneidungen verhindert ein EXCLUDE-Constraint (Migration). */
export const tariffContracts = pgTable(
  'tariff_contracts',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    tariff: text('tariff').$type<Tariff>().notNull(),
    status: text('status').$type<'pending_payment_method' | 'active' | 'ended' | 'cancelled'>().notNull(),
    priceCents: integer('price_cents').notNull(),
    currency: text('currency').notNull().default('EUR'),
    effectiveFrom: ts('effective_from').notNull(),
    effectiveTo: ts('effective_to'),
    termsVersion: text('terms_version').notNull(),
    acceptedBy: uuid('accepted_by').references(() => users.id),
    acceptedAt: ts('accepted_at').notNull(),
    paymentProvider: text('payment_provider').$type<'stripe' | 'sandbox'>().notNull(),
    providerCustomerId: text('provider_customer_id'),
    providerSubscriptionId: text('provider_subscription_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('tariff_contracts_tenant_idx').on(t.tenantId, t.effectiveFrom),
    check('tariff_contracts_tariff_ck', sql`${t.tariff} in ('subscription','performance')`),
    check('tariff_contracts_price_ck', sql`(${t.tariff} = 'subscription' and ${t.priceCents} = 19900) or (${t.tariff} = 'performance' and ${t.priceCents} = 5000)`),
  ],
);

/**
 * Parametrisierbare, noch freizugebende Abrechnungsregeln (MASTER_PROMPT: Pflichtfelder,
 * Dublettenfrist, Reklamationsfrist). Defaults sind als „Vorschlag – nicht freigegeben“ markiert.
 */
export const billingSettings = pgTable('billing_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  /** Pflichtkontaktfelder: jede innere Liste ist eine Alternative (z. B. [["email"],["phone"]] = E-Mail ODER Telefon) */
  requiredContactFields: jsonb('required_contact_fields').$type<string[][]>().notNull().default([['email'], ['phone']]),
  requireName: boolean('require_name').notNull().default(true),
  /** null = Frist noch nicht festgelegt → Dublettenprüfung zeitlich unbegrenzt innerhalb des Mandanten */
  duplicateWindowDays: integer('duplicate_window_days'),
  disputeWindowDays: integer('dispute_window_days'),
  rulesApproved: boolean('rules_approved').notNull().default(false),
  rulesVersion: text('rules_version').notNull().default('vorschlag-2026-11'),
  aiMonthlyLimitUsdMicros: integer('ai_monthly_limit_usd_micros'),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * Abrechnungsnachweis je Lead (B06, LC40, SA18): Quelle, Anzeige/Kampagne, Eintragungszeit, Prüfstatus, Tarif.
 * Genau ein Datensatz je Lead → keine Doppelabrechnung durch Retry, Import oder CRM-Sync.
 */
export const billingLeadRecords = pgTable(
  'billing_lead_records',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').notNull().references(() => leads.id),
    campaignId: uuid('campaign_id'),
    adId: uuid('ad_id'),
    platform: text('platform').notNull(),
    source: text('source').notNull(),
    enteredAt: ts('entered_at').notNull(),
    tariffContractId: uuid('tariff_contract_id'),
    tariffAtEntry: text('tariff_at_entry').$type<Tariff | 'none'>().notNull(),
    status: text('status').$type<BillableStatus>().notNull(),
    exclusionReason: text('exclusion_reason').$type<ExclusionReason>(),
    priceCents: integer('price_cents').notNull(),
    currency: text('currency').notNull().default('EUR'),
    validation: jsonb('validation').$type<{ check: string; result: 'pass' | 'fail' | 'review'; detail: string }[]>().notNull(),
    rulesVersion: text('rules_version').notNull(),
    periodKey: text('period_key').notNull(),
    invoiceId: uuid('invoice_id'),
    providerUsageId: text('provider_usage_id'),
    reportedAt: ts('reported_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('billing_lead_records_lead_uq').on(t.leadId),
    index('billing_lead_records_period_idx').on(t.tenantId, t.periodKey, t.status),
    check('billing_status_ck', sql`${t.status} in ('billable','excluded','in_review','credited')`),
    check('billing_price_ck', sql`${t.priceCents} >= 0`),
    check('billing_excluded_reason_ck', sql`${t.status} <> 'excluded' or ${t.exclusionReason} is not null`),
  ],
);

/** Jede Statusänderung eines Abrechnungsdatensatzes als eigene, nachvollziehbare Buchung (B09, SA19, SA20). */
export const billingLeadAdjustments = pgTable(
  'billing_lead_adjustments',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    recordId: uuid('record_id').notNull().references(() => billingLeadRecords.id),
    fromStatus: text('from_status').$type<BillableStatus>().notNull(),
    toStatus: text('to_status').$type<BillableStatus>().notNull(),
    reason: text('reason').notNull(),
    exclusionReason: text('exclusion_reason').$type<ExclusionReason>(),
    amountCents: integer('amount_cents').notNull(),
    disputeId: uuid('dispute_id'),
    decidedByType: text('decided_by_type').$type<'system' | 'staff' | 'user'>().notNull(),
    decidedBy: uuid('decided_by'),
    creditNoteId: uuid('credit_note_id'),
    createdAt: createdAt(),
  },
  (t) => [index('billing_lead_adjustments_record_idx').on(t.recordId)],
);

/** Reklamationen nachweisbarer Dubletten/fehlerhafter Kontakte – nie wegen fehlenden Vertriebserfolgs (B09, SA19). */
export const leadDisputes = pgTable(
  'lead_disputes',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    leadId: uuid('lead_id').notNull().references(() => leads.id),
    recordId: uuid('record_id').notNull().references(() => billingLeadRecords.id),
    reason: text('reason').$type<'duplicate' | 'incomplete_contact' | 'invalid_data' | 'spam' | 'bot' | 'test'>().notNull(),
    description: text('description').notNull(),
    evidence: jsonb('evidence').$type<{ kind: string; value: string }[]>().notNull().default([]),
    status: text('status').$type<'open' | 'in_review' | 'accepted' | 'rejected'>().notNull().default('open'),
    decisionReason: text('decision_reason'),
    decidedByStaffId: uuid('decided_by_staff_id'),
    decidedAt: ts('decided_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('lead_disputes_open_uq').on(t.recordId).where(sql`${t.status} in ('open','in_review')`)],
);

/** Rechnungen und Korrekturbelege – Korrekturen als neue Buchung, keine stillen Änderungen (SA20). */
export const invoices = pgTable(
  'invoices',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    number: text('number'),
    kind: text('kind').$type<'subscription' | 'performance' | 'credit_note'>().notNull(),
    periodStart: ts('period_start').notNull(),
    periodEnd: ts('period_end').notNull(),
    quantity: integer('quantity').notNull().default(1),
    netCents: integer('net_cents').notNull(),
    taxCents: integer('tax_cents'),
    grossCents: integer('gross_cents'),
    currency: text('currency').notNull().default('EUR'),
    status: text('status').$type<'draft' | 'open' | 'paid' | 'void' | 'uncollectible' | 'refunded'>().notNull().default('draft'),
    provider: text('provider').$type<'stripe' | 'sandbox'>().notNull(),
    providerInvoiceId: text('provider_invoice_id'),
    pdfUrl: text('pdf_url'),
    relatedInvoiceId: uuid('related_invoice_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    issuedAt: ts('issued_at'),
    paidAt: ts('paid_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invoices_idem_uq').on(t.tenantId, t.idempotencyKey)],
);

/** Nur tokenisierte Referenzen – keine Rohkartendaten (P07, O12, B11). */
/**
 * Rechnungsdaten je Unternehmen (B07, Stripe Tax): Steuerort (Adresse) und USt-IdNr. für die automatische
 * Umsatzsteuer – 19 % in Deutschland, Reverse Charge für Unternehmen in anderen EU-Ländern mit USt-IdNr.
 */
export const billingDetails = pgTable('billing_details', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  companyName: text('company_name').notNull(),
  street: text('street').notNull(),
  postalCode: text('postal_code').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull().default('DE'),
  vatId: text('vat_id'),
  invoiceEmail: text('invoice_email'),
  /** Zuletzt an den Zahlungsanbieter übertragen (null = noch nicht übertragen) */
  syncedAt: ts('synced_at'),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: updatedAt(),
});

export const paymentMethods = pgTable('payment_methods', {
  id: pk(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  provider: text('provider').$type<'stripe' | 'sandbox'>().notNull(),
  providerPaymentMethodId: text('provider_payment_method_id').notNull(),
  type: text('type').$type<'card' | 'sepa_debit'>().notNull(),
  brand: text('brand'),
  last4: text('last4'),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: createdAt(),
  removedAt: ts('removed_at'),
});
