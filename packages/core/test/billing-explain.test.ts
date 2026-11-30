/**
 * Kosten und Abrechnungsnachweise erklärt (B12): deterministisch aus den Nachweisen, genau ein Tarif, netto, ohne
 * Umklassifizierung. Die KI darf erklären, aber keinen Abrechnungsstatus ändern und keine Reklamation einreichen.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { billingLeadRecords, campaignPlatforms, campaigns, integrationConnections, withTenant } from '@okun/db';
import { SandboxPayments } from '@okun/integrations';
import { explainBilling, explainLeadBilling, ingestLead, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const period = new Date().toISOString().slice(0, 7);
/** Beträge enthalten ein geschütztes Leerzeichen vor „€“ (Intl) – für Vergleiche normalisieren. */
const n = (s: string | undefined | null) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, actor, run, tx };
}
type T = Awaited<ReturnType<typeof setup>>;

async function activateTariff(t: T, tariff: 'subscription' | 'performance') {
  await t.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff, acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await t.run('billing.confirmTariff', { tariff, sessionId: start.data.sessionId });
}

/** Kampagne gilt als über eine Live-Verbindung veröffentlicht (Abrechnungsvoraussetzung, wie in core-chain.test.ts). */
async function publishedCampaign(t: T) {
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Wärmepumpe Neukunden', goalType: 'leads' });
  await t.tx(async (tx) => {
    await tx.update(campaigns).set({ status: 'active', everPublished: true, platforms: ['meta'] }).where(eq(campaigns.id, c.data.campaignId));
    const [conn] = await tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'meta_ads', mode: 'live', status: 'connected', accountLabel: 'Live-Konto (Test-Fixture)', connectedAt: new Date() }).returning();
    await tx.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform: 'meta', connectionId: conn!.id, status: 'active', externalCampaignId: `live_fixture_${c.data.campaignId.slice(0, 8)}` });
  });
  return c.data.campaignId;
}

const lead = (t: T, campaignId: string, id: string, contact: Record<string, string>) =>
  t.tx((tx) => ingestLead(tx, t.tenantId, { platform: 'meta', source: 'meta_form', campaignId, externalLeadId: id, submittedAt: new Date(), contact }));

