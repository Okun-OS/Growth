import { describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { ads, billingLeadRecords, campaignPlatforms, campaigns, funnelEvents, integrationConnections, leads, withTenant } from '@okun/db';
import { defaultFormDefinition, formPath, resolveEnding, validateFormDefinition, type FormDefinition } from '@okun/shared';
import { SandboxPayments } from '@okun/integrations';
import { publicFormAsset, publicFormView, recordFormEvent, runAction, submitPublicForm, webFormDetail, type Actor, type PublicSubmission } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const ai: Actor = { type: 'ai', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  return { ...u, actor, ai, run };
}
type T = Awaited<ReturnType<typeof setup>>;

async function activatePerformance(t: T) {
  await t.run('billing.saveDetails', { companyName: 'Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await t.run<{ sessionId: string }>('billing.startTariffSelection', { tariff: 'performance', acceptTerms: true });
  (deps.external.payments as SandboxPayments).completeSandboxSession(start.data.sessionId);
  await t.run('billing.confirmTariff', { tariff: 'performance', sessionId: start.data.sessionId });
}

/** Kampagne, die über eine LIVE-Verbindung veröffentlicht ist (Fixture), plus veröffentlichte Meta-Anzeige. */
async function liveCampaign(t: T) {
  const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Formular-Kampagne', goalType: 'leads' });
  const id = c.data.campaignId;
  const adId = await withTenant(deps.db.app, { tenantId: t.tenantId }, async (tx) => {
    await tx.update(campaigns).set({ status: 'active', everPublished: true, platforms: ['meta'] }).where(eq(campaigns.id, id));
    const [conn] = await tx.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'meta_ads', mode: 'live', status: 'connected', accountLabel: 'Live-Konto (Test-Fixture)', connectedAt: new Date() }).returning();
    await tx.insert(campaignPlatforms).values({ tenantId: t.tenantId, campaignId: id, platform: 'meta', connectionId: conn!.id, status: 'active', externalCampaignId: `live_fixture_${id.slice(0, 8)}` });
    const [ad] = await tx
      .insert(ads)
      .values({ tenantId: t.tenantId, campaignId: id, platform: 'meta', name: 'Anzeige A', format: 'meta_single_image', status: 'active', content: { headlines: ['A'], descriptions: [], primaryText: 'x', cta: 'LEARN_MORE', keywords: [], negativeKeywords: [] }, creativeVersionIds: [], destination: 'landing_page', destinationUrl: 'https://example.test', publishedRevision: 1 })
      .returning({ id: ads.id });
    return ad!.id;
  });
  return { campaignId: id, adId };
}

function quiz(): FormDefinition {
  const def = defaultFormDefinition('quiz', 'Potenzial-Check', { privacyUrl: 'https://example.test/datenschutz' });
  def.steps[1]!.questions = [
    { id: 'size', type: 'single_choice', label: 'Wie viele Mitarbeiter?', required: true, key: 'mitarbeiter', options: [{ id: 's1', label: '1–5', points: 0 }, { id: 's2', label: '6–50', points: 20 }, { id: 's3', label: 'Privatperson', points: 0 }] },
    { id: 'start', type: 'single_choice', label: 'Wann starten?', required: true, key: 'start', options: [{ id: 't1', label: 'Sofort', points: 15 }, { id: 't2', label: 'Später', points: 0 }] },
  ];
  def.scoring.qualifiedThreshold = 30;
  def.rules = [{ id: 'r1', when: { questionId: 'size', optionIds: ['s3'] }, then: { action: 'end', endKey: 'not_qualified' } }];
  def.endings = [
    { key: 'default', title: 'Danke!', text: 'Wir melden uns.' },
    { key: 'qualified', title: 'Passt!', text: 'Buche gleich einen Termin.' },
    { key: 'not_qualified', title: 'Danke für dein Interesse', text: 'Wir melden uns mit Infos.' },
  ];
  return def;
}

async function publishedQuiz(t: T, campaignId: string, def = quiz()) {
  const f = await t.run<{ formId: string }>('form.create', { campaignId, type: 'quiz', name: 'Potenzial-Check' });
  await t.run('form.save', { formId: f.data.formId, definition: def });
  await t.run('form.publishWeb', { formId: f.data.formId });
  return f.data.formId;
}

/** Render-Token wie vom Server ausgegeben, aber „vor 10 Sekunden“ (Mindestausfüllzeit erfüllt). */
function aged(versionId: string, secondsAgo = 10) {
  const issued = Math.floor(Date.now() / 1000) - secondsAgo;
  return `${issued}.${deps.crypto.sign(`form:${versionId}:${issued}`, issued + 86400)}`;
}

function submission(view: { versionId: string }, over: Partial<PublicSubmission> = {}): PublicSubmission {
  return {
    renderToken: aged(view.versionId),
    sessionId: `s_${Math.random().toString(36).slice(2, 12)}`,
    answers: { size: 's2', start: 't1', full_name: 'Erika Musterfrau', email: `erika.${Math.random().toString(36).slice(2, 8)}@example.test` },
    consent: { privacy: true, whatsapp: false },
    utm: {},
    clickIds: {},
    device: 'mobile',
    ...over,
  };
}

describe('Formularlogik (F17, F22–F24)', () => {
  it('Prüfung: sensible Fragen, übersprungene Kontaktdaten, Rücksprünge und fehlender Datenschutz blockieren', () => {
    const ok = quiz();
    expect(validateFormDefinition(ok).filter((i) => i.severity === 'blocker')).toEqual([]);

    const sensitive = quiz();
    sensitive.steps[1]!.questions[0]!.label = 'Welche Religion hast du?';
    expect(validateFormDefinition(sensitive).some((i) => i.severity === 'blocker' && i.message.includes('schützenswerte'))).toBe(true);

    const skip = quiz();
    skip.rules = [{ id: 'r2', when: { questionId: 'size', optionIds: ['s1'] }, then: { action: 'goto_step', targetStepId: 'end' } }];
    expect(validateFormDefinition(skip).some((i) => i.severity === 'blocker' && i.message.includes('überspringt die Kontaktdaten'))).toBe(true);

    const back = quiz();
    back.rules = [{ id: 'r3', when: { questionId: 'size', optionIds: ['s1'] }, then: { action: 'goto_step', targetStepId: 'intro' } }];
    expect(validateFormDefinition(back).some((i) => i.message.includes('Schleifen'))).toBe(true);

    const noPrivacy = quiz();
    noPrivacy.settings.privacyUrl = 'http://unsicher.test';
    expect(validateFormDefinition(noPrivacy).some((i) => i.severity === 'blocker' && i.message.includes('Datenschutz-URL'))).toBe(true);

    const noContact = quiz();
    noContact.steps[2]!.questions = noContact.steps[2]!.questions.filter((q) => q.contactField === 'full_name');
    expect(validateFormDefinition(noContact).some((i) => i.message.includes('weder E-Mail noch Telefon'))).toBe(true);
  });

  it('Pfad, Score und Endseite: Regel-Ende hat Vorrang, sonst Schwelle', () => {
    const def = quiz();
    const high = { size: 's2', start: 't1' };
    const p1 = formPath(def, high);
    expect(p1.visited).toEqual([0, 1, 2]);
    expect(resolveEnding(def, high, p1.endKey, p1.visited)).toMatchObject({ qualified: true, ending: { key: 'qualified' }, score: { points: 35 } });

    const low = { size: 's1', start: 't2' };
    const p2 = formPath(def, low);
    expect(resolveEnding(def, low, p2.endKey, p2.visited)).toMatchObject({ qualified: false, ending: { key: 'not_qualified' } });

    // Ausschluss vor den Kontaktdaten: Pfad endet ohne Kontaktschritt
    const p3 = formPath(def, { size: 's3' });
    expect(p3).toEqual({ visited: [0, 1], endKey: 'not_qualified' });
  });
});

describe('Formular-Builder (F10–F14, F27–F30)', () => {
  it('Entwurf → Veröffentlichung nur ohne Blocker; Versionen bleiben erhalten; KI darf nicht veröffentlichen', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Builder', goalType: 'leads' });
    const f = await t.run<{ formId: string; issues: { severity: string }[] }>('form.create', { campaignId: c.data.campaignId, type: 'quiz', name: 'Check' }, t.ai);
    expect(f.data.issues.some((i) => i.severity === 'blocker')).toBe(true); // Datenschutz-URL fehlt, Fragenschritt leer
    await expect(t.run('form.publishWeb', { formId: f.data.formId })).rejects.toMatchObject({ code: 'precondition_failed' });
    await expect(t.run('form.publishWeb', { formId: f.data.formId }, t.ai)).rejects.toMatchObject({ code: 'forbidden' });

    const saved = await t.run<{ revision: number; issues: unknown[] }>('form.save', { formId: f.data.formId, definition: quiz() }, t.ai);
    await expect(t.run('form.save', { formId: f.data.formId, expectedRevision: 1, definition: quiz() })).rejects.toMatchObject({ code: 'conflict' });
    const v1 = await t.run<{ versionNo: number; url: string }>('form.publishWeb', { formId: f.data.formId });
    expect(v1.data.versionNo).toBe(1);
    expect(v1.data.url).toContain(`/f/${f.data.formId}`);
    const changed = quiz();
    changed.steps[0]!.title = 'Neuer Einstieg';
    await t.run('form.save', { formId: f.data.formId, expectedRevision: saved.data.revision, definition: changed });
    // Live bleibt Version 1, bis erneut veröffentlicht wird
    const view = await publicFormView(deps, f.data.formId);
    expect(view!.definition.steps[0]!.title).toBe('Potenzial-Check');
    const v2 = await t.run<{ versionNo: number }>('form.publishWeb', { formId: f.data.formId });
    expect(v2.data.versionNo).toBe(2);
    expect((await publicFormView(deps, f.data.formId))!.definition.steps[0]!.title).toBe('Neuer Einstieg');
    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => webFormDetail(deps, tx, f.data.formId));
    expect(detail.versions.map((v) => v.versionNo)).toEqual([2, 1]);

    // Offline: nicht mehr öffentlich erreichbar
    await t.run('form.unpublishWeb', { formId: f.data.formId });
    expect(await publicFormView(deps, f.data.formId)).toBeNull();
  });

  it('öffentliche Sicht verrät keine Punkte, Schwellen oder Endseiten-Regeln', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Sicht', goalType: 'leads' });
    const formId = await publishedQuiz(t, c.data.campaignId);
    const view = await publicFormView(deps, formId);
    const json = JSON.stringify(view);
    expect(json).not.toContain('"points":20');
    expect(json).not.toContain('not_qualified"}}');
    expect(view!.definition.scoring.qualifiedThreshold).toBe(0);
    expect(view!.definition.rules[0]!.then).toEqual({ action: 'end', targetStepId: undefined });
  });

  it('Formular als Anzeigenziel: Conversion-Weg und Ziel-URL der Anzeigen werden gesetzt', async () => {
    const t = await setup();
    const { campaignId } = await liveCampaign(t);
    const formId = await publishedQuiz(t, campaignId);
    const res = await t.run<{ url: string; changedAds: number; liveAds: number }>('form.useAsDestination', { formId, platforms: ['meta'] });
    expect(res.data).toMatchObject({ changedAds: 1, liveAds: 1 });
    expect(res.summary).toContain('Freigabe');
    const [c] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(campaigns).where(eq(campaigns.id, campaignId)));
    expect(c!.conversionPaths.meta).toMatchObject({ path: 'okun_form', ref: formId, url: res.data.url });
  });
});

