/**
 * Integrationscenter – Betrieb (I02, I04, I05, I15, I16, I24–I30, I32, I36, I40):
 *  - Zustand je Verbindung mit verständlichen Fehlern, Lösung und betroffenen Funktionen/Kampagnen (I30).
 *  - Synchronisierung: manuell je Verbindung oder global, mit Lauf, Ergebnis und betroffenen Datensätzen (I28),
 *    automatische Abgleiche und Wartung (I29), Benachrichtigung bei Handlungsbedarf (I32).
 *  - Feldzuordnung mit Pflichtfeldern, Statusmapping, Richtung, führendem System und Konfliktregel (I24, I25).
 *  - Nutzung je Verbindung in OKUN (I04/I37) und allgemeine Regeln (I05).
 * Echte Zustände statt künstlicher Werte: Testverbindungen bleiben als Testmodus gekennzeichnet.
 */
import { and, desc, eq, gt, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  campaignPlatforms,
  campaigns,
  contacts,
  fieldMappings,
  integrationConnections,
  integrationLogs,
  integrationResources,
  integrationSettings,
  leads,
  syncRuns,
  tenants,
  waTemplates,
  withTenant,
  type Tx,
} from '@okun/db';
import { PIPELINE_STAGE_LABEL, PIPELINE_STAGES, type IntegrationProvider } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import type { CoreDeps } from '../deps.js';
import { invalid, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { connectionUsageAllowed, INTEGRATION_CATALOG, integrationOverview, liveConfigured, type IntegrationCategory } from './integrations.js';

export { connectionUsageAllowed };

// ---------------------------------------------------------------- Einstellungen (I05)

export const DEFAULT_INTEGRATION_SETTINGS = { autoSync: true, notifyOnError: true, staleAfterHours: 24 };

export async function integrationSettingsFor(tx: Tx) {
  const [s] = await tx.select().from(integrationSettings).limit(1);
  return s ? { autoSync: s.autoSync, notifyOnError: s.notifyOnError, staleAfterHours: s.staleAfterHours, updatedAt: s.updatedAt } : { ...DEFAULT_INTEGRATION_SETTINGS, updatedAt: null };
}

export const saveIntegrationSettings = defineAction({
  name: 'integration.saveSettings',
  title: 'Integrationsregeln speichern',
  description: 'Speichert allgemeine Synchronisierungs- und Benachrichtigungsregeln des Integrationscenters.',
  input: z.object({ autoSync: z.boolean(), notifyOnError: z.boolean(), staleAfterHours: z.number().int().min(1).max(24 * 14) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    await ctx.tx
      .insert(integrationSettings)
      .values({ tenantId: ctx.tenantId, ...input, updatedBy: ctx.actor.userId })
      .onConflictDoUpdate({ target: integrationSettings.tenantId, set: { ...input, updatedBy: ctx.actor.userId, updatedAt: new Date() } });
    return { data: input, summary: 'Integrationsregeln gespeichert', object: { type: 'integration_settings', id: ctx.tenantId, linkPath: '/settings/integrations/settings' } };
  },
});

// ---------------------------------------------------------------- Nutzung je Verbindung (I04, I37)

export const CONNECTION_USAGES: Record<IntegrationCategory, { key: string; label: string; hint: string }[]> = {
  ads: [
    { key: 'publishing', label: 'Kampagnen veröffentlichen und steuern', hint: 'Veröffentlichung, Pausieren, Budget – jeweils nur nach Freigabe' },
    { key: 'leadImport', label: 'Leads aus Plattform-Formularen übernehmen', hint: 'Lead-Webhooks und Abruf nativer Formulare' },
  ],
  communication: [{ key: 'setter', label: 'KI-WhatsApp-Setter', hint: 'Versand genehmigter Vorlagen und Antworten im 24-Stunden-Fenster' }],
  crm: [{ key: 'crmSync', label: 'Leads, Status und Umsatz an das CRM übertragen', hint: 'Ausgehende Synchronisierung nach Feldzuordnung' }],
  calendar: [{ key: 'setterBooking', label: 'Verfügbarkeit prüfen und Termine buchen', hint: 'Nur tatsächlich freie Zeiten; Buchung erst nach Kalenderbestätigung' }],
  tracking: [],
  automation: [],
};

const CATALOG = new Map(INTEGRATION_CATALOG.map((c) => [c.provider, c]));

export const setConnectionUsage = defineAction({
  name: 'integration.setUsage',
  title: 'Nutzung einer Verbindung festlegen',
  description: 'Legt fest, für welche Funktionen OKUN Growth eine Verbindung nutzen darf (z. B. CRM-Übertragung, Terminbuchung). Erweitert keine Rechte beim Anbieter.',
  input: z.object({ connectionId: z.uuid(), usage: z.record(z.string().max(40), z.boolean()) }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [conn] = await ctx.tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId)).for('update');
    if (!conn || conn.status === 'disconnected') throw notFound('Verbindung');
    const cat = CATALOG.get(conn.provider)?.category;
    const allowed = new Set((cat ? CONNECTION_USAGES[cat] : []).map((u) => u.key));
    const unknown = Object.keys(input.usage).filter((k) => !allowed.has(k));
    if (unknown.length) throw invalid(`Unbekannte Nutzung: ${unknown.join(', ')}`);
    const usage = { ...((conn.settings.usage ?? {}) as Record<string, boolean>), ...input.usage };
    await ctx.tx.update(integrationConnections).set({ settings: { ...conn.settings, usage }, updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
    const off = Object.entries(usage).filter(([, v]) => !v).map(([k]) => k);
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: conn.id, provider: conn.provider, level: 'info', action: 'usage', status: 'info', message: off.length ? `Nutzung eingeschränkt: ${off.join(', ')}` : 'Nutzung uneingeschränkt', actorType: 'user' });
    return { data: { usage }, summary: 'Nutzung der Verbindung gespeichert' };
  },
});

