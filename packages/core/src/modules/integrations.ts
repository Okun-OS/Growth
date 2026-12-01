/**
 * Integrationscenter (I01–I40): Bibliothek, Verbindungen, Ressourcen, Protokoll.
 * - Live-Verbindungen nur über offizielle Autorisierung und nur, wenn der Adapter produktiv konfiguriert
 *   ist („nur produktiv freigegebene Adapter als verfügbar anzeigen“, I09).
 * - Testverbindungen nutzen ausschließlich Sandbox-Adapter, sind überall als Testmodus gekennzeichnet
 *   und in Produktion standardmäßig deaktiviert.
 * - Zugangsdaten werden verschlüsselt gespeichert und nie ausgegeben (I38).
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { campaignPlatforms, campaigns, integrationConnections, integrationLogs, integrationResources, type Tx } from '@okun/db';
import { INTEGRATION_PROVIDERS, type IntegrationProvider } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { AppError, notFound, precondition } from '../errors.js';
import type { AppConfig } from '../config.js';
import { createOauthState, liveConnectorFor, oauthRedirectUri } from './live-connect.js';

export type IntegrationCategory = 'ads' | 'communication' | 'crm' | 'calendar' | 'tracking' | 'automation';

interface CatalogEntry {
  provider: IntegrationProvider;
  name: string;
  category: IntegrationCategory;
  description: string;
  dataTypes: string[];
  /** Für Live-Betrieb benötigte Zugänge (docs/ZUGAENGE.md) */
  requirement: string;
  /** Live-Adapter in diesem Build vorhanden (unabhängig von Zugängen) */
  liveAdapter: boolean;
  /** Testadapter vorhanden */
  sandboxAdapter: boolean;
  core: boolean;
  /** Verbindungsweg: offizielle Autorisierung oder über API-Schlüssel und Webhooks (I23, I33, I34) */
  connectVia?: 'oauth' | 'webhooks';
  /** Synchronisierte Datenarten (Anzeige in den Details, I11) */
  syncScope?: string[];
}

