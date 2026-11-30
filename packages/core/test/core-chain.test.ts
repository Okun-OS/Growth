import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { billingLeadRecords, campaignPlatforms, campaigns, integrationConnections, platformMetricsDaily, tariffContracts, withTenant } from '@okun/db';
import { resolvePeriod, todayInTimezone } from '@okun/shared';
import { SandboxPayments } from '@okun/integrations';
import { computeKpis, decideBilling, ingestLead, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor, key?: string) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input, idempotencyKey: key });
  return { ...u, actor, ai, run };
}

async function activateTariff(t: Awaited<ReturnType<typeof setup>>, tariff: 'subscription' | 'performance') {
  await t.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff, acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  return t.run('billing.confirmTariff', { tariff, sessionId: start.data.sessionId });
}

async function publishedCampaign(t: Awaited<ReturnType<typeof setup>>) {
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Neukunden B2B', goalType: 'leads' });
  // Für Abrechnungstests: Kampagne gilt als über eine LIVE-Verbindung veröffentlicht (Plattform-ID vorhanden).
  // Testveröffentlichungen über Sandbox-Verbindungen begründen nie eine Abrechnung (eigener Test unten).
  await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
    await tx.update(campaigns).set({ status: 'active', everPublished: true, platforms: ['meta'] }).where(eq(campaigns.id, c.data.campaignId));
    const [conn] = await tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'meta_ads', mode: 'live', status: 'connected', accountLabel: 'Live-Konto (Test-Fixture)', connectedAt: new Date() }).returning();
    await tx.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform: 'meta', connectionId: conn!.id, status: 'active', externalCampaignId: `live_fixture_${c.data.campaignId.slice(0, 8)}` });
  });
  return c.data.campaignId;
}

describe('Kampagnenentwurf: Assistent und Growth AI teilen denselben Entwurf (E21–E23)', () => {
  it('KI legt Entwurf an, Assistent ergänzt, Revisionskonflikt wird erkannt', async () => {
    const t = await setup();
    const created = await t.run<{ campaignId: string; revision: number }>('campaign.createDraft', { name: 'KI-Automatisierung B2B', creationMode: 'ai', goalType: 'appointments', offerNote: 'KI-Automatisierung für den Mittelstand' }, t.ai);
    expect(created.summary).toContain('angelegt');
    const id = created.data.campaignId;

    const upd = await t.run<{ revision: number; steps: Record<string, string> }>('campaign.updateDraft', {
      campaignId: id,
      expectedRevision: created.data.revision,
      audience: { decisionMakers: ['Geschäftsführer'], companySizes: ['11–50'] },
      platforms: ['meta', 'google'],
      budget: { budgetType: 'daily', amountCents: 10000, startDate: '2026-12-01' },
    });
    expect(upd.data.steps.goal).toBe('complete');
    expect(upd.data.steps.budget).toBe('complete');
    // Angebot stammt aus der KI (Entwurf) → Prüfung erforderlich
    expect(upd.data.steps.offer_audience).toBe('review_required');

    // Veraltete Revision (paralleles Bearbeiten) → Konflikt statt stillem Überschreiben
    await expect(t.run('campaign.updateDraft', { campaignId: id, expectedRevision: created.data.revision, name: 'Alt' })).rejects.toMatchObject({ code: 'conflict' });

    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaigns).where(eq(campaigns.id, id)));
    expect(detail[0]!.budgetSplit).toEqual({ meta: 5000, google: 5000 });
  });

  it('Strategie im Testmodus ist gekennzeichnet; Conversion-Weg je Plattform plattformkonform', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { goalType: 'leads', offerNote: 'Beratung', platforms: ['meta', 'google'], audience: { decisionMakers: ['Inhaber'] } });
    const s = await t.run<{ isSandbox: boolean; version: number }>('campaign.generateStrategy', { campaignId: c.data.campaignId }, t.ai);
    expect(s.data.isSandbox).toBe(true);
    expect(s.summary).toContain('Testmodus');
    await expect(t.run('campaign.updateDraft', { campaignId: c.data.campaignId, conversionPaths: [{ platform: 'google', path: 'meta_instant_form' }] })).rejects.toMatchObject({ code: 'validation' });
  });

  it('gestartete Kampagnen: Budgetänderung nur über Freigabe; aktive Kampagne nicht archivierbar', async () => {
    const t = await setup();
    const id = await publishedCampaign(t);
    await expect(t.run('campaign.updateDraft', { campaignId: id, budget: { budgetType: 'daily', amountCents: 99900 } })).rejects.toMatchObject({ code: 'approval_required' });
    await expect(t.run('campaign.archive', { campaignId: id })).rejects.toMatchObject({ code: 'precondition_failed' });
    await expect(t.run('campaign.deleteDraft', { campaignId: id, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });
  });
});