// ---------------------------------------------------------------- Zustand und Fehler (I30)

export interface ConnectionIssue {
  code: 'auth_expired' | 'error' | 'permissions' | 'payment' | 'stale' | 'adapter' | 'usage_off';
  level: 'error' | 'warning' | 'info';
  message: string;
  solution: string;
}

const AFFECTS: Record<IntegrationCategory, string[]> = {
  ads: ['Veröffentlichung', 'Lead-Abruf', 'Kennzahlen'],
  communication: ['WhatsApp-Setter'],
  crm: ['CRM-Synchronisierung'],
  calendar: ['Terminbuchung'],
  tracking: ['Tracking'],
  automation: ['Automatisierungen'],
};

type ConnRow = typeof integrationConnections.$inferSelect;
type ResRow = typeof integrationResources.$inferSelect;

export function connectionHealth(conn: ConnRow, resources: ResRow[], opts: { staleAfterHours: number; liveConfigured: boolean; now: Date }) {
  const issues: ConnectionIssue[] = [];
  const cat = CATALOG.get(conn.provider)?.category ?? 'automation';
  if (conn.status === 'expired' || (conn.tokenExpiresAt && conn.tokenExpiresAt <= opts.now)) {
    issues.push({ code: 'auth_expired', level: 'error', message: 'Die Autorisierung ist abgelaufen oder wurde widerrufen.', solution: 'Verbindung erneut autorisieren. Bis dahin werden keine Daten abgerufen und keine Aktionen ausgeführt.' });
  } else if (conn.status === 'error' || conn.lastError) {
    issues.push({ code: 'error', level: conn.status === 'error' ? 'error' : 'warning', message: conn.lastError?.message ?? 'Die letzte Prüfung ist fehlgeschlagen.', solution: 'Verbindung testen; bei Rechteproblemen erneut autorisieren.' });
  }
  if (conn.mode === 'live' && !opts.liveConfigured) issues.push({ code: 'adapter', level: 'error', message: 'Der Live-Adapter ist in dieser Umgebung nicht konfiguriert.', solution: 'Zugänge hinterlegen (siehe Zugangsübersicht) oder Testverbindung nutzen.' });
  if (cat === 'ads') {
    const accounts = resources.filter((r) => r.resourceType === 'meta_ad_account' || r.resourceType === 'google_customer');
    if (accounts.length && !accounts.some((r) => r.permissionsOk)) issues.push({ code: 'permissions', level: 'error', message: 'Kein Werbekonto mit ausreichenden Rechten.', solution: 'Beim Anbieter Rechte für Anzeigen, Insights und Leads erteilen und erneut autorisieren.' });
    if (accounts.some((r) => r.paymentStatus === 'missing' || r.paymentStatus === 'failed')) issues.push({ code: 'payment', level: 'warning', message: 'Für ein Werbekonto ist keine gültige Zahlungsmethode hinterlegt.', solution: 'Zahlungsmethode direkt beim Werbeanbieter hinterlegen – OKUN Growth verarbeitet keine Werbezahlungen.' });
  }
  const last = conn.lastSuccessAt;
  if (conn.status === 'connected' && (!last || opts.now.getTime() - last.getTime() > opts.staleAfterHours * 3600_000)) {
    issues.push({ code: 'stale', level: 'warning', message: last ? `Letzte erfolgreiche Aktualisierung vor mehr als ${opts.staleAfterHours} Stunden.` : 'Noch keine erfolgreiche Aktualisierung.', solution: 'Synchronisierung starten oder Verbindung testen.' });
  }
  const usages = CONNECTION_USAGES[cat];
  const off = usages.filter((u) => !connectionUsageAllowed(conn, u.key));
  if (off.length) issues.push({ code: 'usage_off', level: 'info', message: `Nutzung eingeschränkt: ${off.map((u) => u.label).join(', ')}.`, solution: 'Unter „Zugriffsrechte“ wieder freigeben, falls gewünscht.' });
  const level: 'ok' | 'warning' | 'error' = issues.some((i) => i.level === 'error') ? 'error' : issues.some((i) => i.level === 'warning') ? 'warning' : 'ok';
  return { level, issues, affects: level === 'ok' ? [] : AFFECTS[cat] };
}