export const INTEGRATION_CATALOG: CatalogEntry[] = [
  { provider: 'meta_ads', name: 'Meta Ads', category: 'ads', description: 'Facebook- und Instagram-Kampagnen, Leadformulare, Insights.', dataTypes: ['Kampagnen', 'Anzeigen', 'Leads', 'Kennzahlen'], requirement: 'Meta-App mit Facebook Login for Business (Konfigurations-ID), Advanced Access für ads_management, leads_retrieval, pages_manage_ads, Business-Verifizierung', liveAdapter: true, sandboxAdapter: true, core: true , syncScope: ['Kampagnen & Anzeigen', 'Leads (Instant Forms)', 'Performance-Daten', 'Kosten & Budget'] },
  { provider: 'google_ads', name: 'Google Ads', category: 'ads', description: 'Such- und Performance-Kampagnen, Leadformulare, Kennzahlen.', dataTypes: ['Kampagnen', 'Anzeigen', 'Leads', 'Kennzahlen'], requirement: 'Google-Cloud-Projekt mit Google Ads API (Zugriffsstufe Explorer oder höher), OAuth-Client mit bestätigtem Zustimmungsbildschirm', liveAdapter: true, sandboxAdapter: true, core: true , syncScope: ['Kampagnen & Anzeigen', 'Leads (Lead-Formulare)', 'Performance-Daten', 'Kosten & Budget'] },
  { provider: 'whatsapp', name: 'WhatsApp Business', category: 'communication', description: 'Cloud API mit Embedded Signup für den KI-Setter.', dataTypes: ['Nachrichten', 'Vorlagen', 'Zustellstatus'], requirement: 'Meta-App mit WhatsApp-Produkt als Tech Provider (Unternehmensverifizierung, App-Prüfung für whatsapp_business_management und whatsapp_business_messaging), Embedded-Signup-Konfiguration (WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID)', liveAdapter: true, sandboxAdapter: true, core: true , syncScope: ['Vorlagenstatus', 'Nachrichten & Zustellstatus (Webhooks)'] },
  { provider: 'okun_crm', name: 'OKUN CRM', category: 'crm', description: 'Eigenes CRM von OKUN.', dataTypes: ['Kontakte', 'Deals', 'Status'], requirement: 'API-Vertrag des OKUN CRM (Endpunkte, Authentifizierung)', liveAdapter: false, sandboxAdapter: true, core: false , syncScope: ['Kontakte', 'Deals & Status'] },
  { provider: 'hubspot', name: 'HubSpot', category: 'crm', description: 'Kontakte und Deals synchronisieren.', dataTypes: ['Kontakte', 'Deals', 'Status'], requirement: 'HubSpot-App (OAuth) mit CRM-Scopes', liveAdapter: false, sandboxAdapter: true, core: false , syncScope: ['Kontakte', 'Deals & Status'] },
  { provider: 'pipedrive', name: 'Pipedrive', category: 'crm', description: 'Personen und Deals synchronisieren.', dataTypes: ['Personen', 'Deals', 'Status'], requirement: 'Pipedrive-App (OAuth)', liveAdapter: false, sandboxAdapter: true, core: false , syncScope: ['Personen', 'Deals & Status'] },
  { provider: 'salesforce', name: 'Salesforce', category: 'crm', description: 'Geplanter Adapter.', dataTypes: ['Leads', 'Opportunities'], requirement: 'Connected App, Adapter noch nicht umgesetzt', liveAdapter: false, sandboxAdapter: false, core: false },
  { provider: 'google_calendar', name: 'Google Kalender', category: 'calendar', description: 'Verfügbarkeiten prüfen und Termine buchen.', dataTypes: ['Verfügbarkeit', 'Termine'], requirement: 'Google-OAuth-Client von OKUN (wie bei Google Ads) mit den Berechtigungen calendar.readonly und calendar.events im bestätigten Zustimmungsbildschirm', liveAdapter: true, sandboxAdapter: true, core: false , syncScope: ['Verfügbarkeit', 'Termine'] },
  { provider: 'microsoft_calendar', name: 'Outlook-Kalender', category: 'calendar', description: 'Verfügbarkeiten prüfen und Termine buchen.', dataTypes: ['Verfügbarkeit', 'Termine'], requirement: 'Microsoft-Entra-App von OKUN mit den delegierten Berechtigungen Calendars.ReadWrite, User.Read und offline_access', liveAdapter: true, sandboxAdapter: true, core: false , syncScope: ['Verfügbarkeit', 'Termine'] },
  { provider: 'calcom', name: 'Cal.com', category: 'calendar', description: 'Buchungsseiten und Termine.', dataTypes: ['Verfügbarkeit', 'Termine'], requirement: 'Cal.com-API-Schlüssel bzw. OAuth', liveAdapter: false, sandboxAdapter: true, core: false , syncScope: ['Verfügbarkeit', 'Termine'] },
  { provider: 'gtm', name: 'Google Tag Manager', category: 'tracking', description: 'Tags auf eigenen Seiten verwalten.', dataTypes: ['Tags', 'Ereignisse'], requirement: 'Konzept zur Einwilligung und Tag-Konfiguration', liveAdapter: false, sandboxAdapter: false, core: false },
  { provider: 'ga4', name: 'Google Analytics 4', category: 'tracking', description: 'Ereignisse und Conversions messen.', dataTypes: ['Ereignisse', 'Conversions'], requirement: 'GA4-Property und Measurement-Protocol-Schlüssel', liveAdapter: false, sandboxAdapter: false, core: false },
  { provider: 'make', name: 'Make', category: 'automation', description: 'Freigegebene Ereignisse per Webhook an Szenarien senden, Leads per API anlegen.', dataTypes: ['Ereignisse', 'Leads'], requirement: 'Webhook-URL aus Make und ggf. API-Schlüssel (unter API & Webhooks)', liveAdapter: false, sandboxAdapter: false, core: false, connectVia: 'webhooks', syncScope: ['Ereignisse: Lead angelegt/aktualisiert, Termin gebucht/geändert'] },
  { provider: 'zapier', name: 'Zapier', category: 'automation', description: 'Freigegebene Ereignisse per Webhook an Zaps senden, Leads per API anlegen.', dataTypes: ['Ereignisse', 'Leads'], requirement: 'Webhook-URL aus Zapier und ggf. API-Schlüssel (unter API & Webhooks)', liveAdapter: false, sandboxAdapter: false, core: false, connectVia: 'webhooks', syncScope: ['Ereignisse: Lead angelegt/aktualisiert, Termin gebucht/geändert'] },
  { provider: 'custom_api', name: 'Weitere via API', category: 'automation', description: 'Individuelle Anbindung per REST-API und signierten Webhooks.', dataTypes: ['Leads', 'Kampagnen', 'Ereignisse'], requirement: 'API-Schlüssel mit passenden Rechten (unter API & Webhooks)', liveAdapter: false, sandboxAdapter: false, core: false, connectVia: 'webhooks', syncScope: ['Leads lesen/anlegen/aktualisieren', 'Kampagnen lesen', 'Webhook-Ereignisse'] },
];

