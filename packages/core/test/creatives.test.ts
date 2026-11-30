import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ads, assets, campaignStrategies, creativeGenerationJobs, creatives, creativeVersions, jobs, withTenant } from '@okun/db';
import { ExternalServiceError } from '@okun/integrations';
import { buildAdImagePrompt, buildJobHandlers, buildRefinePrompt, contrastRatio, failStaleGenerationJobs, JobWorker, runAction, storeUpload, validateAd, type Actor } from '../src/index.js';
import type { ImageRequest } from '@okun/integrations';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const offer = await run<{ id: string }>('offer.create', { name: 'Vertriebsberatung', description: 'Beratung für den Mittelstand', activate: true });
  const c = await run<{ campaignId: string }>('campaign.createDraft', { name: 'Creative-Test', goalType: 'leads' });
  await run('campaign.updateDraft', { campaignId: c.data.campaignId, offerId: offer.data.id, platforms: ['meta'], conversionPaths: [{ platform: 'meta', path: 'external_website', url: 'https://example.com/angebot' }] });
  return { ...u, run, ai, campaignId: c.data.campaignId };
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

describe('Creative Studio (S01–S40)', () => {
  it('Growth AI startet Generierung (Testmodus); Ergebnisse als Entwurf mit Prüfhinweisen; Freigabe nur durch Menschen', async () => {
    const t = await setup();
    const res = await t.run<{ generationJobId: string; sandbox: boolean }>('creative.generate', { campaignId: t.campaignId, approaches: ['provocative', 'problem', 'result'], variants: 3, mode: 'layers' }, t.ai);
    expect(res.data.sandbox).toBe(true);
    expect(res.summary).toContain('Testmodus');
    await drain(t.tenantId);
    const list = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    expect(list).toHaveLength(3);
    expect(list.every((c) => c.status === 'ready')).toBe(true);
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, list[0]!.currentVersionId!)));
    expect(v!.checks.find((c) => c.key === 'rights')!.status).toBe('warn');
    expect(v!.layers.some((l) => l.role === 'headline')).toBe(true);
    // Freigabe nur durch Menschen
    await expect(t.run('creative.approve', { creativeId: list[0]!.id, acknowledgeChecks: true }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('Teilfehler: bereits erstellte Varianten bleiben, Wiederholung erzeugt keine Duplikate', async () => {
    const t = await setup();
    const sandbox = deps.ai.images.sandbox;
    const original = sandbox.generate.bind(sandbox);
    let calls = 0;
    sandbox.generate = async (req) => {
      calls++;
      if (calls === 2) throw new Error('Bildanbieter vorübergehend nicht erreichbar');
      return original(req);
    };
    try {
      const res = await t.run<{ generationJobId: string }>('creative.generate', { campaignId: t.campaignId, variants: 3 });
      await drain(t.tenantId);
      const [job] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
      expect(job!.status).toBe('completed');
      expect(job!.creativeIds).toHaveLength(3);
      expect(new Set(job!.creativeIds).size).toBe(3);
      expect(calls).toBe(4); // 1 ok, 1 Fehler, dann 2 weitere – keine erneute Erzeugung der ersten Variante
    } finally {
      sandbox.generate = original;
    }
  });

  it('Fehler beim Texten (z. B. abgelehnte KI-Anfrage) werden am Auftrag angezeigt – kein endloses „Wird erstellt“', async () => {
    const t = await setup();
    const chat = deps.ai.chat.sandbox;
    const original = chat.json.bind(chat);
    chat.json = async () => {
      throw new ExternalServiceError('anthropic', 'http_400', "output_config.format.schema: For 'array' type, property 'maxItems' is not supported", false);
    };
    try {
      const res = await t.run<{ generationJobId: string }>('creative.generate', { campaignId: t.campaignId, variants: 1 });
      await drain(t.tenantId);
      const [job] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
      expect(job!.status).toBe('failed');
      expect(job!.error).toContain('KI-Dienst');
      // Nicht wiederholbarer Fehler: der Worker-Auftrag endet sofort statt dreimal zu laufen
      const [w] = await deps.db.system.select().from(jobs).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'creative.generate')));
      expect(w).toMatchObject({ status: 'failed', attempts: 1 });
    } finally {
      chat.json = original;
    }
  });

  it('hängende Aufträge ohne aktiven Worker-Auftrag werden nach 30 Minuten abgeschlossen', async () => {
    const t = await setup();
    const res = await t.run<{ generationJobId: string }>('creative.generate', { campaignId: t.campaignId, variants: 1 });
    // Simulierter Altfall: Auftrag „läuft“ seit einer Stunde, der Worker-Auftrag ist erschöpft
    await deps.db.system.update(jobs).set({ status: 'dead' }).where(and(eq(jobs.tenantId, t.tenantId), eq(jobs.queue, 'creative.generate')));
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.update(creativeGenerationJobs).set({ status: 'running', createdAt: new Date(Date.now() - 3600_000) }).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
    const r = await failStaleGenerationJobs(deps);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const [job] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
    expect(job).toMatchObject({ status: 'failed', error: 'Die Generierung wurde nicht abgeschlossen. Bitte erneut starten.' });
  });

  it('Version speichern verlangt neue Freigabe; freigegebene Creatives werden zu gültigen Meta-Anzeigenentwürfen', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1 });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    // Nicht freigegeben → keine Übernahme
    await expect(t.run('creative.assignToAds', { campaignId: t.campaignId, creativeIds: [cr!.id] })).rejects.toMatchObject({ code: 'precondition_failed' });
    await t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });
    const saved = await t.run<{ versionNo: number }>('creative.saveVersion', { creativeId: cr!.id, copy: { headline: 'Vertrieb ohne Zettelchaos', primaryText: 'Klare Prozesse für dein Team.', description: '', cta: 'Mehr erfahren' }, note: 'Text angepasst' });
    expect(saved.data.versionNo).toBe(2);
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.id, cr!.id)));
    expect(after!.status).toBe('ready');
    await t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });
    const assigned = await t.run<{ adIds: string[] }>('creative.assignToAds', { campaignId: t.campaignId, creativeIds: [cr!.id] });
    const [ad] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(ads).where(eq(ads.id, assigned.data.adIds[0]!)));
    expect(ad!.creativeVersionIds).toEqual([after!.currentVersionId]);
    expect(ad!.content.headlines).toEqual(['Vertrieb ohne Zettelchaos']);
    expect(validateAd(ad!).filter((i) => i.severity === 'blocker')).toEqual([]);
  });

  it('Formatvariante übernimmt Inhalte und markiert das Layout zur Prüfung', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, format: '1:1' });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const dup = await t.run<{ creativeId: string }>('creative.duplicate', { creativeId: cr!.id, format: '9:16' });
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
      const [c2] = await tx.select().from(creatives).where(eq(creatives.id, dup.data.creativeId));
      expect(c2!.format).toBe('9:16');
      expect(c2!.masterCreativeId).toBe(cr!.id);
      return tx.select().from(creativeVersions).where(eq(creativeVersions.id, c2!.currentVersionId!));
    });
    expect(v!.checks.filter((c) => c.key === 'safe_area').length).toBeGreaterThan(0);
  });
});

