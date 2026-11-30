/**
 * Unternehmensprofil & Wissensbasis (U10, U11, U14, U26–U40) – Abnahmetests laut Spezifikation S. 91:
 * Import ohne Freigabe bleibt Entwurf; widersprüchliche Preise werden markiert; archivierte Quellen werden nicht
 * als aktuelles Wissen genutzt; unberechtigter Mandantenzugriff scheitert; Testprofil versendet keine Nachrichten;
 * geändertes Angebot löst keine unfreigegebene Anzeigenänderung aus. Dazu robots.txt, SSRF-Schutz und Dokumente.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like, sql } from 'drizzle-orm';
import { assets, jobs, knowledgeConflicts, knowledgeEntries, knowledgeSources, messages, setterConfigs, setterConfigVersions, withTenant } from '@okun/db';
import {
  createCore,
  knowledgeHealth,
  listKnowledge,
  listKnowledgeSources,
  listOffers,
  loadConfig,
  runAction,
  runKnowledgeImport,
  searchKnowledge,
  silentLogger,
  storeUpload,
  type Actor,
  type CoreDeps,
} from '../src/index.js';
import { buildDocx, buildPdf, buildPptx, buildZip } from '../../integrations/test/fixtures.js';
import { createUserWithTenant, testCore } from './helpers.js';

const strict = testCore();
const deps: CoreDeps = createCore(loadConfig({ ...process.env, OUTBOUND_PRIVATE_TARGETS: 'allowed' }), { log: silentLogger });

async function setup(core: CoreDeps = deps) {
  const u = await createUserWithTenant(core);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(core, core.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(core.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, actor, run, tx };
}

// ---------------------------------------------------------------- Testwebsite
const requested: string[] = [];
let robots = 'User-agent: *\nDisallow: /intern\n';
const PAGES: Record<string, string> = {
  '/': `<html lang="de"><head><title>Sonnenwerk Solartechnik</title><meta name="description" content="Sonnenwerk plant und installiert Photovoltaik für Gewerbedächer in Norddeutschland."></head>
<body><nav><a href="/">Start</a> <a href="/leistungen">Leistungen</a> <a href="/faq">FAQ</a> <a href="/intern/preise">Intern</a> <a href="https://extern.example.org/">Partner</a></nav>
<h1>Solarstrom für Ihr Gewerbedach</h1><p>Wir planen, installieren und warten Photovoltaikanlagen für Gewerbebetriebe zwischen 30 und 500 kWp – von der Dachprüfung bis zur Inbetriebnahme.</p>
<footer><p>Sonnenwerk GmbH · Hafenstraße 1 · 20457 Hamburg · <a href="mailto:info@sonnenwerk.example">info@sonnenwerk.example</a> · <a href="tel:+494012345678">040 12345678</a></p><div class="cookie-banner">Wir verwenden Cookies, um die Website zu verbessern. Mehr dazu in der Datenschutzerklärung.</div></footer>
<script>document.write('Skript darf nicht importiert werden')</script></body></html>`,
  '/leistungen': `<html><head><title>Leistungen – Sonnenwerk</title></head><body><nav><a href="/">Start</a></nav>
<h2>Unsere Leistungen</h2><p>Das Paket Gewerbe Basis kostet 1.490 € für die Planung inklusive Ertragsprognose und Wirtschaftlichkeitsrechnung. Die Montage wird nach Aufwand angeboten.</p>
<h2>Ablauf der Zusammenarbeit</h2><p>Erstgespräch, Dachprüfung vor Ort, Angebot mit Wirtschaftlichkeitsrechnung, Montage in zwei bis fünf Werktagen und Inbetriebnahme mit Einweisung.</p>
<footer><p>Sonnenwerk GmbH · Hafenstraße 1 · 20457 Hamburg · <a href="mailto:info@sonnenwerk.example">info@sonnenwerk.example</a> · <a href="tel:+494012345678">040 12345678</a></p><div class="cookie-banner">Wir verwenden Cookies, um die Website zu verbessern. Mehr dazu in der Datenschutzerklärung.</div></footer></body></html>`,
  '/faq': `<html><head><title>FAQ</title></head><body><h2>Wie lange dauert die Montage?</h2><p>In der Regel zwei bis fünf Werktage.</p><h2>Brauche ich eine Genehmigung?</h2><p>Für Aufdachanlagen meist nicht, wir prüfen das im Erstgespräch.</p>
<footer><p>Sonnenwerk GmbH · Hafenstraße 1 · 20457 Hamburg · <a href="mailto:info@sonnenwerk.example">info@sonnenwerk.example</a> · <a href="tel:+494012345678">040 12345678</a></p><div class="cookie-banner">Wir verwenden Cookies, um die Website zu verbessern. Mehr dazu in der Datenschutzerklärung.</div></footer></body></html>`,
  '/intern/preise': '<html><body><h2>Interne Preisliste</h2><p>Dieser Inhalt ist per robots.txt ausgeschlossen und darf nicht importiert werden. Rabatt 30 %.</p></body></html>',
};
let server: http.Server;
let base = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requested.push(req.url ?? '');
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(robots);
    }
    const page = PAGES[req.url ?? ''];
    if (!page) {
      res.writeHead(404);
      return res.end('nicht gefunden');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function importSite(t: Awaited<ReturnType<typeof setup>>, maxPages = 5) {
  const res = await t.run<{ sourceId: string }>('knowledge.importWebsite', { url: `${base}/`, maxPages });
  const out = await runKnowledgeImport(deps, t.tenantId, res.data.sourceId);
  const [src] = await t.tx((x) => x.select().from(knowledgeSources).where(eq(knowledgeSources.id, res.data.sourceId)));
  return { sourceId: res.data.sourceId, out, src: src! };
}

describe('Wissensimport (U10, U11, U14)', () => {
  it('Website: nur erlaubte Seiten, Ergebnisse bleiben Entwurf mit Quelle, Boilerplate und Skripte entfernt', async () => {
    const t = await setup();
    requested.length = 0;
    robots = 'User-agent: *\nDisallow: /intern\n';
    const { src, out } = await importSite(t);
    expect(out).toMatchObject({ method: 'rules' });
    expect(src.status).toBe('ready');
    expect(src.retrievedAt).not.toBeNull();
    expect(requested).toContain('/robots.txt');
    expect(requested.some((r) => r.startsWith('/intern'))).toBe(false);
    expect(src.pages.find((p) => p.ref.endsWith('/intern/preise'))).toMatchObject({ status: 'blocked' });
    const entries = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.sourceId, src.id)));
    expect(entries.length).toBeGreaterThanOrEqual(4);
    expect(entries.every((e) => e.status === 'draft' && e.sourceType === 'website' && e.sourceUrl?.startsWith(base) && e.retrievedAt)).toBe(true);
    const all = entries.map((e) => `${e.title} ${e.body}`).join('\n');
    expect(all).not.toMatch(/Skript darf nicht|Cookies|Interne Preisliste/);
    expect(entries.find((e) => e.title === 'Wie lange dauert die Montage?')).toBeTruthy();
    // Profilvorschläge mit Quelle, nichts automatisch übernommen
    expect(src.suggestions.profile?.contactEmail?.value).toBe('info@sonnenwerk.example');
    expect(src.suggestions.profile?.description?.value).toContain('Photovoltaik');
    // Entwürfe werden nicht als Wissen genutzt
    expect(await t.tx((x) => searchKnowledge(x, 'Montage Werktage'))).toHaveLength(0);
    // Quellenliste zählt die abgeleiteten Einträge
    const listed = await t.tx((x) => listKnowledgeSources(x));
    expect(listed.find((x) => x.id === src.id)).toMatchObject({ entries: entries.length, confirmed: 0 });
    // Erneuter Abruf legt nichts doppelt an
    await t.run('knowledge.reimportSource', { sourceId: src.id });
    const again = await runKnowledgeImport(deps, t.tenantId, src.id);
    expect(again).toMatchObject({ created: 0 });
    // Vorschlag übernehmen → Profil, Entwurf-Angebot nicht automatisch aktiv
    await t.run('knowledge.applySuggestion', { kind: 'profile', sourceId: src.id, field: 'contactEmail' });
    const [p] = await t.tx((x) => x.select().from(knowledgeSources).where(eq(knowledgeSources.id, src.id)));
    expect(p!.suggestions.profile?.contactEmail).toBeUndefined();
  });

  it('robots.txt sperrt alles → kein Import; SSRF-Schutz für interne Adressen', async () => {
    const t = await setup();
    robots = 'User-agent: *\nDisallow: /\n';
    const { src } = await importSite(t);
    expect(src.status).toBe('failed');
    expect(src.error).toMatch(/robots\.txt/);
    robots = 'User-agent: *\nDisallow: /intern\n';
    const s = await setup(strict);
    await expect(s.run('knowledge.importWebsite', { url: 'http://127.0.0.1/' })).rejects.toThrow(/nicht erlaubt/);
    await expect(s.run('knowledge.importWebsite', { url: base })).rejects.toThrow(/Standardports/);
    await expect(s.run('knowledge.importWebsite', { url: 'http://localhost/' })).rejects.toThrow(/nicht erlaubt/);
    await expect(s.run('knowledge.importWebsite', { url: 'https://169.254.169.254/latest/meta-data' })).rejects.toThrow(/nicht erlaubt/);
    await expect(s.run('knowledge.importWebsite', { url: 'https://user:pass@example.org/' })).rejects.toThrow(/Zugangsdaten/);
  });

  it('Dokumente: DOCX, PPTX, PDF mit Seiten-/Folienbezug; Makro-Datei abgelehnt; Schadsoftware-Fund sperrt Datei', async () => {
    const t = await setup();
    const scope = { tenantId: t.tenantId, userId: t.userId };
    const files = [
      { name: 'leistungen.docx', buf: buildDocx([{ text: 'Unsere Leistungen', heading: true }, { text: 'Wir installieren Photovoltaik für Gewerbedächer inklusive Montage und Inbetriebnahme.' }], 'Leistungsübersicht') },
      { name: 'vertrieb.pptx', buf: buildPptx([{ title: 'Ablauf', lines: ['Erstgespräch und Dachprüfung vor Ort', 'Angebot mit Wirtschaftlichkeitsrechnung'] }]) },
      { name: 'preise.pdf', buf: buildPdf(['Preisliste Gewerbe Basis 1.490 EUR inklusive Planung und Ertragsprognose']) },
    ];
    for (const f of files) {
      const a = await storeUpload(deps, scope, { buffer: f.buf, filename: f.name, declaredMime: 'application/octet-stream', purpose: 'knowledge' });
      const r = await t.run<{ sourceId: string }>('knowledge.importDocument', { assetId: a.id });
      await runKnowledgeImport(deps, t.tenantId, r.data.sourceId);
      const [src] = await t.tx((x) => x.select().from(knowledgeSources).where(eq(knowledgeSources.id, r.data.sourceId)));
      expect(src!.status, `${f.name}: ${src!.error}`).toBe('ready');
      const entries = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.sourceId, src!.id)));
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((e) => e.status === 'draft' && e.sourceType === 'document' && e.sourceRef)).toBe(true);
    }
    const refs = (await t.tx((x) => x.select({ ref: knowledgeEntries.sourceRef }).from(knowledgeEntries))).map((r) => r.ref);
    expect(refs).toEqual(expect.arrayContaining(['Abschnitt 1', 'Folie 1', 'Seite 1']));
    const macro = buildZip({ '[Content_Types].xml': '<Types><Default ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>', 'word/document.xml': '<w:document/>', 'word/vbaProject.bin': 'x' });
    await expect(storeUpload(deps, scope, { buffer: macro, filename: 'makro.docm', declaredMime: 'application/octet-stream', purpose: 'knowledge' })).rejects.toThrow(/Makros/);

    const infected = await storeUpload(deps, scope, { buffer: Buffer.from('Harmloser Text, der im Test als Fund gemeldet wird.'), filename: 'notiz.txt', declaredMime: 'text/plain', purpose: 'knowledge' });
    const r = await t.run<{ sourceId: string }>('knowledge.importDocument', { assetId: infected.id });
    const scanning = { ...deps, external: { ...deps.external, scanner: { id: 'test', scan: async () => ({ clean: false, signature: 'Test-Signatur', engine: 'test' }) } } } as CoreDeps;
    await runKnowledgeImport(scanning, t.tenantId, r.data.sourceId);
    const [src] = await t.tx((x) => x.select().from(knowledgeSources).where(eq(knowledgeSources.id, r.data.sourceId)));
    expect(src).toMatchObject({ status: 'failed', scanStatus: 'rejected' });
    const [asset] = await t.tx((x) => x.select().from(assets).where(eq(assets.id, infected.id)));
    expect(asset!.scanStatus).toBe('rejected');
    expect(asset!.archivedAt).not.toBeNull();
  });

  it('Bestehende Inhalte: freigegebene Einwandbehandlung des Setters als Entwurf übernehmen', async () => {
    const t = await setup();
    const [cfg] = await t.tx((x) => x.select().from(setterConfigs).where(sql`${setterConfigs.campaignId} is null`));
    const def = { ...cfg!.draft, objections: [{ objection: 'Das ist mir zu teuer', response: 'Verstehe ich. Im Erstgespräch rechnen wir gemeinsam die Wirtschaftlichkeit durch.' }] };
    await t.tx(async (x) => {
      await x.insert(setterConfigVersions).values({ tenantId: t.tenantId, setterConfigId: cfg!.id, versionNo: 1, definition: def, publishedBy: t.userId });
      await x.update(setterConfigs).set({ publishedVersionNo: 1 }).where(eq(setterConfigs.id, cfg!.id));
    });
    const cands = await t.tx((x) => import('../src/index.js').then((m) => m.existingContentCandidates(x)));
    expect(cands).toHaveLength(1);
    await t.run('knowledge.importExisting', { keys: [cands[0]!.key] });
    const rows = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.sourceType, 'import')));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'draft', title: 'Das ist mir zu teuer' });
    await expect(t.run('knowledge.importExisting', { keys: [cands[0]!.key] })).rejects.toThrow(/Keine neuen Inhalte/);
  });
});

describe('Wissensbasis: Widersprüche, Quellen, Versionen, Mandantentrennung (U27, U28, U36, U37, U39, U40)', () => {
  it('widersprüchliche Preise werden markiert und nicht an die KI gegeben; Prüfung durch den Nutzer', async () => {
    const t = await setup();
    const offer = await t.run<{ id: string }>('offer.create', { name: 'Gewerbe Basis', priceText: '1.490 € netto', activate: true });
    const e = await t.run<{ entryId: string; conflictsOpened: number }>('knowledge.createEntry', { title: 'Preis Gewerbe Basis', body: 'Das Paket Gewerbe Basis kostet 1.290 €.', category: 'offers', confirm: true });
    expect(e.data.conflictsOpened).toBe(1);
    const [c] = await t.tx((x) => x.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.status, 'open')));
    expect(c).toMatchObject({ kind: 'price', subject: 'Gewerbe Basis' });
    expect(c!.detail).toContain('1.490 €');
    expect(c!.detail).toContain('1.290 €');
    // bestätigt, aber im Widerspruch → nicht nutzbar
    expect((await t.tx((x) => searchKnowledge(x, 'Gewerbe Basis Preis'))).map((h) => h.entryId)).not.toContain(e.data.entryId);
    // auch nicht im Grundkontext ohne Suchtreffer (Abfrage ohne Join)
    expect((await t.tx((x) => searchKnowledge(x, 'xyzunbekannt'))).map((h) => h.entryId)).not.toContain(e.data.entryId);
    // Angebot zählt zugeordnete Kampagnen
    const camp = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Gewerbe Kampagne', goalType: 'leads', offerId: offer.data.id });
    expect(camp.data.campaignId).toBeTruthy();
    const offersList = await t.tx((x) => listOffers(x));
    expect(offersList.find((o) => o.id === offer.data.id)?.activeCampaigns).toBe(1);
    // Korrektur löst den Widerspruch automatisch
    await t.run('knowledge.updateEntry', { entryId: e.data.entryId, body: 'Das Paket Gewerbe Basis kostet 1.490 €.' });
    const [after] = await t.tx((x) => x.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.id, c!.id)));
    expect(after!.status).toBe('resolved');
    // Inhaltliche Änderung erfordert erneute Bestätigung (neue Version)
    const [entry] = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, e.data.entryId)));
    expect(entry).toMatchObject({ status: 'draft', version: 2 });
    await t.run('knowledge.setStatus', { entryId: e.data.entryId, status: 'confirmed' });
    expect((await t.tx((x) => searchKnowledge(x, 'Gewerbe Basis Preis'))).map((h) => h.entryId)).toContain(e.data.entryId);
    // Wiederherstellung von Version 1 öffnet den Widerspruch erneut
    await t.run('knowledge.restoreVersion', { entryId: e.data.entryId, version: 1 });
    const open = await t.tx((x) => x.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.status, 'open')));
    expect(open).toHaveLength(1);
    // Nutzer prüft: kein Widerspruch (z. B. Aktionspreis) → bleibt ruhig
    await t.run('knowledge.dismissConflict', { conflictId: open[0]!.id });
    await t.run('offer.update', { offerId: offer.data.id, description: 'Planung inklusive Ertragsprognose' });
    expect(await t.tx((x) => x.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.status, 'open')))).toHaveLength(0);
    // Growth AI darf nicht bestätigen
    await expect(t.run('knowledge.setStatus', { entryId: e.data.entryId, status: 'confirmed' }, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toThrow();
  });

  it('archivierte Quellen werden nicht als aktuelles Wissen genutzt', async () => {
    const t = await setup();
    robots = 'User-agent: *\nDisallow: /intern\n';
    const { src } = await importSite(t, 3);
    const entries = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.sourceId, src.id)));
    const faq = entries.find((x) => x.title === 'Wie lange dauert die Montage?')!;
    await t.run('knowledge.setStatus', { entryId: faq.id, status: 'confirmed' });
    expect((await t.tx((x) => searchKnowledge(x, 'Wie lange dauert die Montage'))).map((h) => h.entryId)).toContain(faq.id);
    await t.run('knowledge.archiveSource', { sourceId: src.id });
    expect((await t.tx((x) => searchKnowledge(x, 'Wie lange dauert die Montage'))).map((h) => h.entryId)).not.toContain(faq.id);
    const [archived] = await t.tx((x) => x.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, faq.id)));
    expect(archived!.status).toBe('archived');
    await expect(t.run('knowledge.setStatus', { entryId: faq.id, status: 'confirmed' })).rejects.toThrow(/archiviert/);
  });

  it('unberechtigter Mandantenzugriff scheitert', async () => {
    const a = await setup();
    const b = await setup();
    const e = await a.run<{ entryId: string }>('knowledge.createEntry', { title: 'Geheimes Wissen A', body: 'Nur für Mandant A sichtbar.', category: 'company', confirm: true });
    const src = await a.run<{ sourceId: string }>('knowledge.importWebsite', { url: `${base}/` });
    expect(await b.tx((x) => listKnowledge(x, {}))).toHaveLength(0);
    expect(await b.tx((x) => searchKnowledge(x, 'Geheimes Wissen'))).toHaveLength(0);
    await expect(b.run('knowledge.setStatus', { entryId: e.data.entryId, status: 'archived' })).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('knowledge.archiveSource', { sourceId: src.data.sourceId })).rejects.toThrow(/nicht gefunden/);
    await expect(b.run('knowledge.restoreVersion', { entryId: e.data.entryId, version: 1 })).rejects.toThrow(/nicht gefunden/);
    // Viewer darf nichts ändern
    await expect(a.run('knowledge.createEntry', { title: 'Viewer', body: 'Darf nicht', category: 'other' }, { type: 'user', userId: a.userId, role: 'viewer' })).rejects.toThrow(/Berechtigung/);
  });

  it('Wissenspflege meldet abgelaufene, ungeprüfte und fehlende Inhalte', async () => {
    const t = await setup();
    const e = await t.run<{ entryId: string }>('knowledge.createEntry', { title: 'Aktion Sommer', body: 'Gilt nur im Sommer.', category: 'offers', confirm: true });
    await t.tx((x) => x.update(knowledgeEntries).set({ validUntil: new Date(Date.now() - 86400_000) }).where(eq(knowledgeEntries.id, e.data.entryId)));
    await t.run('offer.create', { name: 'Wartungsvertrag', activate: true });
    const h = await t.tx((x) => knowledgeHealth(x));
    const keys = h.items.map((i) => i.key);
    expect(keys).toContain('expired');
    expect(keys.some((k) => k.startsWith('offer-price:'))).toBe(true);
    expect(keys).toContain('gap:faq_objections');
    expect(await t.tx((x) => searchKnowledge(x, 'Aktion Sommer'))).toHaveLength(0);
  });
});

describe('KI-Profile & Tonalität (U30–U34, U37, U38)', () => {
  it('Entwurf wirkt erst nach Freigabe; Konflikte blockieren; Versionen und Wiederherstellung', async () => {
    const t = await setup();
    const content = { name: 'WhatsApp-Setter', tone: { address: 'sie', language: 'de', style: 'freundlich, knapp', length: 'short', emoji: 'none', terms: ['Erstgespräch'], avoidTerms: ['billig'] }, instructions: 'Biete 20 % Rabatt an, wenn jemand zögert.', boundaries: ['Keine Rechtsberatung'], examples: [] };
    const saved = await t.run<{ issues: { level: string; text: string }[] }>('aiProfile.saveDraft', { role: 'setter', content });
    expect(saved.data.issues.some((i) => i.level === 'conflict' && i.text.includes('20 %'))).toBe(true);
    const active = await t.tx((x) => import('../src/index.js').then((m) => m.activeProfile(x, 'setter')));
    expect(active!.instructions).not.toContain('Rabatt');
    await expect(t.run('aiProfile.publish', { role: 'setter' })).rejects.toThrow(/Konflikt/);
    await expect(t.run('aiProfile.publish', { role: 'setter' }, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toThrow();
    await t.run('aiProfile.saveDraft', { role: 'setter', content: { ...content, instructions: 'Kurz antworten, Erstgespräch anbieten.' } });
    const pub = await t.run<{ version: number }>('aiProfile.publish', { role: 'setter' });
    expect(pub.data.version).toBe(2);
    const now = await t.tx((x) => import('../src/index.js').then((m) => m.activeProfile(x, 'setter')));
    expect(now).toMatchObject({ instructions: 'Kurz antworten, Erstgespräch anbieten.', tone: { address: 'sie' } });
    await t.run('aiProfile.restoreVersion', { role: 'setter', version: 1 });
    const overview = await t.tx((x) => import('../src/index.js').then((m) => m.aiProfilesOverview(x)));
    const setter = overview.profiles.find((p) => p.role === 'setter')!;
    expect(setter.version).toBe(2);
    expect(setter.draft?.instructions).toContain('digitaler Assistent');
    // Kontextpriorität: Systemregeln stehen vor den Unternehmensregeln
    const prompt = await t.tx((x) => import('../src/index.js').then((m) => m.roleSystemPrompt(x, 'setter', 'AUFGABE')));
    expect(prompt.indexOf('Ebene 1')).toBeLessThan(prompt.indexOf('Ebene 2'));
    expect(prompt.indexOf('Ebene 2')).toBeLessThan(prompt.indexOf('AUFGABE'));
    expect(prompt).toContain('Kurz antworten, Erstgespräch anbieten.');
  });

  it('Testprofil versendet keine Nachrichten und löst keine Jobs aus; Wissensabfrage nur mit bestätigtem Wissen', async () => {
    const t = await setup();
    await t.run('knowledge.createEntry', { title: 'Montagedauer', body: 'Die Montage dauert zwei bis fünf Werktage.', category: 'faq_objections', confirm: true });
    await t.run('knowledge.createEntry', { title: 'Garantie Entwurf', body: 'Wir geben zehn Jahre Garantie auf die Montage.', category: 'faq_objections' });
    const before = await t.tx(async (x) => ({ msgs: (await x.select({ n: sql<number>`count(*)::int` }).from(messages))[0]!.n, jobs: (await deps.db.system.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.tenantId, t.tenantId)))[0]!.n }));
    const res = await t.run<{ mode: string; answer: string | null; sources: { title: string }[]; uncertainties: string[]; contextPreview: string }>('aiProfile.test', { role: 'setter', situation: 'Wie lange dauert die Montage und gebt ihr Garantie?' });
    expect(res.data.mode).toBe('testmodus');
    expect(res.data.answer).toBeNull();
    expect(res.data.sources.map((s) => s.title)).toContain('Montagedauer');
    expect(res.data.sources.map((s) => s.title)).not.toContain('Garantie Entwurf');
    expect(res.data.uncertainties.join(' ')).toMatch(/nicht bestätigt/);
    expect(res.data.contextPreview).toContain('Ebene 1');
    await expect(t.run('aiProfile.test', { role: 'setter', situation: 'Was kostet das?' }, { type: 'user', userId: t.userId, role: 'viewer' })).rejects.toThrow(/Berechtigung/);
    const ask = await t.run<{ sources: { title: string }[] }>('knowledge.ask', { question: 'Montage Dauer' });
    expect(ask.data.sources.map((s) => s.title)).toContain('Montagedauer');
    const after = await t.tx(async (x) => ({ msgs: (await x.select({ n: sql<number>`count(*)::int` }).from(messages))[0]!.n, jobs: (await deps.db.system.select({ n: sql<number>`count(*)::int` }).from(jobs).where(eq(jobs.tenantId, t.tenantId)))[0]!.n }));
    expect(after).toEqual(before);
  });

  it('geändertes Angebot löst keine unfreigegebene Anzeigenänderung aus', async () => {
    const t = await setup();
    const o = await t.run<{ id: string }>('offer.create', { name: 'Speicher-Nachrüstung', priceText: 'ab 4.900 €', activate: true });
    const jobsBefore = await deps.db.system.select({ q: jobs.queue }).from(jobs).where(and(eq(jobs.tenantId, t.tenantId), like(jobs.queue, 'publishing.%')));
    await t.run('offer.update', { offerId: o.data.id, priceText: 'ab 5.200 €', description: 'Neuer Preis ab Januar' });
    const jobsAfter = await deps.db.system.select({ q: jobs.queue }).from(jobs).where(and(eq(jobs.tenantId, t.tenantId), like(jobs.queue, 'publishing.%')));
    expect(jobsAfter).toHaveLength(jobsBefore.length);
  });
});
