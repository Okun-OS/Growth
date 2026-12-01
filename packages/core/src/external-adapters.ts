/**
 * Externe Plattform-Adapter. Jede Integrationsverbindung hat einen Modus (live | sandbox).
 * Sandbox-Verbindungen nutzen ausschließlich Testadapter; Live-Verbindungen benötigen konfigurierte
 * Zugänge – fehlen diese, wird die Aktion mit „nicht konfiguriert“ abgelehnt (keine stillen Mocks).
 */
import {
  CloudflareDomains,
  createClamavScanner,
  GoogleAdsApi,
  GoogleAdsPublisher,
  GoogleConnector,
  MetaAdsPublisher,
  MetaConnector,
  MetaGraph,
  MetaGraphLeadRetrieval,
  SandboxAdsPublisher,
  SandboxAdsWorld,
  sandboxAdsWorld,
  SandboxCalendar,
  SandboxCrm,
  SandboxDomains,
  SandboxPayments,
  SandboxWhatsApp,
  StripePayments,
  WhatsAppCloudApi,
  WhatsAppSignup,
  GoogleCalendarApi,
  GoogleCalendarConnector,
  MicrosoftCalendarConnector,
  MicrosoftCalendarProvider,
  MicrosoftGraphCalendar,
  MicrosoftOAuth,
  MetaConversionsApi,
  MetaCustomerLists,
  SandboxCustomerLists,
  GoogleCalendarProvider,
  GoogleOAuth,
  type AdsConnectionContext,
  type AdsPublisher,
  type CalendarProvider,
  type CrmProvider,
  type DomainProvider,
  type LiveConnector,
  type MalwareScanner,
  type MetaLeadRetrieval,
  type PaymentsProvider,
  type SandboxAdsScenario,
  type WhatsAppProvider,
} from '@okun/integrations';
import { resolveFromRoot, type AppConfig } from './config.js';

export interface ExternalAdapters {
  ads: Record<'meta' | 'google', { live?: AdsPublisher; sandbox: AdsPublisher }>;
  /** Abruf nativer Meta-Leads nach Webhook (nur live; Testmodus erzeugt Leads über die Simulation) */
  metaLeads?: MetaLeadRetrieval;
  payments: PaymentsProvider;
  whatsapp: { live?: WhatsAppProvider; sandbox: SandboxWhatsApp };
  calendar: { live: Partial<Record<'google_calendar' | 'microsoft_calendar' | 'calcom', CalendarProvider>>; sandbox: SandboxCalendar };
  crm: { live: Partial<Record<'okun_crm' | 'hubspot' | 'pipedrive', CrmProvider>>; sandbox: SandboxCrm };
  domains: DomainProvider;
  /** Szenario-Steuerung für Publishing-Testadapter (aus den Verbindungseinstellungen) */
  sandboxScenarios: Map<string, SandboxAdsScenario>;
  /** Schadsoftware-Prüfung (ClamAV); null = nicht konfiguriert, Dateien gelten dann als „nicht geprüft“ */
  scanner: MalwareScanner | null;
  /** Live-Anmeldung je Anbieter (Werbeplattformen, Kalender) – nur mit vollständigen Zugängen */
  connectors: Partial<Record<'meta_ads' | 'google_ads' | 'google_calendar' | 'microsoft_calendar', LiveConnector>>;
  /** Meta Graph API (Seiten-Token, Deautorisierung); nur mit App-Zugängen */
  metaGraph?: MetaGraph;
  /** WhatsApp Embedded Signup (Tech Provider); nur mit App-Zugängen und Signup-Konfiguration */
  whatsappSignup?: WhatsAppSignup;
  /** Meta Conversions API (Schlüssel je Kunde aus dem Events Manager, unabhängig von der OKUN-App) */
  metaCapi: MetaConversionsApi;
  /** Kundenlisten (nur mit Werbe-Einwilligung): live über die Meta-Verbindung, sonst Testmodus */
  customerLists: { meta: { live?: MetaCustomerLists; sandbox: SandboxCustomerLists } };
}

