import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { landingPageVersions, leads, tenants, withTenant } from '@okun/db';
import { defaultFormDefinition, validatePage, type PageDocument } from '@okun/shared';
import { renderPageBody } from '@okun/renderer';
import { pageDetail, publicFormView, publishedPage, recordPageEvent, runAction, submitPublicForm, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const [tn] = await deps.db.system.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, u.tenantId));
  return { ...u, actor, ai, run, tenantSlug: tn!.slug };
}
type T = Awaited<ReturnType<typeof setup>>;

async function liveForm(t: T, campaignId: string) {
  const f = await t.run<{ formId: string }>('form.create', { campaignId, type: 'contact', name: 'Kontakt' });
  await t.run('form.save', { formId: f.data.formId, definition: defaultFormDefinition('contact', 'Kontakt', { privacyUrl: 'https://example.test/datenschutz' }) });
  await t.run('form.publishWeb', { formId: f.data.formId });
  return f.data.formId;
}

async function readyPage(t: T) {
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Seiten-Kampagne', goalType: 'leads' });
  const formId = await liveForm(t, c.data.campaignId);
  const p = await t.run<{ pageId: string; slug: string }>('page.create', { campaignId: c.data.campaignId, pageType: 'landing', name: 'Beratung Mittelstand' });
  const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, p.data.pageId));
  const doc = structuredClone(detail.page.draft) as PageDocument;
  doc.legal = { imprintUrl: 'https://example.test/impressum', privacyUrl: 'https://example.test/datenschutz' };
  return { campaignId: c.data.campaignId, formId, pageId: p.data.pageId, slug: p.data.slug, doc, revision: detail.page.revision };
}

