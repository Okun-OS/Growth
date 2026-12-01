/**
 * Live-Verbindungen zu Meta und Google (I02, I05, API01, API04): Anmeldung beim Anbieter (OAuth), Übernahme der
 * freigegebenen Konten, verschlüsselte Zugangsdaten (I38), Auswahl von Werbekonto und Seite, Deautorisierung und
 * Datenlöschung durch den Anbieter.
 *
 * Ablauf: `integration.startLiveConnect` liefert die Anmeldeadresse mit signiertem, befristetem `state` (Unternehmen,
 * Person, Anbieter). Die Rückleitung (`/api/integrations/:provider/callback`) prüft `state` gegen die angemeldete
 * Sitzung und führt `integration.completeLiveConnect` über das Aktionsregister aus.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, ne, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { inboundWebhookEvents, integrationConnections, integrationLogs, integrationResources, withTenant, type Tx } from '@okun/db';
import { ExternalServiceError, parseSignedRequest, type LiveConnectResult } from '@okun/integrations';
import { defineAction, type ActionOutcome } from '../actions/framework.js';
import { AppError, notFound } from '../errors.js';
import type { CoreDeps } from '../deps.js';
import { writeAudit } from '../audit.js';
import { notify } from './notifications.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';

export const LIVE_PROVIDERS = ['meta_ads', 'google_ads', 'google_calendar', 'microsoft_calendar'] as const;
export type LiveProvider = (typeof LIVE_PROVIDERS)[number];
/** Anbieter mit signiertem Anmeldestatus (OAuth-Rückleitung bzw. WhatsApp Embedded Signup) */
export const STATE_PROVIDERS = [...LIVE_PROVIDERS, 'whatsapp'] as const;
export type StateProvider = (typeof STATE_PROVIDERS)[number];
const PROVIDER_NAME: Record<LiveProvider, string> = { meta_ads: 'Meta', google_ads: 'Google Ads', google_calendar: 'Google Kalender', microsoft_calendar: 'Outlook-Kalender' };
const STATE_TTL_SEC = 15 * 60;

export function oauthRedirectUri(deps: CoreDeps, provider: LiveProvider) {
  return `${deps.config.API_BASE_URL.replace(/\/$/, '')}/api/integrations/${provider}/callback`;
}

/** Signierter, befristeter state-Parameter (Schutz vor untergeschobenen Rückleitungen) */
export function createOauthState(deps: CoreDeps, input: { tenantId: string; userId: string; provider: StateProvider }) {
  const payload = Buffer.from(JSON.stringify({ t: input.tenantId, u: input.userId, p: input.provider, n: randomUUID() })).toString('base64url');
  return `${payload}.${deps.crypto.sign(`oauth:${payload}`, Math.floor(Date.now() / 1000) + STATE_TTL_SEC)}`;
}

export function readOauthState(deps: CoreDeps, state: string): { tenantId: string; userId: string; provider: StateProvider } | null {
  const [payload, exp, sig] = state.split('.');
  if (!payload || !exp || !sig || !deps.crypto.verifySignature(`oauth:${payload}`, `${exp}.${sig}`)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t?: string; u?: string; p?: string };
    if (!d.t || !d.u || !STATE_PROVIDERS.includes(d.p as StateProvider)) return null;
    return { tenantId: d.t, userId: d.u, provider: d.p as StateProvider };
  } catch {
    return null;
  }
}

export function liveConnectorFor(deps: CoreDeps, provider: string) {
  return LIVE_PROVIDERS.includes(provider as LiveProvider) ? (deps.external.connectors[provider as LiveProvider] ?? null) : null;
}

export type CompleteLiveConnectResult =
  | { ok: true; connectionId: string; adAccounts: number; pages: number; instagram: number; warnings: string[] }
  | { ok: false; reason: string; message: string };

const completeInput = z.object({ provider: z.enum(LIVE_PROVIDERS), code: z.string().min(4).max(4000) });