export function createExternalAdapters(config: AppConfig): ExternalAdapters {
  const sandboxScenarios = new Map<string, SandboxAdsScenario>();
  // Tests: gemeinsamer Prozessspeicher; Entwicklung: dateibasiert (übersteht Neustarts des Workers)
  const world = config.isTest ? sandboxAdsWorld : new SandboxAdsWorld(resolveFromRoot('var/sandbox/ads-world.json'));
  const scenarioOf = (ctx: AdsConnectionContext) => sandboxScenarios.get(ctx.connectionId) ?? {};
  const payments: PaymentsProvider =
    config.PAYMENTS_PROVIDER === 'stripe' && config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET && config.STRIPE_PRICE_SUBSCRIPTION && config.STRIPE_PRICE_PERFORMANCE
      ? new StripePayments({
          secretKey: config.STRIPE_SECRET_KEY,
          webhookSecret: config.STRIPE_WEBHOOK_SECRET,
          priceSubscription: config.STRIPE_PRICE_SUBSCRIPTION,
          pricePerformance: config.STRIPE_PRICE_PERFORMANCE,
          meterEventName: config.STRIPE_METER_EVENT_NAME,
          automaticTax: config.STRIPE_AUTOMATIC_TAX === 'enabled',
        })
      : new SandboxPayments(config.STRIPE_WEBHOOK_SECRET ?? 'sandbox-webhook-secret');
  const metaGraph =
    config.META_APP_ID && config.META_APP_SECRET && config.META_GRAPH_VERSION
      ? new MetaGraph({ appId: config.META_APP_ID, appSecret: config.META_APP_SECRET, version: config.META_GRAPH_VERSION, graphBase: config.META_GRAPH_BASE_URL, dialogBase: config.META_DIALOG_BASE_URL })
      : undefined;
  const googleAds =
    config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET
      ? new GoogleAdsApi({ clientId: config.GOOGLE_OAUTH_CLIENT_ID, clientSecret: config.GOOGLE_OAUTH_CLIENT_SECRET, version: config.GOOGLE_ADS_API_VERSION, apiBase: config.GOOGLE_ADS_API_BASE_URL, authUrl: config.GOOGLE_OAUTH_AUTH_URL, tokenUrl: config.GOOGLE_OAUTH_TOKEN_URL })
      : undefined;
  // Google Kalender nutzt denselben OAuth-Client wie Google Ads (eigene Berechtigungen, eigener Refresh-Token)
  const googleCalendar =
    config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET
      ? new GoogleCalendarApi(new GoogleOAuth({ clientId: config.GOOGLE_OAUTH_CLIENT_ID, clientSecret: config.GOOGLE_OAUTH_CLIENT_SECRET, authUrl: config.GOOGLE_OAUTH_AUTH_URL, tokenUrl: config.GOOGLE_OAUTH_TOKEN_URL }), { apiBase: config.GOOGLE_CALENDAR_API_BASE_URL })
      : undefined;
  // Outlook-Kalender über Microsoft Graph (Entra-App von OKUN, delegierte Berechtigungen)
  const msCalendar =
    config.MICROSOFT_CLIENT_ID && config.MICROSOFT_CLIENT_SECRET
      ? new MicrosoftGraphCalendar(new MicrosoftOAuth({ clientId: config.MICROSOFT_CLIENT_ID, clientSecret: config.MICROSOFT_CLIENT_SECRET, tenant: config.MICROSOFT_TENANT, authBase: config.MICROSOFT_AUTH_BASE_URL }), { graphBase: config.MICROSOFT_GRAPH_BASE_URL })
      : undefined;
  const connectors: ExternalAdapters['connectors'] = {};
  if (metaGraph && config.META_LOGIN_CONFIG_ID) connectors.meta_ads = new MetaConnector(metaGraph, config.META_LOGIN_CONFIG_ID);
  if (googleAds) connectors.google_ads = new GoogleConnector(googleAds);
  if (googleCalendar) connectors.google_calendar = new GoogleCalendarConnector(googleCalendar);
  if (msCalendar) connectors.microsoft_calendar = new MicrosoftCalendarConnector(msCalendar);
  return {
    metaCapi: new MetaConversionsApi({ graphVersion: config.META_GRAPH_VERSION ?? 'v27.0', graphBase: config.META_GRAPH_BASE_URL }),
    customerLists: { meta: { ...(metaGraph ? { live: new MetaCustomerLists(metaGraph) } : {}), sandbox: new SandboxCustomerLists() } },
    connectors,
    ...(metaGraph ? { metaGraph } : {}),
    ...(metaGraph && config.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID ? { whatsappSignup: new WhatsAppSignup(metaGraph) } : {}),
    ads: {
      // Live-Publisher nur mit vollständigen App-Zugängen; ob ein Kunde live veröffentlichen darf, steuert zusätzlich
      // das Feature-Flag live_publishing_<plattform> (stufenweise Freischaltung im Superadmin, SA29).
      meta: { ...(metaGraph ? { live: new MetaAdsPublisher(metaGraph) } : {}), sandbox: new SandboxAdsPublisher('meta', scenarioOf, world) },
      google: { ...(googleAds ? { live: new GoogleAdsPublisher(googleAds) } : {}), sandbox: new SandboxAdsPublisher('google', scenarioOf, world) },
    },
    ...(metaGraph ? { metaLeads: new MetaGraphLeadRetrieval(metaGraph) } : {}),
    payments,
    whatsapp: {
      ...(config.META_APP_ID && config.META_GRAPH_VERSION ? { live: new WhatsAppCloudApi(config.META_GRAPH_VERSION, { appSecret: config.META_APP_SECRET, graphBase: config.META_GRAPH_BASE_URL }) } : {}),
      sandbox: new SandboxWhatsApp(),
    },
    calendar: { live: { ...(googleCalendar ? { google_calendar: new GoogleCalendarProvider(googleCalendar) } : {}), ...(msCalendar ? { microsoft_calendar: new MicrosoftCalendarProvider(msCalendar) } : {}) }, sandbox: new SandboxCalendar() },
    crm: { live: {}, sandbox: new SandboxCrm() },
    domains: config.CLOUDFLARE_API_TOKEN && config.CLOUDFLARE_ZONE_ID ? new CloudflareDomains(config.CLOUDFLARE_API_TOKEN, config.CLOUDFLARE_ZONE_ID) : new SandboxDomains(),
    sandboxScenarios,
    scanner: config.MALWARE_SCANNER === 'clamav' && config.CLAMAV_HOST ? createClamavScanner({ host: config.CLAMAV_HOST, port: config.CLAMAV_PORT }) : null,
  };
}
