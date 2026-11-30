/**
 * Proaktive Begleitung (O39) und Onboarding-Analyse (O40, SA13): Hinweise nur aus echten Zuständen, sortiert nach
 * Dringlichkeit, mandantengetrennt; Schrittzeiten datensparsam; Abbruchstelle; Support-Hinweis mit Rollen,
 * Protokoll und Sperrfrist; aggregierte Abbruchanalyse.
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { approvals, auditLog, campaignPlatforms, integrationConnections, notifications, onboardingProgress, withTenant, type Tx } from '@okun/db';
import {
  adminTenantOnboarding,
  createStaffUser,
  dropOffOf,
  onboardingDropOffReport,
  onboardingStateTracked,
  proactiveGuidance,
  resolveStaffSession,
  runAction,
  sendOnboardingHint,
  staffConfirmMfa,
  staffLogin,
  staffStartMfa,
  type Actor,
  type StaffSession,
} from '../src/index.js';
import { totpCode } from '../src/crypto.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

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
  return { ...u, run, tx };
}

describe('Proaktive Begleitung (O39)', () => {
  it('erkennt blockierte Veröffentlichung, gestörte Verbindung, offene Freigabe und fehlende Pflichtdaten – nur im eigenen Mandanten', async () => {
    const t = await setup();
    const other = await setup();
    let items = await t.tx((x) => proactiveGuidance(x, t.tenantId));
    expect(items.map((i) => i.key)).toEqual(['onboarding']);
    expect(items[0]).toMatchObject({ kind: 'missing', linkPath: expect.stringMatching(/^\//) });

    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Herbstaktion', goalType: 'leads' });
    await t.tx(async (x) => {
      await x.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform: 'meta', status: 'rejected', lastError: { code: 'policy', message: 'Anzeige verstößt gegen die Richtlinie zu Vorher-nachher-Bildern.', at: new Date().toISOString() } });
      await x.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'hubspot', mode: 'live', status: 'expired' });
      await x.insert(approvals).values({ tenantId: t.tenantId, kind: 'publish', subjectType: 'campaign', subjectId: c.data.campaignId, snapshot: {}, snapshotHash: 'x'.repeat(64), requestedByType: 'ai', expiresAt: new Date(Date.now() + 3600_000) });
    });
    items = await t.tx((x) => proactiveGuidance(x, t.tenantId));
    expect(items.map((i) => i.kind)).toEqual(['blocked', 'blocked', 'decision', 'missing']);
    expect(items[0]).toMatchObject({ severity: 'high', title: 'Abgelehnt: „Herbstaktion“ bei Meta', text: expect.stringMatching(/Vorher-nachher/), linkPath: `/campaigns/${c.data.campaignId}/ads` });
    expect(items[1]).toMatchObject({ title: 'Verbindung zu HubSpot abgelaufen', linkPath: '/settings/integrations' });
    expect(items[2]).toMatchObject({ title: 'Veröffentlichung von „Herbstaktion“ wartet auf Freigabe', text: expect.stringMatching(/Growth AI/) });

    // Growth AI liest dieselben Hinweise über das Aktionsregister (nur lesend)
    const ai = await t.run<{ items: unknown[] }>('guidance.list', {}, { type: 'ai', userId: t.userId, role: 'owner' });
    expect(ai.data.items).toHaveLength(4);
    // Mandantentrennung
    expect((await other.tx((x) => proactiveGuidance(x, other.tenantId))).map((i) => i.key)).toEqual(['onboarding']);
  });
});

describe('Onboarding-Analyse und Begleitung (O40, SA13)', () => {
  it('Schrittzeiten werden einmalig erfasst; Abbruchstelle nach Stillstand; Support-Hinweis mit Rollen, Protokoll und Sperrfrist', async () => {
    const t = await setup();
    await t.run('offer.create', { name: 'Dachcheck', description: 'Prüfung vor Ort', activate: true });
    await t.tx((x) => onboardingStateTracked(x, t.tenantId));
    const [p1] = await t.tx((x) => x.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, t.tenantId)));
    expect(Object.keys(p1!.stepTimes)).toContain('offers');
    // Nur Schritt-Schlüssel und ISO-Zeitpunkte
    for (const [k, v] of Object.entries(p1!.stepTimes)) {
      expect(k).toMatch(/^[a-z_]+$/);
      expect(Number.isNaN(Date.parse(String(v)))).toBe(false);
    }
    await t.tx((x) => onboardingStateTracked(x, t.tenantId));
    const [p2] = await t.tx((x) => x.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, t.tenantId)));
    expect(p2!.lastProgressAt!.getTime()).toBe(p1!.lastProgressAt!.getTime());

    const support = await staff(['support']);
    let o = await adminTenantOnboarding(deps, support, t.tenantId);
    expect(o.steps.find((s) => s.key === 'offers')).toMatchObject({ done: true, doneAt: p1!.stepTimes.offers });
    expect(o.missingRequired.map((m) => m.key)).toEqual(expect.arrayContaining(['tariff', 'ad_accounts', 'first_campaign']));
    expect(o.dropOff).toBeNull();

    // 10 Tage ohne Fortschritt → Abbruchstelle beim ersten offenen Pflichtschritt
    await t.tx((x) => x.update(onboardingProgress).set({ lastProgressAt: new Date(Date.now() - 10 * 86400_000) }).where(eq(onboardingProgress.tenantId, t.tenantId)));
    o = await adminTenantOnboarding(deps, support, t.tenantId);
    expect(o.dropOff).toMatchObject({ step: o.missingRequired[0]!.key, daysInactive: 10 });

    // Hinweis: nur Support/Geschäftsführung, protokolliert, höchstens einmal je Schritt und Tag
    const audit = await staff(['audit']);
    await expect(sendOnboardingHint(deps, audit, { tenantId: t.tenantId, step: 'ad_accounts' })).rejects.toMatchObject({ code: 'forbidden' });
    await sendOnboardingHint(deps, support, { tenantId: t.tenantId, step: 'ad_accounts', note: 'Bei Fragen ruf uns gern an.' });
    await expect(sendOnboardingHint(deps, support, { tenantId: t.tenantId, step: 'ad_accounts' })).rejects.toThrow(/24 Stunden/);
    const [n] = await t.tx((x) => x.select().from(notifications).where(eq(notifications.type, 'system')));
    expect(n).toMatchObject({ title: 'Tipp vom OKUN-Support: Werbekonten verbinden', linkPath: '/settings/integrations' });
    expect(n!.body).toMatch(/Werbekonto/);
    const [entry] = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.tenantId, t.tenantId), eq(auditLog.action, 'onboarding.hint_sent')));
    expect(entry).toMatchObject({ actorType: 'staff', changes: { step: 'ad_accounts', withNote: true } });
    o = await adminTenantOnboarding(deps, support, t.tenantId);
    expect(o.hints[0]).toMatchObject({ step: 'ad_accounts', label: 'Werbekonten verbinden' });

    // Aggregierte Abbruchanalyse über die Kohorte
    const r = await onboardingDropOffReport(deps, audit, 30);
    expect(r.cohortSize).toBeGreaterThanOrEqual(1);
    expect(r.steps.find((s) => s.key === 'offers')!.reached).toBeGreaterThanOrEqual(1);
    expect(r.steps.reduce((sum, s) => sum + s.stalled, 0)).toBeGreaterThanOrEqual(1);
  });

  it('dropOffOf: abgeschlossen oder kürzlich aktiv → keine Abbruchstelle', () => {
    const steps = [
      { key: 'company' as const, label: 'Unternehmensdaten', required: true, done: true },
      { key: 'tariff' as const, label: 'Preismodell', required: true, done: false },
    ] as never;
    const created = new Date(Date.now() - 30 * 86400_000);
    expect(dropOffOf({ steps, completedAt: null }, new Date(Date.now() - 2 * 86400_000), created)).toBeNull();
    expect(dropOffOf({ steps, completedAt: new Date().toISOString() }, null, created)).toBeNull();
    expect(dropOffOf({ steps, completedAt: null }, null, created)).toMatchObject({ step: 'tariff', daysInactive: 30 });
  });
});
