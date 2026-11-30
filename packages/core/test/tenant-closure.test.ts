/**
 * Kontoschließung (SA39): Antrag nur durch Inhaber:innen, Bearbeitung durch OKUN (Superadmin), Sperre mit Trennung
 * der Verbindungen, Wiederaktivierung in der Karenzzeit, endgültige Löschung mit aufbewahrten, anonymisierten
 * Abrechnungsnachweisen; andere Mandanten bleiben unberührt.
 */
import { describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  apiKeys,
  assets,
  auditLog,
  billingLeadRecords,
  campaigns,
  contacts,
  integrationConnections,
  leadDisputes,
  leads,
  memberships,
  offers,
  tenantClosures,
  tenantExports,
  tenants,
  users,
  withTenant,
  type Tx,
} from '@okun/db';
import {
  adminTenantClosure,
  authenticateApiKey,
  buildJobHandlers,
  buildTenantExport,
  closureOverview,
  createStaffUser,
  declineTenantClosure,
  deletionOrder,
  executeTenantClosure,
  login,
  purgeTenant,
  resolveStaffSession,
  revertTenantClosure,
  runAction,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  storeLeadAttachment,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore, TEST_PASSWORD, uniqueEmail } from './helpers.js';

const deps = testCore();
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${Math.random().toString(36).slice(2, 10)}@okun.test`;
  await createStaffUser(deps, { email, displayName: 'Test Mitarbeiter', roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: (x: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId: u.tenantId, userId: u.userId }, fn);
  const [t] = await deps.db.system.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, u.tenantId));
  return { ...u, run, tx, actor, name: t!.name };
}

const request = (t: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => t.run('account.requestClosure', { reason: 'switching_provider', comment: 'Wir wechseln zum Jahresende', confirmName: t.name, acknowledge: true, ...over });

describe('Kontoschließung (SA39)', () => {
  it('Antrag nur durch Inhaber:in mit Namensbestätigung; Rücknahme; Admin und Growth AI ohne Recht; Ablehnung mit Begründung', async () => {
    const t = await setup();
    await expect(request(t, { confirmName: 'Falscher Name' })).rejects.toMatchObject({ code: 'validation' });
    await expect(t.run('account.requestClosure', { reason: 'other', confirmName: t.name, acknowledge: true }, { type: 'user', userId: t.userId, role: 'admin' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('account.requestClosure', { reason: 'other', confirmName: t.name, acknowledge: true }, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await request(t, { confirmName: `  ${t.name.toUpperCase()} ` });
    await expect(request(t)).rejects.toThrow(/bereits ein Antrag/);
    let o = await t.tx((x) => closureOverview(deps, x));
    expect(o.current).toMatchObject({ status: 'requested', reason: 'switching_provider', comment: 'Wir wechseln zum Jahresende' });
    await t.run('account.withdrawClosure', {});
    o = await t.tx((x) => closureOverview(deps, x));
    expect(o.current).toBeNull();

    await request(t);
    const support = await staff(['support']);
    await expect(executeTenantClosure(deps, support, { tenantId: t.tenantId, note: 'Kündigung bestätigt', confirmName: t.name })).rejects.toMatchObject({ code: 'forbidden' });
    await declineTenantClosure(deps, support, { tenantId: t.tenantId, note: 'Mindestlaufzeit bis 31.03. – bitte melde dich bei uns' });
    o = await t.tx((x) => closureOverview(deps, x));
    expect(o.current).toBeNull();
    expect(o.lastDeclined).toMatchObject({ status: 'declined', decisionNote: 'Mindestlaufzeit bis 31.03. – bitte melde dich bei uns' });
    const [tenant] = await deps.db.system.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, t.tenantId));
    expect(tenant!.status).toBe('active');
  });

  it('Ausführung nur ohne laufende Kampagnen; sperrt das Konto, trennt Verbindungen, widerruft API-Schlüssel; Wiederaktivierung vor der Löschung', async () => {
    const t = await setup();
    const mgmt = await staff(['management']);
    const key = await t.run('apiKey.create', { name: 'CRM', scopes: ['leads:read'] });
    const plainKey = String((key as { ephemeral?: { key?: string } }).ephemeral?.key);
    await t.tx((x) => x.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'hubspot', mode: 'live', status: 'connected', credentialsEncrypted: deps.crypto.encrypt('{"token":"x"}') }));
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Frühjahr', goalType: 'leads' });
    await t.tx((x) => x.update(campaigns).set({ status: 'active' }).where(eq(campaigns.id, c.data.campaignId)));
    await request(t);

    await expect(executeTenantClosure(deps, mgmt, { tenantId: t.tenantId, note: 'Kündigung bestätigt', confirmName: 'Anderer Kunde' })).rejects.toMatchObject({ code: 'validation' });
    await expect(executeTenantClosure(deps, mgmt, { tenantId: t.tenantId, note: 'Kündigung bestätigt', confirmName: t.name })).rejects.toThrow(/laufende Kampagne/);
    const detail = await adminTenantClosure(deps, mgmt, t.tenantId);
    expect(detail.blockers.map((b) => b.key)).toEqual(['live_campaigns']);
    expect(detail.commercial).toMatchObject({ openInvoices: 0 });

    await t.tx((x) => x.update(campaigns).set({ status: 'paused' }).where(eq(campaigns.id, c.data.campaignId)));
    const res = await executeTenantClosure(deps, mgmt, { tenantId: t.tenantId, note: 'Kündigung zum Monatsende bestätigt', confirmName: t.name });
    expect(res.manualFollowUps.map((f) => f.system)).toEqual(['HubSpot']);
    const [tenant] = await deps.db.system.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, t.tenantId));
    expect(tenant!.status).toBe('cancelled');
    const [conn] = await deps.db.system.select().from(integrationConnections).where(eq(integrationConnections.tenantId, t.tenantId));
    expect(conn).toMatchObject({ status: 'disconnected', credentialsEncrypted: null });
    await expect(authenticateApiKey(deps, `Bearer ${plainKey}`)).rejects.toMatchObject({ code: 'unauthenticated' });
    const [closure] = await deps.db.system.select().from(tenantClosures).where(and(eq(tenantClosures.tenantId, t.tenantId), eq(tenantClosures.status, 'closed')));
    expect(closure!.purgeAfter!.getTime() - Date.now()).toBeGreaterThan((deps.config.TENANT_PURGE_GRACE_DAYS - 1) * 86400_000);
    expect(closure!.result.stopped).toMatchObject({ connections: 1, apiKeys: 1 });
    // Vor Ablauf der Karenzzeit wird nichts gelöscht
    expect(await purgeTenant(deps, closure!.id)).toEqual({ skipped: 'grace_period' });

    await revertTenantClosure(deps, mgmt, { tenantId: t.tenantId, note: 'Kunde bleibt doch' });
    const [after] = await deps.db.system.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, t.tenantId));
    expect(after!.status).toBe('active');
    const audit = await deps.db.system.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.tenantId, t.tenantId));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['tenant.closed', 'tenant.closure_reverted']));
  });

  it('API-Schlüssel gesperrter Konten werden abgewiesen', async () => {
    const t = await setup();
    const key = await t.run('apiKey.create', { name: 'CRM', scopes: ['leads:read'] });
    const plainKey = String((key as { ephemeral?: { key?: string } }).ephemeral?.key);
    await expect(authenticateApiKey(deps, `Bearer ${plainKey}`)).resolves.toMatchObject({ tenantId: t.tenantId });
    await deps.db.system.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, t.tenantId));
    await expect(authenticateApiKey(deps, `Bearer ${plainKey}`)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('Löschung nach der Karenzzeit: Daten und Dateien weg, Nachweise anonymisiert erhalten, Nutzer anonymisiert; andere Mandanten unberührt', async () => {
    const t = await setup();
    const other = await setup();
    const otherLead = await other.run<{ leadId: string }>('lead.createManual', { firstName: 'Bleibt', lastName: 'Erhalten', email: uniqueEmail('bleibt'), phone: '+49 151 55544433' });
    // Mitglied beider Konten: bleibt als Nutzer erhalten
    await deps.db.system.insert(memberships).values({ tenantId: t.tenantId, userId: other.userId, role: 'viewer', status: 'active' });

    const l = await t.run<{ leadId: string }>('lead.createManual', { firstName: 'Erika', lastName: 'Schließfrau', email: uniqueEmail('erika'), phone: '+49 151 12312377', note: 'Ruft zurück' });
    const att = await storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'plan.png', declaredMime: 'image/png' });
    await t.run('lead.attachFile', { leadId: l.data.leadId, assetId: att.id });
    await t.run('offer.create', { name: 'Dachcheck', description: 'Prüfung vor Ort', priceText: '99 €', activate: true });
    await t.run('campaign.createDraft', { name: 'Herbst', goalType: 'leads' });
    const [rec] = await t.tx((x) => x.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, l.data.leadId)));
    expect(rec).toBeTruthy();
    await t.tx((x) => x.insert(leadDisputes).values({ tenantId: t.tenantId, leadId: l.data.leadId, recordId: rec!.id, reason: 'duplicate', description: 'Erika Schließfrau doppelt', status: 'rejected', decisionReason: 'Keine Dublette von Erika', decidedAt: new Date() }));
    const exp = await t.run<{ exportId: string }>('privacy.requestTenantExport', { includeFiles: false });
    await buildTenantExport(deps, t.tenantId, exp.data.exportId);
    const [expRow] = await t.tx((x) => x.select({ key: tenantExports.storageKey }).from(tenantExports).where(eq(tenantExports.id, exp.data.exportId)));
    const [attRow] = await t.tx((x) => x.select({ key: assets.storageKey }).from(assets).where(eq(assets.id, att.id)));
    await expect(deps.storage.get(attRow!.key)).resolves.toBeTruthy();

    await request(t);
    const mgmt = await staff(['management']);
    await executeTenantClosure(deps, mgmt, { tenantId: t.tenantId, note: 'Kündigung bestätigt', confirmName: t.name });
    const [closure] = await deps.db.system.select().from(tenantClosures).where(and(eq(tenantClosures.tenantId, t.tenantId), eq(tenantClosures.status, 'closed')));
    await deps.db.system.update(tenantClosures).set({ purgeAfter: new Date(Date.now() - 1000) }).where(eq(tenantClosures.id, closure!.id));

    const handlers = buildJobHandlers(deps);
    const out = (await handlers['lifecycle.purgeClosedTenants']!({ payload: {} } as never, {} as never)) as { purged: number };
    expect(out.purged).toBeGreaterThanOrEqual(1);
    const [done] = await deps.db.system.select().from(tenantClosures).where(eq(tenantClosures.id, closure!.id));
    expect(done).toMatchObject({ status: 'purged' });
    expect(done!.result.purged).toMatchObject({ offers: 1, campaigns: 1, memberships: 2, files: 2, anonymizedUsers: 1 });
    expect(done!.result.retained).toMatchObject({ billing_lead_records: 1, leads: 1, contacts: 1, lead_disputes: 1, tenant_closures: 1 });

    // Inhalte gelöscht
    const count = async (table: string) => (await deps.db.system.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(table)} where tenant_id = ${t.tenantId}`)).rows[0]!.n;
    for (const table of ['offers', 'campaigns', 'assets', 'api_keys', 'integration_connections', 'memberships', 'tenant_exports', 'lead_notes', 'lead_attachments', 'lead_events', 'notifications', 'action_executions']) {
      expect(await count(table), table).toBe(0);
    }
    await expect(deps.storage.get(attRow!.key)).rejects.toThrow();
    await expect(deps.storage.get(expRow!.key!)).rejects.toThrow();

    // Nachweise erhalten, aber ohne Personenbezug
    const [lead] = await deps.db.system.select().from(leads).where(eq(leads.id, l.data.leadId));
    expect(lead).toMatchObject({ answers: [], campaignId: null, erasedAt: expect.any(Date), contactStop: true });
    const [contact] = await deps.db.system.select().from(contacts).where(eq(contacts.id, lead!.contactId));
    expect(contact).toMatchObject({ firstName: '', lastName: '', email: null, phone: null });
    const [dispute] = await deps.db.system.select().from(leadDisputes).where(eq(leadDisputes.leadId, l.data.leadId));
    expect(dispute).toMatchObject({ status: 'rejected', description: '[gelöscht]', decisionReason: '[gelöscht]' });
    const [billing] = await deps.db.system.select().from(billingLeadRecords).where(eq(billingLeadRecords.id, rec!.id));
    expect(billing).toMatchObject({ status: rec!.status, priceCents: rec!.priceCents, enteredAt: rec!.enteredAt });
    const audit = await deps.db.system.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.tenantId, t.tenantId));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['tenant.closed', 'tenant.purged']));
    const [tenant] = await deps.db.system.select({ status: tenants.status, name: tenants.name }).from(tenants).where(eq(tenants.id, t.tenantId));
    expect(tenant).toMatchObject({ status: 'cancelled', name: t.name });

    // Inhaber:in ohne weitere Mitgliedschaft: anonymisiert, Anmeldung nicht mehr möglich
    const [owner] = await deps.db.system.select().from(users).where(eq(users.id, t.userId));
    expect(owner).toMatchObject({ status: 'disabled', displayName: '' });
    expect(owner!.email).toMatch(/^geloescht-.*@konto-geloescht\.invalid$/);
    await expect(login(deps, { email: t.email, password: TEST_PASSWORD })).rejects.toBeTruthy();

    // Anderes Konto und dessen Nutzer unberührt
    const [otherUser] = await deps.db.system.select().from(users).where(eq(users.id, other.userId));
    expect(otherUser).toMatchObject({ email: other.email, status: 'active' });
    const [ol] = await other.tx((x) => x.select({ id: leads.id, erasedAt: leads.erasedAt }).from(leads).where(eq(leads.id, otherLead.data.leadId)));
    expect(ol).toMatchObject({ id: otherLead.data.leadId, erasedAt: null });
    await expect(login(deps, { email: other.email, password: TEST_PASSWORD })).resolves.toBeTruthy();

    // Erneuter Lauf ändert nichts
    expect(await purgeTenant(deps, closure!.id)).toEqual({ skipped: 'not_closed' });
  });

  it('Löschreihenfolge folgt den Fremdschlüsseln und erkennt Zyklen', () => {
    expect(deletionOrder(['leads', 'contacts', 'lead_notes'], [{ child: 'leads', parent: 'contacts' }, { child: 'lead_notes', parent: 'leads' }])).toEqual(['lead_notes', 'leads', 'contacts']);
    expect(() => deletionOrder(['a', 'b'], [{ child: 'a', parent: 'b' }, { child: 'b', parent: 'a' }])).toThrow(/Zyklische/);
  });
});