describe('Öffentliche Einreichung (F29–F31, F36)', () => {
  it('Lead aus Webformular: Antworten, Score, Endseite, Einwilligung, Formularversion; Testeinreichung nie abrechenbar', async () => {
    const t = await setup();
    await activatePerformance(t);
    const { campaignId, adId } = await liveCampaign(t);
    const formId = await publishedQuiz(t, campaignId);
    const view = (await publicFormView(deps, formId))!;

    const res = await submitPublicForm(deps, formId, submission(view, { adRef: adId, consent: { privacy: true, whatsapp: true } }));
    expect(res.ending).toMatchObject({ key: 'qualified', title: 'Passt!' });
    const [lead] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.formId, formId)));
    expect(lead).toMatchObject({ source: 'okun_form', formVersionId: view.versionId, adId, qualificationStatus: 'qualified', score: 35, isTest: false });
    expect(lead!.answers.map((a) => a.key)).toEqual(['mitarbeiter', 'start']);
    const [rec] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, lead!.id)));
    expect(rec).toMatchObject({ status: 'billable', priceCents: 5000 });

    // Testeinreichung aus dem Builder: gekennzeichnet und ausgeschlossen
    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => webFormDetail(deps, tx, formId));
    const test = await submitPublicForm(deps, formId, submission(view, { testToken: detail.testToken }));
    expect(test.test).toBe(true);
    const testLeads = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(leads).where(eq(leads.isTest, true)));
    const [testRec] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, testLeads[0]!.id)));
    expect(testRec).toMatchObject({ status: 'excluded', exclusionReason: 'test' });
  });

  it('Zuordnung: frei gesetzte utm_source genügt nicht, OKUN-Kampagnenkennung schon', async () => {
    const t = await setup();
    await activatePerformance(t);
    const { campaignId } = await liveCampaign(t);
    const formId = await publishedQuiz(t, campaignId);
    const view = (await publicFormView(deps, formId))!;
    await submitPublicForm(deps, formId, submission(view, { utm: { utm_source: 'facebook' } }));
    await submitPublicForm(deps, formId, submission(view, { utm: { utm_source: 'meta', utm_campaign: `okun-${campaignId.slice(0, 8)}-meta` } }));
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select({ status: billingLeadRecords.status, reason: billingLeadRecords.exclusionReason, enteredAt: billingLeadRecords.enteredAt }).from(billingLeadRecords).orderBy(billingLeadRecords.enteredAt));
    expect(rows.map((r) => r.status)).toEqual(['excluded', 'billable']);
    expect(rows[0]!.reason).toBe('not_attributable');
  });

  it('Spam-Schutz: Honeypot und zu schnelles Ausfüllen → Prüfung statt Abrechnung; manipulierter Token abgewiesen', async () => {
    const t = await setup();
    await activatePerformance(t);
    const { campaignId, adId } = await liveCampaign(t);
    const formId = await publishedQuiz(t, campaignId);
    const view = (await publicFormView(deps, formId))!;
    await submitPublicForm(deps, formId, submission(view, { adRef: adId, hp: 'https://spam.example' }));
    await submitPublicForm(deps, formId, submission(view, { adRef: adId, renderToken: view.renderToken }));
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select({ status: billingLeadRecords.status }).from(billingLeadRecords));
    expect(rows.map((r) => r.status)).toEqual(['in_review', 'in_review']);
    const forged = `${Math.floor(Date.now() / 1000) - 60}.${view.renderToken.split('.').slice(1).join('.')}`;
    await expect(submitPublicForm(deps, formId, submission(view, { renderToken: forged }))).rejects.toMatchObject({ code: 'precondition_failed' });
  });

  it('Pflichtfelder je durchlaufenem Pfad; Ausschluss vor Kontaktdaten erzeugt keinen Lead; Retry ohne Duplikat', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Pfade', goalType: 'leads' });
    const formId = await publishedQuiz(t, c.data.campaignId);
    const view = (await publicFormView(deps, formId))!;
    await expect(submitPublicForm(deps, formId, submission(view, { answers: { size: 's2', full_name: 'A B', email: 'ab@example.test' } }))).rejects.toMatchObject({ code: 'validation', details: { fields: { start: expect.any(String) } } });
    await expect(submitPublicForm(deps, formId, submission(view, { answers: { size: 's3', full_name: 'A B', email: 'ab@example.test' } }))).rejects.toMatchObject({ code: 'validation' });
    await expect(submitPublicForm(deps, formId, submission(view, { answers: { size: 's2', start: 't1', full_name: 'A B', email: 'keine-mail' } }))).rejects.toMatchObject({ code: 'validation', details: { fields: { email: expect.any(String) } } });
    await expect(submitPublicForm(deps, formId, submission(view, { answers: { size: 'erfunden', start: 't1', full_name: 'A B', email: 'ab@example.test' } }))).rejects.toMatchObject({ code: 'validation' });
    const once = submission(view);
    const a = await submitPublicForm(deps, formId, once);
    const b = await submitPublicForm(deps, formId, once);
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    const count = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select({ id: leads.id }).from(leads));
    expect(count).toHaveLength(1);
  });

  it('Funnel-Ereignisse ohne personenbezogene Daten; Testsitzungen getrennt; unbekannte Schritte ignoriert', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Funnel', goalType: 'leads' });
    const formId = await publishedQuiz(t, c.data.campaignId);
    expect(await recordFormEvent(deps, formId, { sessionId: 'sess_12345678', type: 'page_view', device: 'mobile' })).toBe(true);
    await recordFormEvent(deps, formId, { sessionId: 'sess_12345678', type: 'page_view', device: 'mobile' }); // idempotent
    await recordFormEvent(deps, formId, { sessionId: 'sess_12345678', type: 'step_view', stepKey: 'q1', device: 'mobile' });
    expect(await recordFormEvent(deps, formId, { sessionId: 'sess_12345678', type: 'step_view', stepKey: 'gibtsnicht', device: 'mobile' })).toBe(false);
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(funnelEvents).where(eq(funnelEvents.formId, formId)));
    expect(rows).toHaveLength(2);
    const fresh = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => webFormDetail(deps, tx, formId));
    expect(fresh.stats).toMatchObject({ views: 1, starts: 0, submits: 0 });
    // Beobachtungsfenster (A06): die junge Sitzung ist noch offen, kein Abbruch
    expect(fresh.segments).toMatchObject({ openSessions: 1, byDevice: [] });
    await backdate(t.tenantId, formId);
    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => webFormDetail(deps, tx, formId));
    expect(detail.segments.openSessions).toBe(0);
    expect(detail.segments.byDevice).toEqual([expect.objectContaining({ key: 'mobile', sessions: 1 })]);
  });

  it('Einstieg speichert nur Kennzeichen für Klick-IDs (kein Wert); Quelle gilt für die ganze Sitzung', async () => {
    const t = await setup();
    const c = await t.run<{ campaignId: string }>('campaign.createDraft', { name: 'Quellen', goalType: 'leads' });
    const formId = await publishedQuiz(t, c.data.campaignId);
    await recordFormEvent(deps, formId, { sessionId: 'sess_meta_0001', type: 'page_view', device: 'mobile', fbclid: true, utmSource: 'facebook' });
    await recordFormEvent(deps, formId, { sessionId: 'sess_meta_0001', type: 'form_start', device: 'mobile', fbclid: true });
    await recordFormEvent(deps, formId, { sessionId: 'sess_goog_0001', type: 'page_view', device: 'desktop', gclid: true });
    // Anzeigenbezug (oa): nur Anzeigen dieser Kampagne werden übernommen
    const [ad] = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.insert(ads).values({ tenantId: t.tenantId, campaignId: c.data.campaignId, platform: 'meta', name: 'Quiz-Anzeige', format: 'meta_single_image', content: { headlines: [], descriptions: [], primaryText: '', cta: '', keywords: [], negativeKeywords: [] } }).returning({ id: ads.id }));
    await recordFormEvent(deps, formId, { sessionId: 'sess_ad_00001', type: 'page_view', device: 'mobile', fbclid: true, adRef: ad!.id });
    await recordFormEvent(deps, formId, { sessionId: 'sess_ad_00002', type: 'page_view', device: 'mobile', adRef: '00000000-0000-4000-8000-000000000099' });
    const rows = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.select().from(funnelEvents).where(eq(funnelEvents.formId, formId)));
    expect(rows.find((r) => r.eventType === 'page_view' && r.sessionId === 'sess_meta_0001')!.source).toEqual({ utm_source: 'facebook', fbclid: true });
    expect(rows.find((r) => r.sessionId === 'sess_ad_00001')!.source).toEqual({ fbclid: true, oa: ad!.id });
    expect(rows.find((r) => r.sessionId === 'sess_ad_00002')!.source).toEqual({});
    // Folgeereignisse tragen keine Quelle – die Auswertung ordnet sie der Einstiegsquelle zu
    expect(rows.find((r) => r.eventType === 'form_start')!.source).toEqual({});
    await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => tx.delete(funnelEvents).where(inArray(funnelEvents.sessionId, ['sess_ad_00001', 'sess_ad_00002'])));
    await backdate(t.tenantId, formId);
    const detail = await withTenant(deps.db.app, { tenantId: t.tenantId }, (tx) => webFormDetail(deps, tx, formId));
    expect(detail.segments.bySource).toEqual([expect.objectContaining({ key: 'google', sessions: 1, engaged: 0 }), expect.objectContaining({ key: 'meta', sessions: 1, engaged: 1 })]);
    expect(detail.segments.byVersion).toEqual([expect.objectContaining({ key: '1', label: 'Version 1', sessions: 2 })]);
  });
});