// ---------------------------------------------------------------- Übersicht

export async function integrationCenterOverview(deps: CoreDeps, tx: Tx) {
  const base = await integrationOverview(tx, deps.config);
  const settings = await integrationSettingsFor(tx);
  const conns = await tx.select().from(integrationConnections).where(ne(integrationConnections.status, 'disconnected'));
  const resources = conns.length ? await tx.select().from(integrationResources).where(inArray(integrationResources.connectionId, conns.map((c) => c.id))) : [];
  const runs = conns.length
    ? await tx
        .select()
        .from(syncRuns)
        .where(inArray(syncRuns.connectionId, conns.map((c) => c.id)))
        .orderBy(desc(syncRuns.startedAt))
        .limit(200)
    : [];
  const affectedCampaigns = conns.length
    ? await tx
        .select({ connectionId: campaignPlatforms.connectionId, campaignId: campaigns.id, name: campaigns.name, status: campaignPlatforms.status })
        .from(campaignPlatforms)
        .innerJoin(campaigns, eq(campaigns.id, campaignPlatforms.campaignId))
        .where(inArray(campaignPlatforms.connectionId, conns.map((c) => c.id)))
    : [];
  const mappings = conns.length ? await tx.select({ connectionId: fieldMappings.connectionId, object: fieldMappings.object }).from(fieldMappings).where(inArray(fieldMappings.connectionId, conns.map((c) => c.id))) : [];
  const now = new Date();
  const health = new Map(
    conns.map((c) => [
      c.id,
      {
        ...connectionHealth(
          c,
          resources.filter((r) => r.connectionId === c.id),
          { staleAfterHours: settings.staleAfterHours, liveConfigured: liveConfigured(deps.config, c.provider), now },
        ),
        lastRun: runs.find((r) => r.connectionId === c.id) ?? null,
        campaigns: affectedCampaigns.filter((a) => a.connectionId === c.id).map((a) => ({ id: a.campaignId, name: a.name, status: a.status })),
        usage: (CONNECTION_USAGES[CATALOG.get(c.provider)?.category ?? 'automation'] ?? []).map((u) => ({ ...u, allowed: connectionUsageAllowed(c, u.key) })),
        fieldMapping: mappings.filter((m) => m.connectionId === c.id).map((m) => m.object),
      },
    ]),
  );
  const library = base.library.map((l) => ({
    ...l,
    connectVia: CATALOG.get(l.provider)?.connectVia ?? 'oauth',
    syncScope: CATALOG.get(l.provider)?.syncScope ?? [],
    connections: l.connections.map((c) => ({ ...c, health: health.get(c.id)! })),
  }));
  const active = library.flatMap((l) => l.connections);
  const healthy = active.filter((c) => c.health.level === 'ok').length;
  const has = (cat: IntegrationCategory) => library.some((l) => l.category === cat && l.state === 'connected');
  const crmMapped = library.some((l) => l.category === 'crm' && l.connections.some((c) => c.health.fieldMapping.length > 0));
  const setup = [
    { key: 'ads', label: 'Werbeplattformen verbinden', done: has('ads'), required: true },
    { key: 'whatsapp', label: 'WhatsApp Business einrichten', done: has('communication'), required: false },
    { key: 'crm', label: 'CRM-System integrieren', done: has('crm'), required: false },
    { key: 'calendar', label: 'Kalender verknüpfen', done: has('calendar'), required: false },
    { key: 'tracking', label: 'Tracking aktivieren', done: has('tracking'), required: false, unavailable: !library.some((l) => l.category === 'tracking' && l.state !== 'unavailable') },
    { key: 'mapping', label: 'Datenabgleich konfigurieren', done: crmMapped, required: false },
  ];
  const required = setup.filter((s) => s.required);
  return {
    ...base,
    library,
    settings,
    kpis: {
      connected: active.filter((c) => c.status === 'connected').length,
      available: library.filter((l) => l.state === 'available' || l.state === 'connected').length,
      syncHealthPercent: active.length ? Math.round((healthy / active.length) * 100) : null,
      issues: active.reduce((n, c) => n + c.health.issues.filter((i) => i.level !== 'info').length, 0),
    },
    setup: { steps: setup, percent: Math.round((required.filter((s) => s.done).length / required.length) * 100) },
  };
}

