/**
 * Google Ads API (REST, v26): Anmeldung per OAuth 2.0 (Offline-Zugriff, Refresh-Token), Konten inkl. Verwaltungskonten,
 * Suchkampagnen mit responsiven Suchanzeigen, Keywords und Lead-Formular-Asset, Status, Kennzahlen, Budget und Laufzeit.
 *
 * - Seit dem 09.09.2026 gibt es keinen Developer Token mehr; der API-Zugang (Test/Explorer/Basic/Standard) hängt am
 *   Google-Cloud-Projekt des OAuth-Clients.
 * - Zugriffs-Token werden aus dem Refresh-Token erzeugt und kurz im Speicher gehalten (nie gespeichert).
 * - Kampagne, Budget und Orte entstehen atomar in einem Aufruf (googleAds:mutate mit temporären IDs).
 * - Objekte tragen die Idempotenz-Kennung im Namen; nach Zeitüberschreitung wird darüber abgeglichen.
 */
import { createHash } from 'node:crypto';
import { ExternalServiceError } from '../types.js';
import type { DiscoveredResource, LiveConnectResult, LiveConnector } from './connectors.js';
import type { AdsConnectionContext, AdsPublisher, CampaignTarget, PlatformMetricRow, PlatformStatusSnapshot, PreflightIssue, PublishStepSpec } from './types.js';

export const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';

export interface GoogleAdsOptions {
  clientId: string;
  clientSecret: string;
  /** z. B. v26 */
  version: string;
  /** Nur Tests: abweichende Basis-URLs */
  apiBase?: string;
  authUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
}

interface GoogleAdsErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: { '@type'?: string; errors?: { errorCode?: Record<string, string>; message?: string }[]; requestId?: string }[];
  };
}