describe('Kosten und Abrechnungsnachweise erklärt (B12)', () => {
  it('Performance: Leadgebühren, Ausschlussgründe, Reklamation und Einzelnachweis – rein lesend', async () => {
    const t = await setup();
    await activateTariff(t, 'performance');
    const cid = await publishedCampaign(t);
    const a = await lead(t, cid, 'E1', { fullName: 'Jana Winter', email: 'jana.winter@beispiel-handwerk.de' });
    await lead(t, cid, 'E2', { fullName: 'Ole Brandt', phone: '+49 30 1234567' });
    const dup = await lead(t, cid, 'E3', { fullName: 'Jana Winter', email: 'JANA.WINTER@beispiel-handwerk.de' });
    await t.run('lead.createTestLead', { campaignId: cid });
    expect(dup.billingStatus).toBe('excluded');

    const e = await t.tx((tx) => explainBilling(tx, t.tenantId, period));
    expect(e.totals).toMatchObject({ billable: 2, excluded: 2, inReview: 0, credited: 0, leadFeesCents: 10000, softwareFeeCents: 0 });
    const text = (key: string) => n(e.statements.find((s) => s.key === key)?.text);
    expect(e.statements[0]).toMatchObject({ key: 'sandbox', tone: 'sandbox' });
    expect(text('tariff')).toBe('Tarif Growth Performance: 50 € netto je abrechenbarem Lead, keine Grundgebühr.');
    expect(text('lead_fees')).toBe('Bisher 2 abrechenbare Leads × 50 € = 100 € netto Leadgebühren (vorläufig bis zum Monatsabschluss).');
    expect(text('excluded')).toMatch(/^2 Eintragungen werden nicht berechnet: .*1 × Dublette/);
    expect(text('excluded')).toMatch(/1 × Testlead/);
    expect(text('sales')).toMatch(/keine Voraussetzung der Abrechnung/);
    expect(e.statements.some((s) => s.key === 'software_fee')).toBe(false);

    // Einzelnachweis mit lesbaren Prüfschritten
    const one = await t.tx((tx) => explainLeadBilling(tx, t.tenantId, a.leadId));
    expect(n(one.summary)).toBe('Abrechenbar mit 50 € netto (Tarif Growth Performance): Alle Prüfungen sind erfüllt – Vertriebserfolg spielt keine Rolle.');
    expect(one.steps.map((s) => s.label)).toEqual(expect.arrayContaining(['Zuordnung zur Anzeige', 'Pflichtkontaktdaten', 'Dublette', 'Vertriebserfolg']));
    expect(one.canDispute).toBe(true);
    const d = await t.tx((tx) => explainLeadBilling(tx, t.tenantId, dup.leadId));
    expect(d.summary).toMatch(/^Nicht berechnet: Dublette – /);
    expect(d.canDispute).toBe(false);

    // Reklamation: nur der Mensch reicht ein; danach offen, Lead bleibt abrechenbar
    const ai: Actor = { type: 'ai', userId: t.userId, role: 'owner' };
    await expect(t.run('lead.dispute', { leadId: a.leadId, reason: 'duplicate', description: 'Die KI soll das nicht dürfen.' }, ai)).rejects.toMatchObject({ code: 'forbidden' });
    await t.run('lead.dispute', { leadId: a.leadId, reason: 'invalid_data', description: 'Die E-Mail-Adresse existiert laut Rückläufer nicht.' });
    const after = await t.tx((tx) => explainBilling(tx, t.tenantId, period));
    expect(after.disputes).toEqual({ open: 1, accepted: 0, rejected: 0 });
    expect(after.statements.find((s) => s.key === 'disputes_open')?.text).toMatch(/^1 Reklamation ist offen/);
    const oneAfter = await t.tx((tx) => explainLeadBilling(tx, t.tenantId, a.leadId));
    expect(oneAfter).toMatchObject({ status: 'billable', canDispute: false, dispute: { status: 'open', reason: 'Nachweislich falsche Daten' } });

    // Growth AI darf erklären (lesend) – der Abrechnungsstatus bleibt unverändert
    const before = await t.tx((tx) => tx.select({ id: billingLeadRecords.id, status: billingLeadRecords.status, price: billingLeadRecords.priceCents }).from(billingLeadRecords));
    const res = await t.run<{ statements: unknown[] }>('billing.explain', {}, ai);
    expect(n(res.summary)).toMatch(/100 € netto Leadgebühren/);
    const lr = await t.run<{ summary: string }>('billing.explain', { leadId: dup.leadId }, ai);
    expect(lr.summary).toMatch(/Dublette/);
    const unchanged = await t.tx((tx) => tx.select({ id: billingLeadRecords.id, status: billingLeadRecords.status, price: billingLeadRecords.priceCents }).from(billingLeadRecords));
    expect(unchanged).toEqual(before);

    // Rollenmatrix: Vertrieb hat kein Leserecht auf die Abrechnung
    await expect(t.run('billing.explain', {}, { type: 'user', userId: t.userId, role: 'sales' })).rejects.toMatchObject({ code: 'forbidden' });

    // Mandantentrennung
    const other = await setup();
    const foreign = await other.tx((tx) => explainBilling(tx, other.tenantId, period));
    expect(foreign.totals).toMatchObject({ billable: 0, excluded: 0, leadFeesCents: 0 });
    await expect(other.tx((tx) => explainLeadBilling(tx, other.tenantId, a.leadId))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('Subscription: Softwaregebühr, gültige Leads ohne Leadgebühr', async () => {
    const t = await setup();
    await activateTariff(t, 'subscription');
    const cid = await publishedCampaign(t);
    const l = await lead(t, cid, 'S1', { fullName: 'Mira Hahn', email: 'mira.hahn@beispiel-praxis.de' });
    const e = await t.tx((tx) => explainBilling(tx, t.tenantId, period));
    expect(e.totals).toMatchObject({ billable: 1, leadFeesCents: 0, softwareFeeCents: 19900 });
    expect(n(e.statements.find((s) => s.key === 'tariff')?.text)).toBe('Tarif Growth Subscription: 199 € netto pro Monat, keine Gebühr je Lead.');
    expect(n(e.statements.find((s) => s.key === 'software_fee')?.text)).toMatch(/199 € netto für den Monat – unabhängig von der Zahl der Leads \(1 gültiger Lead nachgewiesen\)/);
    expect(e.statements.some((s) => s.key === 'lead_fees')).toBe(false);
    const one = await t.tx((tx) => explainLeadBilling(tx, t.tenantId, l.leadId));
    expect(one.summary).toBe('Gültiger Lead ohne Leadgebühr (Tarif Growth Subscription).');
    expect(one.canDispute).toBe(false);
  });

  it('kein Tarif im Monat: Nachweis ohne Berechnung; KI-Werkzeuge können Abrechnung nie ändern', async () => {
    const t = await setup();
    const e = await t.tx((tx) => explainBilling(tx, t.tenantId, '2026-01', new Date('2026-03-01T00:00:00Z')));
    expect(e.current).toBe(false);
    expect(e.monthLabel).toBe('Januar 2026');
    expect(e.statements[0]).toMatchObject({ key: 'tariff', text: 'Im Januar 2026 war kein Tarif aktiv – Leads werden nachgewiesen, aber nicht berechnet.' });
    // Jede KI-freigegebene Aktion mit Abrechnungsbezug ist rein lesend
    const billingRelated = deps.registry.list().filter((a) => a.name.startsWith('billing.') || a.name === 'lead.dispute');
    expect(billingRelated.map((a) => a.name)).toEqual(expect.arrayContaining(['billing.explain', 'lead.dispute', 'billing.confirmTariff']));
    expect(billingRelated.filter((a) => a.aiExposed && a.effect !== 'read').map((a) => a.name)).toEqual([]);
  });
});