export async function listSyncRuns(tx: Tx, connectionId?: string | null) {
  return tx
    .select({ run: syncRuns, provider: integrationConnections.provider, mode: integrationConnections.mode, accountLabel: integrationConnections.accountLabel })
    .from(syncRuns)
    .innerJoin(integrationConnections, eq(integrationConnections.id, syncRuns.connectionId))
    .where(connectionId ? eq(syncRuns.connectionId, connectionId) : undefined)
    .orderBy(desc(syncRuns.startedAt))
    .limit(100);
}

// ---------------------------------------------------------------- Synchronisierung (I02, I28, I29)

type SyncKind = 'status' | 'crm' | 'templates' | 'calendar';

function syncKindFor(provider: IntegrationProvider): SyncKind | null {
  const cat = CATALOG.get(provider)?.category;
  if (cat === 'ads') return 'status';
  if (cat === 'crm') return 'crm';
  if (cat === 'communication') return 'templates';
  if (cat === 'calendar') return 'calendar';
  return null;
}

async function createRun(tx: Tx, tenantId: string, conn: ConnRow, trigger: 'manual' | 'schedule' | 'reconcile') {
  const kind = syncKindFor(conn.provider);
  if (!kind) return null;
  const [running] = await tx.select({ id: syncRuns.id }).from(syncRuns).where(and(eq(syncRuns.connectionId, conn.id), eq(syncRuns.status, 'running'), gt(syncRuns.startedAt, new Date(Date.now() - 15 * 60_000))));
  if (running) return { runId: running.id, connectionId: conn.id, provider: conn.provider, alreadyRunning: true };
  const [run] = await tx.insert(syncRuns).values({ tenantId, connectionId: conn.id, kind, trigger, status: 'running' }).returning({ id: syncRuns.id });
  await enqueueJob(tx, 'integrations.sync', { tenantId, payload: { runId: run!.id }, singletonKey: `sync-run:${run!.id}`, maxAttempts: 1 });
  return { runId: run!.id, connectionId: conn.id, provider: conn.provider, alreadyRunning: false };
}

export const syncNow = defineAction({
  name: 'integration.syncNow',
  title: 'Synchronisierung starten',
  description: 'Startet die Synchronisierung einer Verbindung oder aller Verbindungen (Kampagnenstatus, CRM-Übertragung, Vorlagenstatus, Kalenderverfügbarkeit). Überträgt ggf. Daten an externe Systeme.',
  input: z.object({ connectionId: z.uuid().nullable().default(null) }),
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: true,
  async handler(ctx, input) {
    const conns = await ctx.tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.status, 'connected'), input.connectionId ? eq(integrationConnections.id, input.connectionId) : undefined));
    if (input.connectionId && !conns.length) {
      const [c] = await ctx.tx.select({ status: integrationConnections.status }).from(integrationConnections).where(eq(integrationConnections.id, input.connectionId));
      if (!c) throw notFound('Verbindung');
      throw precondition(c.status === 'expired' ? 'Die Autorisierung ist abgelaufen. Bitte verbinde das System erneut.' : 'Die Verbindung ist nicht aktiv.');
    }
    const runs = [];
    for (const c of conns) {
      const r = await createRun(ctx.tx, ctx.tenantId, c, 'manual');
      if (r) runs.push(r);
    }
    if (!runs.length) throw precondition('Für die gewählten Verbindungen gibt es nichts zu synchronisieren.');
    return { data: { runs }, summary: `${runs.length} Synchronisierung${runs.length === 1 ? '' : 'en'} gestartet – Ergebnis unter „Daten-Synchronisation“`, object: { type: 'sync_run', id: runs[0]!.runId, linkPath: '/settings/integrations/sync' } };
  },
});

async function notifyIssue(tx: Tx, tenantId: string, conn: ConnRow, title: string, body: string, key: string) {
  const s = await integrationSettingsFor(tx);
  if (!s.notifyOnError) return null;
  const day = new Date().toISOString().slice(0, 10);
  return notify(tx, { tenantId, type: 'integration_error', title, body, linkPath: `/settings/integrations?provider=${conn.provider}`, dedupeKey: `integration:${key}:${conn.id}:${day}` });
}

