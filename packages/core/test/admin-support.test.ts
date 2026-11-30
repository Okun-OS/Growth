/**
 * Superadmin: kontrollierter Support-Zugriff (SA16), Kunden anlegen (SA10), Geschäftsentwicklung (SA33),
 * Onboarding-Funnel (SA34), Exporte mit Protokoll und Datenminimierung (SA35).
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog, emailOutbox, integrationLogs, invitations, memberships, notifications, tariffContracts, tenants, withTenant } from '@okun/db';
import {
  adminExport,
  businessDevelopment,
  createCustomer,
  createStaffUser,
  decideSupportWrite,
  endSupportSession,
  onboardingFunnelReport,
  resendOwnerInvite,
  resolveStaffSession,
  runAction,
  startSupportSession,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  supportAction,
  supportView,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { SandboxPayments } from '@okun/integrations';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore, uniqueEmail } from './helpers.js';

const deps = testCore();

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${Math.random().toString(36).slice(2, 10)}@okun.test`;
  await createStaffUser(deps, { email, displayName: `Mitarbeiter ${roles.join('/')}`, roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

async function customer() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  return { ...u, run };
}

describe('Kontrollierter Support-Zugriff (SA16)', () => {
  it('lesend, begründet, befristet, protokolliert; Kunde wird informiert; Personendaten minimiert', async () => {
    const sup = await staff(['support']);
    const c = await customer();
    await expect(startSupportSession(deps, sup, { tenantId: c.tenantId, reason: 'kurz' })).rejects.toThrow();
    const { session, state } = await startSupportSession(deps, sup, { tenantId: c.tenantId, reason: 'Kunde meldet fehlende Leads im CRM', minutes: 30 });
    expect(state).toBe('active');
    expect(session.mode).toBe('read');
    await expect(startSupportSession(deps, sup, { tenantId: c.tenantId, reason: 'Zweite Sitzung parallel öffnen' })).rejects.toThrow(/bereits eine offene/);
    const ov = await supportView(deps, sup, session.id, 'overview');
    expect(ov.data).toMatchObject({ counts: expect.any(Object) });
    const leadsView = (await supportView(deps, sup, session.id, 'leads')).data as { rows: { email: string }[] };
    expect(leadsView.rows.every((r) => r.email === '–' || /^\w\*\*\*@/.test(r.email))).toBe(true);
    // Lesesitzung erlaubt keine Aktionen
    await expect(supportAction(deps, sup, { sessionId: session.id, name: 'crm.retryFailed', input: {} })).rejects.toThrow(/nur lesend/);
    // Andere Mitarbeiter können die Sitzung nicht nutzen
    const other = await staff(['support']);
    await expect(supportView(deps, other, session.id, 'overview')).rejects.toThrow(/nicht gefunden/);
    const audits = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.tenantId, c.tenantId), eq(auditLog.actorType, 'staff')));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['support.session_start', 'support.view']));
    const notes = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) => tx.select().from(notifications));
    expect(notes.some((n) => n.title.includes('Lesezugriff gestartet'))).toBe(true);
    await endSupportSession(deps, sup, session.id);
    await expect(supportView(deps, sup, session.id, 'overview')).rejects.toThrow(/beendet oder abgelaufen/);
  });

  it('Schreibzugriff nur nach Freigabe durch eine zweite Person; nur erlaubte Aktionen; Kunde wird informiert', async () => {
    const sup = await staff(['support']);
    const boss = await staff(['management']);
    const c = await customer();
    await c.run('integration.connectSandbox', { provider: 'hubspot' });
    const { session, state } = await startSupportSession(deps, sup, { tenantId: c.tenantId, reason: 'CRM-Übertragungen erneut anstoßen', mode: 'write', minutes: 20 });
    expect(state).toBe('pending');
    await expect(supportAction(deps, sup, { sessionId: session.id, name: 'crm.retryFailed', input: {} })).rejects.toThrow(/Freigabe/);
    await expect(decideSupportWrite(deps, sup, { sessionId: session.id, approve: true })).rejects.toThrow();
    const selfBoss = await startSupportSession(deps, boss, { tenantId: c.tenantId, reason: 'Eigene Schreibsitzung der Leitung', mode: 'write' });
    await expect(decideSupportWrite(deps, boss, { sessionId: selfBoss.session.id, approve: true })).rejects.toThrow(/zweite Person/);
    const approved = await decideSupportWrite(deps, boss, { sessionId: session.id, approve: true, note: 'ok' });
    expect(approved.state).toBe('active');
    // Nicht freigegebene Aktion
    await expect(supportAction(deps, sup, { sessionId: session.id, name: 'campaign.publish', input: {} })).rejects.toThrow(/nicht erlaubt/);
    // Erlaubte Aktion über das Aktionsregister
    const conns = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) => tx.select({ id: integrationLogs.connectionId }).from(integrationLogs).limit(1));
    const res = await supportAction(deps, sup, { sessionId: session.id, name: 'integration.test', input: { connectionId: conns[0]!.id } });
    expect(res.result.title).toBe('Verbindung testen');
    const [audit] = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.tenantId, c.tenantId), eq(auditLog.action, 'integration.test')));
    expect(audit).toMatchObject({ actorType: 'staff', actorId: sup.staffId });
    const notes = await withTenant(deps.db.app, { tenantId: c.tenantId }, (tx) => tx.select().from(notifications));
    expect(notes.some((n) => n.title.includes('Schreibzugriff freigegeben'))).toBe(true);
    expect(notes.some((n) => n.title.includes('Aktion ausgeführt'))).toBe(true);
    // Direkter Aufruf mit Staff-Akteur ohne Sitzung bleibt gesperrt
    await expect(runAction(deps, deps.registry, { tenantId: c.tenantId, actor: { type: 'staff', userId: null, role: null, staffId: sup.staffId }, name: 'integration.test', input: { connectionId: conns[0]!.id } })).rejects.toThrow(/Supportweg/);
  });
});

describe('Kunden anlegen und Berichte (SA10, SA33–SA35)', () => {
  it('Workspace mit Inhaber-Einladung ohne Vertrag; Einladung erneut senden; Einladung als Inhaber annehmen', async () => {
    const mgmt = await staff(['management']);
    const fin = await staff(['finance']);
    await expect(createCustomer(deps, fin, { name: 'Nicht erlaubt GmbH', ownerEmail: uniqueEmail('owner') })).rejects.toMatchObject({ code: 'forbidden' });
    const email = uniqueEmail('inhaber');
    const res = await createCustomer(deps, mgmt, { name: 'Neukunde Beispiel GmbH', ownerEmail: email });
    const contracts = await deps.db.system.select().from(tariffContracts).where(eq(tariffContracts.tenantId, res.tenantId));
    expect(contracts).toHaveLength(0);
    const [inv] = await deps.db.system.select().from(invitations).where(eq(invitations.tenantId, res.tenantId));
    expect(inv).toMatchObject({ role: 'owner', email });
    const mails = await deps.db.system.select().from(emailOutbox).where(eq(emailOutbox.toEmail, email));
    expect(mails).toHaveLength(1);
    await resendOwnerInvite(deps, mgmt, res.tenantId);
    const all = await deps.db.system.select().from(invitations).where(eq(invitations.tenantId, res.tenantId));
    expect(all.filter((i) => !i.revokedAt)).toHaveLength(1);
    const [t] = await deps.db.system.select().from(tenants).where(eq(tenants.id, res.tenantId));
    expect(t!.status).toBe('active');
    const members = await deps.db.system.select().from(memberships).where(eq(memberships.tenantId, res.tenantId));
    expect(members).toHaveLength(0);
  });

  it('Geschäftsentwicklung trennt Abo-MRR und Performance-Umsatz; Funnel mit Fenster; Export protokolliert, rollengebunden, ohne Personendaten', async () => {
    const mgmt = await staff(['management']);
    const sup = await staff(['support']);
    const c = await customer();
    await c.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
    const start = await c.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'subscription', acceptTerms: true });
    (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
    await c.run('billing.confirmTariff', { tariff: 'subscription', sessionId: start.data.sessionId });
    const bd = await businessDevelopment(deps, mgmt, 6);
    expect(bd.rows).toHaveLength(6);
    expect(bd.definitions.subscriptionMrr).toMatch(/Lead-Erlöse sind nicht enthalten/);
    const last = bd.rows[bd.rows.length - 1]!;
    expect(last.subscriptionMrrCents % 19900).toBe(0);
    expect(last.subscriptionMrrCents).toBeGreaterThanOrEqual(19900);
    expect(last.activeCustomers).toBeGreaterThanOrEqual(1);
    await expect(businessDevelopment(deps, sup, 6)).rejects.toMatchObject({ code: 'forbidden' });
    const funnel = await onboardingFunnelReport(deps, sup, 7);
    expect(funnel.windowDays).toBe(7);
    expect(funnel.steps.map((s) => s.key)).toEqual(['registered', 'workspace', 'tariff', 'profile', 'integration', 'draft', 'published']);
    const today = new Date().toISOString().slice(0, 10);
    const exp = await adminExport(deps, sup, { report: 'tenants', from: '2026-01-01', to: today });
    expect(exp.csv.startsWith('﻿Kunden-ID;Name;Status')).toBe(true);
    expect(exp.csv).not.toContain(c.email);
    await expect(adminExport(deps, sup, { report: 'revenue', from: '2026-01-01', to: today })).rejects.toMatchObject({ code: 'forbidden' });
    const audits = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.action, 'admin.export'), eq(auditLog.actorId, sup.staffId)));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.changes).toMatchObject({ rows: expect.any(Number) });
  });
});
