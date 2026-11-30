/**
 * ZAHLUNGS-TESTADAPTER – keine echten Zahlungen. Simuliert Kunden, Setup-Sitzungen,
 * Abos und Meter-Events mit Idempotenz, damit Abrechnungslogik ohne Stripe testbar ist.
 */
import { createHmac, randomUUID } from 'node:crypto';
import type { CustomerBillingInput, PaymentsProvider } from './types.js';
import { ExternalServiceError } from '../types.js';

export class SandboxPayments implements PaymentsProvider {
  readonly id = 'sandbox' as const;
  readonly mode = 'sandbox' as const;
  readonly usage = new Map<string, { recordId: string; customerId: string }>();
  readonly credits = new Map<string, { recordId: string }>();
  private readonly byIdem = new Map<string, unknown>();
  private readonly sessions = new Map<string, { customerId: string; completed: boolean }>();

  constructor(private readonly webhookSecret = 'sandbox-webhook-secret') {}

  private idem<T>(key: string, make: () => T): T {
    if (this.byIdem.has(key)) return this.byIdem.get(key) as T;
    const v = make();
    this.byIdem.set(key, v);
    return v;
  }

  async createCustomer(input: { idempotencyKey: string }) {
    return this.idem(input.idempotencyKey, () => ({ customerId: `sbx_cus_${randomUUID().slice(0, 12)}` }));
  }

  async createSetupSession(input: { customerId: string; successUrl: string; idempotencyKey: string }) {
    return this.idem(input.idempotencyKey, () => {
      const sessionId = `sbx_cs_${randomUUID().slice(0, 12)}`;
      this.sessions.set(sessionId, { customerId: input.customerId, completed: false });
      // Im Testmodus führt der Link auf eine interne Testseite, die die Zahlungsmethode simuliert.
      const url = `${input.successUrl}${input.successUrl.includes('?') ? '&' : '?'}sandbox_session=${sessionId}`;
      return { sessionId, url };
    });
  }

  /** Nur Testmodus: simuliert das Abschließen des Checkouts durch den Kunden. */
  completeSandboxSession(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (s) s.completed = true;
  }

  async getSetupResult(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return { status: 'expired' as const, paymentMethod: null };
    if (!s.completed) return { status: 'open' as const, paymentMethod: null };
    return { status: 'complete' as const, paymentMethod: { id: `sbx_pm_${sessionId.slice(-8)}`, type: 'sepa_debit' as const, brand: null, last4: '0000' } };
  }

  async createSubscription(input: { idempotencyKey: string }) {
    return this.idem(input.idempotencyKey, () => ({ subscriptionId: `sbx_sub_${randomUUID().slice(0, 12)}`, status: 'active' }));
  }

  async cancelSubscription(): Promise<void> {}

  async reportBillableLead(input: { customerId: string; recordId: string; idempotencyKey: string }) {
    return this.idem(input.idempotencyKey, () => {
      const usageId = `sbx_mev_${randomUUID().slice(0, 12)}`;
      this.usage.set(usageId, { recordId: input.recordId, customerId: input.customerId });
      return { usageId };
    });
  }

  async creditBillableLead(input: { recordId: string; idempotencyKey: string }) {
    return this.idem(input.idempotencyKey, () => {
      const creditId = `sbx_cn_${randomUUID().slice(0, 12)}`;
      this.credits.set(creditId, { recordId: input.recordId });
      return { creditId };
    });
  }

  /** Signatur im Stripe-Format nachgebildet (t=…,v1=HMAC) – für Webhook-Replay-Tests. */
  sign(rawBody: string, timestamp = Math.floor(Date.now() / 1000)): string {
    const v1 = createHmac('sha256', this.webhookSecret).update(`${timestamp}.${rawBody}`).digest('hex');
    return `t=${timestamp},v1=${v1}`;
  }

  /** Testmodus: hinterlegte Rechnungsdaten je Kunde (keine Steuerberechnung) */
  readonly billing = new Map<string, CustomerBillingInput>();

  async updateCustomerBilling(input: CustomerBillingInput) {
    if (!/^[A-Z]{2}$/.test(input.address.country)) throw new ExternalServiceError('sandbox_payments', 'customer_tax_location_invalid', 'Ungültiges Land.', false);
    this.billing.set(input.customerId, input);
  }

  verifyWebhook(rawBody: string, signatureHeader: string) {
    const parts = Object.fromEntries(signatureHeader.split(',').map((p) => p.split('=') as [string, string]));
    const t = Number(parts.t);
    const expected = createHmac('sha256', this.webhookSecret).update(`${parts.t}.${rawBody}`).digest('hex');
    if (!parts.v1 || parts.v1 !== expected || !Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > 300) {
      throw new ExternalServiceError('sandbox_payments', 'invalid_signature', 'Ungültige Webhook-Signatur', false);
    }
    const event = JSON.parse(rawBody) as { id: string; type: string; data: Record<string, unknown> };
    return { id: event.id, type: event.type, data: event.data };
  }
}
