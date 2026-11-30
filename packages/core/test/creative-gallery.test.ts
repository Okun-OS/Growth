/**
 * Creative-Galerie (S21, S22, S33): Export ausgewählter Creatives als ZIP (Motive + Werbetexte separat) und Löschen
 * ungenutzter Entwürfe nach Bestätigung – freigegebene, verwendete oder als Master genutzte Creatives bleiben erhalten.
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { creatives, creativeVersions, jobs, withTenant } from '@okun/db';
import { buildJobHandlers, exportCreatives, JobWorker, runAction, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const offer = await run<{ id: string }>('offer.create', { name: 'Photovoltaik für Gewerbe', description: 'Planung und Montage von PV-Anlagen', activate: true });
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Sommeraktion PV', goalType: 'leads' });
  await run('campaign.updateDraft', { campaignId: c.data.campaignId, offerId: offer.data.id, platforms: ['meta'], conversionPaths: [{ platform: 'meta', path: 'external_website', url: 'https://example.com/pv' }] });
  return { ...u, run, campaignId: c.data.campaignId };
}

async function drain(tenantId: string) {
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'test', pollIntervalMs: 10, batchSize: 50 });
  for (let i = 0; i < 6; i++) {
    const pending = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
    if (!pending.length) return;
    for (const p of pending) {
      const [job] = await deps.db.system.update(jobs).set({ status: 'running', attempts: p.attempts + 1, runAt: new Date() }).where(eq(jobs.id, p.id)).returning();
      await worker.process({ ...job!, id: Number(job!.id) } as never);
    }
    await deps.db.system.update(jobs).set({ runAt: new Date() }).where(and(eq(jobs.tenantId, tenantId), eq(jobs.status, 'queued')));
  }
}

describe('Creative-Galerie: Export und Entwürfe löschen (S21, S22, S33)', () => {
  it('Export: Motive als Bilder, Werbetexte separat; nur eigene Creatives', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, mode: 'layers' });
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, mode: 'complete' });
    await drain(t.tenantId);
    const list = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    expect(list).toHaveLength(2);

    const out = await exportCreatives(deps, { tenantId: t.tenantId, userId: t.userId }, t.campaignId, list.map((c) => c.id));
    expect(out.count).toBe(2);
    expect(out.filename).toMatch(/^creatives_Sommeraktion_PV_\d{4}-\d{2}-\d{2}\.zip$/);
    const files = unzipSync(new Uint8Array(out.buffer));
    const names = Object.keys(files);
    expect(names.filter((n) => n.startsWith('motive/'))).toHaveLength(2);
    expect(names).toEqual(expect.arrayContaining(['werbetexte.csv', 'LIESMICH.txt']));
    // UTF-8-BOM für Tabellenprogramme (TextDecoder entfernt sie beim Dekodieren, daher Bytes prüfen)
    expect(Array.from(files['werbetexte.csv']!.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csv = strFromU8(files['werbetexte.csv']!);
    expect(csv).toContain('Datei;Name;Format;Version;Status;Motiv;Überschrift;Primärtext;Beschreibung;Button;Texte im Motiv');
    for (const c of list) expect(csv).toContain(`"${c.name}"`);
    expect(csv).toContain('Grundbild ohne Textebenen');
    expect(csv).toMatch(/Überschrift: /);
    // Fertiges KI-Werbemotiv: Texte stehen im Bild und werden als solche ausgewiesen
    expect(csv).toContain('fertiges KI-Werbemotiv (Text und Logo im Bild)');
    expect(csv).toMatch(/Überschrift: [^|"]+ \(im Bild\)/);
    // Testmodus-Motive sind SVG-Platzhalter: Endung aus dem Dateityp, Inhalt unverändert, im CSV als Testbild markiert
    const imgName = names.find((n) => n.startsWith('motive/'))!;
    expect(imgName).toMatch(/\.svg$/);
    expect(strFromU8(files[imgName]!)).toMatch(/^<svg/);
    expect(csv).toContain('Testbild (Testmodus)');

    // Mandantentrennung: fremde Kampagne/Creatives sind nicht exportierbar
    const other = await createUserWithTenant(deps);
    await expect(exportCreatives(deps, { tenantId: other.tenantId, userId: other.userId }, t.campaignId, [list[0]!.id])).rejects.toMatchObject({ code: 'not_found' });
    await expect(exportCreatives(deps, { tenantId: t.tenantId, userId: t.userId }, t.campaignId, [])).rejects.toMatchObject({ code: 'validation' });
  });

  it('Löschen nur für ungenutzte Entwürfe, mit Bestätigung; Freigegebene und Master bleiben', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 3 });
    await drain(t.tenantId);
    const [a, b, c] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)).orderBy(creatives.createdAt));

    await expect(t.run('creative.deleteDraft', { creativeId: a!.id })).rejects.toMatchObject({ code: 'validation' });
    const del = await t.run('creative.deleteDraft', { creativeId: a!.id, confirm: true });
    expect(del.summary).toMatch(/gelöscht/);
    const left = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => ({
      c: await tx.select({ id: creatives.id }).from(creatives).where(eq(creatives.id, a!.id)),
      v: await tx.select({ id: creativeVersions.id }).from(creativeVersions).where(eq(creativeVersions.creativeId, a!.id)),
    }));
    expect(left).toEqual({ c: [], v: [] });

    await t.run('creative.approve', { creativeId: b!.id, acknowledgeChecks: true });
    await expect(t.run('creative.deleteDraft', { creativeId: b!.id, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });

    await t.run('creative.duplicate', { creativeId: c!.id, format: '9:16' });
    await expect(t.run('creative.deleteDraft', { creativeId: c!.id, confirm: true })).rejects.toMatchObject({ code: 'precondition_failed' });
  });
});
