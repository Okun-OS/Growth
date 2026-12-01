/**
 * Live-Verbindungen zu Werbeplattformen (I02, API01, API04): offizielle Autorisierung (OAuth) und Übernahme der
 * freigegebenen Konten. Der Core speichert die Zugangsdaten verschlüsselt und legt die Ressourcen an.
 */
import { ExternalServiceError } from '../types.js';
import { metaAccountPaymentStatus, type MetaGraph } from './meta-graph.js';

export interface DiscoveredResource {
  resourceType: 'meta_ad_account' | 'meta_page' | 'instagram_account' | 'google_customer' | 'waba' | 'wa_phone_number' | 'calendar';
  externalId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  capabilities: Record<string, boolean | string>;
  paymentStatus: 'ok' | 'missing' | 'failed' | 'unknown';
  verificationStatus: 'verified' | 'pending' | 'missing' | 'unknown';
  permissionsOk: boolean;
}

export interface LiveConnectResult {
  /** Wird verschlüsselt gespeichert (accessToken bzw. refreshToken) */
  credentials: Record<string, string>;
  accountLabel: string;
  externalAccountId: string | null;
  scopes: string[];
  tokenExpiresAt: Date | null;
  resources: DiscoveredResource[];
  /** Nicht kritische Hinweise (z. B. Lead-Webhook einer Seite nicht abonniert) */
  warnings: string[];
  /** Kennungen beim Anbieter, die keine Geheimnisse sind (z. B. Business-Portfolio für Deinstallations-Webhooks) */
  external?: Record<string, string>;
}

export interface LiveConnector {
  readonly provider: 'meta_ads' | 'google_ads' | 'google_calendar' | 'microsoft_calendar';
  authorizeUrl(input: { redirectUri: string; state: string }): string;
  complete(input: { code: string; redirectUri: string }): Promise<LiveConnectResult>;
  /** Konten mit gespeicherten Zugangsdaten neu einlesen (z. B. nach geänderten Freigaben beim Anbieter) */
  refresh(credentials: Record<string, string>): Promise<LiveConnectResult>;
  /** Zugriff beim Anbieter widerrufen, wenn die Verbindung in OKUN getrennt wird (falls der Anbieter das anbietet) */
  revoke?(credentials: Record<string, string>): Promise<void>;
}

/** Berechtigungen, ohne die Veröffentlichung bzw. Lead-Abruf nicht funktionieren */
export const META_REQUIRED_SCOPES = ['ads_management', 'pages_show_list', 'pages_manage_ads', 'leads_retrieval', 'pages_manage_metadata', 'business_management'];

export class MetaConnector implements LiveConnector {
  readonly provider = 'meta_ads' as const;
  constructor(
    private readonly graph: MetaGraph,
    private readonly configId: string,
  ) {}

  authorizeUrl(input: { redirectUri: string; state: string }) {
    return this.graph.authorizeUrl({ ...input, configId: this.configId });
  }

  async complete(input: { code: string; redirectUri: string }): Promise<LiveConnectResult> {
    const { accessToken, expiresAt } = await this.graph.exchangeCode(input);
    return this.discover(accessToken, expiresAt);
  }

  async refresh(credentials: Record<string, string>): Promise<LiveConnectResult> {
    if (!credentials.accessToken) throw new ExternalServiceError('meta', 'token_missing', 'Keine Meta-Zugangsdaten gespeichert – bitte erneut anmelden.', false);
    return this.discover(credentials.accessToken, null);
  }

  private async discover(accessToken: string, expiresAt: Date | null): Promise<LiveConnectResult> {
    const info = await this.graph.debugToken(accessToken).catch(() => null);
    if (info && !info.valid) throw new ExternalServiceError('meta', 'token_invalid', 'Der Meta-Zugriffsschlüssel ist ungültig oder wurde entzogen – bitte erneut anmelden.', false);
    const { me, accounts, pages, clientBusinessId } = await this.graph.discoverAssets(accessToken);
    const warnings: string[] = [];
    const scopes = info?.scopes ?? [];
    const missing = META_REQUIRED_SCOPES.filter((s) => scopes.length && !scopes.includes(s));
    if (missing.length) warnings.push(`Fehlende Berechtigungen: ${missing.join(', ')} – bitte bei der Anmeldung alle Berechtigungen bestätigen.`);
    const resources: DiscoveredResource[] = [];
    for (const a of accounts) {
      resources.push({
        resourceType: 'meta_ad_account',
        externalId: a.id.startsWith('act_') ? a.id : `act_${a.account_id}`,
        name: a.name || `Werbekonto ${a.account_id}`,
        currency: a.currency ?? null,
        timezone: a.timezone_name ?? null,
        capabilities: { accountStatus: String(a.account_status ?? ''), ...(a.business?.name ? { business: a.business.name } : {}) },
        paymentStatus: metaAccountPaymentStatus(a.account_status),
        verificationStatus: 'unknown',
        permissionsOk: a.account_status === 1,
      });
    }
    for (const p of pages) {
      const tasks = p.tasks ?? [];
      resources.push({
        resourceType: 'meta_page',
        externalId: p.id,
        name: p.name || `Seite ${p.id}`,
        currency: null,
        timezone: null,
        capabilities: { tasks: tasks.join(','), leadgenSubscribed: false },
        paymentStatus: 'unknown',
        verificationStatus: 'unknown',
        permissionsOk: tasks.length === 0 || tasks.includes('ADVERTISE') || tasks.includes('MANAGE'),
      });
      if (p.instagram_business_account?.id) {
        resources.push({
          resourceType: 'instagram_account',
          externalId: p.instagram_business_account.id,
          name: p.instagram_business_account.username ? `@${p.instagram_business_account.username}` : `Instagram ${p.instagram_business_account.id}`,
          currency: null,
          timezone: null,
          capabilities: { pageId: p.id },
          paymentStatus: 'unknown',
          verificationStatus: 'unknown',
          permissionsOk: true,
        });
      }
    }
    // Lead-Webhook je Seite abonnieren (sonst kommen Meta-Leads nicht automatisch an)
    for (const r of resources.filter((x) => x.resourceType === 'meta_page')) {
      try {
        const pageToken = pages.find((p) => p.id === r.externalId)?.access_token ?? (await this.graph.pageAccessToken(accessToken, r.externalId));
        await this.graph.subscribeLeadgen(pageToken, r.externalId);
        r.capabilities.leadgenSubscribed = true;
      } catch (err) {
        warnings.push(`Lead-Webhook für „${r.name}“ nicht abonniert: ${(err as Error).message}`);
      }
    }
    if (!accounts.length) warnings.push('Es wurde kein Werbekonto freigegeben. Bitte die Verbindung erneut herstellen und ein Werbekonto auswählen.');
    if (!pages.length) warnings.push('Es wurde keine Facebook-Seite freigegeben. Für Anzeigen und Lead-Formulare wird eine Seite benötigt.');
    return {
      credentials: { accessToken },
      accountLabel: me.name ? `Meta – ${me.name}` : 'Meta Business',
      externalAccountId: me.id,
      scopes,
      tokenExpiresAt: info?.expiresAt ?? expiresAt,
      resources,
      warnings,
      ...(clientBusinessId ? { external: { businessId: clientBusinessId } } : {}),
    };
  }
}