export const completeLiveConnect = defineAction<typeof completeInput, CompleteLiveConnectResult>({
  name: 'integration.completeLiveConnect',
  title: 'Live-Verbindung abschließen',
  description: 'Übernimmt nach der Anmeldung beim Anbieter die freigegebenen Konten und speichert die Zugangsdaten verschlüsselt.',
  input: completeInput,
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input): Promise<ActionOutcome<CompleteLiveConnectResult>> {
    const connector = liveConnectorFor(ctx.deps, input.provider);
    if (!connector) throw new AppError('not_configured', `Die Live-Anbindung für ${PROVIDER_NAME[input.provider]} ist noch nicht eingerichtet.`);
    let result: LiveConnectResult;
    try {
      result = await connector.complete({ code: input.code, redirectUri: oauthRedirectUri(ctx.deps, input.provider) });
    } catch (err) {
      if (!(err instanceof ExternalServiceError)) throw err;
      // Ablehnung bzw. Fehler beim Anbieter: im Protokoll sichtbar machen (die Transaktion bleibt bestehen)
      const message = `Anmeldung bei ${PROVIDER_NAME[input.provider]} fehlgeschlagen: ${err.message}`.slice(0, 1000);
      await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, provider: input.provider, level: 'error', action: 'connect', status: 'failure', message, actorType: 'user' });
      return { data: { ok: false, reason: err.code, message: err.message }, summary: message };
    }
    const applied = await applyConnectResult(ctx.tx, ctx.deps, ctx.tenantId, input.provider, result, { userId: ctx.actor.userId });
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'integration.live_connected', targetType: 'integration_connection', targetId: applied.connectionId, changes: { provider: input.provider, ...applied.counts, warnings: result.warnings.length } });
    return {
      data: { ok: true, connectionId: applied.connectionId, ...applied.counts, warnings: result.warnings },
      summary: `${PROVIDER_NAME[input.provider]} verbunden – ${applied.message.replace('Live-Verbindung hergestellt: ', '')}`,
      object: { type: 'integration_connection', id: applied.connectionId, linkPath: `/settings/integrations?provider=${input.provider}` },
    };
  },
});

/**
 * Ergebnis einer Anmeldung bzw. Aktualisierung übernehmen: eine Live-Verbindung je Anbieter, Zugangsdaten
 * verschlüsselt, Konten abgleichen (neue anlegen, entzogene entfernen), je Art genau eine Auswahl, Protokoll.
 */
export async function applyConnectResult(tx: Tx, deps: CoreDeps, tenantId: string, provider: StateProvider, result: LiveConnectResult, opts: { userId: string | null; refresh?: boolean }) {
  const now = new Date();
  const [existing] = await tx
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, provider), eq(integrationConnections.mode, 'live'), ne(integrationConnections.status, 'disconnected')))
    .limit(1);
  const values = {
    status: 'connected' as const,
    accountLabel: result.accountLabel.slice(0, 120),
    externalAccountId: result.externalAccountId,
    scopes: result.scopes,
    credentialsEncrypted: deps.crypto.encrypt(JSON.stringify(result.credentials)),
    tokenExpiresAt: result.tokenExpiresAt,
    lastSuccessAt: now,
    lastError: null,
    updatedAt: now,
    disconnectedAt: null,
    // Nicht geheime Kennungen beim Anbieter (Business-Portfolio) neben den Nutzungsrechten (I04) ablegen
    settings: { ...(existing?.settings ?? {}), ...(result.external ? { external: result.external } : {}) },
    ...(opts.refresh ? {} : { connectedBy: opts.userId, connectedAt: now }),
  };
  const [conn] = existing
    ? await tx.update(integrationConnections).set(values).where(eq(integrationConnections.id, existing.id)).returning()
    : await tx.insert(integrationConnections).values({ tenantId, provider, mode: 'live', ...values, connectedBy: opts.userId, connectedAt: now }).returning();
  for (const r of result.resources) {
    const row = { name: r.name.slice(0, 200), currency: r.currency, timezone: r.timezone, capabilities: r.capabilities, paymentStatus: r.paymentStatus, verificationStatus: r.verificationStatus, permissionsOk: r.permissionsOk ? 1 : 0, updatedAt: now };
    await tx
      .insert(integrationResources)
      .values({ tenantId, connectionId: conn!.id, resourceType: r.resourceType, externalId: r.externalId, ...row })
      .onConflictDoUpdate({ target: [integrationResources.connectionId, integrationResources.resourceType, integrationResources.externalId], set: row });
  }
  // Nicht mehr freigegebene Konten entfernen (Kampagnen behalten ihre externen IDs)
  const keep = result.resources.map((r) => `${r.resourceType}:${r.externalId}`);
  const current = await tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn!.id));
  const stale = current.filter((r) => !keep.includes(`${r.resourceType}:${r.externalId}`)).map((r) => r.id);
  if (stale.length) await tx.delete(integrationResources).where(inArray(integrationResources.id, stale));
  // Je Art genau eine Auswahl, falls noch nichts gewählt ist: Haupt-/Standardkalender bzw. die vom Anbieter zuerst
  // gelieferte nutzbare Ressource (Reihenfolge des Connectors – nicht die zufällige Reihenfolge der Datenbank)
  const fresh = await tx.select().from(integrationResources).where(eq(integrationResources.connectionId, conn!.id));
  const rank = (r: (typeof fresh)[number]) => {
    const i = result.resources.findIndex((x) => x.resourceType === r.resourceType && x.externalId === r.externalId);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  for (const type of [...new Set(fresh.map((r) => r.resourceType))]) {
    const ofType = fresh.filter((r) => r.resourceType === type).sort((a, b) => rank(a) - rank(b));
    if (ofType.some((r) => r.selected)) continue;
    const pick = ofType.find((r) => r.permissionsOk && (r.capabilities as { primary?: boolean }).primary) ?? ofType.find((r) => r.permissionsOk) ?? ofType[0];
    if (pick) await tx.update(integrationResources).set({ selected: 1 }).where(eq(integrationResources.id, pick.id));
  }
  const counts = {
    adAccounts: result.resources.filter((r) => r.resourceType === 'meta_ad_account' || r.resourceType === 'google_customer').length,
    pages: result.resources.filter((r) => r.resourceType === 'meta_page').length,
    instagram: result.resources.filter((r) => r.resourceType === 'instagram_account').length,
    phoneNumbers: result.resources.filter((r) => r.resourceType === 'wa_phone_number').length,
    calendars: result.resources.filter((r) => r.resourceType === 'calendar').length,
  };
  const found =
    provider === 'whatsapp'
      ? `${counts.phoneNumbers} WhatsApp-Rufnummer(n)`
      : provider === 'google_calendar' || provider === 'microsoft_calendar'
        ? `${counts.calendars} Kalender`
      : `${counts.adAccounts} Werbekonto/-konten${counts.pages ? `, ${counts.pages} Seite(n)` : ''}${counts.instagram ? `, ${counts.instagram} Instagram-Konto/-Konten` : ''}`;
  const message = `${opts.refresh ? 'Konten aktualisiert' : 'Live-Verbindung hergestellt'}: ${found}${stale.length ? `, ${stale.length} entzogen` : ''}`;
  await tx.insert(integrationLogs).values({ tenantId, connectionId: conn!.id, provider, level: result.warnings.length ? 'warn' : 'info', action: opts.refresh ? 'sync' : 'connect', status: 'success', message: [message, ...result.warnings].join(' · ').slice(0, 1000), actorType: opts.refresh ? 'system' : 'user' });
  return { connectionId: conn!.id, counts, message };
}