export async function runSync(deps: CoreDeps, tenantId: string, runId: string) {
  const scope = { tenantId, userId: null };
  const prep = await withTenant(deps.db.app, scope, async (tx) => {
    const [run] = await tx.select().from(syncRuns).where(eq(syncRuns.id, runId));
    if (!run || run.status !== 'running') return null;
    const [conn] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, run.connectionId));
    return { run, conn: conn ?? null };
  });
  if (!prep) return { skipped: 'not_running' };
  const { run, conn } = prep;
  const stats: Record<string, number> = {};
  const affected: string[] = [];
  let error: string | null = null;
  let status: 'succeeded' | 'partial' | 'failed' = 'succeeded';
  try {
    if (!conn || conn.status !== 'connected') throw new Error('Die Verbindung ist nicht mehr aktiv.');
    if (run.kind === 'status') {
      const platforms = await withTenant(deps.db.app, scope, (tx) =>
        tx.select({ campaignId: campaignPlatforms.campaignId, platform: campaignPlatforms.platform }).from(campaignPlatforms).where(and(eq(campaignPlatforms.connectionId, conn.id), isNotNull(campaignPlatforms.externalCampaignId))),
      );
      const { syncCampaignPlatform } = await import('./publishing.js');
      stats.campaigns = platforms.length;
      stats.updated = 0;
      stats.failed = 0;
      for (const p of platforms) {
        try {
          const r = (await syncCampaignPlatform(deps, tenantId, p.campaignId, p.platform)) as Record<string, unknown>;
          if (!('skipped' in r)) stats.updated++;
          affected.push(p.campaignId);
        } catch {
          stats.failed++;
        }
      }
      if (stats.failed && stats.updated) status = 'partial';
      else if (stats.failed) throw new Error(`${stats.failed} Kampagne(n) konnten nicht abgeglichen werden.`);
    } else if (run.kind === 'crm') {
      if (!connectionUsageAllowed(conn, 'crmSync')) throw new Error('Die CRM-Übertragung ist für diese Verbindung unter „Zugriffsrechte“ deaktiviert.');
      const pending = await withTenant(deps.db.app, scope, (tx) =>
        tx
          .select({ id: leads.id })
          .from(leads)
          .where(and(inArray(leads.crmSyncStatus, ['pending', 'error', 'not_connected']), sql`${leads.archivedAt} is null`, conn.mode === 'sandbox' ? undefined : eq(leads.isTest, false)))
          .orderBy(desc(leads.receivedAt))
          .limit(200),
      );
      const { syncLeadToCrm } = await import('./lead-followups.js');
      stats.leads = pending.length;
      stats.synced = 0;
      stats.failed = 0;
      stats.skipped = 0;
      for (const l of pending) {
        try {
          const r = (await syncLeadToCrm(deps, tenantId, l.id)) as Record<string, unknown>;
          if (r.synced) {
            stats.synced++;
            affected.push(l.id);
          } else if (r.failed) stats.failed++;
          else stats.skipped++;
        } catch {
          stats.failed++;
        }
      }
      if (stats.failed && stats.synced) status = 'partial';
      else if (stats.failed) throw new Error(`${stats.failed} Lead(s) konnten nicht übertragen werden – Details im Verbindungsprotokoll.`);
    } else if (run.kind === 'templates') {
      const tpls = await withTenant(deps.db.app, scope, (tx) => tx.select({ id: waTemplates.id }).from(waTemplates).where(isNotNull(waTemplates.externalId)));
      const { syncTemplateJob } = await import('./setter-runtime.js');
      stats.templates = tpls.length;
      stats.checked = 0;
      for (const t of tpls) {
        await syncTemplateJob(deps, tenantId, t.id, 1);
        stats.checked++;
        affected.push(t.id);
      }
    } else if (run.kind === 'calendar') {
      if (!connectionUsageAllowed(conn, 'setterBooking')) throw new Error('Die Terminbuchung ist für diese Verbindung unter „Zugriffsrechte“ deaktiviert.');
      const { calendarFor } = await import('./setter-runtime.js');
      const cal = await withTenant(deps.db.app, scope, (tx) => calendarFor(deps, tx, conn.id));
      if (!cal) throw new Error('Kalender-Adapter nicht verfügbar.');
      const from = new Date();
      const busy = await cal.provider.freeBusy(cal.ctx, { from: from.toISOString(), to: new Date(from.getTime() + 7 * 86400_000).toISOString() });
      stats.busyIntervals = busy.length;
    }
  } catch (err) {
    status = 'failed';
    error = err instanceof Error ? err.message.slice(0, 500) : 'Synchronisierung fehlgeschlagen';
  }
  await withTenant(deps.db.app, scope, async (tx) => {
    await tx.update(syncRuns).set({ status, stats: { ...stats, affected: affected.length }, error, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    if (!conn) return;
    if (status !== 'failed') await tx.update(integrationConnections).set({ lastSuccessAt: new Date(), ...(status === 'succeeded' ? { lastError: null } : {}) }).where(eq(integrationConnections.id, conn.id));
    else await tx.update(integrationConnections).set({ lastError: { code: 'sync_failed', message: error ?? 'Synchronisierung fehlgeschlagen', at: new Date().toISOString() } }).where(eq(integrationConnections.id, conn.id));
    const name = CATALOG.get(conn.provider)?.name ?? conn.provider;
    await tx.insert(integrationLogs).values({
      tenantId,
      connectionId: conn.id,
      provider: conn.provider,
      level: status === 'failed' ? 'error' : status === 'partial' ? 'warn' : 'info',
      action: 'sync',
      status: status === 'failed' ? 'failure' : 'success',
      message: status === 'failed' ? `Synchronisierung fehlgeschlagen: ${error}` : `${name} – Synchronisierung ${status === 'partial' ? 'teilweise ' : ''}erfolgreich${conn.mode === 'sandbox' ? ' (Testmodus)' : ''} (${Object.entries(stats).map(([k, v]) => `${k}: ${v}`).join(', ')})`,
      actorType: run.trigger === 'manual' ? 'user' : 'system',
      refType: 'sync_run',
      refId: run.id,
    });
    if (status === 'failed') {
      const camps = await tx.select({ name: campaigns.name }).from(campaignPlatforms).innerJoin(campaigns, eq(campaigns.id, campaignPlatforms.campaignId)).where(eq(campaignPlatforms.connectionId, conn.id));
      await notifyIssue(tx, tenantId, conn, `Synchronisierung fehlgeschlagen: ${name}`, `${error ?? ''} Lösung: Verbindung testen bzw. erneut autorisieren.${camps.length ? ` Betroffene Kampagnen: ${camps.map((c) => c.name).slice(0, 5).join(', ')}.` : ''}`, 'sync');
    }
  });
  return { status, stats, affected: affected.length };
}

/** Stündliche Wartung (I29, I30, I32): abgelaufene Rechte erkennen, veraltete Daten melden, automatische Abgleiche. */
export async function integrationMaintenance(deps: CoreDeps) {
  const tenantRows = await deps.db.system
    .selectDistinct({ id: integrationConnections.tenantId })
    .from(integrationConnections)
    .innerJoin(tenants, eq(tenants.id, integrationConnections.tenantId))
    .where(and(ne(integrationConnections.status, 'disconnected'), eq(tenants.status, 'active')));
  let expired = 0;
  let runs = 0;
  for (const t of tenantRows) {
    await withTenant(deps.db.app, { tenantId: t.id, userId: null }, async (tx) => {
      const settings = await integrationSettingsFor(tx);
      const now = new Date();
      const lapsed = await tx
        .update(integrationConnections)
        .set({ status: 'expired', lastError: { code: 'auth_expired', message: 'Autorisierung abgelaufen', at: now.toISOString() }, updatedAt: now })
        .where(and(eq(integrationConnections.status, 'connected'), lt(integrationConnections.tokenExpiresAt, now)))
        .returning();
      for (const c of lapsed) {
        expired++;
        const name = CATALOG.get(c.provider)?.name ?? c.provider;
        await tx.insert(integrationLogs).values({ tenantId: t.id, connectionId: c.id, provider: c.provider, level: 'error', action: 'auth', status: 'failure', message: 'Autorisierung abgelaufen – neue Aktionen über diese Verbindung sind gesperrt', actorType: 'system' });
        await notifyIssue(tx, t.id, c, `${name}: erneute Autorisierung nötig`, `Die Autorisierung ist abgelaufen. Datenabrufe und Aktionen über diese Verbindung sind ausgesetzt; laufende externe Anzeigen laufen weiter. Lösung: Im Integrationscenter erneut verbinden.`, 'expired');
      }
      const conns = await tx.select().from(integrationConnections).where(eq(integrationConnections.status, 'connected'));
      for (const c of conns) {
        const last = c.lastSuccessAt;
        if (last && now.getTime() - last.getTime() > settings.staleAfterHours * 3600_000) {
          const name = CATALOG.get(c.provider)?.name ?? c.provider;
          await notifyIssue(tx, t.id, c, `${name}: Daten veraltet`, `Seit mehr als ${settings.staleAfterHours} Stunden keine erfolgreiche Aktualisierung. Datenabhängige Autopilot-Änderungen werden erst nach frischen Daten ausgeführt. Lösung: Synchronisierung starten oder Verbindung testen.`, 'stale');
        }
        if (!settings.autoSync) continue;
        const kind = syncKindFor(c.provider);
        if (kind === 'crm' && connectionUsageAllowed(c, 'crmSync')) {
          const [failed] = await tx.select({ n: sql<number>`count(*)::int` }).from(leads).where(and(eq(leads.crmSyncStatus, 'error'), sql`${leads.archivedAt} is null`));
          if ((failed?.n ?? 0) > 0 && (await createRun(tx, t.id, c, 'schedule'))) runs++;
        } else if (kind === 'templates') {
          const [pending] = await tx.select({ n: sql<number>`count(*)::int` }).from(waTemplates).where(and(eq(waTemplates.status, 'submitted'), isNotNull(waTemplates.externalId)));
          if ((pending?.n ?? 0) > 0 && (await createRun(tx, t.id, c, 'schedule'))) runs++;
        }
      }
    });
  }
  return { tenants: tenantRows.length, expired, runs };
}

// ---------------------------------------------------------------- Feldzuordnung (I24, I25)

export const FIELD_SOURCES = {
  contact: [
    { key: 'firstName', label: 'Vorname' },
    { key: 'lastName', label: 'Nachname' },
    { key: 'email', label: 'E-Mail' },
    { key: 'phone', label: 'Telefon' },
    { key: 'company', label: 'Unternehmen' },
    { key: 'jobTitle', label: 'Position' },
    { key: 'city', label: 'Ort' },
    { key: 'country', label: 'Land' },
  ],
  deal: [
    { key: 'stage', label: 'Phase (Statusmapping)' },
    { key: 'revenueCents', label: 'Umsatz (Cent)' },
    { key: 'title', label: 'Titel' },
  ],
} as const;

const DEFAULT_TARGETS: Record<string, string> = { firstName: 'firstname', lastName: 'lastname', email: 'email', phone: 'phone', company: 'company', jobTitle: 'jobtitle', city: 'city', country: 'country', stage: 'dealstage', revenueCents: 'amount', title: 'dealname' };

const mappingRow = z.object({ source: z.string().max(40), target: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/, 'Zielfeld: nur Buchstaben, Ziffern, _ . : -'), required: z.boolean().default(false), leading: z.enum(['okun', 'external']) });