/** Darf OKUN Growth die Verbindung für diese Funktion nutzen? (I04/I37; Standard: ja) */
export function connectionUsageAllowed(conn: { settings: Record<string, unknown> | null }, key: string): boolean {
  const usage = (conn.settings?.usage ?? {}) as Record<string, boolean>;
  return usage[key] !== false;
}

const CATALOG_BY_PROVIDER = new Map(INTEGRATION_CATALOG.map((c) => [c.provider, c]));

/** Live-Verfügbarkeit hängt von Adapter UND hinterlegten Zugängen ab. */
export function liveConfigured(config: AppConfig, provider: IntegrationProvider): boolean {
  const entry = CATALOG_BY_PROVIDER.get(provider);
  if (!entry?.liveAdapter) return false;
  if (provider === 'meta_ads') return Boolean(config.META_APP_ID && config.META_APP_SECRET && config.META_GRAPH_VERSION && config.META_LOGIN_CONFIG_ID);
  if (provider === 'google_ads') return Boolean(config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET);
  if (provider === 'whatsapp') return Boolean(config.META_APP_ID && config.META_APP_SECRET && config.META_GRAPH_VERSION && config.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID);
  if (provider === 'google_calendar') return Boolean(config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET);
  if (provider === 'microsoft_calendar') return Boolean(config.MICROSOFT_CLIENT_ID && config.MICROSOFT_CLIENT_SECRET);
  return false;
}

export async function integrationOverview(tx: Tx, config: AppConfig) {
  const conns = await tx.select().from(integrationConnections).where(ne(integrationConnections.status, 'disconnected')).orderBy(desc(integrationConnections.createdAt));
  const resources = conns.length
    ? await tx.select().from(integrationResources).where(inArray(integrationResources.connectionId, conns.map((c) => c.id)))
    : [];
  const library = INTEGRATION_CATALOG.map((entry) => {
    const own = conns.filter((c) => c.provider === entry.provider);
    const disturbed = own.some((c) => c.status === 'error' || c.status === 'expired');
    const connected = own.some((c) => c.status === 'connected');
    const live = liveConfigured(config, entry.provider);
    const state: 'connected' | 'disturbed' | 'available' | 'unavailable' = disturbed ? 'disturbed' : connected ? 'connected' : live || entry.connectVia === 'webhooks' || (entry.sandboxAdapter && config.sandboxConnections) ? 'available' : 'unavailable';
    return {
      provider: entry.provider,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      dataTypes: entry.dataTypes,
      requirement: entry.requirement,
      core: entry.core,
      liveAvailable: live,
      sandboxAvailable: entry.sandboxAdapter && config.sandboxConnections,
      state,
      connections: own.map((c) => ({
        id: c.id,
        mode: c.mode,
        status: c.status,
        accountLabel: c.accountLabel,
        connectedAt: c.connectedAt?.toISOString() ?? null,
        lastSuccessAt: c.lastSuccessAt?.toISOString() ?? null,
        lastError: c.lastError,
        scopes: c.scopes,
        resources: resources
          .filter((r) => r.connectionId === c.id)
          .map((r) => ({ id: r.id, type: r.resourceType, name: r.name, externalId: r.externalId, currency: r.currency, paymentStatus: r.paymentStatus, verificationStatus: r.verificationStatus, permissionsOk: Boolean(r.permissionsOk), selected: Boolean(r.selected) })),
      })),
    };
  });
  return {
    counts: {
      connected: library.filter((l) => l.state === 'connected').length,
      available: library.filter((l) => l.state === 'available').length,
      disturbed: library.filter((l) => l.state === 'disturbed').length,
      unavailable: library.filter((l) => l.state === 'unavailable').length,
    },
    sandboxConnectionsEnabled: config.sandboxConnections,
    library,
  };
}

export async function integrationLog(tx: Tx, connectionId?: string) {
  return tx
    .select()
    .from(integrationLogs)
    .where(connectionId ? eq(integrationLogs.connectionId, connectionId) : undefined)
    .orderBy(desc(integrationLogs.createdAt))
    .limit(100);
}

