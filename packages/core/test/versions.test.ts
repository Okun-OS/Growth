/**
 * Versionsverwaltung (U37): Verlauf mit Änderungen je Stand, Wiederherstellung als neue Version,
 * Kampagnen behalten ihre Angebotsversion; Rollen, Growth AI und Mandantentrennung.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { campaigns, withTenant } from '@okun/db';
import { companyProfileHistory, offerHistory, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, run, tx };
}

describe('Versionsverwaltung (U37)', () => {
  it('Unternehmensprofil: Änderungen je Stand, Wiederherstellung als neue Version', async () => {
    const t = await setup();
    await t.run('company.updateProfile', { legalName: 'Sommer Solar GmbH', description: 'Photovoltaik für Gewerbe' });
    await t.run('company.updateProfile', { description: 'Photovoltaik und Speicher für Gewerbe', usps: [{ title: 'Schnell', text: 'Angebot in 48 Stunden', confirmed: true }] });
    let h = await t.tx((x) => companyProfileHistory(x, t.tenantId));
    expect(h.entries[0]).toMatchObject({ isCurrent: true, version: h.currentVersion });
    expect(h.entries[0]!.changes.map((c) => c.key).sort()).toEqual(['description', 'usps']);
    expect(h.entries[0]!.changes.find((c) => c.key === 'description')).toMatchObject({ before: 'Photovoltaik für Gewerbe', after: 'Photovoltaik und Speicher für Gewerbe' });
    const first = h.entries.find((e) => e.changes.some((c) => c.key === 'legalName'))!;
    const target = first.version;
    await expect(t.run('company.restoreVersion', { version: h.currentVersion })).rejects.toThrow(/bereits aktuell/);
    await expect(t.run('company.restoreVersion', { version: target }, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('company.restoreVersion', { version: target }, { type: 'user', userId: t.userId, role: 'viewer' })).rejects.toMatchObject({ code: 'forbidden' });
    const res = await t.run<{ version: number }>('company.restoreVersion', { version: target });
    expect(res.data.version).toBe(h.currentVersion + 1);
    h = await t.tx((x) => companyProfileHistory(x, t.tenantId));
    expect(h.entries[0]!.changes.find((c) => c.key === 'description')).toMatchObject({ before: 'Photovoltaik und Speicher für Gewerbe', after: 'Photovoltaik für Gewerbe' });
    expect(h.entries[0]!.changes.find((c) => c.key === 'usps')).toMatchObject({ removed: ['Schnell: Angebot in 48 Stunden'] });
    // Der zuvor aktuelle Stand ist weiterhin im Verlauf und wiederherstellbar
    expect(h.entries.some((e) => e.changes.some((c) => c.key === 'usps' && c.added.length))).toBe(true);
  });

  it('Angebot: Verlauf und Wiederherstellung; Status und Kampagnen-Angebotsversion bleiben; fremde Mandanten ohne Zugriff', async () => {
    const t = await setup();
    const o = await t.run<{ id: string }>('offer.create', { name: 'Heizungs-Check', description: 'Vor-Ort-Prüfung', priceText: '99 €', activate: true });
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Winteraktion', goalType: 'leads' });
    await t.run('campaign.updateDraft', { campaignId: c.data.campaignId, offerId: o.data.id });
    const [before] = await t.tx((x) => x.select({ v: campaigns.offerVersion }).from(campaigns).where(eq(campaigns.id, c.data.campaignId)));
    await t.run('offer.update', { offerId: o.data.id, priceText: '149 €', services: ['Prüfung', 'Bericht'] });
    let h = await t.tx((x) => offerHistory(x, o.data.id));
    expect(h.campaignsUsingOffer).toBe(1);
    expect(h.entries[0]!.changes).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'priceText', before: '99 €', after: '149 €' }), expect.objectContaining({ key: 'services', added: ['Prüfung', 'Bericht'] })]));
    await t.run('offer.restoreVersion', { offerId: o.data.id, version: h.entries[1]!.version });
    h = await t.tx((x) => offerHistory(x, o.data.id));
    expect(h.entries[0]!.changes.find((c) => c.key === 'priceText')).toMatchObject({ after: '99 €' });
    const offersNow = await t.tx((x) => x.execute<{ status: string }>(`select status from offers where id = '${o.data.id}'`));
    expect(offersNow.rows[0]!.status).toBe('active');
    const [after] = await t.tx((x) => x.select({ v: campaigns.offerVersion }).from(campaigns).where(eq(campaigns.id, c.data.campaignId)));
    expect(after!.v).toBe(before!.v);

    const other = await setup();
    await expect(other.tx((x) => offerHistory(x, o.data.id))).rejects.toThrow(/nicht gefunden/);
    await expect(other.run('offer.restoreVersion', { offerId: o.data.id, version: 1 })).rejects.toThrow(/nicht gefunden/);
  });
});