export const selectIntegrationResource = defineAction({
  name: 'integration.selectResource',
  title: 'Konto bzw. Seite auswählen',
  description: 'Legt fest, welches Werbekonto, welche Seite bzw. welches Instagram-Konto einer Verbindung für Kampagnen genutzt wird.',
  input: z.object({ resourceId: z.uuid() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [res] = await ctx.tx.select().from(integrationResources).where(eq(integrationResources.id, input.resourceId));
    if (!res) throw notFound('Konto');
    await ctx.tx
      .update(integrationResources)
      .set({ selected: 0, updatedAt: new Date() })
      .where(and(eq(integrationResources.connectionId, res.connectionId), eq(integrationResources.resourceType, res.resourceType), notInArray(integrationResources.id, [res.id])));
    await ctx.tx.update(integrationResources).set({ selected: 1, updatedAt: new Date() }).where(eq(integrationResources.id, res.id));
    const [conn] = await ctx.tx.select({ provider: integrationConnections.provider }).from(integrationConnections).where(eq(integrationConnections.id, res.connectionId));
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: res.connectionId, provider: conn?.provider ?? 'meta_ads', level: 'info', action: 'select_resource', status: 'success', message: `Ausgewählt: ${res.name}`, actorType: 'user' });
    return { data: { resourceId: res.id }, summary: `„${res.name}“ wird für neue Kampagnen genutzt` };
  },
});

export const liveConnectActions = [completeLiveConnect, selectIntegrationResource];

// ---------------------------------------------------------------- Meta: Deautorisierung und Datenlöschung

/**
 * Meta meldet per signed_request, dass eine Person die App entfernt hat (Deautorisierung) bzw. die Löschung ihrer
 * Daten verlangt. Betroffene Verbindungen werden getrennt und ihre Zugangsdaten gelöscht; die Unternehmen werden
 * benachrichtigt. Zuordnung über die Meta-Nutzer-ID (Systemrolle nur für das Routing).
 */