/** Wiederholbare gRPC-Status laut Google-Fehlerleitfaden */
const RETRYABLE = new Set(['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'INTERNAL', 'UNKNOWN', 'ABORTED', 'RESOURCE_EXHAUSTED']);

export const digits = (id: string) => id.replace(/\D/g, '');
const idOf = (resourceName: string) => resourceName.split('/').pop()!.split('~').pop()!;
/** Werte in GAQL-Zeichenketten maskieren */
const gaqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export class GoogleAdsApi {
  private readonly tokens = new Map<string, { token: string; exp: number }>();
  constructor(readonly o: GoogleAdsOptions) {}

  // ------------------------------------------------------------ OAuth

  authorizeUrl(input: { redirectUri: string; state: string }) {
    const u = new URL(this.o.authUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', this.o.clientId);
    u.searchParams.set('redirect_uri', input.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', GOOGLE_ADS_SCOPE);
    // Offline-Zugriff mit erneuter Zustimmung, damit Google sicher einen Refresh-Token ausstellt
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('include_granted_scopes', 'true');
    u.searchParams.set('state', input.state);
    return u.toString();
  }

  private async tokenRequest(params: Record<string, string>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch(this.o.tokenUrl ?? 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, ...params }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ExternalServiceError('google', 'network', (err as Error).name === 'AbortError' ? 'Zeitüberschreitung bei Google' : 'Google nicht erreichbar', true);
    } finally {
      clearTimeout(timer);
    }
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
    if (!res.ok || body.error) {
      // invalid_grant: Code abgelaufen bzw. Zugriff entzogen → neu anmelden
      const invalid = body.error === 'invalid_grant';
      throw new ExternalServiceError('google', invalid ? 'token_invalid' : `oauth_${body.error ?? res.status}`, body.error_description || body.error || `HTTP ${res.status}`, res.status >= 500, false, res.status);
    }
    return body;
  }

  async exchangeCode(input: { code: string; redirectUri: string }) {
    const r = await this.tokenRequest({ code: input.code, redirect_uri: input.redirectUri, grant_type: 'authorization_code' });
    if (!r.refresh_token) throw new ExternalServiceError('google', 'refresh_token_missing', 'Google hat keinen dauerhaften Zugriff erteilt. Bitte erneut anmelden und den Zugriff auf Google Ads bestätigen.', false);
    const scopes = (r.scope ?? '').split(' ').filter(Boolean);
    if (scopes.length && !scopes.includes(GOOGLE_ADS_SCOPE)) throw new ExternalServiceError('google', 'permission', 'Der Zugriff auf Google Ads wurde bei der Anmeldung nicht erteilt.', false);
    return { refreshToken: r.refresh_token, accessToken: r.access_token ?? null, expiresIn: r.expires_in ?? 3600, scopes };
  }

  /** Kurzlebiger Zugriffs-Token aus dem Refresh-Token (zwischengespeichert bis kurz vor Ablauf) */
  async accessToken(refreshToken: string, force = false): Promise<string> {
    const key = createHash('sha256').update(refreshToken).digest('hex');
    const hit = this.tokens.get(key);
    if (!force && hit && hit.exp > Date.now() + 60_000) return hit.token;
    const r = await this.tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    if (!r.access_token) throw new ExternalServiceError('google', 'token_invalid', 'Google hat keinen Zugriffs-Token geliefert.', false);
    this.tokens.set(key, { token: r.access_token, exp: Date.now() + (r.expires_in ?? 3600) * 1000 });
    return r.access_token;
  }

  async revoke(refreshToken: string) {
    const u = new URL((this.o.tokenUrl ?? 'https://oauth2.googleapis.com/token').replace(/\/token$/, '/revoke'));
    u.searchParams.set('token', refreshToken);
    await fetch(u, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } }).catch(() => null);
    this.tokens.delete(createHash('sha256').update(refreshToken).digest('hex'));
  }

  // ------------------------------------------------------------ REST

  async request<T>(method: 'GET' | 'POST', path: string, refreshToken: string, body?: unknown, opts: { loginCustomerId?: string | null; retried?: boolean } = {}): Promise<T> {
    const token = await this.accessToken(refreshToken, Boolean(opts.retried));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 60_000);
    let res: Response;
    try {
      res = await fetch(`${(this.o.apiBase ?? 'https://googleads.googleapis.com').replace(/\/$/, '')}/${this.o.version}/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts.loginCustomerId ? { 'login-customer-id': digits(opts.loginCustomerId) } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError';
      throw new ExternalServiceError('google', aborted ? 'timeout' : 'network', aborted ? 'Zeitüberschreitung bei Google Ads' : 'Google Ads nicht erreichbar', true, aborted && method === 'POST');
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) return json as T;
    // Abgelaufener Zugriffs-Token: einmal mit neuem Token wiederholen
    if (res.status === 401 && !opts.retried) return this.request<T>(method, path, refreshToken, body, { ...opts, retried: true });
    throw googleAdsError(res.status, json as GoogleAdsErrorBody | null);
  }

  /** GAQL-Abfrage über alle Seiten (je Seite 10.000 Zeilen) */
  async search<T = Record<string, any>>(customerId: string, query: string, refreshToken: string, loginCustomerId?: string | null, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const r = await this.request<{ results?: T[]; nextPageToken?: string }>('POST', `customers/${digits(customerId)}/googleAds:search`, refreshToken, { query, ...(pageToken ? { pageToken } : {}) }, { loginCustomerId });
      out.push(...(r.results ?? []));
      pageToken = r.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  mutate<T = { results?: { resourceName?: string }[]; partialFailureError?: unknown }>(customerId: string, collection: string, operations: unknown[], refreshToken: string, loginCustomerId?: string | null, partialFailure = false) {
    return this.request<T>('POST', `customers/${digits(customerId)}/${collection}:mutate`, refreshToken, { operations, ...(partialFailure ? { partialFailure: true } : {}) }, { loginCustomerId });
  }

  async listAccessibleCustomers(refreshToken: string): Promise<string[]> {
    const r = await this.request<{ resourceNames?: string[] }>('GET', 'customers:listAccessibleCustomers', refreshToken);
    return (r.resourceNames ?? []).map(idOf);
  }

  async suggestGeo(names: string[], refreshToken: string) {
    const r = await this.request<{ geoTargetConstantSuggestions?: { searchTerm?: string; geoTargetConstant?: { resourceName: string; name?: string; canonicalName?: string; countryCode?: string; targetType?: string; status?: string } }[] }>(
      'POST',
      'geoTargetConstants:suggest',
      refreshToken,
      { locale: 'de', locationNames: { names } },
    );
    return r.geoTargetConstantSuggestions ?? [];
  }
}

/** Google-Ads-Fehler (GoogleAdsFailure) → ExternalServiceError mit verständlicher Meldung */
export function googleAdsError(httpStatus: number, body: GoogleAdsErrorBody | null): ExternalServiceError {
  const e = body?.error;
  const failure = e?.details?.find((d) => (d['@type'] ?? '').includes('GoogleAdsFailure'));
  const first = failure?.errors?.[0];
  const [kind, value] = Object.entries(first?.errorCode ?? {})[0] ?? [];
  const message = (first?.message || e?.message || `HTTP ${httpStatus}`).slice(0, 500);
  const status = e?.status ?? '';
  if (httpStatus === 401 || status === 'UNAUTHENTICATED') return new ExternalServiceError('google', 'token_invalid', `Google-Anmeldung abgelaufen oder entzogen: ${message}`, false, false, httpStatus);
  if (kind === 'authorizationError' || httpStatus === 403) return new ExternalServiceError('google', 'permission', message, false, false, httpStatus);
  if (kind === 'quotaError' || httpStatus === 429) return new ExternalServiceError('google', 'rate_limited', message, true, false, httpStatus);
  if (value === 'LEAD_FORM_MISSING_AGREEMENT') {
    return new ExternalServiceError('google', 'lead_form_terms', 'Die Nutzungsbedingungen für Lead-Formulare sind im Google-Ads-Konto noch nicht akzeptiert. Bitte einmal in Google Ads unter „Assets › Lead-Formulare“ zustimmen.', false, false, httpStatus);
  }
  return new ExternalServiceError('google', value ? `${kind}.${value}` : `http_${httpStatus}`, message, RETRYABLE.has(status) || httpStatus >= 500, false, httpStatus);
}

// ---------------------------------------------------------------- Anmeldung und Konten

export class GoogleConnector implements LiveConnector {
  readonly provider = 'google_ads' as const;
  constructor(private readonly api: GoogleAdsApi) {}

  authorizeUrl(input: { redirectUri: string; state: string }) {
    return this.api.authorizeUrl(input);
  }

  async complete(input: { code: string; redirectUri: string }): Promise<LiveConnectResult> {
    const t = await this.api.exchangeCode(input);
    return this.discover(t.refreshToken, t.scopes);
  }

  async refresh(credentials: Record<string, string>): Promise<LiveConnectResult> {
    if (!credentials.refreshToken) throw new ExternalServiceError('google', 'token_missing', 'Keine Google-Zugangsdaten gespeichert – bitte erneut anmelden.', false);
    return this.discover(credentials.refreshToken, [GOOGLE_ADS_SCOPE]);
  }

  async revoke(credentials: Record<string, string>) {
    if (credentials.refreshToken) await this.api.revoke(credentials.refreshToken);
  }

  /** Zugängliche Konten; Verwaltungskonten (MCC) werden in ihre Kundenkonten aufgelöst (login-customer-id) */
  private async discover(refreshToken: string, scopes: string[]): Promise<LiveConnectResult> {
    const ids = (await this.api.listAccessibleCustomers(refreshToken)).slice(0, 50);
    const found = new Map<string, DiscoveredResource>();
    const warnings: string[] = [];
    const add = (r: DiscoveredResource, viaManager: boolean) => {
      const existing = found.get(r.externalId);
      // Direkter Zugriff hat Vorrang vor dem Zugriff über ein Verwaltungskonto
      if (!existing || (existing.capabilities.loginCustomerId && !viaManager)) found.set(r.externalId, r);
    };
    for (const id of ids) {
      let row: { customer?: { id?: string; descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean; testAccount?: boolean; status?: string } } | undefined;
      try {
        [row] = await this.api.search(id, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account, customer.status FROM customer', refreshToken);
      } catch (err) {
        if (err instanceof ExternalServiceError && err.code === 'token_invalid') throw err;
        continue; // z. B. gekündigtes Konto ohne Lesezugriff
      }
      const c = row?.customer;
      if (!c) continue;
      if (c.manager) {
        const clients = await this.api
          .search<{ customerClient?: { id?: string; descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean; testAccount?: boolean; status?: string; level?: string } }>(
            id,
            "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.test_account, customer_client.status, customer_client.level FROM customer_client WHERE customer_client.level <= 1 AND customer_client.manager = false AND customer_client.status = 'ENABLED'",
            refreshToken,
            id,
          )
          .catch(() => []);
        for (const cl of clients.slice(0, 200)) {
          const x = cl.customerClient;
          if (!x?.id) continue;
          add(await this.account(refreshToken, { id: x.id, name: x.descriptiveName, currency: x.currencyCode, timezone: x.timeZone, test: x.testAccount, status: x.status }, id), true);
        }
        continue;
      }
      add(await this.account(refreshToken, { id: c.id ?? id, name: c.descriptiveName, currency: c.currencyCode, timezone: c.timeZone, test: c.testAccount, status: c.status }, null), false);
    }
    const resources = [...found.values()];
    if (!resources.length) warnings.push('Es wurde kein Google-Ads-Konto gefunden, in dem Kampagnen angelegt werden können. Bitte mit einem Google-Konto anmelden, das Zugriff auf ein Google-Ads-Konto hat.');
    if (resources.some((r) => r.capabilities.testAccount === true)) warnings.push('Mindestens ein Testkonto verbunden – Testkonten spielen keine Anzeigen aus.');
    if (resources.some((r) => r.paymentStatus === 'missing')) warnings.push('Für mindestens ein Google-Ads-Konto ist keine bestätigte Zahlungsmethode eingerichtet.');
    return {
      credentials: { refreshToken },
      accountLabel: resources.length === 1 ? `Google Ads – ${resources[0]!.name}` : `Google Ads – ${resources.length} Konten`,
      externalAccountId: null,
      scopes,
      tokenExpiresAt: null,
      resources,
      warnings,
    };
  }

  private async account(refreshToken: string, a: { id: string; name?: string; currency?: string; timezone?: string; test?: boolean; status?: string }, managerId: string | null): Promise<DiscoveredResource> {
    const id = digits(a.id);
    let paymentStatus: DiscoveredResource['paymentStatus'] = 'unknown';
    try {
      const setups = await this.api.search<{ billingSetup?: { status?: string } }>(id, 'SELECT billing_setup.status FROM billing_setup', refreshToken, managerId);
      paymentStatus = setups.some((s) => s.billingSetup?.status === 'APPROVED') ? 'ok' : setups.length ? 'unknown' : 'missing';
    } catch {
      paymentStatus = 'unknown';
    }
    return {
      resourceType: 'google_customer',
      externalId: id,
      name: a.name?.trim() || `Konto ${id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3')}`,
      currency: a.currency ?? null,
      timezone: a.timezone ?? null,
      capabilities: { ...(managerId ? { loginCustomerId: digits(managerId) } : {}), testAccount: Boolean(a.test), status: a.status ?? 'UNKNOWN' },
      paymentStatus,
      verificationStatus: 'unknown',
      permissionsOk: !a.status || a.status === 'ENABLED',
    };
  }
}

// ---------------------------------------------------------------- Veröffentlichung

type Status = PlatformStatusSnapshot['campaignStatus'];
type Budget = { type: 'daily' | 'total'; amountCents: number; start?: string | null; end?: string | null };

interface FormLike {
  steps: { kind: string; title: string; description?: string; questions: { type: string; label: string; contactField?: string; options?: { label: string }[] }[] }[];
  endings: { key: string; title: string; text: string }[];
  settings: { privacyUrl: string };
}

const GOOGLE_FIELD: Record<string, string> = {
  full_name: 'FULL_NAME',
  first_name: 'FIRST_NAME',
  last_name: 'LAST_NAME',
  email: 'EMAIL',
  phone: 'PHONE_NUMBER',
  company: 'COMPANY_NAME',
  job_title: 'JOB_TITLE',
  city: 'CITY',
  zip: 'POSTAL_CODE',
};

/** Länder für Kurzschreibweisen (Geo-Ziel-Konstanten laut Google-Liste) */
const REGION_ALIASES: Record<string, string[]> = {
  dach: ['geoTargetConstants/2276', 'geoTargetConstants/2040', 'geoTargetConstants/2756'],
  'd-a-ch': ['geoTargetConstants/2276', 'geoTargetConstants/2040', 'geoTargetConstants/2756'],
  bundesweit: ['geoTargetConstants/2276'],
  deutschlandweit: ['geoTargetConstants/2276'],
  'ganz deutschland': ['geoTargetConstants/2276'],
};

export function withGoogleLabel(name: string, label: string) {
  return `${name.trim().slice(0, 200) || 'OKUN Growth'} [${label}]`;
}

/** Datum in der Zeitzone des Kontos im von Google dokumentierten Format */
const dateTime = (date: string, time: string) => `${date} ${time}`;

export class GoogleAdsPublisher implements AdsPublisher {
  readonly platform = 'google' as const;
  readonly mode = 'live' as const;
  private readonly geoCache = new Map<string, { at: number; value: string[] }>();
  constructor(private readonly api: GoogleAdsApi) {}

  private token(ctx: AdsConnectionContext) {
    if (!ctx.refreshToken) throw new ExternalServiceError('google', 'token_missing', 'Keine gültige Google-Anmeldung – bitte Google Ads im Integrationscenter erneut verbinden.', false);
    return ctx.refreshToken;
  }
  private cid(ctx: AdsConnectionContext) {
    return digits(ctx.adAccountId);
  }
  private search<T = Record<string, any>>(ctx: AdsConnectionContext, query: string) {
    return this.api.search<T>(this.cid(ctx), query, this.token(ctx), ctx.loginCustomerId ?? null);
  }
  private mutate(ctx: AdsConnectionContext, collection: string, operations: unknown[], partialFailure = false) {
    return this.api.mutate(this.cid(ctx), collection, operations, this.token(ctx), ctx.loginCustomerId ?? null, partialFailure);
  }

  /** Regionen → Geo-Ziel-Konstanten; nicht zuordenbare Angaben werden gemeldet, nie geraten */
  async resolveGeo(ctx: AdsConnectionContext, regions: string[]): Promise<{ constants: string[]; unresolved: string[] }> {
    const constants = new Set<string>();
    const unresolved: string[] = [];
    const open: string[] = [];
    for (const raw of regions.map((r) => r.trim()).filter(Boolean)) {
      const alias = REGION_ALIASES[raw.toLowerCase()];
      const hit = this.geoCache.get(raw.toLowerCase());
      if (alias) alias.forEach((c) => constants.add(c));
      else if (hit && Date.now() - hit.at < 24 * 3600_000) hit.value.length ? hit.value.forEach((c) => constants.add(c)) : unresolved.push(raw);
      else open.push(raw);
    }
    if (open.length) {
      const suggestions = await this.api.suggestGeo(open.slice(0, 25), this.token(ctx));
      for (const name of open) {
        const own = suggestions.filter((s) => (s.searchTerm ?? '').toLowerCase() === name.toLowerCase() && s.geoTargetConstant?.status !== 'REMOVAL_PLANNED');
        const best = own.find((s) => s.geoTargetConstant?.name?.toLowerCase() === name.toLowerCase()) ?? own[0];
        const rn = best?.geoTargetConstant?.resourceName;
        this.geoCache.set(name.toLowerCase(), { at: Date.now(), value: rn ? [rn] : [] });
        if (rn) constants.add(rn);
        else unresolved.push(name);
      }
    }
    return { constants: [...constants], unresolved };
  }

  private async hasConversionTracking(ctx: AdsConnectionContext) {
    const rows = await this.search(ctx, "SELECT conversion_action.id FROM conversion_action WHERE conversion_action.status = 'ENABLED' AND conversion_action.include_in_conversions_metric = TRUE LIMIT 1").catch(() => []);
    return rows.length > 0;
  }

  async preflight(ctx: AdsConnectionContext, steps: PublishStepSpec[]): Promise<PreflightIssue[]> {
    const fix = '/settings/integrations?provider=google_ads';
    if (!ctx.refreshToken) return [{ code: 'google_token', severity: 'blocker', message: 'Google: Die Verbindung hat keine gültige Anmeldung. Bitte Google Ads im Integrationscenter erneut verbinden.', fixPath: fix }];
    const issues: PreflightIssue[] = [];
    try {
      const [row] = await this.search<{ customer?: { currencyCode?: string; status?: string; descriptiveName?: string; testAccount?: boolean } }>(ctx, 'SELECT customer.currency_code, customer.status, customer.descriptive_name, customer.test_account FROM customer');
      const c = row?.customer;
      if (c?.status && c.status !== 'ENABLED') issues.push({ code: 'google_account_status', severity: 'blocker', message: `Google: Das Konto „${c.descriptiveName ?? ctx.adAccountId}“ ist nicht aktiv (${c.status}).`, fixPath: fix });
      if (c?.currencyCode && c.currencyCode !== 'EUR') issues.push({ code: 'google_currency', severity: 'blocker', message: `Google: Das Konto rechnet in ${c.currencyCode} ab; OKUN Growth plant Budgets in EUR. Bitte ein EUR-Konto auswählen.`, fixPath: fix });
      if (c?.testAccount) issues.push({ code: 'google_test_account', severity: 'warning', message: 'Google: Testkonto – die Kampagne wird angelegt, aber nicht ausgespielt.' });
      // Seit April 2026 blockiert Google Änderungen, solange Kampagnen ohne Angabe zur politischen Werbung (EU) existieren
      const missing = await this.search<{ campaign?: { name?: string } }>(ctx, 'SELECT campaign.name FROM campaign WHERE campaign.missing_eu_political_advertising_declaration = TRUE LIMIT 5');
      if (missing.length) issues.push({ code: 'google_eu_declaration', severity: 'blocker', message: `Google: Im Konto gibt es Kampagnen ohne Angabe zur politischen Werbung in der EU (${missing.map((m) => m.campaign?.name).filter(Boolean).join(', ')}). Bitte diese Angabe in Google Ads nachtragen – solange blockiert Google neue Kampagnen.`, fixPath: fix });
    } catch (err) {
      const e = err instanceof ExternalServiceError ? err : null;
      if (e?.code === 'token_invalid') return [{ code: 'google_token', severity: 'blocker', message: 'Google: Die Anmeldung ist abgelaufen oder wurde entzogen. Bitte Google Ads erneut verbinden.', fixPath: fix }];
      if (e?.code === 'permission') return [{ code: 'google_permission', severity: 'blocker', message: `Google: Keine Berechtigung für dieses Konto (${e.message}).`, fixPath: fix }];
      issues.push({ code: 'google_unreachable', severity: 'warning', message: `Google: Das Konto konnte gerade nicht geprüft werden (${(err as Error).message}).` });
    }
    const campaign = steps.find((s) => s.kind === 'campaign');
    if (campaign) {
      const p = campaign.payload as { geo?: string[]; budget?: Budget; destination?: string };
      if (p.budget?.type === 'total' && !p.budget.end) issues.push({ code: 'google_total_end', severity: 'blocker', message: 'Google: Ein Gesamtbudget braucht ein Enddatum.' });
      if (!p.geo?.length) issues.push({ code: 'google_geo', severity: 'blocker', message: 'Google: Bitte mindestens eine Region (z. B. Deutschland oder eine Stadt) angeben.' });
      else {
        try {
          const { unresolved } = await this.resolveGeo(ctx, p.geo);
          if (unresolved.length) issues.push({ code: 'google_geo', severity: 'blocker', message: `Google: Region(en) nicht eindeutig zuzuordnen: ${unresolved.join(', ')}. Bitte Land, Bundesland oder Stadt angeben.` });
        } catch {
          // Ortssuche nicht erreichbar → bei der Veröffentlichung erneut
        }
      }
      if (p.destination !== 'lead_form' && !(await this.hasConversionTracking(ctx))) {
        issues.push({ code: 'google_no_conversions', severity: 'warning', message: 'Google: Im Konto ist kein Conversion-Tracking aktiv – die Kampagne optimiert auf Klicks („Klicks maximieren“).' });
      }
      issues.push({ code: 'google_eu_political', severity: 'warning', message: 'Google: Mit der Veröffentlichung erklärst du gegenüber Google, dass die Kampagne keine politische Werbung in der EU enthält.' });
    }
    for (const ad of steps.filter((s) => s.kind === 'responsive_search_ad')) {
      const url = (ad.payload as { finalUrl?: string | null }).finalUrl;
      if (!url || !/^https?:\/\//.test(url)) issues.push({ code: 'google_final_url', severity: 'blocker', message: 'Google: Suchanzeigen brauchen eine Ziel-URL (Website oder Landingpage) – auch mit Lead-Formular.' });
    }
    const form = steps.find((s) => s.kind === 'lead_form_asset');
    if (form) {
      const p = form.payload as { definition?: FormLike; webhookConfigured?: boolean };
      if (!ctx.leadWebhook) issues.push({ code: 'google_lead_webhook', severity: 'blocker', message: 'Google: Der Empfang von Lead-Formular-Leads ist nicht konfiguriert (Webhook-Schlüssel).' });
      issues.push(...googleFormIssues(p.definition ?? null));
    }
    return issues;
  }

  async executeStep(ctx: AdsConnectionContext, step: PublishStepSpec, refs: Record<string, string>): Promise<{ externalId: string }> {
    const cid = this.cid(ctx);
    const p = step.payload as Record<string, unknown>;
    const need = (key: string) => {
      const v = refs[key];
      if (!v) throw new ExternalServiceError('google', 'missing_dependency', `Interner Ablauffehler: Schritt „${key}“ fehlt.`, false);
      return v;
    };
    switch (step.kind) {
      case 'campaign': {
        const budget = p.budget as Budget;
        const { constants, unresolved } = await this.resolveGeo(ctx, (p.geo as string[]) ?? []);
        if (unresolved.length || !constants.length) throw new ExternalServiceError('google', 'geo_unresolved', `Region(en) nicht zuzuordnen: ${unresolved.join(', ') || 'keine angegeben'}.`, false);
        const conversions = p.destination === 'lead_form' || (await this.hasConversionTracking(ctx));
        const today = new Date().toISOString().slice(0, 10);
        const micros = String(budget.amountCents * 10_000);
        const budgetRn = `customers/${cid}/campaignBudgets/-1`;
        const campaignRn = `customers/${cid}/campaigns/-2`;
        const r = await this.api.request<{ mutateOperationResponses?: { campaignResult?: { resourceName?: string } }[] }>(
          'POST',
          `customers/${cid}/googleAds:mutate`,
          this.token(ctx),
          {
            mutateOperations: [
              {
                campaignBudgetOperation: {
                  create: { resourceName: budgetRn, name: withGoogleLabel(String(p.name ?? ''), `${step.idempotencyLabel}-budget`), deliveryMethod: 'STANDARD', explicitlyShared: false, ...(budget.type === 'total' ? { period: 'CUSTOM_PERIOD', totalAmountMicros: micros } : { period: 'DAILY', amountMicros: micros }) },
                },
              },
              {
                campaignOperation: {
                  create: {
                    resourceName: campaignRn,
                    name: withGoogleLabel(String(p.name ?? ''), step.idempotencyLabel),
                    advertisingChannelType: 'SEARCH',
                    status: 'PAUSED',
                    campaignBudget: budgetRn,
                    ...(conversions ? { maximizeConversions: {} } : { targetSpend: {} }),
                    networkSettings: { targetGoogleSearch: true, targetSearchNetwork: true, targetContentNetwork: false, targetPartnerSearchNetwork: false },
                    geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE' },
                    containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
                    ...(budget.start && budget.start > today ? { startDateTime: dateTime(budget.start, '00:00:00') } : {}),
                    ...(budget.end ? { endDateTime: dateTime(budget.end, '23:59:59') } : {}),
                  },
                },
              },
              ...constants.map((geo) => ({ campaignCriterionOperation: { create: { campaign: campaignRn, location: { geoTargetConstant: geo } } } })),
            ],
          },
          { loginCustomerId: ctx.loginCustomerId },
        );
        const rn = r.mutateOperationResponses?.find((x) => x.campaignResult?.resourceName)?.campaignResult?.resourceName;
        if (!rn) throw new ExternalServiceError('google', 'campaign_missing', 'Google hat keine Kampagne zurückgemeldet.', true, true);
        return { externalId: rn };
      }
      case 'ad_group': {
        const r = await this.mutate(ctx, 'adGroups', [{ create: { name: withGoogleLabel(String(p.name ?? ''), step.idempotencyLabel), campaign: need('campaign'), type: 'SEARCH_STANDARD', status: 'ENABLED' } }]);
        return { externalId: r.results![0]!.resourceName! };
      }
      case 'keywords': {
        const adGroup = need('ad_group');
        const kws = ((p.keywords as { text: string; match: string }[]) ?? []).map((k) => ({ create: { adGroup, status: 'ENABLED', keyword: { text: k.text, matchType: k.match.toUpperCase() } } }));
        const negs = ((p.negativeKeywords as string[]) ?? []).map((text) => ({ create: { adGroup, negative: true, keyword: { text, matchType: 'BROAD' } } }));
        const ops = [...kws, ...negs];
        if (!ops.length) throw new ExternalServiceError('google', 'keywords_missing', 'Für die Suchanzeige fehlen Keywords.', false);
        const r = await this.mutate(ctx, 'adGroupCriteria', ops, true);
        const created = (r.results ?? []).map((x) => x.resourceName).filter((x): x is string => Boolean(x));
        const errors = partialErrors(r.partialFailureError);
        // Bereits vorhandene Keywords (Wiederholung) sind kein Fehler
        const real = errors.filter((e) => !/DUPLICATE|ALREADY_EXISTS/i.test(e));
        if (real.length) throw new ExternalServiceError('google', 'keywords_rejected', `Google hat Keywords abgelehnt: ${real.slice(0, 3).join('; ')}`.slice(0, 500), false);
        return { externalId: created[0] ?? `${adGroup}/keywords` };
      }
      case 'responsive_search_ad': {
        const headlines = ((p.headlines as string[]) ?? []).map((t) => t.trim()).filter(Boolean);
        const descriptions = ((p.descriptions as string[]) ?? []).map((t) => t.trim()).filter(Boolean);
        const url = p.finalUrl ? String(p.finalUrl) : null;
        if (!url) throw new ExternalServiceError('google', 'final_url_missing', 'Für die Suchanzeige fehlt die Ziel-URL.', false);
        const r = await this.mutate(ctx, 'adGroupAds', [
          { create: { adGroup: need('ad_group'), status: 'ENABLED', ad: { finalUrls: [url], responsiveSearchAd: { headlines: headlines.map((text) => ({ text })), descriptions: descriptions.map((text) => ({ text })) } } } },
        ]);
        return { externalId: r.results![0]!.resourceName! };
      }
      case 'lead_form_asset': {
        if (!ctx.leadWebhook) throw new ExternalServiceError('google', 'lead_webhook_missing', 'Der Empfang von Lead-Formular-Leads ist nicht konfiguriert.', false);
        const asset = googleLeadFormAsset((p.definition as FormLike) ?? null, { businessName: String(p.advertiserName ?? ''), cta: String(p.cta ?? 'SIGN_UP'), webhook: ctx.leadWebhook });
        const created = await this.mutate(ctx, 'assets', [{ create: { name: withGoogleLabel(String(p.name ?? 'Lead-Formular'), step.idempotencyLabel), leadFormAsset: asset } }]);
        const assetRn = created.results![0]!.resourceName!;
        await this.linkLeadForm(ctx, need('campaign'), assetRn);
        return { externalId: assetRn };
      }
      case 'activate': {
        const campaign = need('campaign');
        await this.mutate(ctx, 'campaigns', [{ update: { resourceName: campaign, status: 'ENABLED' }, updateMask: 'status' }]);
        return { externalId: campaign };
      }
      default:
        throw new ExternalServiceError('google', 'unsupported_step', `Schritt „${step.kind}“ gibt es bei Google nicht.`, false);
    }
  }

  /** Lead-Formular mit der Kampagne verknüpfen (eine Verknüpfung je Kampagne; Wiederholung ist unschädlich) */
  private async linkLeadForm(ctx: AdsConnectionContext, campaign: string, asset: string) {
    try {
      await this.mutate(ctx, 'campaignAssets', [{ create: { campaign, asset, fieldType: 'LEAD_FORM' } }]);
    } catch (err) {
      if (!(err instanceof ExternalServiceError) || !/DUPLICATE|ALREADY_EXISTS/i.test(`${err.code} ${err.message}`)) throw err;
    }
  }

  async findExisting(ctx: AdsConnectionContext, step: PublishStepSpec): Promise<string | null> {
    const like = gaqlString(`%${step.idempotencyLabel}%`);
    const exact = (name: string | undefined) => Boolean(name?.includes(`[${step.idempotencyLabel}]`));
    switch (step.kind) {
      case 'campaign': {
        const rows = await this.search<{ campaign?: { resourceName?: string; name?: string } }>(ctx, `SELECT campaign.resource_name, campaign.name FROM campaign WHERE campaign.name LIKE ${like} AND campaign.status != 'REMOVED'`);
        return rows.find((r) => exact(r.campaign?.name))?.campaign?.resourceName ?? null;
      }
      case 'ad_group': {
        const rows = await this.search<{ adGroup?: { resourceName?: string; name?: string } }>(ctx, `SELECT ad_group.resource_name, ad_group.name FROM ad_group WHERE ad_group.name LIKE ${like} AND ad_group.status != 'REMOVED'`);
        return rows.find((r) => exact(r.adGroup?.name))?.adGroup?.resourceName ?? null;
      }
      case 'lead_form_asset': {
        const rows = await this.search<{ asset?: { resourceName?: string; name?: string } }>(ctx, `SELECT asset.resource_name, asset.name FROM asset WHERE asset.type = 'LEAD_FORM' AND asset.name LIKE ${like}`);
        return rows.find((r) => exact(r.asset?.name))?.asset?.resourceName ?? null;
      }
      case 'responsive_search_ad': {
        // Anzeigen haben keinen eigenen Namen: Abgleich über die Anzeigentitel in der Anzeigengruppe dieser Kampagne
        const groupLabel = `${step.idempotencyLabel.split('-google-')[0]}-google-adgroup`;
        const rows = await this.search<{ adGroupAd?: { resourceName?: string; ad?: { responsiveSearchAd?: { headlines?: { text?: string }[] } } } }>(
          ctx,
          `SELECT ad_group_ad.resource_name, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE ad_group.name LIKE ${gaqlString(`%${groupLabel}%`)} AND ad_group_ad.status != 'REMOVED'`,
        );
        const want = ((step.payload as { headlines?: string[] }).headlines ?? []).map((h) => h.trim()).filter(Boolean).sort().join('|');
        return rows.find((r) => (r.adGroupAd?.ad?.responsiveSearchAd?.headlines ?? []).map((h) => h.text ?? '').sort().join('|') === want)?.adGroupAd?.resourceName ?? null;
      }
      default:
        // Keywords (Duplikate werden übersprungen) und Aktivierung sind wiederholbar
        return null;
    }
  }

  async setDelivery(ctx: AdsConnectionContext, externalId: string, level: 'campaign' | 'ad', state: 'active' | 'paused'): Promise<void> {
    const status = state === 'active' ? 'ENABLED' : 'PAUSED';
    await this.mutate(ctx, level === 'campaign' ? 'campaigns' : 'adGroupAds', [{ update: { resourceName: externalId, status }, updateMask: 'status' }]);
  }

  async fetchStatus(ctx: AdsConnectionContext, externalCampaignId: string, externalAdIds: string[]): Promise<PlatformStatusSnapshot> {
    const [row] = await this.search<{ campaign?: { status?: string; primaryStatus?: string; primaryStatusReasons?: string[]; servingStatus?: string } }>(
      ctx,
      `SELECT campaign.status, campaign.primary_status, campaign.primary_status_reasons, campaign.serving_status FROM campaign WHERE campaign.resource_name = ${gaqlString(externalCampaignId)}`,
    );
    const adRows = await this.search<{ adGroupAd?: { resourceName?: string; status?: string; policySummary?: { approvalStatus?: string; reviewStatus?: string; policyTopicEntries?: { topic?: string; type?: string }[] } } }>(
      ctx,
      `SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, ad_group_ad.policy_summary.policy_topic_entries FROM ad_group_ad WHERE campaign.resource_name = ${gaqlString(externalCampaignId)}`,
    );
    const ads: PlatformStatusSnapshot['ads'] = {};
    for (const r of adRows) {
      const a = r.adGroupAd;
      if (!a?.resourceName || (externalAdIds.length && !externalAdIds.includes(a.resourceName))) continue;
      const ps = a.policySummary ?? {};
      let status: Status = 'unknown';
      if (a.status === 'PAUSED' || a.status === 'REMOVED') status = 'paused';
      else if (ps.approvalStatus === 'DISAPPROVED') status = 'rejected';
      else if (ps.reviewStatus === 'REVIEW_IN_PROGRESS' || ps.reviewStatus === 'UNDER_APPEAL') status = 'in_review';
      else if (['APPROVED', 'APPROVED_LIMITED', 'AREA_OF_INTEREST_ONLY'].includes(ps.approvalStatus ?? '') || ps.reviewStatus === 'ELIGIBLE_MAY_SERVE' || ps.reviewStatus === 'REVIEWED') status = 'active';
      const topics = (ps.policyTopicEntries ?? []).map((t) => t.topic).filter(Boolean);
      ads[a.resourceName] = { status, reviewFeedback: status === 'rejected' && topics.length ? `Richtlinien: ${topics.join(', ')}` : null };
    }
    const c = row?.campaign ?? {};
    let status: Status = 'unknown';
    if (c.status === 'PAUSED' || c.status === 'REMOVED' || c.primaryStatus === 'ENDED' || c.servingStatus === 'ENDED') status = 'paused';
    else if (c.primaryStatus === 'NOT_ELIGIBLE' || c.primaryStatus === 'MISCONFIGURED' || c.servingStatus === 'SUSPENDED') status = 'error';
    else if (c.status === 'ENABLED') {
      const states = Object.values(ads).map((a) => a.status);
      status = states.includes('active') && c.primaryStatus !== 'PENDING' ? 'active' : states.includes('in_review') || c.primaryStatus === 'PENDING' ? 'in_review' : states.length && states.every((s) => s === 'rejected') ? 'rejected' : 'active';
    }
    const reasons = (c.primaryStatusReasons ?? []).join(', ');
    const detail = status === 'in_review' ? 'In Prüfung bei Google' : status === 'rejected' ? 'Von Google abgelehnt' : status === 'error' ? `Google meldet ein Problem${reasons ? `: ${reasons}` : ''}` : status === 'paused' ? 'Pausiert bzw. beendet' : status === 'active' ? 'Aktiv bei Google' : null;
    return { campaignStatus: status, detail, ads, checkedAt: new Date().toISOString() };
  }

  async fetchMetrics(ctx: AdsConnectionContext, externalCampaignId: string, from: string, to: string): Promise<PlatformMetricRow[]> {
    const rows = await this.search<{ segments?: { date?: string }; adGroupAd?: { resourceName?: string }; metrics?: { impressions?: string; clicks?: string; costMicros?: string; conversions?: number } }>(
      ctx,
      `SELECT segments.date, ad_group_ad.resource_name, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM ad_group_ad WHERE campaign.resource_name = ${gaqlString(externalCampaignId)} AND segments.date BETWEEN '${from}' AND '${to}'`,
    );
    return rows
      .filter((r) => r.segments?.date)
      .map((r) => ({
        date: r.segments!.date!,
        externalAdId: r.adGroupAd?.resourceName ?? null,
        impressions: Number(r.metrics?.impressions ?? 0),
        clicks: Number(r.metrics?.clicks ?? 0),
        spendCents: Math.round(Number(r.metrics?.costMicros ?? 0) / 10_000),
        leads: r.metrics?.conversions !== undefined ? Math.round(Number(r.metrics.conversions)) : 0,
      }));
  }

  async updateBudget(ctx: AdsConnectionContext, target: CampaignTarget, budget: { type: 'daily' | 'total'; amountCents: number }): Promise<void> {
    const [row] = await this.search<{ campaign?: { campaignBudget?: string } }>(ctx, `SELECT campaign.campaign_budget FROM campaign WHERE campaign.resource_name = ${gaqlString(target.externalCampaignId)}`);
    const rn = row?.campaign?.campaignBudget;
    if (!rn) throw new ExternalServiceError('google', 'budget_missing', 'Das Budget dieser Google-Kampagne ist nicht bekannt.', false);
    const micros = String(budget.amountCents * 10_000);
    await this.mutate(ctx, 'campaignBudgets', [budget.type === 'total' ? { update: { resourceName: rn, totalAmountMicros: micros }, updateMask: 'total_amount_micros' } : { update: { resourceName: rn, amountMicros: micros }, updateMask: 'amount_micros' }]);
  }

  async updateSchedule(ctx: AdsConnectionContext, target: CampaignTarget, schedule: { endDate: string | null }): Promise<void> {
    // Feld in der Maske, aber ohne Wert im Objekt → Enddatum entfernen (läuft unbefristet)
    await this.mutate(ctx, 'campaigns', [{ update: { resourceName: target.externalCampaignId, ...(schedule.endDate ? { endDateTime: dateTime(schedule.endDate, '23:59:59') } : {}) }, updateMask: 'end_date_time' }]);
  }
}

/** Fehlermeldungen aus partialFailureError (google.rpc.Status mit GoogleAdsFailure) */
function partialErrors(status: unknown): string[] {
  const details = (status as { details?: { errors?: { errorCode?: Record<string, string>; message?: string }[] }[] } | null)?.details ?? [];
  return details.flatMap((d) => (d.errors ?? []).map((e) => `${Object.values(e.errorCode ?? {})[0] ?? ''} ${e.message ?? ''}`.trim()));
}

/** Was ein OKUN-Formular als Google-Lead-Formular nicht abbilden kann */
export function googleFormIssues(def: FormLike | null): PreflightIssue[] {
  if (!def) return [{ code: 'google_form', severity: 'blocker', message: 'Google: Das Lead-Formular fehlt.' }];
  const issues: PreflightIssue[] = [];
  const questions = def.steps.flatMap((s) => s.questions);
  const custom = questions.filter((q) => q.type !== 'contact');
  if (!/^https:\/\//.test(def.settings.privacyUrl ?? '')) issues.push({ code: 'google_form_privacy', severity: 'blocker', message: 'Google: Lead-Formulare brauchen eine https-Datenschutz-URL.' });
  if (!questions.some((q) => q.type === 'contact' && ['email', 'phone'].includes(q.contactField ?? ''))) issues.push({ code: 'google_form_contact', severity: 'blocker', message: 'Google: Das Lead-Formular braucht mindestens E-Mail oder Telefon.' });
  if (custom.length > 5) issues.push({ code: 'google_form_questions', severity: 'blocker', message: 'Google: Höchstens 5 eigene Fragen je Lead-Formular.' });
  if (custom.some((q) => q.type === 'multi_choice')) issues.push({ code: 'google_form_multi', severity: 'blocker', message: 'Google: Lead-Formulare unterstützen keine Mehrfachauswahl.' });
  if (custom.some((q) => q.type === 'single_choice' && ((q.options?.length ?? 0) < 2 || (q.options?.length ?? 0) > 12))) issues.push({ code: 'google_form_options', severity: 'blocker', message: 'Google: Auswahlfragen brauchen 2 bis 12 Antworten.' });
  const intro = def.steps.find((s) => s.kind === 'intro');
  if (!intro?.description?.trim()) issues.push({ code: 'google_form_intro', severity: 'blocker', message: 'Google: Das Lead-Formular braucht eine Einleitung (Beschreibung, worum es geht).' });
  return issues;
}

/** OKUN-Formulardefinition → LeadFormAsset (Felder, eigene Fragen, Webhook-Zustellung) */
export function googleLeadFormAsset(def: FormLike | null, o: { businessName: string; cta: string; webhook: { url: string; secret: string } }) {
  if (!def) throw new ExternalServiceError('google', 'form_missing', 'Das Lead-Formular fehlt.', false);
  const intro = def.steps.find((s) => s.kind === 'intro');
  const questions = def.steps.flatMap((s) => s.questions);
  const fields: { inputType: string }[] = [];
  for (const q of questions.filter((x) => x.type === 'contact')) {
    const t = q.contactField ? GOOGLE_FIELD[q.contactField] : undefined;
    if (t && !fields.some((f) => f.inputType === t)) fields.push({ inputType: t });
  }
  const customQuestionFields = questions
    .filter((q) => q.type !== 'contact')
    .slice(0, 5)
    .map((q) => ({ customQuestionText: q.label.slice(0, 300), ...(q.type === 'single_choice' && q.options?.length ? { singleChoiceAnswers: { answers: q.options.map((o) => o.label.slice(0, 100)) } } : {}) }));
  const ending = def.endings.find((e) => e.key === 'default') ?? def.endings[0];
  const headline = (intro?.title || 'Jetzt anfragen').slice(0, 30);
  return {
    businessName: (o.businessName || 'Unternehmen').slice(0, 25),
    callToActionType: ['LEARN_MORE', 'GET_QUOTE', 'APPLY_NOW', 'SIGN_UP', 'CONTACT_US', 'SUBSCRIBE', 'DOWNLOAD', 'BOOK_NOW'].includes(o.cta) ? o.cta : 'SIGN_UP',
    callToActionDescription: headline,
    headline,
    description: (intro?.description ?? '').slice(0, 200),
    privacyPolicyUrl: def.settings.privacyUrl,
    fields,
    ...(customQuestionFields.length ? { customQuestionFields } : {}),
    ...(ending?.title ? { postSubmitHeadline: ending.title.slice(0, 30) } : {}),
    ...(ending?.text ? { postSubmitDescription: ending.text.slice(0, 200) } : {}),
    deliveryMethods: [{ webhook: { advertiserWebhookUrl: o.webhook.url, googleSecret: o.webhook.secret, payloadSchemaVersion: '3' } }],
  };
}