describe('Lead-Eingang & Abrechnung (LC33/LC34, B01–B06)', () => {
  it('wiederholtes Webhook-Ereignis erzeugt keine zweite Anfrage und keine Doppelabrechnung', async () => {
    const t = await setup();
    await activateTariff(t, 'performance');
    const campaignId = await publishedCampaign(t);
    const input = {
      platform: 'meta' as const,
      source: 'meta_form' as const,
      campaignId,
      externalLeadId: 'meta-lead-123',
      externalEventId: 'evt-123',
      submittedAt: new Date(),
      contact: { fullName: 'Max Köhler', email: 'max@koehler-mb.de', phone: '+49 172 4567890' },
    };
    const r1 = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => ingestLead(tx, t.tenantId, input));
    const r2 = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => ingestLead(tx, t.tenantId, input));
    expect(r1.created).toBe(true);
    expect(r1.billingStatus).toBe('billable');
    expect(r2.created).toBe(false);
    expect(r2.leadId).toBe(r1.leadId);
    const recs = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords));
    expect(recs).toHaveLength(1);
    expect(recs[0]!.priceCents).toBe(5000);
    expect(recs[0]!.tariffAtEntry).toBe('performance');
  });

  it('neue legitime Anfrage desselben Kontakts bleibt getrennt, wird aber als Dublette nicht abgerechnet', async () => {
    const t = await setup();
    await activateTariff(t, 'performance');
    const campaignId = await publishedCampaign(t);
    const base = { platform: 'meta' as const, source: 'meta_form' as const, campaignId, submittedAt: new Date(), contact: { firstName: 'Sarah', lastName: 'Bauer', email: 'SARAH@bauer-logistik.de' } };
    const a = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => ingestLead(tx, t.tenantId, { ...base, externalLeadId: 'L1' }));
    const b = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => ingestLead(tx, t.tenantId, { ...base, externalLeadId: 'L2', contact: { ...base.contact, email: 'sarah@bauer-logistik.de' } }));
    expect(b.created).toBe(true);
    expect(b.contactId).toBe(a.contactId);
    expect(b.duplicateOfLeadId).toBe(a.leadId);
    expect(b.billingStatus).toBe('excluded');
  });

  it('Testleads, manuelle Leads und unvollständige Kontakte sind nie abrechenbar; Qualifizierung spielt keine Rolle', async () => {
    const t = await setup();
    await activateTariff(t, 'performance');
    const campaignId = await publishedCampaign(t);
    const test = await t.run<{ billingStatus: string }>('lead.createTestLead', { campaignId });
    expect(test.data.billingStatus).toBe('excluded');
    const manual = await t.run<{ billingStatus: string }>('lead.createManual', { firstName: 'Anna', lastName: 'B', email: 'anna@beispiel.de' });
    expect(manual.data.billingStatus).toBe('excluded');
    const noContact = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'meta', source: 'meta_form', campaignId, externalLeadId: 'X9', submittedAt: new Date(), contact: { fullName: 'Ohne Kontakt' } }),
    );
    expect(noContact.billingStatus).toBe('excluded');
    // Nicht qualifiziert, aber vollständig → abrechenbar (Qualifizierung ≠ Abrechnung)
    const unqualified = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'meta', source: 'meta_form', campaignId, externalLeadId: 'Q1', submittedAt: new Date(), contact: { fullName: 'Kein Bedarf', phone: '+49 30 1234567' }, score: { points: 0, threshold: 50, details: [] } }),
    );
    expect(unqualified.billingStatus).toBe('billable');
  });

  it('Subscription: gültige Leads werden nachgewiesen, aber ohne Leadgebühr', async () => {
    const t = await setup();
    await activateTariff(t, 'subscription');
    const campaignId = await publishedCampaign(t);
    const r = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'google', source: 'google_form', campaignId, externalLeadId: 'G1', submittedAt: new Date(), contact: { fullName: 'Lisa Wagner', email: 'lisa@wagner.de' } }),
    );
    const [rec] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, r.leadId)));
    expect(rec!.status).toBe('billable');
    expect(rec!.priceCents).toBe(0);
    expect(rec!.tariffAtEntry).toBe('subscription');
  });

  it('beide Tarife können nie gleichzeitig wirksam sein', async () => {
    const t = await setup();
    await activateTariff(t, 'subscription');
    await expect(activateTariff(t, 'performance')).rejects.toMatchObject({ code: 'precondition_failed' });
    // Auch auf Datenbankebene: überlappender Vertrag wird abgewiesen
    await expect(
      withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
        tx.insert(tariffContracts).values({ tenantId: t.tenantId, tariff: 'performance', status: 'active', priceCents: 5000, effectiveFrom: new Date(), termsVersion: 'x', acceptedAt: new Date(), paymentProvider: 'sandbox' }),
      ),
    ).rejects.toThrow();
  });

  it('Testveröffentlichung (Sandbox) begründet nie eine Abrechnung', async () => {
    const t = await setup();
    await activateTariff(t, 'performance');
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Nur Testmodus', goalType: 'leads' });
    await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
      await tx.update(campaigns).set({ status: 'active', everPublished: true, platforms: ['meta'] }).where(eq(campaigns.id, c.data.campaignId));
      const [conn] = await tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'meta_ads', mode: 'sandbox', status: 'connected', accountLabel: 'Testverbindung', connectedAt: new Date() }).returning();
      await tx.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform: 'meta', connectionId: conn!.id, status: 'active', externalCampaignId: 'sbx_meta_campaign_x' });
    });
    const res = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      ingestLead(tx, t.tenantId, { platform: 'okun', source: 'okun_form', campaignId: c.data.campaignId, submittedAt: new Date(), utm: { utm_source: 'facebook' }, contact: { firstName: 'Echt', lastName: 'Person', email: 'echt.person@example.test' } }),
    );
    expect(res.billingStatus).toBe('excluded');
  });

  it('Abrechnungsregel: Erreichbarkeit/Bedarf/Termin sind keine Voraussetzung; Spam → Prüfung', () => {
    const base = { source: 'meta_form' as const, campaignId: 'c', campaignManaged: true, attributionEvidence: true, isTest: false, duplicateOfLeadId: null, contact: { firstName: 'A', lastName: 'B', email: 'a@b.de', phone: null }, spamSignals: [] };
    const settings = { requiredContactFields: [['email'], ['phone']], requireName: true };
    expect(decideBilling(base, settings, 'performance')).toMatchObject({ status: 'billable', priceCents: 5000 });
    expect(decideBilling({ ...base, contact: { ...base.contact, email: 'keine-mail' } }, settings, 'performance')).toMatchObject({ status: 'excluded', exclusionReason: 'invalid_data' });
    expect(decideBilling({ ...base, spamSignals: ['honeypot'] }, settings, 'performance')).toMatchObject({ status: 'in_review' });
    expect(decideBilling({ ...base, attributionEvidence: false, source: 'okun_form' }, settings, 'performance')).toMatchObject({ status: 'excluded', exclusionReason: 'not_attributable' });
  });
});