/** Ereignisse aus dem echten Ablauf zurückdatieren, damit Sitzungen außerhalb des Beobachtungsfensters liegen. */
async function backdate(tenantId: string, formId: string) {
  await withTenant(deps.db.app, { tenantId }, (tx) => tx.update(funnelEvents).set({ occurredAt: sql`${funnelEvents.occurredAt} - interval '2 hours'` }).where(eq(funnelEvents.formId, formId)));
}

describe('Mandantentrennung (F36)', () => {
  it('fremde Formulare sind weder bearbeitbar noch über fremde Asset-IDs auslesbar', async () => {
    const a = await setup();
    const b = await setup();
    const c = await a.run<{ campaignId: string }>('campaign.createDraft', { name: 'Mandant A', goalType: 'leads' });
    const formId = await publishedQuiz(a, c.data.campaignId);
    await expect(b.run('form.save', { formId, definition: quiz() })).rejects.toMatchObject({ code: 'not_found' });
    await expect(b.run('form.publishWeb', { formId })).rejects.toMatchObject({ code: 'not_found' });
    await expect(withTenant(deps.db.app, { tenantId: b.tenantId }, (tx) => webFormDetail(deps, tx, formId))).rejects.toMatchObject({ code: 'not_found' });
    // Mandant B kann kein fremdes Bild in sein Formular einbauen
    const cb = await b.run<{ campaignId: string }>('campaign.createDraft', { name: 'Mandant B', goalType: 'leads' });
    const fb = await b.run<{ formId: string }>('form.create', { campaignId: cb.data.campaignId, type: 'contact', name: 'B-Form' });
    const withForeignLogo = quiz();
    withForeignLogo.design.logoAssetId = '00000000-0000-4000-8000-000000000001';
    await expect(b.run('form.save', { formId: fb.data.formId, definition: withForeignLogo })).rejects.toMatchObject({ code: 'precondition_failed' });
    // Öffentlich nur referenzierte Bilder
    expect(await publicFormAsset(deps, formId, '00000000-0000-4000-8000-000000000001')).toBeNull();
  });
});