interface SandboxResource {
  resourceType: 'meta_ad_account' | 'meta_page' | 'google_customer' | 'waba' | 'wa_phone_number' | 'calendar' | 'crm_pipeline';
  externalId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  capabilities: Record<string, boolean | string>;
  paymentStatus: 'ok' | 'missing' | 'failed' | 'unknown';
  verificationStatus: 'verified' | 'pending' | 'missing' | 'unknown';
}

/** Ressourcen eines Test-Werbekontos (I17/I18): eindeutig als Test benannt, keine echten IDs. */
function sandboxResources(provider: IntegrationProvider): SandboxResource[] {
  const suffix = randomUUID().slice(0, 6);
  switch (provider) {
    case 'meta_ads':
      return [
        { resourceType: 'meta_ad_account' as const, externalId: `act_sbx_${suffix}`, name: 'Test-Werbekonto (Meta)', currency: 'EUR', timezone: 'Europe/Berlin', capabilities: { leadAds: true, instantForms: true }, paymentStatus: 'ok' as const, verificationStatus: 'verified' as const },
        { resourceType: 'meta_page' as const, externalId: `page_sbx_${suffix}`, name: 'Test-Seite', currency: null, timezone: null, capabilities: {}, paymentStatus: 'unknown' as const, verificationStatus: 'verified' as const },
      ];
    case 'google_ads':
      return [{ resourceType: 'google_customer' as const, externalId: `sbx-${suffix}`, name: 'Test-Kundenkonto (Google Ads)', currency: 'EUR', timezone: 'Europe/Berlin', capabilities: { leadFormAssets: true, search: true, pmax: true }, paymentStatus: 'ok' as const, verificationStatus: 'verified' as const }];
    case 'whatsapp':
      return [
        { resourceType: 'waba' as const, externalId: `waba_sbx_${suffix}`, name: 'Test-WhatsApp-Business-Konto', currency: null, timezone: null, capabilities: {}, paymentStatus: 'unknown' as const, verificationStatus: 'verified' as const },
        { resourceType: 'wa_phone_number' as const, externalId: `wa_sbx_${suffix}`, name: 'Testnummer (keine Zustellung)', currency: null, timezone: null, capabilities: {}, paymentStatus: 'unknown' as const, verificationStatus: 'verified' as const },
      ];
    case 'google_calendar':
    case 'microsoft_calendar':
    case 'calcom':
      return [{ resourceType: 'calendar' as const, externalId: `cal_sbx_${suffix}`, name: 'Testkalender', currency: null, timezone: 'Europe/Berlin', capabilities: {}, paymentStatus: 'unknown' as const, verificationStatus: 'verified' as const }];
    case 'okun_crm':
    case 'hubspot':
    case 'pipedrive':
      return [{ resourceType: 'crm_pipeline' as const, externalId: `pipe_sbx_${suffix}`, name: 'Test-Pipeline', currency: 'EUR', timezone: null, capabilities: {}, paymentStatus: 'unknown' as const, verificationStatus: 'verified' as const }];
    default:
      return [];
  }
}

export const connectSandbox = defineAction({
  name: 'integration.connectSandbox',
  title: 'Testverbindung herstellen',
  description: 'Stellt eine klar gekennzeichnete Testverbindung (Sandbox-Adapter) her, um Abläufe ohne echte externe Konten zu prüfen. Keine echten Veröffentlichungen, Nachrichten oder Kosten.',
  input: z.object({ provider: z.enum(INTEGRATION_PROVIDERS) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    if (!ctx.deps.config.sandboxConnections) throw precondition('Testverbindungen sind in dieser Umgebung deaktiviert.');
    const entry = CATALOG_BY_PROVIDER.get(input.provider);
    if (!entry?.sandboxAdapter) throw new AppError('not_configured', `Für ${entry?.name ?? input.provider} gibt es in diesem Build keinen Testadapter.`);
    const [existing] = await ctx.tx
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.provider, input.provider), eq(integrationConnections.mode, 'sandbox'), eq(integrationConnections.status, 'connected')));
    if (existing) throw precondition('Für diesen Anbieter besteht bereits eine Testverbindung.');
    const [conn] = await ctx.tx
      .insert(integrationConnections)
      .values({ tenantId: ctx.tenantId, provider: input.provider, mode: 'sandbox', status: 'connected', accountLabel: `Testverbindung ${entry.name}`, scopes: ['sandbox'], connectedBy: ctx.actor.userId, connectedAt: new Date(), lastSuccessAt: new Date() })
      .returning();
    const res = sandboxResources(input.provider);
    if (res.length) {
      await ctx.tx.insert(integrationResources).values(res.map((r, i) => ({ tenantId: ctx.tenantId, connectionId: conn!.id, ...r, selected: i === 0 ? 1 : 0, permissionsOk: 1 })));
    }
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: conn!.id, provider: input.provider, level: 'info', action: 'connect', status: 'success', message: 'Testverbindung hergestellt (Sandbox-Adapter, keine echten Konten)', actorType: 'user' });
    return { data: { connectionId: conn!.id }, summary: `Testverbindung für ${entry.name} hergestellt – Testmodus, keine echten Konten`, object: { type: 'integration_connection', id: conn!.id, linkPath: `/settings/integrations?provider=${input.provider}` } };
  },
});

