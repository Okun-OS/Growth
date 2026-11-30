/**
 * Interner Assistent (SA36): regelbasierter Lagebericht aus Live-Daten – Abschnitte je Rolle, Maßnahmenentwürfe mit
 * Verweis auf bestehende Vorgänge, nur Aggregate (keine Kundennamen), keine Änderungen.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { auditLog, inboundWebhookEvents, integrationConnections, jobs, withTenant } from '@okun/db';
import { createStaffUser, internalStatusReport, resolveStaffSession, staffConfirmMfa, staffLogin, staffStartMfa, type StaffSession } from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${randomUUID().slice(0, 8)}@okun.test`;
  await createStaffUser(deps, { email, displayName: 'Test Mitarbeiter', roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

describe('Interner Assistent: Lagebericht (SA36)', () => {
  it('erkennt Fehlerlagen mit Maßnahmenentwurf, Abschnitte je Rolle, nur Aggregate, ändert nichts', async () => {
    const u = await createUserWithTenant(deps);
    const tenantName = (await deps.db.system.query.tenants.findFirst({ where: (t, { eq }) => eq(t.id, u.tenantId) }))!.name;
    // Fehlerlagen der letzten 7 Tage
    await deps.db.system.insert(jobs).values({ queue: 'report.testqueue', status: 'dead', tenantId: u.tenantId, lastError: 'Testfehler', finishedAt: new Date() });
    await deps.db.system.insert(inboundWebhookEvents).values({ provider: 'meta_leads', externalEventId: `report-${randomUUID()}`, tenantId: u.tenantId, eventType: 'leadgen', signatureValid: true, status: 'failed', error: 'Testfehler' });
    await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.insert(integrationConnections).values({ tenantId: u.tenantId, provider: 'meta_ads', mode: 'live', status: 'expired', accountLabel: 'Live-Konto (Test-Fixture)' }));
    // Sitzungen zuerst (Anmeldungen werden protokolliert), danach Zählerstand des Audit-Logs
    const mgmt = await staff(['management']);
    const support = await staff(['support']);
    const finance = await staff(['finance']);
    const auditBefore = await deps.db.system.select({ id: auditLog.id }).from(auditLog);
    const r = await internalStatusReport(deps, mgmt);
    expect(r.llm).toBe(false);
    expect(r.sections.map((s) => s.key)).toEqual(['operations', 'customers', 'business', 'quality']);
    const ops = r.sections.find((s) => s.key === 'operations')!;
    const keys = ops.findings.map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['dead_jobs', 'webhooks', 'integrations']));
    const dead = ops.findings.find((f) => f.key === 'dead_jobs')!;
    expect(dead.detail).toMatch(/report\.testqueue/);
    expect(dead.link).toEqual({ label: 'Jobs öffnen', path: '/admin/system?tab=jobs' });
    expect(ops.findings.find((f) => f.key === 'integrations')!.title).toMatch(/Live-Verbindungen mit Fehler oder abgelaufenen Rechten/);
    // Maßnahmenentwürfe: nach Wichtigkeit, mit Verweis; Bericht als Text
    expect(r.measures.length).toBeGreaterThan(0);
    expect(r.measures[0]!.severity).toBe('high');
    expect(r.text).toContain('## Maßnahmenentwürfe');
    expect(r.text).toContain('Betrieb & Fehler');
    // Nur Aggregate: keine Kundennamen im Bericht
    expect(JSON.stringify(r)).not.toContain(tenantName);

    // Rollen: Support ohne Geschäftszahlen, Finance ohne Betriebsdetails
    const sup = await internalStatusReport(deps, support);
    expect(sup.sections.map((s) => s.key)).toEqual(['operations', 'customers']);
    const fin = await internalStatusReport(deps, finance);
    expect(fin.sections.map((s) => s.key)).toEqual(['business', 'quality']);
    await expect(internalStatusReport(deps, null)).rejects.toThrow(/Superadmin/);

    // Rein lesend: kein Audit-Eintrag, keine Änderung
    const auditAfter = await deps.db.system.select({ id: auditLog.id }).from(auditLog);
    expect(auditAfter.length).toBe(auditBefore.length);
  });
});