describe('Landingpage: Entwurf, Startprüfung, Veröffentlichung (L13, L16, L27–L31)', () => {
  it('neue Seite verknüpft das veröffentlichte Formular; Startprüfung blockiert ohne Rechtstexte; stabile URL', async () => {
    const t = await setup();
    const r = await readyPage(t);
    expect(r.doc.sections.find((s) => s.kind === 'form')).toMatchObject({ props: { formId: r.formId } });
    await expect(t.run('page.publish', { pageId: r.pageId })).rejects.toMatchObject({ code: 'precondition_failed' }); // Impressum/Datenschutz fehlen im Entwurf
    await t.run('page.save', { pageId: r.pageId, expectedRevision: r.revision, document: r.doc });
    await expect(t.run('page.publish', { pageId: r.pageId }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
    const pub = await t.run<{ url: string; versionNo: number }>('page.publish', { pageId: r.pageId });
    expect(pub.data.url).toMatch(new RegExp(`/${t.tenantSlug}/${r.slug}$`));
    // Nach der Veröffentlichung bleibt die Adresse stabil
    await expect(t.run('page.rename', { pageId: r.pageId, slug: 'andere-adresse' })).rejects.toMatchObject({ code: 'precondition_failed' });
    const live = await publishedPage(deps, t.tenantSlug, r.slug);
    expect(live?.versionId).toBeTruthy();
  });

  it('Prüfregeln: unbelegte Referenzen, Timer in der Vergangenheit, fehlendes Formular, Buchung ohne Kalender', () => {
    const doc: PageDocument = {
      sections: [
        { id: 'h', kind: 'hero', props: { eyebrow: '', headline: 'Garantiert Nr. 1', highlight: '', subline: '', bullets: [], ctaLabel: 'Los', cta: { type: 'form' }, imageAlt: '', layout: 'split' } },
        { id: 't', kind: 'testimonials', props: { title: 'Kunden', items: [{ quote: 'Super!', author: 'Max', role: '', source: '', confirmed: false }] } },
        { id: 'c', kind: 'countdown', props: { title: 'Nur noch', endsAt: '2020-01-01T00:00:00Z', hideWhenEnded: true } },
        { id: 'b', kind: 'booking', props: { title: 'Termin', text: '' } },
      ],
      theme: { primaryColor: '#FF7900', background: 'light', fontFamily: 'Inter', radius: 14 },
      meta: { title: 'x', description: '', indexable: false, language: 'de' },
      legal: { imprintUrl: 'https://a.test/i', privacyUrl: 'https://a.test/d' },
      tracking: { consentRequired: true },
    };
    const issues = validatePage(doc, { forms: {}, calendarConnected: false });
    const msgs = issues.filter((i) => i.severity === 'blocker').map((i) => i.message).join(' | ');
    expect(msgs).toContain('echte, belegbare Referenzen');
    expect(msgs).toContain('Vergangenheit');
    expect(msgs).toContain('keinen Formular-Abschnitt');
    expect(msgs).toContain('kein Kalender');
    expect(issues.some((i) => i.severity === 'warning' && i.message.includes('belegbar'))).toBe(true);
  });

  it('Renderer maskiert Inhalte, veröffentlicht unbestätigte Referenzen nicht, erlaubt nur https-Links', () => {
    const doc: PageDocument = {
      sections: [
        { id: 'h', kind: 'hero', props: { eyebrow: '<script>x</script>', headline: '"><img src=x onerror=alert(1)>', highlight: '', subline: '', bullets: [], ctaLabel: 'Klick', cta: { type: 'link', url: 'javascript:alert(1)' }, imageAlt: '', layout: 'split' } },
        { id: 't', kind: 'testimonials', props: { title: 'Kunden', items: [{ quote: 'Erfunden', author: 'Niemand', role: '', source: '', confirmed: false }] } },
      ],
      theme: { primaryColor: '#FF7900', background: 'light', fontFamily: 'Inter', radius: 14 },
      meta: { title: 'x', description: '', indexable: false, language: 'de' },
      legal: { imprintUrl: '', privacyUrl: '' },
      tracking: { consentRequired: true },
    };
    const html = renderPageBody(doc, { mode: 'public', assetUrl: (id) => `/a/${id}` });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('Erfunden');
  });
});

describe('Lead über eingebettetes Formular (L25, L34)', () => {
  it('Lead trägt Seite und Seitenversion; Quelle okun_page; Seitenereignisse nur zur Live-Version', async () => {
    const t = await setup();
    const r = await readyPage(t);
    await t.run('page.save', { pageId: r.pageId, document: r.doc });
    await t.run('page.publish', { pageId: r.pageId });
    const live = (await publishedPage(deps, t.tenantSlug, r.slug))!;
    const view = (await publicFormView(deps, r.formId))!;
    const issued = Math.floor(Date.now() / 1000) - 10;
    const renderToken = `${issued}.${deps.crypto.sign(`form:${view.versionId}:${issued}`, issued + 86400)}`;
    await submitPublicForm(deps, r.formId, { renderToken, sessionId: 'sess_page_0001', answers: { full_name: 'Paula Seite', email: 'paula@example.test' }, consent: { privacy: true, whatsapp: false }, utm: {}, clickIds: {}, pageRef: live.versionId, device: 'desktop' });
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.formId, r.formId)));
    expect(lead).toMatchObject({ source: 'okun_page', pageId: r.pageId, pageVersionId: live.versionId });

    expect(await recordPageEvent(deps, t.tenantSlug, r.slug, { sessionId: 'sess_view_0001', type: 'page_view', device: 'mobile', versionId: live.versionId })).toBe(true);
    expect(await recordPageEvent(deps, t.tenantSlug, r.slug, { sessionId: 'sess_view_0001', type: 'page_view', device: 'mobile', versionId: '00000000-0000-4000-8000-000000000000' })).toBe(false);
    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, r.pageId));
    expect(detail.stats).toMatchObject({ views: 1, leads: 1 });
  });

  it('fremde Seitenversion wird nicht als Quelle übernommen', async () => {
    const a = await setup();
    const b = await setup();
    const ra = await readyPage(a);
    await a.run('page.save', { pageId: ra.pageId, document: ra.doc });
    await a.run('page.publish', { pageId: ra.pageId });
    const liveA = (await publishedPage(deps, a.tenantSlug, ra.slug))!;
    const cb = await b.run<{ campaignId: string }>('campaign.createDraft', { name: 'Fremd-Kampagne', goalType: 'leads' });
    const formB = await liveForm(b, cb.data.campaignId);
    const view = (await publicFormView(deps, formB))!;
    const issued = Math.floor(Date.now() / 1000) - 10;
    const renderToken = `${issued}.${deps.crypto.sign(`form:${view.versionId}:${issued}`, issued + 86400)}`;
    await submitPublicForm(deps, formB, { renderToken, sessionId: 'sess_cross_001', answers: { full_name: 'Quer Verweis', email: 'quer@example.test' }, consent: { privacy: true, whatsapp: false }, utm: {}, clickIds: {}, pageRef: liveA.versionId, device: 'desktop' });
    const [lead] = await withTenant(deps.db.app, { tenantId: b.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.formId, formB)));
    expect(lead).toMatchObject({ source: 'okun_form', pageId: null });
  });
});

