/**
 * Integrationscenter (I02, I04, I05, I24–I30, I32, I40): Synchronisierung mit Lauf und Ergebnis, Feldzuordnung
 * (Pflichtfelder, Richtung, Validierung), Nutzung je Verbindung, Rechteentzug/Ablauf mit Benachrichtigung,
 * Trennung und Reconnect, Mandantentrennung.
 */
import { describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { integrationConnections, integrationLogs, leads, notifications, syncRuns, withTenant } from '@okun/db';
import { calendarFor, fieldMappingView, ingestLead, integrationCenterOverview, integrationMaintenance, runAction, runSync, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  let n = 0;
  const lead = async (contact: Record<string, string> = {}) => {
    n++;
    return tx((x) => ingestLead(x, u.tenantId, { platform: 'okun', source: 'okun_form', campaignId: null, submittedAt: new Date(), contact: { firstName: `Ina${n}`, lastName: 'Test', email: `int-${n}-${Math.random().toString(36).slice(2, 7)}@example.test`, ...contact } }));
  };
  return { ...u, run, tx, lead };
}

describe('Integrationscenter: Synchronisierung und Feldzuordnung (I24–I29)', () => {
  it('manuelle CRM-Synchronisierung mit Lauf, Ergebnis und Protokoll; Übersicht mit Zustand', async () => {
    const t = await setup();
    const crm = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'hubspot' });
    await t.run('integration.connectSandbox', { provider: 'meta_ads' });
    const a = await t.lead();
    const b = await t.lead();
    const started = await t.run<{ runs: { runId: string; connectionId: string }[] }>('integration.syncNow', { connectionId: crm.data.connectionId });
    expect(started.data.runs).toHaveLength(1);
    const res = await runSync(deps, t.tenantId, started.data.runs[0]!.runId);
    expect(res.status).toBe('succeeded');
    expect(res.stats!.synced).toBeGreaterThanOrEqual(2);
    const rows = await t.tx((x) => x.select({ id: leads.id, s: leads.crmSyncStatus }).from(leads));
    expect(rows.filter((r) => [a.leadId, b.leadId].includes(r.id)).every((r) => r.s === 'synced')).toBe(true);
    const [runRow] = await t.tx((x) => x.select().from(syncRuns).where(eq(syncRuns.id, started.data.runs[0]!.runId)));
    expect(runRow).toMatchObject({ status: 'succeeded', trigger: 'manual', kind: 'crm' });
    const logs = await t.tx((x) => x.select().from(integrationLogs).where(eq(integrationLogs.action, 'sync')));
    expect(logs[0]!.message).toContain('Testmodus');
    const ov = await t.tx((x) => integrationCenterOverview(deps, x));
    expect(ov.setup.percent).toBe(100);
    const hub = ov.library.find((l) => l.provider === 'hubspot')!;
    expect(hub.connections[0]!.health.level).toBe('ok');
    expect(hub.connections[0]!.health.lastRun?.status).toBe('succeeded');
    expect(ov.kpis.syncHealthPercent).toBeGreaterThan(0);
    // Webhook-basierte Anbindungen sind verfügbar, ohne Testadapter
    expect(ov.library.find((l) => l.provider === 'zapier')).toMatchObject({ state: 'available', connectVia: 'webhooks' });
  });

  it('Feldzuordnung: Validierung, Pflichtfelder blockieren unvollständige Übertragung, Richtung „eingehend“ sendet nichts', async () => {
    const t = await setup();
    const crm = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'pipedrive' });
    const base = { connectionId: crm.data.connectionId, object: 'contact', direction: 'to_external', conflictRule: 'manual_review' };
    await expect(t.run('integration.saveFieldMapping', { ...base, mappings: [{ source: 'email', target: 'email', required: true, leading: 'okun' }, { source: 'phone', target: 'EMAIL', required: false, leading: 'okun' }] })).rejects.toThrow(/doppelt/);
    await expect(t.run('integration.saveFieldMapping', { ...base, mappings: [{ source: 'firstName', target: 'vorname', required: false, leading: 'okun' }] })).rejects.toThrow(/E-Mail oder Telefon/);
    await expect(t.run('integration.saveFieldMapping', { ...base, mappings: [{ source: 'passwort', target: 'x', required: false, leading: 'okun' }] })).rejects.toThrow(/Unbekannte Quellfelder/);
    await t.run('integration.saveFieldMapping', { ...base, mappings: [{ source: 'email', target: 'email', required: true, leading: 'okun' }, { source: 'phone', target: 'mobile', required: true, leading: 'okun' }], statusMapping: { qualified: 'Qualifiziert' } });
    const view = await t.tx((x) => fieldMappingView(x, crm.data.connectionId));
    expect(view.contact).toMatchObject({ saved: true, direction: 'to_external' });
    expect(view.sample.kind).toBe('example');
    const l = await t.lead();
    const r1 = await runSync(deps, t.tenantId, (await t.run<{ runs: { runId: string }[] }>('integration.syncNow', { connectionId: crm.data.connectionId })).data.runs[0]!.runId);
    expect(r1.status).toBe('failed');
    const [row] = await t.tx((x) => x.select({ s: leads.crmSyncStatus }).from(leads).where(eq(leads.id, l.leadId)));
    expect(row!.s).toBe('error');
    const [fail] = await t.tx((x) => x.select().from(integrationLogs).where(and(eq(integrationLogs.action, 'crm.syncLead'), eq(integrationLogs.status, 'failure'))));
    expect(fail!.message).toContain('Pflichtfeld fehlt: mobile');
    // Richtung nur eingehend: kein Versand, kein Fehler
    await t.run('integration.saveFieldMapping', { ...base, direction: 'from_external', mappings: [{ source: 'email', target: 'email', required: true, leading: 'external' }] });
    const r2 = await runSync(deps, t.tenantId, (await t.run<{ runs: { runId: string }[] }>('integration.syncNow', { connectionId: crm.data.connectionId })).data.runs[0]!.runId);
    expect(r2.status).toBe('succeeded');
    expect(r2.stats!.synced).toBe(0);
    expect(r2.stats!.skipped).toBeGreaterThanOrEqual(1);
  });
});

