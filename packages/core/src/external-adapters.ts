/**
 * Externe Plattform-Adapter. Jede Integrationsverbindung hat einen Modus (live | sandbox).
 * Sandbox-Verbindungen nutzen ausschließlich Testadapter; Live-Verbindungen benötigen konfigurierte
 * Zugänge – fehlen diese, wird die Aktion mit „nicht konfiguriert“ abgelehnt (keine stillen Mocks).
 */
import {
  CloudflareDomains,
  SandboxAdsPublisher,
  SandboxCalendar,
  SandboxCrm,
  SandboxDomains,
  SandboxPayments,
  SandboxWhatsApp,
  StripePayments,
  WhatsAppCloudApi,
  type AdsConnectionContext,
  type AdsPublisher,
  type CalendarProvider,
  type CrmProvider,
  type DomainProvider,
  type PaymentsProvider,
  type SandboxAdsScenario,
  type WhatsAppProvider,
} from '@okun/integrations';
import type { AppConfig } from './config.js';

export interface ExternalAdapters {
  ads: Record<'meta' | 'google', { live?: AdsPublisher; sandbox: AdsPublisher }>;
  payments: PaymentsProvider;
  whatsapp: { live?: WhatsAppProvider; sandbox: SandboxWhatsApp };
  calendar: { live: Partial<Record<'google_calendar' | 'microsoft_calendar' | 'calcom', CalendarProvider>>; sandbox: SandboxCalendar };
  crm: { live: Partial<Record<'okun_crm' | 'hubspot' | 'pipedrive', CrmProvider>>; sandbox: SandboxCrm };
  domains: DomainProvider;
  /** Szenario-Steuerung für Publishing-Testadapter (aus den Verbindungseinstellungen) */
  sandboxScenarios: Map<string, SandboxAdsScenario>;
}

export function createExternalAdapters(config: AppConfig): ExternalAdapters {
  const sandboxScenarios = new Map<string, SandboxAdsScenario>();
  const scenarioOf = (ctx: AdsConnectionContext) => sandboxScenarios.get(ctx.connectionId) ?? {};
  const payments: PaymentsProvider =
    config.PAYMENTS_PROVIDER === 'stripe' && config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET && config.STRIPE_PRICE_SUBSCRIPTION && config.STRIPE_PRICE_PERFORMANCE
      ? new StripePayments({
          secretKey: config.STRIPE_SECRET_KEY,
          webhookSecret: config.STRIPE_WEBHOOK_SECRET,
          priceSubscription: config.STRIPE_PRICE_SUBSCRIPTION,
          pricePerformance: config.STRIPE_PRICE_PERFORMANCE,
          meterEventName: config.STRIPE_METER_EVENT_NAME,
        })
      : new SandboxPayments(config.STRIPE_WEBHOOK_SECRET ?? 'sandbox-webhook-secret');
  return {
    ads: {
      // Live-Publisher (Meta Marketing API / Google Ads API) werden erst nach App-Review bzw.
      // API-Zugang aktiviert; bis dahin existiert nur der Testadapter (siehe docs/ZUGAENGE.md).
      meta: { sandbox: new SandboxAdsPublisher('meta', scenarioOf) },
      google: { sandbox: new SandboxAdsPublisher('google', scenarioOf) },
    },
    payments,
    whatsapp: {
      ...(config.META_APP_ID && config.META_GRAPH_VERSION ? { live: new WhatsAppCloudApi(config.META_GRAPH_VERSION) } : {}),
      sandbox: new SandboxWhatsApp(),
    },
    calendar: { live: {}, sandbox: new SandboxCalendar() },
    crm: { live: {}, sandbox: new SandboxCrm() },
    domains: config.CLOUDFLARE_API_TOKEN && config.CLOUDFLARE_ZONE_ID ? new CloudflareDomains(config.CLOUDFLARE_API_TOKEN, config.CLOUDFLARE_ZONE_ID) : new SandboxDomains(),
    sandboxScenarios,
  };
}