export const startLiveConnect = defineAction({
  name: 'integration.startLiveConnect',
  title: 'Live-Verbindung starten',
  description: 'Startet die offizielle Autorisierung beim Anbieter (OAuth). Liefert die Anmeldeadresse; die Rückleitung schließt die Verbindung ab.',
  input: z.object({ provider: z.enum(INTEGRATION_PROVIDERS) }),
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const entry = CATALOG_BY_PROVIDER.get(input.provider);
    // WhatsApp: Anmeldung im Meta-Fenster (Embedded Signup) auf einer eigenen Seite mit signiertem Status
    if (input.provider === 'whatsapp' && entry && liveConfigured(ctx.deps.config, 'whatsapp') && ctx.deps.external.whatsappSignup && ctx.actor.userId) {
      const state = createOauthState(ctx.deps, { tenantId: ctx.tenantId, userId: ctx.actor.userId, provider: 'whatsapp' });
      await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, provider: 'whatsapp', level: 'info', action: 'connect_start', status: 'info', message: 'Anmeldung bei WhatsApp (Meta) gestartet', actorType: 'user' });
      return { data: { url: `/api/integrations/whatsapp/signup?state=${encodeURIComponent(state)}` }, summary: 'Weiter zur Anmeldung bei WhatsApp' };
    }
    const connector = liveConfigured(ctx.deps.config, input.provider) ? liveConnectorFor(ctx.deps, input.provider) : null;
    if (!entry || !connector || !ctx.actor.userId) {
      throw new AppError('not_configured', `Die Live-Anbindung für ${entry?.name ?? input.provider} ist noch nicht verfügbar. Benötigt: ${entry?.requirement ?? 'Adapter und Zugänge'}.`);
    }
    const state = createOauthState(ctx.deps, { tenantId: ctx.tenantId, userId: ctx.actor.userId, provider: connector.provider });
    const url = connector.authorizeUrl({ redirectUri: oauthRedirectUri(ctx.deps, connector.provider), state });
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, provider: input.provider, level: 'info', action: 'connect_start', status: 'info', message: `Anmeldung bei ${entry.name} gestartet`, actorType: 'user' });
    return { data: { url }, summary: `Weiter zur Anmeldung bei ${entry.name}` };
  },
});

export const testConnection = defineAction({
  name: 'integration.test',
  title: 'Verbindung testen',
  description: 'Prüft eine bestehende Verbindung (Rechte, Ressourcen, Erreichbarkeit) und protokolliert das Ergebnis.',
  input: z.object({ connectionId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [conn] = await ctx.tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId));
    if (!conn) throw notFound('Verbindung');
    const resources = await ctx.tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn.id));
    const problems: string[] = [];
    if (conn.status !== 'connected') problems.push(`Status: ${conn.status}`);
    if (conn.tokenExpiresAt && conn.tokenExpiresAt < new Date()) problems.push('Autorisierung abgelaufen');
    if (['meta_ads', 'google_ads'].includes(conn.provider) && !resources.some((r) => r.permissionsOk)) problems.push('Kein Werbekonto mit ausreichenden Rechten');
    if (conn.mode === 'live' && !liveConfigured(ctx.deps.config, conn.provider)) problems.push('Live-Adapter nicht konfiguriert');
    const ok = problems.length === 0;
    await ctx.tx.update(integrationConnections).set(ok ? { lastSuccessAt: new Date(), lastError: null } : { lastError: { code: 'test_failed', message: problems.join('; '), at: new Date().toISOString() } }).where(eq(integrationConnections.id, conn.id));
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: conn.id, provider: conn.provider, level: ok ? 'info' : 'warn', action: 'test', status: ok ? 'success' : 'failure', message: ok ? `Test erfolgreich${conn.mode === 'sandbox' ? ' (Testmodus)' : ''}` : problems.join('; '), actorType: ctx.actor.type === 'ai' ? 'ai' : 'user' });
    return { data: { ok, problems, mode: conn.mode }, summary: ok ? `Verbindung funktioniert${conn.mode === 'sandbox' ? ' (Testmodus)' : ''}` : `Verbindung mit Problemen: ${problems.join('; ')}` };
  },
});

