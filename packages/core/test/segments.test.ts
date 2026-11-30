/**
 * Auswertung nach Gerät und Quelle (A05–A07, L36, F32) und Marketingerfahrungen (U35): eindeutige Sitzungen,
 * Testsitzungen ausgeschlossen, Quelle aus Klick-IDs vor UTM, geringe Datenbasis markiert, Mandantentrennung.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { funnelEvents, marketingLearnings, withTenant, type Tx } from '@okun/db';
import { funnelSegments, marketingExperiences, runAction, SMALL_SAMPLE_SESSIONS, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor, name, input });
  const tx = <T>(fn: (x: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, run, tx };
}

type Ev = { session: string; type: 'page_view' | 'cta_click' | 'form_start' | 'form_submit'; device: 'mobile' | 'desktop' | 'tablet' | 'unknown'; source?: Record<string, unknown>; test?: boolean };

async function track(t: Awaited<ReturnType<typeof setup>>, target: { pageId?: string; formId?: string }, events: Ev[]) {
  await t.tx((x) =>
    x.insert(funnelEvents).values(
      events.map((e) => ({ tenantId: t.tenantId, pageId: target.pageId ?? null, formId: target.formId ?? null, eventId: randomUUID(), sessionId: e.session, eventType: e.type, deviceClass: e.device, source: e.source ?? {}, isTest: e.test ?? false })),
    ),
  );
}

describe('Auswertung nach Gerät und Quelle', () => {
  it('zählt eindeutige Sitzungen je Segment, ordnet Quellen zu und markiert geringe Datenbasis', async () => {
    const t = await setup();
    const pageId = randomUUID();
    const events: Ev[] = [];
    // 40 mobile Sitzungen aus Meta-Anzeigen, davon 10 Klicks und 4 Absendungen (doppelte Aufrufe zählen einmal).
    // Wie in der echten Strecke trägt nur das Einstiegsereignis die Quelle – Folgeereignisse zählen zur Einstiegsquelle.
    for (let i = 0; i < 40; i++) {
      const s = `m${i}`;
      events.push({ session: s, type: 'page_view', device: 'mobile', source: { fbclid: true, utm_source: 'facebook' } });
      if (i < 5) events.push({ session: s, type: 'page_view', device: 'mobile' });
      if (i < 10) events.push({ session: s, type: 'cta_click', device: 'mobile' });
      if (i < 4) events.push({ session: s, type: 'form_submit', device: 'mobile' });
    }
    // 5 Desktop-Sitzungen über Newsletter (UTM), 1 Absendung ohne eigene Quellangabe
    for (let i = 0; i < 5; i++) events.push({ session: `d${i}`, type: 'page_view', device: 'desktop', source: { utm_source: 'Newsletter' } });
    events.push({ session: 'd0', type: 'form_submit', device: 'desktop' });
    // Direkt, Google-Klick und Testsitzungen (werden ignoriert)
    events.push({ session: 'x1', type: 'page_view', device: 'tablet' }, { session: 'g1', type: 'page_view', device: 'desktop', source: { gclid: true } });
    for (let i = 0; i < 20; i++) events.push({ session: `t${i}`, type: 'page_view', device: 'mobile', test: true });
    await track(t, { pageId }, events);

    const seg = await t.tx((x) => funnelSegments(x, { pageId }, new Date(Date.now() - 86400_000)));
    expect(seg.engagedLabel).toBe('Button-Klicks');
    expect(seg.byDevice[0]).toMatchObject({ key: 'mobile', label: 'Smartphone', sessions: 40, engaged: 10, converted: 4, small: false });
    expect(seg.byDevice[0]!.rate).toBeCloseTo(0.1);
    expect(seg.byDevice.find((d) => d.key === 'desktop')).toMatchObject({ sessions: 6, converted: 1, small: true });
    expect(seg.bySource.map((s) => s.key)).toEqual(['meta', 'newsletter', 'direct', 'google']);
    expect(seg.bySource.find((s) => s.key === 'meta')).toMatchObject({ sessions: 40, engaged: 10, converted: 4 });
    expect(seg.bySource.find((s) => s.key === 'direct')).toMatchObject({ sessions: 1, converted: 0 });
    expect(seg.bySource.find((s) => s.key === 'newsletter')).toMatchObject({ label: 'UTM-Quelle „newsletter“', sessions: 5, converted: 1 });
    expect(SMALL_SAMPLE_SESSIONS).toBe(30);
    // Ohne Versionsbezug (direkt erfasste Testereignisse) → „Version unbekannt“
    expect(seg.byVersion).toEqual([expect.objectContaining({ key: 'unbekannt', label: 'Version unbekannt', sessions: 47 })]);

    // Formular: Einstieg Aufruf, Engagement = Start
    const formId = randomUUID();
    await track(t, { formId }, [
      { session: 'f1', type: 'page_view', device: 'mobile' },
      { session: 'f1', type: 'form_start', device: 'mobile' },
      { session: 'f1', type: 'form_submit', device: 'mobile' },
      { session: 'f2', type: 'page_view', device: 'mobile' },
    ]);
    const fs = await t.tx((x) => funnelSegments(x, { formId }, new Date(Date.now() - 86400_000)));
    expect(fs.engagedLabel).toBe('Gestartet');
    expect(fs.byDevice).toEqual([expect.objectContaining({ key: 'mobile', sessions: 2, engaged: 1, converted: 1, rate: 0.5, small: true })]);

    // Mandantentrennung: anderer Mandant sieht für dieselbe Seite nichts
    const other = await setup();
    const none = await other.tx((x) => funnelSegments(x, { pageId }, new Date(Date.now() - 86400_000)));
    expect(none.byDevice).toEqual([]);
    expect(none.bySource).toEqual([]);
  });
});

describe('Marketingerfahrungen (U35)', () => {
  it('listet Erkenntnisse mit Stichprobe, Zeitraum, Datenqualität und Kampagne – nur im eigenen Mandanten', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Frühjahrsaktion', goalType: 'leads' });
    await t.tx((x) =>
      x.insert(marketingLearnings).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, dimension: 'creative', observation: 'Neues Motiv: Wirkung positiv (7 Tage vorher/nachher)', metric: 'CPL', sampleSize: 46, periodStart: new Date(Date.now() - 14 * 86400_000), periodEnd: new Date(), dataQuality: 'high' }),
    );
    const list = await t.tx((x) => marketingExperiences(x));
    expect(list).toEqual([expect.objectContaining({ dimension: 'creative', metric: 'CPL', sampleSize: 46, dataQuality: 'high', campaignName: 'Frühjahrsaktion' })]);
    const other = await setup();
    expect(await other.tx((x) => marketingExperiences(x))).toEqual([]);
  });
});