describe('Integrationscenter: Rechte, Ablauf, Trennung, Mandanten (I04, I30, I32, I40)', () => {
  it('Nutzung je Verbindung wird durchgesetzt (CRM, Kalender)', async () => {
    const t = await setup();
    const crm = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'hubspot' });
    const cal = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'google_calendar' });
    await expect(t.run('integration.setUsage', { connectionId: crm.data.connectionId, usage: { publishing: false } })).rejects.toThrow(/Unbekannte Nutzung/);
    await t.run('integration.setUsage', { connectionId: crm.data.connectionId, usage: { crmSync: false } });
    await t.lead();
    const r = await runSync(deps, t.tenantId, (await t.run<{ runs: { runId: string }[] }>('integration.syncNow', { connectionId: crm.data.connectionId })).data.runs[0]!.runId);
    expect(r.status).toBe('failed');
    expect(await t.tx((x) => calendarFor(deps, x, cal.data.connectionId))).not.toBeNull();
    await t.run('integration.setUsage', { connectionId: cal.data.connectionId, usage: { setterBooking: false } });
    expect(await t.tx((x) => calendarFor(deps, x, cal.data.connectionId))).toBeNull();
    const ov = await t.tx((x) => integrationCenterOverview(deps, x));
    const calHealth = ov.library.find((l) => l.provider === 'google_calendar')!.connections[0]!.health;
    expect(calHealth.issues.some((i) => i.code === 'usage_off')).toBe(true);
    // Growth AI darf Synchronisierung nur vorbereiten (externe Wirkung → Freigabe)
    await expect(t.run('integration.syncNow', { connectionId: crm.data.connectionId }, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'approval_required' });
  });

  it('abgelaufene Autorisierung: Status, gesperrte Aktionen, eine Benachrichtigung pro Tag', async () => {
    const t = await setup();
    const meta = await t.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'meta_ads' });
    await t.tx((x) => x.update(integrationConnections).set({ tokenExpiresAt: new Date(Date.now() - 60_000) }).where(eq(integrationConnections.id, meta.data.connectionId)));
    await integrationMaintenance(deps);
    await integrationMaintenance(deps);
    const [conn] = await t.tx((x) => x.select().from(integrationConnections).where(eq(integrationConnections.id, meta.data.connectionId)));
    expect(conn!.status).toBe('expired');
    const notes = await t.tx((x) => x.select().from(notifications).where(and(eq(notifications.type, 'integration_error'), sql`${notifications.title} like '%erneute Autorisierung%'`)));
    expect(notes).toHaveLength(1);
    await expect(t.run('integration.syncNow', { connectionId: meta.data.connectionId })).rejects.toThrow(/erneut/);
    const ov = await t.tx((x) => integrationCenterOverview(deps, x));
    const entry = ov.library.find((l) => l.provider === 'meta_ads')!;
    expect(entry.state).toBe('disturbed');
    expect(entry.connections[0]!.health.issues[0]).toMatchObject({ code: 'auth_expired' });
    expect(entry.connections[0]!.health.affects).toContain('Veröffentlichung');
  });

  it('Trennung verhindert neue Aktionen, Reconnect möglich; fremde Mandanten haben keinen Zugriff', async () => {
    const a = await setup();
    const b = await setup();
    const crm = await a.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'hubspot' });
    await expect(b.run('integration.syncNow', { connectionId: crm.data.connectionId })).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('integration.saveFieldMapping', { connectionId: crm.data.connectionId, object: 'contact', direction: 'to_external', conflictRule: 'manual_review', mappings: [{ source: 'email', target: 'email', required: true, leading: 'okun' }] })).rejects.toThrow(/nicht gefunden/);
    await expect(b.tx((x) => fieldMappingView(x, crm.data.connectionId))).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('integration.setUsage', { connectionId: crm.data.connectionId, usage: { crmSync: false } })).rejects.toThrow(/nicht gefunden/);
    await a.run('integration.disconnect', { connectionId: crm.data.connectionId, confirm: true });
    await expect(a.run('integration.syncNow', { connectionId: crm.data.connectionId })).rejects.toThrow(/nicht aktiv/);
    const again = await a.run<{ connectionId: string }>('integration.connectSandbox', { provider: 'hubspot' });
    expect(again.data.connectionId).not.toBe(crm.data.connectionId);
    const ov = await a.tx((x) => integrationCenterOverview(deps, x));
    expect(ov.library.find((l) => l.provider === 'hubspot')!.state).toBe('connected');
    // Viewer darf nicht synchronisieren
    await expect(a.run('integration.syncNow', { connectionId: again.data.connectionId }, { type: 'user', userId: a.userId, role: 'viewer' })).rejects.toThrow(/Berechtigung/);
  });
});