describe('Creative-Editor: Elemente, Motiv und Prüfungen (S25–S27, S29–S30)', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const layer = (o: { id: string } & Record<string, unknown>) => ({ x: 0.1, y: 0.4, w: 0.3, h: 0.1, rotation: 0, locked: false, hidden: false, ...o });

  it('Formen, Icons, Typografie und Motivanpassung werden gespeichert; neues Motiv lässt frühere Versionen unverändert', async () => {
    const t = await setup();
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, format: '9:16' });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const [v1] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, cr!.currentVersionId!)));
    const layers = [
      layer({ id: 'form', kind: 'shape', shape: 'rect', style: { fill: '#080A0D', opacity: 0.6, radius: 0.02 } }),
      layer({ id: 'linie', kind: 'shape', shape: 'line', style: { stroke: '#FF7900', strokeWidth: 0.004 } }),
      layer({ id: 'icon', kind: 'icon', icon: 'check', style: { color: '#FF7900' } }),
      layer({ id: 'text', kind: 'text', role: 'subline', text: 'Kostenloser Check', style: { fontFamily: 'Inter', fontSize: 0.03, fontWeight: 600, color: '#ffffff', lineHeight: 1.3, letterSpacing: 0.02 } }),
      // Button mit schlechtem Kontrast, oben im unsicheren Story-Bereich
      layer({ id: 'cta', kind: 'cta', role: 'cta', text: 'Jetzt anfragen', y: 0.05, style: { color: '#ffffff', background: '#ffd27f' } }),
      // ragt über den Rand
      layer({ id: 'rand', kind: 'shape', shape: 'ellipse', x: 0.9, w: 0.3, style: { fill: '#FF7900' } }),
    ];
    const baseAdjust = { zoom: 1.4, focusX: 0.3, focusY: 0.6, brightness: 1.1, contrast: 1.05, saturation: 0.9 };
    const res = await t.run<{ versionId: string; checks: { key: string; status: string }[] }>('creative.saveVersion', { creativeId: cr!.id, expectedVersionId: v1!.id, layers, baseAdjust, note: 'Elemente' });
    const by = (k: string) => res.data.checks.find((c) => c.key === k)!.status;
    expect(by('contrast')).toBe('warn');
    expect(by('layout')).toBe('warn');
    expect(by('safe_area')).toBe('warn');
    const [v2] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, res.data.versionId)));
    expect(v2!.baseAdjust).toEqual(baseAdjust);
    expect(v2!.layers.map((l) => l.kind)).toEqual(['shape', 'shape', 'icon', 'text', 'cta', 'shape']);
    expect(v2!.layers[0]).toMatchObject({ shape: 'rect', style: { opacity: 0.6 } });

    // Ungültige Form bzw. Werte werden abgewiesen
    await expect(t.run('creative.saveVersion', { creativeId: cr!.id, layers: [layer({ id: 'x', kind: 'shape', shape: 'stern' })] })).rejects.toMatchObject({ code: 'validation' });
    await expect(t.run('creative.saveVersion', { creativeId: cr!.id, baseAdjust: { ...baseAdjust, zoom: 5 } })).rejects.toMatchObject({ code: 'validation' });

    // Motiv ersetzen: neue Version mit neuem Original, alte Versionen behalten ihr Motiv
    const up = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'motiv.png', declaredMime: 'image/png', purpose: 'background', campaignId: t.campaignId });
    const fixed = layers.map((l) => (l.id === 'cta' ? { ...l, y: 0.5, style: { color: '#080A0D', background: '#FF7900' } } : l)).filter((l) => l.id !== 'rand');
    const res3 = await t.run<{ versionId: string; checks: { key: string; status: string }[] }>('creative.saveVersion', { creativeId: cr!.id, layers: fixed, baseAssetId: up.id });
    const [v3] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, res3.data.versionId)));
    expect(v3!.baseAssetId).toBe(up.id);
    expect(v3!.baseAdjust).toEqual(baseAdjust);
    const [old] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, v1!.id)));
    expect(old!.baseAssetId).toBe(v1!.baseAssetId);
    expect(res3.data.checks.find((c) => c.key === 'contrast')!.status).toBe('pass');
    expect(res3.data.checks.find((c) => c.key === 'layout')!.status).toBe('pass');

    // Fremde Motive sind nicht verwendbar
    const other = await setup();
    const foreign = await storeUpload(deps, { tenantId: other.tenantId, userId: other.userId }, { buffer: PNG, filename: 'fremd.png', declaredMime: 'image/png', purpose: 'background' });
    await expect(t.run('creative.saveVersion', { creativeId: cr!.id, baseAssetId: foreign.id })).rejects.toThrow(/nicht gefunden/);
    const [a] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(assets).where(eq(assets.id, foreign.id)));
    expect(a).toBeUndefined();
  });

  it('Kontrastberechnung nach WCAG', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#080A0D', '#FF7900')).toBeGreaterThan(4.5);
    expect(contrastRatio('#ffffff', '#ffd27f')).toBeLessThan(4.5);
    expect(contrastRatio('rot', '#ffffff')).toBe(21);
  });
});