describe('Kennzahlen (D13–D18)', () => {
  it('CPL aus Summen, ohne Ausgabedaten kein CPL, Neukunden ohne Quelle nicht verfügbar', async () => {
    const t = await setup();
    const campaignId = await publishedCampaign(t);
    for (const [i, email] of ['a@x.de', 'b@x.de', 'c@x.de'].entries()) {
      await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => ingestLead(tx, t.tenantId, { platform: 'meta', source: 'meta_form', campaignId, externalLeadId: `K${i}`, submittedAt: new Date(), contact: { fullName: `Lead ${i}`, email } }));
    }
    const period = resolvePeriod('30d', 'Europe/Berlin');
    let k = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => computeKpis(tx, t.tenantId, period));
    expect(k.leads.current).toBe(3);
    expect(k.cpl.current).toBeNull();
    expect(k.cpl.spendAvailable).toBe(false);
    expect(k.customers.available).toBe(false);
    expect(k.customers.current).toBeNull();

    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) =>
      tx.insert(platformMetricsDaily).values({ tenantId: t.tenantId, campaignId, platform: 'meta', adId: null, date: todayInTimezone('Europe/Berlin'), impressions: 1000, clicks: 50, spendCents: 9000, source: 'api' }),
    );
    k = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => computeKpis(tx, t.tenantId, period));
    expect(k.cpl.current).toBe(3000);
    expect(k.leads.change).toBeNull(); // kein Vorzeitraum mit Daten
  });
});
