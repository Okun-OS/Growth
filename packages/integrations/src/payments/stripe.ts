/**
 * Stripe-Adapter (API11): Checkout (Setup-Modus) für tokenisierte Zahlungsmethoden,
 * Subscription (199 EUR/Monat) bzw. nutzungsbasierte Abrechnung (50 EUR je abrechenbarem Lead)
 * über Billing-Meter-Events mit Idempotenz, signaturgeprüfte Webhooks.
 * Preis-IDs werden in Stripe angelegt und per Umgebungsvariable referenziert (keine Preise im Code).
 * Nicht live getestet: Es liegt kein Stripe-Zugang vor.
 */
import Stripe from 'stripe';
import type { CustomerBillingInput, PaymentsProvider } from './types.js';
import { ExternalServiceError } from '../types.js';

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  priceSubscription: string;
  pricePerformance: string;
  meterEventName: string;
  /** Umsatzsteuer automatisch über Stripe Tax berechnen (Abos) */
  automaticTax: boolean;
  /** Nur Tests: abweichender API-Host (z. B. lokaler Nachbau) */
  apiHost?: { host: string; port: number; protocol: 'http' | 'https' };
}

/** Steuernummern-Typ bei Stripe: EU-USt-IdNr. bzw. Schweizer MWST-Nummer */
export function stripeTaxIdType(country: string): 'eu_vat' | 'ch_vat' | null {
  if (country === 'CH') return 'ch_vat';
  return ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'].includes(country) ? 'eu_vat' : null;
}

function wrap(err: unknown): never {
  if (err instanceof Stripe.errors.StripeError) {
    const retryable = err.type === 'StripeConnectionError' || err.type === 'StripeAPIError' || err.type === 'StripeRateLimitError';
    throw new ExternalServiceError('stripe', err.code ?? err.type, err.message, retryable, err.type === 'StripeConnectionError', err.statusCode);
  }
  throw err;
}

export class StripePayments implements PaymentsProvider {
  readonly id = 'stripe' as const;
  readonly mode = 'live' as const;
  private readonly stripe: Stripe;

  constructor(private readonly cfg: StripeConfig) {
    this.stripe = new Stripe(cfg.secretKey, { maxNetworkRetries: 2, ...(cfg.apiHost ?? {}) });
  }

  async createCustomer(input: { tenantId: string; name: string; email: string; idempotencyKey: string }) {
    try {
      const c = await this.stripe.customers.create(
        { name: input.name, email: input.email, metadata: { okun_tenant_id: input.tenantId } },
        { idempotencyKey: input.idempotencyKey },
      );
      return { customerId: c.id };
    } catch (e) {
      wrap(e);
    }
  }