describe('Abweichungen vom Markenprofil (S27)', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const layer = (o: { id: string } & Record<string, unknown>) => ({ x: 0.1, y: 0.4, w: 0.3, h: 0.1, rotation: 0, locked: false, hidden: false, ...o });

  it('erkennt fremde Farben, Schriften und veränderte Logos; Freigabe nur mit bewusster Bestätigung, die an der Version hängt', async () => {
    const t = await setup();
    const logo = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'logo.png', declaredMime: 'image/png', purpose: 'brand', rightsStatus: 'owned' });
    const other = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'fremd.png', declaredMime: 'image/png', purpose: 'unchanged', rightsStatus: 'owned' });
    await t.run('brand.update', { colors: [{ name: 'Blau', hex: '#1E40AF', role: 'primary' }, { name: 'Grün', hex: '#16A34A', role: 'accent' }], fonts: [{ family: 'Inter', role: 'heading', licensed: true }], logoAssetIds: [logo.id], confirm: true });
    await t.run('creative.generate', { campaignId: t.campaignId, variants: 1, mode: 'layers' });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const layers = [
      layer({ id: 'cta', kind: 'cta', role: 'cta', text: 'Jetzt anfragen', style: { color: '#ffffff', background: '#FF7900' } }),
      layer({ id: 'head', kind: 'text', role: 'headline', text: 'Neu im Programm', style: { fontFamily: 'Georgia', color: '#1E40AF' } }),
      layer({ id: 'flaeche', kind: 'shape', shape: 'rect', style: { fill: '#333333' } }),
      layer({ id: 'akzent', kind: 'shape', shape: 'line', style: { stroke: '#17a34b' } }),
      layer({ id: 'logo', kind: 'logo', assetId: logo.id, x: 0.07, y: 0.06, w: 0.26, h: 0.08, rotation: 8 }),
      layer({ id: 'logo2', kind: 'logo', assetId: other.id, x: 0.6, y: 0.06, w: 0.26, h: 0.08 }),
    ];
    const res = await t.run<{ versionId: string; checks: { key: string; status: string; details?: string[] }[] }>('creative.saveVersion', { creativeId: cr!.id, layers });
    const dev = res.data.checks.find((c) => c.key === 'brand_deviation')!;
    expect(dev.status).toBe('warn');
    expect(dev.details).toEqual(
      expect.arrayContaining([expect.stringMatching(/#FF7900 \(Button\)/), expect.stringMatching(/Schrift „Georgia“ \(Überschrift\)/), expect.stringMatching(/gedreht/), expect.stringMatching(/nicht aus dem Markenprofil/)]),
    );
    // Neutrale Grautöne und nahe Markenfarben gelten nicht als Abweichung
    expect(dev.details!.some((d) => /#333333|#1E40AF|#17A34B/i.test(d))).toBe(false);

    await expect(t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true })).rejects.toThrow(/weicht vom Markenprofil ab/);
    const ok = await t.run<{ brandDeviations: string[] }>('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true, acknowledgeBrandDeviations: true });
    expect(ok.summary).toMatch(/4 Abweichung\(en\) vom Markenprofil bewusst bestätigt/);
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, res.data.versionId)));
    expect(v!.brandAck).toMatchObject({ by: t.userId, items: expect.arrayContaining([expect.stringMatching(/Georgia/)]) });

    // Markenkonform → keine Bestätigung nötig
    const fixed = await t.run<{ versionId: string; checks: { key: string; status: string }[] }>('creative.saveVersion', { creativeId: cr!.id, layers: [layer({ id: 'cta', kind: 'cta', role: 'cta', text: 'Jetzt anfragen', style: { color: '#ffffff', background: '#1E40AF' } }), layer({ id: 'logo', kind: 'logo', assetId: logo.id })] });
    expect(fixed.data.checks.find((c) => c.key === 'brand_deviation')!.status).toBe('pass');
    const again = await t.run<{ brandDeviations: string[] }>('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });
    expect(again.data.brandDeviations).toEqual([]);
  });
});

