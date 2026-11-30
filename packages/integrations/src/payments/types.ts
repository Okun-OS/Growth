/**
 * Zahlungsdienstleister für Softwaregebühren (API11, P07, O12, B11).
 * Nur tokenisierte Zahlungsmethoden; keine Rohkartendaten. Werbebudgets laufen NICHT hierüber.
 */
import type { AdapterMode } from '../types.js';

export interface PaymentsProvider {
  readonly id: 'stripe' | 'sandbox';
  readonly mode: AdapterMode;
  createCustomer(input: { tenantId: string; name: string; email: string; idempotencyKey: string }): Promise<{ customerId: string }>;
  /** Hosted Setup (Stripe Checkout mode=setup): Zahlungsmethode erfassen, ohne Belastung */
  createSetupSession(input: { customerId: string; successUrl: string; cancelUrl: string; idempotencyKey: string }): Promise<{ sessionId: string; url: string }>;
  getSetupResult(sessionId: string): Promise<{ status: 'complete' | 'open' | 'expired'; paymentMethod: { id: string; type: 'card' | 'sepa_debit'; brand: string | null; last4: string | null } | null }>;
  createSubscription(input: { customerId: string; tariff: 'subscription' | 'performance'; paymentMethodId: string; idempotencyKey: string }): Promise<{ subscriptionId: string; status: string }>;
  cancelSubscription(subscriptionId: string, atPeriodEnd: boolean): Promise<void>;
  /** Abrechenbaren Lead an das nutzungsbasierte Billing melden (Meter-Event, idempotent) */
  reportBillableLead(input: { customerId: string; recordId: string; occurredAt: Date; idempotencyKey: string }): Promise<{ usageId: string }>;
  /** Gutschrift für einen bereits gemeldeten Lead (negative Korrektur bzw. Credit Note) */
  creditBillableLead(input: { customerId: string; recordId: string; reason: string; idempotencyKey: string }): Promise<{ creditId: string }>;
  verifyWebhook(rawBody: string, signatureHeader: string): { id: string; type: string; data: Record<string, unknown> };
  /**
   * Rechnungsdaten am Kunden hinterlegen (Stripe Tax): Name, Adresse als Steuerort (sofort geprüft) und USt-IdNr.
   * Ersetzt abweichende, früher hinterlegte Steuernummern.
   */
  updateCustomerBilling(input: CustomerBillingInput): Promise<void>;
}

export interface CustomerBillingInput {
  customerId: string;
  name: string;
  email: string | null;
  address: { line1: string; postalCode: string; city: string; country: string };
  /** Normalisierte USt-IdNr. oder null */
  vatId: string | null;
}
