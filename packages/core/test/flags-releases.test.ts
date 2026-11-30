/**
 * Feature-Management mit abgesichertem Rollout (SA29/SA32) und Änderungsprotokoll (SA32).
 * Flags und Versionen sind global – Schlüssel und Versionen je Lauf zufällig, damit Tests unabhängig bleiben.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { campaigns, integrationConnections, integrationResources, systemReleases, withTenant } from '@okun/db';
import {
  adminFlags,
  createStaffUser,
  customerReleaseNotes,
  isFeatureEnabled,
  listReleases,
  preflightCampaign,
  publishRelease,
  resolveStaffSession,
  rollbackRelease,
  runAction,
  saveRelease,
  setFeatureFlag,
  setFlagAssignment,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const rnd = () => Math.random().toString(36).slice(2, 8);
const num = () => 1000 + Math.floor(Math.random() * 8999);

async function staff(roles: ('management' | 'finance' | 'support' | 'tech' | 'audit')[]): Promise<StaffSession> {
  const email = `staff-${rnd()}${rnd()}@okun.test`;
  await createStaffUser(deps, { email, displayName: 'Test Mitarbeiter', roles, password: 'Sehr-sicheres-Passwort-2026' });
  const { token, session } = await staffLogin(deps, { email, password: 'Sehr-sicheres-Passwort-2026' });
  const { secret } = await staffStartMfa(deps, session);
  await staffConfirmMfa(deps, session, totpCode(secret));
  return (await resolveStaffSession(deps, token)) as StaffSession;
}

const enabledFor = (tenantId: string, key: string) => withTenant(deps.db.app, { tenantId }, (tx) => isFeatureEnabled(tx, key));

describe('Feature-Management: Rollout nur mit Bestätigung (SA29/SA32)', () => {
  it('Kundenzuweisung vor Standard, Abhängigkeiten, Rollout/Rücknahme mit Bestätigung, Historie', async () => {
    const tech = await staff(['tech']);
    const audit = await staff(['audit']);
    const base = `t_basis_${rnd()}`;
    const feat = `t_funktion_${rnd()}`;
    await setFeatureFlag(deps, tech, { key: base, description: 'Basis', defaultEnabled: false, reason: 'Neues Flag angelegt' });
    await setFeatureFlag(deps, tech, { key: feat, description: 'Funktion', defaultEnabled: false, dependsOn: [base], reason: 'Neues Flag angelegt' });
    await expect(setFeatureFlag(deps, audit, { key: feat, defaultEnabled: false, reason: 'Nur lesen erlaubt' })).rejects.toMatchObject({ code: 'forbidden' });

    // Rollout für alle: ohne Bestätigung abgelehnt, mit Bestätigung erst nach den Abhängigkeiten
    await expect(setFeatureFlag(deps, tech, { key: feat, defaultEnabled: true, reason: 'Nach erfolgreichem Pilot für alle' })).rejects.toMatchObject({ code: 'validation' });
    await expect(setFeatureFlag(deps, tech, { key: feat, defaultEnabled: true, reason: 'zu kurz', confirm: feat })).rejects.toMatchObject({ code: 'validation' });
    await expect(setFeatureFlag(deps, tech, { key: feat, defaultEnabled: true, reason: 'Nach erfolgreichem Pilot für alle', confirm: feat })).rejects.toMatchObject({ code: 'precondition_failed' });

    // Ausgewählte Kunden: Abhängigkeit muss für den Kunden aktiv sein
    const a = await createUserWithTenant(deps);
    const b = await createUserWithTenant(deps);
    await expect(setFlagAssignment(deps, tech, { key: feat, tenantId: a.tenantId, enabled: true, reason: 'Pilotkunde' })).rejects.toMatchObject({ code: 'precondition_failed' });
    await setFlagAssignment(deps, tech, { key: base, tenantId: a.tenantId, enabled: true, reason: 'Pilotkunde Basis' });
    await setFlagAssignment(deps, tech, { key: feat, tenantId: a.tenantId, enabled: true, reason: 'Pilotkunde' });
    expect(await enabledFor(a.tenantId, feat)).toBe(true);
    expect(await enabledFor(b.tenantId, feat)).toBe(false);

    // Rollout für alle (Abhängigkeit zuerst), danach gezielte Ausnahme und Rücknahme der Basis
    await setFeatureFlag(deps, tech, { key: base, defaultEnabled: true, reason: 'Basis für alle freigegeben', confirm: base });
    const r = await setFeatureFlag(deps, tech, { key: feat, defaultEnabled: true, reason: 'Funktion für alle freigegeben', confirm: feat });
    expect(r).toMatchObject({ rolledOut: true, rolledBack: false });
    expect(await enabledFor(b.tenantId, feat)).toBe(true);
    await setFlagAssignment(deps, tech, { key: feat, tenantId: b.tenantId, enabled: false, reason: 'Kunde meldet ein Problem' });
    expect(await enabledFor(b.tenantId, feat)).toBe(false);
    const back = await setFeatureFlag(deps, tech, { key: base, defaultEnabled: false, reason: 'Basis wegen Fehler zurückgenommen', confirm: base });
    expect(back).toMatchObject({ rolledBack: true });
    const c = await createUserWithTenant(deps);
    expect(await enabledFor(c.tenantId, feat)).toBe(false); // Standard ein, aber Abhängigkeit aus
    expect(await enabledFor(a.tenantId, feat)).toBe(true); // Pilotkunde behält beide Zuweisungen
    await setFlagAssignment(deps, tech, { key: feat, tenantId: b.tenantId, enabled: null, reason: 'Problem behoben' });

    // Zyklen und der globale Stopp sind ausgeschlossen
    await expect(setFeatureFlag(deps, tech, { key: base, defaultEnabled: false, dependsOn: [feat], reason: 'Zyklus anlegen' })).rejects.toMatchObject({ code: 'validation' });
    await expect(setFeatureFlag(deps, tech, { key: 'global_job_stop', defaultEnabled: true, reason: 'Über Flags stoppen', confirm: 'global_job_stop' })).rejects.toMatchObject({ code: 'precondition_failed' });

    // Historie und Abhängigkeiten sichtbar (auch für Audit)
    const list = await adminFlags(deps, audit);
    const f = list.find((x) => x.key === feat)!;
    expect(f.dependsOn).toEqual([base]);
    expect(f.history.map((h) => h.action)).toEqual(expect.arrayContaining(['feature_flag.created', 'feature_flag.rolled_out', 'feature_flag.assigned', 'feature_flag.assignment_removed']));
    expect(f.assignments.map((x) => x.tenantId)).toEqual([a.tenantId]);
    expect(list.find((x) => x.key === base)!.dependents).toEqual([feat]);
  });
});

describe('Live-Veröffentlichung schrittweise freischalten (SA29)', () => {
  it('Freigabe-Vorprüfung blockiert Live-Konten ohne Freischaltung; Pilotkunde per Zuweisung', async () => {
    const tech = await staff(['tech']);
    await setFeatureFlag(deps, tech, { key: 'live_publishing_meta', description: 'Echte Veröffentlichung über die Meta Marketing API', defaultEnabled: false, reason: 'Testvoraussetzung' });
    const u = await createUserWithTenant(deps);
    const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
    const c = await runAction<{ campaignId: string }>(deps, deps.registry, { tenantId: u.tenantId, actor, name: 'campaign.createDraft', input: { name: 'Live-Pilot', goalType: 'leads' } });
    await withTenant(deps.db.app, { tenantId: u.tenantId }, async (tx) => {
      await tx.update(campaigns).set({ platforms: ['meta'] }).where(eq(campaigns.id, c.data.campaignId));
      const [conn] = await tx.insert(integrationConnections).values({ tenantId: u.tenantId, provider: 'meta_ads', mode: 'live', status: 'connected', accountLabel: 'Live-Konto (Test-Fixture)', connectedAt: new Date() }).returning();
      await tx.insert(integrationResources).values({ tenantId: u.tenantId, connectionId: conn!.id, resourceType: 'meta_ad_account', externalId: 'act_fixture', name: 'Werbekonto', selected: 1, permissionsOk: 1, paymentStatus: 'ok' });
    });
    const codes = async () => (await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => preflightCampaign(deps, tx, c.data.campaignId))).platforms[0]!.issues.map((i) => i.code);
    expect(await codes()).toContain('live_not_enabled');
    await setFlagAssignment(deps, tech, { key: 'live_publishing_meta', tenantId: u.tenantId, enabled: true, reason: 'Pilotkunde für Live-Veröffentlichung' });
    expect(await codes()).not.toContain('live_not_enabled');
    const flag = (await adminFlags(deps, tech)).find((f) => f.key === 'live_publishing_meta')!;
    expect(flag.effect).toMatch(/Freigabe-Vorprüfung/);
  });
});

describe('Änderungsprotokoll (SA32)', () => {
  it('Entwurf → veröffentlicht → zurückgenommen; Kunden sehen nur veröffentlichte Kundeneinträge', async () => {
    const tech = await staff(['tech']);
    const support = await staff(['support']);
    const v = `${num()}.${num()}.${num()}`;
    const entry = { version: v, title: 'Kosten verständlich erklärt', notes: 'In der Abrechnung siehst du, wie sich deine Kosten zusammensetzen.', audience: 'customers' as const };
    await expect(saveRelease(deps, support, entry)).rejects.toMatchObject({ code: 'forbidden' });
    const { id } = await saveRelease(deps, tech, { ...entry, testStatus: 'failed' });
    await expect(publishRelease(deps, tech, id)).rejects.toMatchObject({ code: 'precondition_failed' });
    await saveRelease(deps, tech, { ...entry, id, testStatus: 'passed' });

    const u = await createUserWithTenant(deps);
    const seen = async () => (await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => customerReleaseNotes(tx))).map((n) => n.version);
    expect(await seen()).not.toContain(v);
    await publishRelease(deps, tech, id);
    expect(await seen()).toContain(v);

    // Veröffentlicht = unveränderlich; Versionen eindeutig; interne Einträge nie für Kunden
    await expect(saveRelease(deps, tech, { ...entry, id, title: 'Nachträglich geändert' })).rejects.toMatchObject({ code: 'precondition_failed' });
    await expect(saveRelease(deps, tech, { ...entry, title: 'Doppelte Version' })).rejects.toMatchObject({ code: 'conflict' });
    const internal = await saveRelease(deps, tech, { version: `${v}-intern`, title: 'Interne Wartung', audience: 'internal' });
    await publishRelease(deps, tech, internal.id);
    expect(await seen()).not.toContain(`${v}-intern`);

    // Rücknahme nur begründet; danach nicht mehr in den Neuigkeiten
    await expect(rollbackRelease(deps, tech, { id, reason: 'kurz' })).rejects.toThrow();
    await rollbackRelease(deps, tech, { id, reason: 'Darstellung fehlerhaft – Version zurückgenommen' });
    expect(await seen()).not.toContain(v);
    const list = await listReleases(deps, support);
    expect(list.find((x) => x.id === id)).toMatchObject({ status: 'rolled_back', statusReason: 'Darstellung fehlerhaft – Version zurückgenommen', approvedByName: 'Test Mitarbeiter', createdByName: 'Test Mitarbeiter' });

    // Die Kundenanwendung kann das Protokoll nur lesen
    const denied = await withTenant(deps.db.app, { tenantId: u.tenantId }, (tx) => tx.insert(systemReleases).values({ version: '0.0.1', title: 'Manipulation' })).then(
      () => null,
      (e: { cause?: { code?: string } }) => e.cause?.code,
    );
    expect(denied).toBe('42501'); // insufficient_privilege
  });
});