export const saveFieldMapping = defineAction({
  name: 'integration.saveFieldMapping',
  title: 'Feldzuordnung speichern',
  description: 'Speichert Quell-/Zielfelder, Pflichtfelder, Statusmapping, Synchronisierungsrichtung, führendes System und Konfliktregel für eine CRM-Verbindung.',
  input: z.object({
    connectionId: z.uuid(),
    object: z.enum(['contact', 'deal']),
    direction: z.enum(['to_external', 'from_external', 'bidirectional']),
    conflictRule: z.enum(['leading_system_wins', 'newest_wins', 'manual_review']),
    mappings: z.array(mappingRow).min(1).max(40),
    statusMapping: z.partialRecord(z.enum(PIPELINE_STAGES), z.string().trim().max(80)).default({}),
  }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [conn] = await ctx.tx.select().from(integrationConnections).where(eq(integrationConnections.id, input.connectionId));
    if (!conn || conn.status === 'disconnected') throw notFound('Verbindung');
    if (CATALOG.get(conn.provider)?.category !== 'crm') throw precondition('Feldzuordnungen gibt es derzeit für CRM-Verbindungen.');
    const allowed = new Set<string>(FIELD_SOURCES[input.object].map((f) => f.key));
    const bad = input.mappings.filter((m) => !allowed.has(m.source));
    if (bad.length) throw invalid(`Unbekannte Quellfelder: ${bad.map((b) => b.source).join(', ')}`);
    const targets = input.mappings.map((m) => m.target.toLowerCase());
    const dup = targets.filter((t, i) => targets.indexOf(t) !== i);
    if (dup.length) throw invalid(`Zielfelder doppelt belegt: ${[...new Set(dup)].join(', ')}`);
    if (input.direction === 'bidirectional' && input.conflictRule === 'leading_system_wins' && !input.mappings.every((m) => m.leading)) throw invalid('Bei beidseitiger Synchronisierung braucht jedes Feld ein führendes System.');
    if (input.object === 'contact' && !input.mappings.some((m) => m.source === 'email' || m.source === 'phone')) throw invalid('Mindestens E-Mail oder Telefon muss zugeordnet sein, damit Dubletten erkannt werden.');
    const [existing] = await ctx.tx.select({ id: fieldMappings.id }).from(fieldMappings).where(and(eq(fieldMappings.connectionId, conn.id), eq(fieldMappings.object, input.object)));
    const values = { direction: input.direction, conflictRule: input.conflictRule, mappings: input.mappings, statusMapping: input.statusMapping, updatedBy: ctx.actor.userId, updatedAt: new Date() };
    if (existing) await ctx.tx.update(fieldMappings).set(values).where(eq(fieldMappings.id, existing.id));
    else await ctx.tx.insert(fieldMappings).values({ tenantId: ctx.tenantId, connectionId: conn.id, object: input.object, ...values });
    await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, connectionId: conn.id, provider: conn.provider, level: 'info', action: 'mapping', status: 'success', message: `Feldzuordnung (${input.object === 'contact' ? 'Kontakte' : 'Deals'}) gespeichert: ${input.mappings.length} Felder, Richtung ${input.direction}`, actorType: 'user' });
    return {
      data: { connectionId: conn.id, object: input.object },
      summary: input.direction === 'to_external' ? 'Feldzuordnung gespeichert' : 'Feldzuordnung gespeichert – eingehende Synchronisierung wird mit dem Live-Adapter aktiv; bis dahin überträgt OKUN nur ausgehend',
    };
  },
});