describe('KI-Entwurf, Versionen und Mandantentrennung (L13, L24, L27, L32, L40)', () => {
  it('KI-Entwurf (Testmodus) sichert den vorherigen Stand, erzeugt keine Referenzen; Rollback auf frühere Live-Version', async () => {
    const t = await setup();
    const r = await readyPage(t);
    await t.run('page.save', { pageId: r.pageId, document: r.doc });
    const v1 = await t.run<{ versionNo: number }>('page.publish', { pageId: r.pageId });
    const g = await t.run<{ isSandbox: boolean; openPoints: string[] }>('page.generate', { pageId: r.pageId }, t.ai);
    expect(g.data.isSandbox).toBe(true);
    expect(g.summary).toContain('Testmodus');
    const d = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, r.pageId));
    expect(d.page.draft.sections.some((s) => s.kind === 'testimonials')).toBe(false);
    expect(d.page.draft.sections.find((s) => s.kind === 'form')).toMatchObject({ props: { formId: r.formId } });
    expect(d.versions.some((v) => v.note === 'Sicherung vor KI-Erstellung')).toBe(true);
    expect(d.live?.draftChanged).toBe(true);
    await t.run('page.publish', { pageId: r.pageId });
    const first = (await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(landingPageVersions).where(eq(landingPageVersions.pageId, r.pageId)))).find((v) => v.versionNo === v1.data.versionNo)!;
    await t.run('page.rollback', { pageId: r.pageId, versionId: first.id });
    expect((await publishedPage(deps, t.tenantSlug, r.slug))!.versionId).toBe(first.id);
    await t.run('page.unpublish', { pageId: r.pageId });
    expect(await publishedPage(deps, t.tenantSlug, r.slug)).toBeNull();
  });

  it('Abschnitt mit KI umformulieren: Vorschlag ändert nichts; Übernahme nur im Abschnitt mit Sicherung; Kundenstimmen ausgenommen', async () => {
    const t = await setup();
    const r = await readyPage(t);
    const doc = structuredClone(r.doc);
    const hero = doc.sections.find((s) => s.kind === 'hero')!;
    const formSec = doc.sections.find((s) => s.kind === 'form')!;
    doc.sections.push({ id: 'refs', kind: 'testimonials', props: { title: 'Stimmen', items: [{ quote: 'Sehr zuverlässig.', author: 'Petra K.', role: 'Inhaberin', source: 'E-Mail', confirmed: true }] } });
    await t.run('page.save', { pageId: r.pageId, document: doc });
    const before = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, r.pageId));
    const heroBefore = before.page.draft.sections.find((s) => s.id === hero.id)!;

    // Vorschlag (Growth AI darf vorschlagen) – im Testmodus nur markiert, keine Änderung am Entwurf
    const prop = await t.run<{ baseRevision: number; isSandbox: boolean; changes: { path: string; before: string; after: string }[] }>('page.rewriteSection', { pageId: r.pageId, sectionId: hero.id, instruction: 'Kürzer und direkter' }, t.ai);
    expect(prop.data.isSandbox).toBe(true);
    expect(prop.summary).toMatch(/Testmodus/);
    expect(prop.data.changes.length).toBeGreaterThan(0);
    expect(prop.data.changes.every((c) => c.after === `[Testmodus] ${c.before}` && !c.before.startsWith('[Testmodus]'))).toBe(true);
    let d = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, r.pageId));
    expect(d.page.revision).toBe(before.page.revision);

    // Nur ausgewählte Felder; unbekannte Felder abgewiesen; Kundenstimmen nicht umformulierbar
    const one = await t.run<{ changes: { path: string }[] }>('page.rewriteSection', { pageId: r.pageId, sectionId: hero.id, instruction: 'Förmlicher', paths: ['headline'] });
    expect(one.data.changes.map((c) => c.path)).toEqual(['headline']);
    await expect(t.run('page.rewriteSection', { pageId: r.pageId, sectionId: hero.id, instruction: 'Kürzer', paths: ['cta.url'] })).rejects.toMatchObject({ code: 'validation' });
    await expect(t.run('page.rewriteSection', { pageId: r.pageId, sectionId: 'refs', instruction: 'Kürzer' })).rejects.toThrow(/Kundenstimmen/);

    // Übernahme nur durch Menschen, nur im Abschnitt, mit Versionssicherung
    const change = [{ path: 'headline', text: 'Neue Überschrift für den Mittelstand' }];
    await expect(t.run('page.applySectionRewrite', { pageId: r.pageId, sectionId: hero.id, baseRevision: prop.data.baseRevision, changes: change }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('page.applySectionRewrite', { pageId: r.pageId, sectionId: hero.id, baseRevision: prop.data.baseRevision, changes: [{ path: 'cta.type', text: 'link' }] })).rejects.toMatchObject({ code: 'validation' });
    await t.run('page.applySectionRewrite', { pageId: r.pageId, sectionId: hero.id, baseRevision: prop.data.baseRevision, changes: change });
    d = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => pageDetail(deps, tx, r.pageId));
    const heroAfter = d.page.draft.sections.find((s) => s.id === hero.id)!;
    expect(heroAfter.props).toEqual({ ...heroBefore.props, headline: 'Neue Überschrift für den Mittelstand' });
    expect(d.page.draft.sections.find((s) => s.id === formSec.id)).toEqual(before.page.draft.sections.find((s) => s.id === formSec.id));
    expect(d.page.draft.sections.find((s) => s.id === 'refs')).toEqual(before.page.draft.sections.find((s) => s.id === 'refs'));
    expect(d.versions.some((v) => v.note === 'Sicherung vor KI-Bearbeitung „Hero“')).toBe(true);
    // Veralteter Vorschlag → Konflikt
    await expect(t.run('page.applySectionRewrite', { pageId: r.pageId, sectionId: hero.id, baseRevision: prop.data.baseRevision, changes: change })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('fremde Seiten und fremde Formulare sind nicht nutzbar', async () => {
    const a = await setup();
    const b = await setup();
    const ra = await readyPage(a);
    await expect(b.run('page.save', { pageId: ra.pageId, document: ra.doc })).rejects.toMatchObject({ code: 'not_found' });
    const cb = await b.run<{ campaignId: string }>('campaign.createDraft', { name: 'Fremd-Kampagne', goalType: 'leads' });
    const pb = await b.run<{ pageId: string }>('page.create', { campaignId: cb.data.campaignId, pageType: 'landing', name: 'Fremde Seite' });
    const docB = structuredClone(ra.doc);
    for (const s of docB.sections) if (s.kind === 'form') s.props.formId = ra.formId; // Formular von Mandant A
    await expect(b.run('page.save', { pageId: pb.data.pageId, document: docB })).rejects.toMatchObject({ code: 'precondition_failed' });
  });
});