export const disconnectIntegration = defineAction({
  name: 'integration.disconnect',
  title: 'Verbindung trennen',
  description: 'Trennt eine Verbindung. Neue Aktionen über diese Verbindung sind danach nicht mehr möglich; bereits laufende externe Anzeigen werden dadurch nicht gestoppt.',
  input: z.object({ connectionId: z.uuid(), confirm: z.literal(true) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [conn] = await ctx.tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId));
    if (!conn) throw notFound('Verbindung');
    const affected = await ctx.tx
      .select({ id: campaigns.id, name: campaigns.name, status: campaignPlatforms.status })
      .from(campaignPlatforms)
      .innerJoin(campaigns, eq(campaigns.id, campaignPlatforms.campaignId))
      .where(eq(campaignPlatforms.connectionId, conn.id));
    // Live-Zugriff beim Anbieter widerrufen, soweit möglich (Google); Fehler dabei verhindern das Trennen nicht
    const connector = conn.mode === 'live' && conn.credentialsEncrypted ? liveConnectorFor(ctx.deps, conn.provider) : null;
    if (connector?.revoke) {
      try {
        await connector.revoke(JSON.parse(ctx.deps.crypto.decrypt(conn.credentialsEncrypted!)) as Record<string, string>);
      } catch {
        // Widerruf ist Zusatzschutz; die Zugangsdaten werden in jedem Fall gelöscht
      }
    }
    // WhatsApp live: Webhook-Abo der App am WhatsApp-Business-Konto beenden (best effort)
    if (conn.provider === 'whatsapp' && conn.mode === 'live' && conn.credentialsEncrypted && ctx.deps.external.whatsappSignup) {
      try {
        const creds = JSON.parse(ctx.deps.crypto.decrypt(conn.credentialsEncrypted)) as { accessToken?: string };
        const [waba] = await ctx.tx.select({ id: integrationResources.externalId }).from(integrationResources).where(and(eq(integrationResources.connectionId, conn.id), eq(integrationResources.resourceType, 'waba'))).limit(1);
        if (creds.accessToken && waba) await ctx.deps.external.whatsappSignup.unsubscribe(creds.accessToken, waba.id);
      } catch {
        // Abmeldung beim Anbieter ist Zusatzschutz; die Zugangsdaten werden in jedem Fall gelöscht
      }
    }
    await ctx.tx.update(integrationConnections).set({ status: 'disconnected', disconnectedAt: new Date(), credentialsEncrypted: null }).where(eq(integrationConnections.id, conn.id));
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: conn.id, provider: conn.provider, level: 'warn', action: 'disconnect', status: 'info', message: `Verbindung getrennt; betroffene Kampagnen: ${affected.length}`, actorType: 'user' });
    const live = affected.filter((a) => a.status === 'active');
    return {
      data: { affected },
      summary: `Verbindung getrennt${live.length ? ` – ${live.length} Kampagne(n) laufen extern weiter und müssen ggf. direkt beim Anbieter pausiert werden` : ''}`,
    };
  },
});

export async function adAccountsFor(tx: Tx, platform: 'meta' | 'google') {
  const provider = platform === 'meta' ? 'meta_ads' : 'google_ads';
  const type = platform === 'meta' ? 'meta_ad_account' : 'google_customer';
  return tx
    .select({ connectionId: integrationConnections.id, mode: integrationConnections.mode, resourceId: integrationResources.id, name: integrationResources.name, externalId: integrationResources.externalId, paymentStatus: integrationResources.paymentStatus, permissionsOk: integrationResources.permissionsOk })
    .from(integrationResources)
    .innerJoin(integrationConnections, eq(integrationConnections.id, integrationResources.connectionId))
    .where(and(eq(integrationConnections.provider, provider), eq(integrationConnections.status, 'connected'), eq(integrationResources.resourceType, type)));
}

export const integrationActions = [connectSandbox, startLiveConnect, testConnection, disconnectIntegration];
