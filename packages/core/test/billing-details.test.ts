/**
 * Rechnungsdaten für die automatische Umsatzsteuer (Stripe Tax): Prüfung von Adresse und USt-IdNr., Pflicht vor der
 * Tarifbuchung, Übertragung an den Zahlungsanbieter (hier Testadapter) – sofort, wenn schon ein Kunde besteht.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { billingDetails, withTenant } from '@okun/db';
import { normalizeVatId, vatIdFormatProblem } from '@okun/shared';
import { SandboxPayments } from '@okun/integrations';
import { billingOverview, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const sandbox = deps.external.payments as SandboxPayments;
const DETAILS = { companyName: 'Sommer Solar GmbH', street: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE', vatId: 'de 123.456.789', invoiceEmail: 'rechnung@example.test' };

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = unknown>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  return { ...u, run };
}

describe('USt-IdNr. und Postleitzahl (Formatprüfung)', () => {
  it('normalisiert und prüft je Land', () => {
    expect(normalizeVatId('de 123.456-789')).toBe('DE123456789');
    expect(vatIdFormatProblem('DE', 'DE123456789')).toBeNull();
    expect(vatIdFormatProblem('DE', 'DE12345')).toMatch(/Format/);
    expect(vatIdFormatProblem('AT', 'ATU12345678')).toBeNull();
    expect(vatIdFormatProblem('GR', 'GR123456789')).toMatch(/EL/);
    expect(vatIdFormatProblem('GR', 'EL123456789')).toBeNull();
    expect(vatIdFormatProblem('CH', 'CHE-123.456.789 MWST')).toBeNull();
    expect(vatIdFormatProblem('FR', 'DE123456789')).toMatch(/FR/);
    expect(vatIdFormatProblem('DE', '')).toBeNull();
  });
});

describe('Rechnungsdaten (Stripe Tax)', () => {
  it('ohne Rechnungsdaten keine Tarifbuchung; mit Daten werden Adresse und USt-IdNr. übertragen', async () => {
    const t = await setup();
    await expect(t.run('billing.startTariffSelection', { tariff: 'subscription', acceptTerms: true })).rejects.toMatchObject({ code: 'precondition_failed', details: { reason: 'billing_details_missing' } });

    await expect(t.run('billing.saveDetails', { ...DETAILS, postalCode: '1011' })).rejects.toMatchObject({ code: 'validation' });
    await expect(t.run('billing.saveDetails', { ...DETAILS, vatId: 'FR12345678901' })).rejects.toMatchObject({ code: 'validation' });

    const saved = await t.run<{ synced: boolean }>('billing.saveDetails', DETAILS);
    expect(saved.data.synced).toBe(false);
    const start = await t.run<{ customerId: string; sessionId: string }>('billing.startTariffSelection', { tariff: 'subscription', acceptTerms: true });
    const sent = sandbox.billing.get(start.data.customerId);
    expect(sent).toMatchObject({ name: 'Sommer Solar GmbH', email: 'rechnung@example.test', vatId: 'DE123456789', address: { line1: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' } });

    const overview = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => billingOverview(tx, t.tenantId, new Date().toISOString().slice(0, 7)));
    expect(overview.billingDetails).toMatchObject({ companyName: 'Sommer Solar GmbH', vatId: 'DE123456789', country: 'DE' });
    expect(overview.billingDetails!.syncedAt).toBeInstanceOf(Date);
  });

  it('Änderungen nach der Buchung gelten sofort beim Zahlungsanbieter; ohne USt-IdNr. wird keine übertragen', async () => {
    const t = await setup();
    await t.run('billing.saveDetails', DETAILS);
    const start = await t.run<{ customerId: string; sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
    sandbox.completeSandboxSession(start.data.sessionId);
    await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });

    const changed = await t.run<{ synced: boolean }>('billing.saveDetails', { ...DETAILS, street: 'Neue Straße 5', country: 'AT', postalCode: '1010', city: 'Wien', vatId: '' });
    expect(changed.data.synced).toBe(true);
    expect(sandbox.billing.get(start.data.customerId)).toMatchObject({ vatId: null, address: { line1: 'Neue Straße 5', country: 'AT', postalCode: '1010' } });
    const [row] = await deps.db.system.select().from(billingDetails).where(eq(billingDetails.tenantId, t.tenantId));
    expect(row!.syncedAt).toBeInstanceOf(Date);
  });

  it('Rechnungsdaten sind mandantengetrennt', async () => {
    const a = await setup();
    const b = await setup();
    await a.run('billing.saveDetails', DETAILS);
    const fromB = await withTenant(deps.db.app, { tenantId: b.tenantId }, (tx) => tx.select().from(billingDetails));
    expect(fromB).toHaveLength(0);
  });
});