  async createSetupSession(input: { customerId: string; successUrl: string; cancelUrl: string; idempotencyKey: string }) {
    try {
      const s = await this.stripe.checkout.sessions.create(
        {
          mode: 'setup',
          customer: input.customerId,
          currency: 'eur',
          // Zahlungsarten (Karte, SEPA-Lastschrift) werden im Stripe-Dashboard aktiviert (dynamische Zahlungsmethoden)
          success_url: `${input.successUrl}${input.successUrl.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: input.cancelUrl,
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return { sessionId: s.id, url: s.url ?? '' };
    } catch (e) {
      wrap(e);
    }
  }

  async getSetupResult(sessionId: string) {
    try {
      const s = await this.stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent.payment_method'] });
      if (s.status !== 'complete') return { status: (s.status === 'expired' ? 'expired' : 'open') as 'expired' | 'open', paymentMethod: null };
      const si = s.setup_intent as Stripe.SetupIntent | null;
      const pm = si?.payment_method as Stripe.PaymentMethod | null;
      if (!pm) return { status: 'complete' as const, paymentMethod: null };
      return {
        status: 'complete' as const,
        paymentMethod: {
          id: pm.id,
          type: pm.type === 'sepa_debit' ? ('sepa_debit' as const) : ('card' as const),
          brand: pm.card?.brand ?? null,
          last4: pm.card?.last4 ?? pm.sepa_debit?.last4 ?? null,
        },
      };
    } catch (e) {
      wrap(e);
    }
  }

  async createSubscription(input: { customerId: string; tariff: 'subscription' | 'performance'; paymentMethodId: string; idempotencyKey: string }) {
    try {
      const sub = await this.stripe.subscriptions.create(
        {
          customer: input.customerId,
          default_payment_method: input.paymentMethodId,
          items: [{ price: input.tariff === 'subscription' ? this.cfg.priceSubscription : this.cfg.pricePerformance }],
          metadata: { okun_tariff: input.tariff },
          // Umsatzsteuer über Stripe Tax: Steuerort und USt-IdNr. stehen am Kunden (updateCustomerBilling)
          ...(this.cfg.automaticTax ? { automatic_tax: { enabled: true } } : {}),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return { subscriptionId: sub.id, status: sub.status };
    } catch (e) {
      wrap(e);
    }
  }

  async cancelSubscription(subscriptionId: string, atPeriodEnd: boolean) {
    try {
      if (atPeriodEnd) await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
      else await this.stripe.subscriptions.cancel(subscriptionId);
    } catch (e) {
      wrap(e);
    }
  }

  async reportBillableLead(input: { customerId: string; recordId: string; occurredAt: Date; idempotencyKey: string }) {
    try {
      await this.stripe.billing.meterEvents.create({
        event_name: this.cfg.meterEventName,
        identifier: input.idempotencyKey,
        timestamp: Math.floor(input.occurredAt.getTime() / 1000),
        payload: { stripe_customer_id: input.customerId, value: '1', okun_record_id: input.recordId },
      });
      return { usageId: input.idempotencyKey };
    } catch (e) {
      wrap(e);
    }
  }

  async creditBillableLead(input: { customerId: string; recordId: string; reason: string; idempotencyKey: string }) {
    try {
      // Korrektur als eigene, nachvollziehbare Buchung: negativer Rechnungsposten / Kundenguthaben
      const tx = await this.stripe.customers.createBalanceTransaction(
        input.customerId,
        { amount: -5000, currency: 'eur', description: `Gutschrift Lead ${input.recordId}: ${input.reason}`.slice(0, 350), metadata: { okun_record_id: input.recordId } },
        { idempotencyKey: input.idempotencyKey },
      );
      return { creditId: tx.id };
    } catch (e) {
      wrap(e);
    }
  }

  async updateCustomerBilling(input: CustomerBillingInput) {
    try {
      await this.stripe.customers.update(input.customerId, {
        name: input.name,
        ...(input.email ? { email: input.email } : {}),
        address: { line1: input.address.line1, postal_code: input.address.postalCode, city: input.address.city, country: input.address.country },
        // Steuerort sofort prüfen – ungültige Adressen fallen hier auf, nicht erst bei der ersten Rechnung
        ...(this.cfg.automaticTax ? { tax: { validate_location: 'immediately' as const } } : {}),
      });
      const type = stripeTaxIdType(input.address.country);
      const existing = await this.stripe.customers.listTaxIds(input.customerId, { limit: 20 });
      for (const t of existing.data) {
        if (!input.vatId || t.value.replace(/[\s.\-]/g, '').toUpperCase() !== input.vatId) await this.stripe.customers.deleteTaxId(input.customerId, t.id);
      }
      const already = existing.data.some((t) => input.vatId && t.value.replace(/[\s.\-]/g, '').toUpperCase() === input.vatId);
      if (input.vatId && type && !already) await this.stripe.customers.createTaxId(input.customerId, { type, value: input.vatId });
    } catch (e) {
      wrap(e);
    }
  }

  verifyWebhook(rawBody: string, signatureHeader: string) {
    try {
      const event = this.stripe.webhooks.constructEvent(rawBody, signatureHeader, this.cfg.webhookSecret);
      return { id: event.id, type: event.type, data: event.data as unknown as Record<string, unknown> };
    } catch {
      throw new ExternalServiceError('stripe', 'invalid_signature', 'Ungültige Stripe-Webhook-Signatur', false);
    }
  }
}