describe('Creative Studio wie im Bild-Chat: fertige Werbemotive, Strategie-Ideen, Anpassung per Anweisung', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

  /** Zeichnet die Anfragen an das (Test-)Bildmodell auf */
  async function capture<T>(fn: (calls: ImageRequest[]) => Promise<T>) {
    const sandbox = deps.ai.images.sandbox;
    const original = sandbox.generate.bind(sandbox);
    const calls: ImageRequest[] = [];
    sandbox.generate = async (req) => {
      calls.push(req);
      return original(req);
    };
    try {
      return await fn(calls);
    } finally {
      sandbox.generate = original;
    }
  }

  it('fertiges Werbemotiv: Logo und eigene Vorlagen gehen als Bildvorlagen mit, Texte stehen im Bild, keine doppelten Ebenen', async () => {
    const t = await setup();
    const logo = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'logo.png', declaredMime: 'image/png', purpose: 'brand', rightsStatus: 'owned' });
    const product = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'produkt.png', declaredMime: 'image/png', purpose: 'unchanged', campaignId: t.campaignId, rightsStatus: 'owned' });
    await t.run('brand.update', { colors: [{ name: 'Orange', hex: '#FF7900', role: 'primary' }], fonts: [{ family: 'Inter', role: 'heading', licensed: true }], logoAssetIds: [logo.id], tone: 'klar, nahbar', confirm: true });
    const res = await t.run<{ generationJobId: string; logoUsed: boolean }>('creative.generate', { campaignId: t.campaignId, prompt: 'Handwerker schaut entspannt aufs Smartphone. Headline: Nie wieder Papierkram', format: '4:5', variants: 1, referenceAssetIds: [product.id] });
    expect(res.data.logoUsed).toBe(true);
    expect(res.summary).toContain('fertiges Werbemotiv mit Logo');
    const calls = await capture(async (c) => {
      await drain(t.tenantId);
      return c;
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.referenceImages).toHaveLength(2);
    expect(calls[0]!.size).toBe('1088x1360');
    expect(calls[0]!.fallbackSize).toBe('1024x1536');
    expect(calls[0]!.prompt).toContain('Bild 1 ist das Firmenlogo');
    expect(calls[0]!.prompt).toContain('Bild 2 ist eine Vorlage');
    expect(calls[0]!.prompt).toContain('#FF7900');
    expect(calls[0]!.prompt).toContain('Wunsch des Nutzers: Handwerker schaut entspannt');
    expect(calls[0]!.prompt).not.toContain('Kein Text, keine Schrift');
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const [v] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, cr!.currentVersionId!)));
    expect(v!.layers).toEqual([]);
    expect(v!.generation).toMatchObject({ kind: 'generate', mode: 'complete', logoAssetId: logo.id, referenceAssetIds: [product.id], sandbox: true });
    expect(v!.generation!.imageText!.headline).toBe(v!.copy.headline);
    const check = (k: string) => v!.checks.find((c) => c.key === k)!;
    expect(check('spelling')).toMatchObject({ status: 'not_checked' });
    expect(check('spelling').message).toContain(`„${v!.copy.headline}“`);
    expect(check('branding')).toMatchObject({ status: 'not_checked' });
    expect(check('brand_deviation').status).toBe('not_checked');
    expect(check('layout').status).toBe('not_checked');

    // Ohne Logo: keine Logo-Vorlage, Hinweis auf das Markenprofil
    await t.run('creative.generate', { campaignId: t.campaignId, prompt: 'Variante ohne Logo', variants: 1, useLogo: false });
    const noLogo = await capture(async (c) => {
      await drain(t.tenantId);
      return c;
    });
    expect(noLogo[0]!.referenceImages).toHaveLength(0);
    expect(noLogo[0]!.prompt).toContain('Kein Logo');

    // Ungeeignete oder fremde Vorlagen werden abgewiesen
    const other = await setup();
    const foreign = await storeUpload(deps, { tenantId: other.tenantId, userId: other.userId }, { buffer: PNG, filename: 'fremd.png', declaredMime: 'image/png', purpose: 'unchanged' });
    await expect(t.run('creative.generate', { campaignId: t.campaignId, prompt: 'x', variants: 1, referenceAssetIds: [foreign.id] })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('Creative-Idee aus der Strategie: Motiv, Texte und Aufbau werden übernommen', async () => {
    const t = await setup();
    await t.run('campaign.updateDraft', { campaignId: t.campaignId, audience: { decisionMakers: ['Geschäftsführung'], industries: ['Handwerk'], companySizes: [], regions: ['Bayern'], problems: ['Papierkram'] } });
    const st = await t.run<{ strategyId: string }>('campaign.generateStrategy', { campaignId: t.campaignId });
    const [strategy] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaignStrategies).where(eq(campaignStrategies.id, st.data.strategyId)));
    const idea = strategy!.content.creativeIdeas![0]!;
    expect(idea.headline).toBeTruthy();
    expect(idea.layout).toBeTruthy();
    // Ältere Strategien ohne Ideen bleiben gültig
    const legacy = { ...strategy!.content } as Record<string, unknown>;
    delete legacy.creativeIdeas;
    await t.run('campaign.saveStrategy', { campaignId: t.campaignId, content: legacy });

    const res = await t.run<{ generationJobId: string }>('creative.generate', { campaignId: t.campaignId, strategyId: st.data.strategyId, ideaIndex: 0, variants: 2, format: '1:1' });
    const calls = await capture(async (c) => {
      await drain(t.tenantId);
      return c;
    });
    expect(calls[0]!.prompt).toContain(`„${idea.headline}“`);
    expect(calls[0]!.prompt).toContain(idea.layout);
    const [job] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, res.data.generationJobId)));
    expect(job!.brief.idea).toMatchObject({ title: idea.title, headline: idea.headline });
    const list = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    expect(list.map((c) => c.name).sort()).toEqual([`${idea.title} – Variante A`, `${idea.title} – Variante B`]);
    await expect(t.run('creative.generate', { campaignId: t.campaignId, strategyId: st.data.strategyId, ideaIndex: 7 })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('Anpassung per Anweisung: bisheriges Motiv als Vorlage, neue Version, erneute Freigabe nötig', async () => {
    const t = await setup();
    const logo = await storeUpload(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'logo.png', declaredMime: 'image/png', purpose: 'brand', rightsStatus: 'owned' });
    await t.run('brand.update', { colors: [{ name: 'Orange', hex: '#FF7900', role: 'primary' }], logoAssetIds: [logo.id], confirm: true });
    await t.run('creative.generate', { campaignId: t.campaignId, prompt: 'Startmotiv', variants: 1 });
    await drain(t.tenantId);
    const [cr] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.campaignId, t.campaignId)));
    const [v1] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, cr!.currentVersionId!)));
    await t.run('creative.approve', { creativeId: cr!.id, acknowledgeChecks: true });

    const r = await t.run<{ generationJobId: string }>('creative.refine', { creativeId: cr!.id, instruction: 'Hintergrund heller, Button in Orange' }, t.ai);
    expect(r.summary).toContain('neue Version');
    // Keine zweite Anpassung parallel
    await expect(t.run('creative.refine', { creativeId: cr!.id, instruction: 'Noch etwas anderes' })).rejects.toMatchObject({ code: 'conflict' });
    const calls = await capture(async (c) => {
      await drain(t.tenantId);
      return c;
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.baseImage).toBeTruthy();
    expect(calls[0]!.referenceImages).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('Bild 1 ist ein bestehendes Werbemotiv');
    expect(calls[0]!.prompt).toContain('„Hintergrund heller, Button in Orange“');
    expect(calls[0]!.prompt).toContain(`„${v1!.copy.headline}“`);
    const [after] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creatives).where(eq(creatives.id, cr!.id)));
    expect(after!.status).toBe('ready');
    const [v2] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, after!.currentVersionId!)));
    expect(v2!.versionNo).toBe(2);
    expect(v2!.baseAssetId).not.toBe(v1!.baseAssetId);
    expect(v2!.copy).toEqual(v1!.copy);
    expect(v2!.note).toBe('KI-Anpassung: Hintergrund heller, Button in Orange');
    expect(v2!.generation).toMatchObject({ kind: 'refine', mode: 'complete', instruction: 'Hintergrund heller, Button in Orange' });
    expect(v2!.checks.find((c) => c.key === 'spelling')!.message).toContain('angepasst');
    // Das bisherige Motiv bleibt in Version 1 erhalten
    const [old] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(creativeVersions).where(eq(creativeVersions.id, v1!.id)));
    expect(old!.baseAssetId).toBe(v1!.baseAssetId);

    await t.run('creative.archive', { creativeId: cr!.id });
    await expect(t.run('creative.refine', { creativeId: cr!.id, instruction: 'Geht nicht mehr' })).rejects.toMatchObject({ code: 'precondition_failed' });
  });

  it('Bildanweisungen: exakte Texte, Logo nur als Vorlage, Motiv-Modus ohne Text', () => {
    const concept = { visual: 'Frau am Laptop im hellen Büro', layout: 'Headline oben links, Logo oben rechts, Button unten', imagePrompt: '', headline: 'Nie wieder „Papierkram“', subline: '', cta: 'Jetzt testen' };
    const complete = buildAdImagePrompt({ mode: 'complete', format: '9:16', concept, brand: { colors: [{ hex: '#ff7900', name: 'Orange', role: 'primary' }], fonts: [], tone: '' }, hasLogo: true, referenceCount: 0, userPrompt: '' });
    expect(complete).toContain('Überschrift (groß, kräftig): „Nie wieder Papierkram“');
    expect(complete).toContain('Button (abgerundete Fläche): „Jetzt testen“');
    expect(complete).not.toContain('Unterzeile');
    expect(complete).toContain('#FF7900 (Orange)');
    expect(complete).toContain('wie im Aufbau beschrieben');
    expect(complete).toContain('Story-Format');
    const layers = buildAdImagePrompt({ mode: 'layers', format: '1:1', concept, brand: null, hasLogo: false, referenceCount: 2, userPrompt: 'warmes Licht' });
    expect(layers).toContain('Kein Text, keine Schrift, keine Logos im Bild');
    expect(layers).toContain('Bild 1 bis 2 sind Vorlagen');
    expect(layers).not.toContain('„Nie wieder');
    const refine = buildRefinePrompt({ instruction: 'Hintergrund blau', format: '1:1', mode: 'unknown', imageText: null, hasLogo: false, referenceCount: 1 });
    expect(refine).toContain('Bild 2 ist eine Vorlage');
    expect(refine).not.toContain('Firmenlogo');
  });
});