export async function fieldMappingView(tx: Tx, connectionId: string) {
  const [conn] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, connectionId));
  if (!conn || conn.status === 'disconnected') throw notFound('Verbindung');
  const rows = await tx.select().from(fieldMappings).where(eq(fieldMappings.connectionId, conn.id));
  const defaults = (object: 'contact' | 'deal') => ({
    direction: 'to_external' as const,
    conflictRule: 'manual_review' as const,
    mappings: FIELD_SOURCES[object].map((f) => ({ source: f.key, target: DEFAULT_TARGETS[f.key]!, required: f.key === 'email', leading: 'okun' as const })),
    statusMapping: {} as Record<string, string>,
    saved: false,
  });
  const view = (object: 'contact' | 'deal') => {
    const r = rows.find((x) => x.object === object);
    return r ? { direction: r.direction, conflictRule: r.conflictRule, mappings: r.mappings, statusMapping: r.statusMapping, saved: true } : defaults(object);
  };
  // Vorschau mit dem jüngsten Testlead; sonst ausdrücklich gekennzeichnete Beispieldaten (I24 Testdatensatz)
  const [test] = await tx
    .select({ c: contacts, stage: leads.pipelineStage, revenueCents: leads.revenueCents })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(eq(leads.isTest, true))
    .orderBy(desc(leads.receivedAt))
    .limit(1);
  const sample = test
    ? { kind: 'test_lead' as const, contact: { firstName: test.c.firstName, lastName: test.c.lastName, email: test.c.email ?? '', phone: test.c.phone ?? '', company: test.c.company, jobTitle: test.c.jobTitle, city: test.c.city, country: test.c.country }, deal: { stage: test.stage, revenueCents: test.revenueCents ?? '', title: `${test.c.firstName} ${test.c.lastName}`.trim() } }
    : { kind: 'example' as const, contact: { firstName: 'Erika', lastName: 'Beispiel', email: 'erika.beispiel@example.test', phone: '+49 30 0000000', company: 'Beispiel GmbH', jobTitle: 'Geschäftsführerin', city: 'Berlin', country: 'DE' }, deal: { stage: 'qualified', revenueCents: 150000, title: 'Erika Beispiel' } };
  return {
    connection: { id: conn.id, provider: conn.provider, mode: conn.mode, accountLabel: conn.accountLabel },
    contact: view('contact'),
    deal: view('deal'),
    sources: FIELD_SOURCES,
    stages: PIPELINE_STAGES.map((s) => ({ key: s, label: PIPELINE_STAGE_LABEL[s] })),
    sample,
  };
}

export const integrationCenterActions = [saveIntegrationSettings, setConnectionUsage, syncNow, saveFieldMapping];

registerJobHandlers((deps) => ({
  'integrations.sync': async (job) => (job.tenantId ? runSync(deps, job.tenantId, String(job.payload.runId ?? '')) : { skipped: 'no_tenant' }),
  'integrations.maintenance': async () => integrationMaintenance(deps),
}));