export async function handleMetaDeauthorization(deps: CoreDeps, signedRequest: string, kind: 'deauthorize' | 'data_deletion') {
  const secret = deps.config.META_APP_SECRET;
  if (!secret) throw new AppError('not_configured', 'Meta ist nicht konfiguriert.');
  const data = parseSignedRequest(signedRequest, secret);
  const userId = data ? String(data.user_id ?? '') : '';
  if (!data || !userId) throw new AppError('unauthenticated', 'Ungültige Anfrage.');
  const conns = await deps.db.system
    .select({ id: integrationConnections.id, tenantId: integrationConnections.tenantId })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, 'meta_ads'), eq(integrationConnections.externalAccountId, userId), ne(integrationConnections.status, 'disconnected')));
  for (const c of conns) await disconnectByMeta(deps, c, kind);
  const confirmationCode = randomUUID().replace(/-/g, '').slice(0, 16);
  return { connections: conns.length, confirmationCode, statusUrl: `${deps.config.APP_BASE_URL.replace(/\/$/, '')}/legal/datenloeschung?code=${confirmationCode}` };
}

/**
 * Anmeldung beim Anbieter abgelaufen bzw. entzogen (z. B. Meta-Fehler 190): Verbindung als abgelaufen markieren und
 * das Unternehmen einmalig benachrichtigen – statt stiller Wiederholungen.
 */
export async function markLiveConnectionExpired(deps: CoreDeps, tenantId: string, connectionId: string, provider: string, message: string) {
  await withTenant(deps.db.app, { tenantId }, async (tx) => {
    const [c] = await tx.select({ status: integrationConnections.status, mode: integrationConnections.mode }).from(integrationConnections).where(eq(integrationConnections.id, connectionId));
    if (!c || c.mode !== 'live' || c.status === 'expired' || c.status === 'disconnected') return;
    const name = PROVIDER_NAME[provider as LiveProvider] ?? provider;
    await tx.update(integrationConnections).set({ status: 'expired', lastError: { code: 'token_invalid', message: message.slice(0, 500), at: new Date().toISOString() }, updatedAt: new Date() }).where(eq(integrationConnections.id, connectionId));
    await tx.insert(integrationLogs).values({ tenantId, connectionId, provider, level: 'error', action: 'auth', status: 'failure', message: `Anmeldung abgelaufen oder entzogen: ${message}`.slice(0, 1000), actorType: 'system' });
    await notify(tx, { tenantId, type: 'integration_error', title: `${name}: Anmeldung abgelaufen`, body: 'Bitte im Integrationscenter erneut anmelden – bis dahin werden keine Kampagnen übertragen und keine Leads abgerufen.', linkPath: `/settings/integrations?provider=${provider}`, dedupeKey: `expired:${connectionId}` });
  });
}

// ---------------------------------------------------------------- Meta: Business-Integrations-Webhooks

async function disconnectByMeta(deps: CoreDeps, conn: { id: string; tenantId: string }, kind: 'deauthorize' | 'data_deletion' | 'uninstall') {
  await withTenant(deps.db.app, { tenantId: conn.tenantId }, async (tx) => {
    await tx.update(integrationConnections).set({ status: 'disconnected', credentialsEncrypted: null, disconnectedAt: new Date(), updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
    const message = kind === 'data_deletion' ? 'Datenlöschung über Meta angefordert – Zugangsdaten gelöscht' : 'Bei Meta entfernt – Verbindung getrennt, Zugangsdaten gelöscht';
    await tx.insert(integrationLogs).values({ tenantId: conn.tenantId, connectionId: conn.id, provider: 'meta_ads', level: 'warn', action: kind === 'data_deletion' ? 'data_deletion' : 'deauthorize', status: 'success', message, actorType: 'system' });
    await writeAudit(tx, { tenantId: conn.tenantId, actorType: 'system', actorId: null, action: `integration.meta_${kind}`, targetType: 'integration_connection', targetId: conn.id });
    await notify(tx, { tenantId: conn.tenantId, type: 'integration_error', title: 'Meta-Verbindung getrennt', body: 'Die Verbindung zu Meta wurde bei Meta entfernt. Bitte verbinde Meta erneut, damit Kampagnen und Leads weiterlaufen.', linkPath: '/settings/integrations?provider=meta_ads', dedupeKey: `meta-${kind}:${conn.id}` });
  });
}

/**
 * „Application“-Webhooks von Facebook Login for Business: Deinstallation trennt die Verbindungen des
 * Business-Portfolios; geänderte Freigaben lösen eine Aktualisierung der Konten aus. Zuordnung über die bei der
 * Anmeldung gespeicherte Portfolio-ID (Systemrolle nur für das Routing).
 */
export async function receiveMetaBusinessIntegrationEvents(deps: CoreDeps, entries: { id: string; time?: number; changes: { field: string; value: Record<string, unknown> }[] }[]) {
  const result = { uninstalled: 0, refreshed: 0, ignored: 0 };
  for (const entry of entries)
    for (const change of entry.changes) {
      const businessId = String(change.value.business_manager_id ?? '');
      if (!/^\d{1,30}$/.test(businessId) || !['business_integration_uninstall', 'business_integration_update'].includes(change.field)) {
        result.ignored++;
        continue;
      }
      const conns = await deps.db.system
        .select({ id: integrationConnections.id, tenantId: integrationConnections.tenantId, settings: integrationConnections.settings })
        .from(integrationConnections)
        .where(and(eq(integrationConnections.provider, 'meta_ads'), eq(integrationConnections.mode, 'live'), ne(integrationConnections.status, 'disconnected')));
      const matches = conns.filter((c) => (c.settings as { external?: { businessId?: string } }).external?.businessId === businessId);
      const [ev] = await deps.db.system
        .insert(inboundWebhookEvents)
        .values({ provider: 'meta_business', externalEventId: `${change.field}:${businessId}:${entry.time ?? Date.now()}`, tenantId: matches[0]?.tenantId ?? null, eventType: change.field, signatureValid: true, status: matches.length ? 'processed' : 'ignored', error: matches.length ? null : 'Kein verbundenes Portfolio', payloadRedacted: { businessId, field: change.field } })
        .onConflictDoNothing()
        .returning({ id: inboundWebhookEvents.id });
      if (!ev || !matches.length) {
        result.ignored++;
        continue;
      }
      for (const c of matches) {
        if (change.field === 'business_integration_uninstall') {
          await disconnectByMeta(deps, c, 'uninstall');
          result.uninstalled++;
        } else {
          await enqueueJob(deps.db.system, 'integrations.liveRefresh', { tenantId: c.tenantId, payload: { connectionId: c.id, provider: 'meta_ads' }, singletonKey: `live-refresh:${c.id}`, maxAttempts: 5 });
          result.refreshed++;
        }
      }
    }
  return result;
}

registerJobHandlers((deps) => ({
  /** Konten einer Live-Verbindung mit den gespeicherten Zugangsdaten neu einlesen */
  'integrations.liveRefresh': async (job, h) => {
    const tenantId = String(job.tenantId ?? '');
    const p = job.payload as { connectionId: string; provider: LiveProvider };
    const connector = liveConnectorFor(deps, p.provider);
    const conn = await withTenant(deps.db.app, { tenantId }, async (tx) => (await tx.select().from(integrationConnections).where(eq(integrationConnections.id, p.connectionId)))[0] ?? null);
    if (!connector || !conn || conn.status === 'disconnected' || !conn.credentialsEncrypted) return h.fatal('Verbindung nicht aktualisierbar');
    let result: LiveConnectResult;
    try {
      result = await connector.refresh(JSON.parse(deps.crypto.decrypt(conn.credentialsEncrypted)) as Record<string, string>);
    } catch (err) {
      if (err instanceof ExternalServiceError && !err.retryable) {
        await withTenant(deps.db.app, { tenantId }, async (tx) => {
          await tx.update(integrationConnections).set({ status: err.code === 'token_invalid' ? 'expired' : 'error', lastError: { code: err.code, message: err.message.slice(0, 500), at: new Date().toISOString() }, updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
          await tx.insert(integrationLogs).values({ tenantId, connectionId: conn.id, provider: p.provider, level: 'error', action: 'sync', status: 'failure', message: `Konten konnten nicht aktualisiert werden: ${err.message}`.slice(0, 1000), actorType: 'system' });
          await notify(tx, { tenantId, type: 'integration_error', title: `${PROVIDER_NAME[p.provider]}: bitte erneut anmelden`, body: err.message, linkPath: `/settings/integrations?provider=${p.provider}`, dedupeKey: `live-refresh-failed:${conn.id}:${err.code}` });
        });
        return h.fatal(err.message);
      }
      throw err;
    }
    const applied = await withTenant(deps.db.app, { tenantId }, (tx) => applyConnectResult(tx, deps, tenantId, p.provider, result, { userId: null, refresh: true }));
    return { connectionId: applied.connectionId, ...applied.counts };
  },
}));
