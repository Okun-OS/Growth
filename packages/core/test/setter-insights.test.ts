/**
 * Proaktive Schwachstellenanalyse des Setters (WA36): Antwortquote je Erstnachricht im Vergleich zum eigenen
 * Durchschnitt, Abbruch je Phase, Abmeldungen; Mindeststichprobe; Simulationen ausgeschlossen; neue Vorlagenversion
 * nur als Entwurf (genehmigte bleibt unverändert).
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { conversations, messages, setterConfigs, setterConfigVersions, waTemplates, withTenant, type Tx } from '@okun/db';
import { runAction, setterWeakPoints, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore } from './helpers.js';

const deps = testCore();
const H = 3600_000;

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: (x: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId: u.tenantId }, fn);
  return { ...u, run, tx };
}

async function template(t: Awaited<ReturnType<typeof setup>>, name: string) {
  const [row] = await t.tx((x) => x.insert(waTemplates).values({ tenantId: t.tenantId, name, category: 'utility', purpose: 'first_message', body: `Hallo {{vorname}}, danke für deine Anfrage (${name}).`, variables: ['vorname'], status: 'approved' }).returning({ id: waTemplates.id }));
  return row!.id;
}

async function conversation(t: Awaited<ReturnType<typeof setup>>, o: { templateId: string; replied: boolean; endPhase?: string; noReply?: boolean; optOut?: boolean; simulation?: boolean }) {
  const now = Date.now();
  await t.tx(async (x) => {
    const history = [{ phase: 'greeting', at: new Date(now - 6 * H).toISOString() }, ...(o.endPhase ? [{ phase: o.endPhase, at: new Date(now - 5 * H).toISOString() }] : [])];
    const [c] = await x
      .insert(conversations)
      .values({ tenantId: t.tenantId, phase: o.endPhase ?? 'greeting', phaseHistory: history, isSimulation: o.simulation ?? false, optOutAt: o.optOut ? new Date(now - 2 * H) : null, awaitingReplySince: o.noReply ? new Date(now - 5 * 24 * H) : null })
      .returning({ id: conversations.id });
    await x.insert(messages).values({ tenantId: t.tenantId, conversationId: c!.id, direction: 'out', author: 'ai', body: 'Erstnachricht', templateId: o.templateId, kind: 'template', purpose: 'first_message', status: 'sent', isSimulation: o.simulation ?? false, createdAt: new Date(now - 4 * H) });
    if (o.replied) await x.insert(messages).values({ tenantId: t.tenantId, conversationId: c!.id, direction: 'in', author: 'lead', body: 'Ja, gern', kind: 'text', purpose: 'inbound', status: 'delivered', isSimulation: o.simulation ?? false, createdAt: new Date(now - 3 * H) });
  });
}

describe('Setter-Schwachstellen (WA36)', () => {
  it('findet schwache Erstnachricht, Abbruch-Phase und Abmeldungen mit Datengrundlage; Simulationen zählen nicht', async () => {
    const t = await setup();
    const a = await template(t, 'erstnachricht_a');
    const b = await template(t, 'erstnachricht_b');
    for (let i = 0; i < 15; i++) await conversation(t, { templateId: a, replied: i < 12, endPhase: i < 12 ? 'qualification' : undefined });
    for (let i = 0; i < 15; i++) await conversation(t, { templateId: b, replied: i < 2, endPhase: i < 12 ? 'qualification' : undefined, noReply: i >= 2 && i < 12, optOut: i >= 11 });
    for (let i = 0; i < 10; i++) await conversation(t, { templateId: b, replied: false, simulation: true });

    const to = new Date(Date.now() + 60_000);
    const from = new Date(Date.now() - 7 * 24 * H);
    const res = await t.tx((x) => setterWeakPoints(x, from, to));
    expect(res.total).toBe(30);
    const keys = res.findings.map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining([`template:${b}`, 'phase:qualification', 'opt_out']));
    expect(keys).not.toContain(`template:${a}`);
    const tf = res.findings.find((f) => f.key === `template:${b}`)!;
    expect(tf.detail).toMatch(/13 % Antworten \(2 von 15\).*47 %/);
    expect(tf.action).toMatchObject({ type: 'template_revision', templateId: b });
    expect(tf.risks.join(' ')).toMatch(/WhatsApp geprüft/);
    const ph = res.findings.find((f) => f.key === 'phase:qualification')!;
    expect(ph.detail).toMatch(/42 % .*\(10 von 24\) – überwiegend ohne Antwort/);
    expect(ph.title).toBe('In der Phase „Qualifizierung“ enden viele Gespräche');
    expect(ph.action).toMatchObject({ type: 'guide_revision', linkPath: '/leads/setter/automation' });
    expect(res.findings.every((f) => f.benefit && f.suggestions.length && f.risks.length)).toBe(true);
    expect(tf.action).toMatchObject({ revision: null });

    // Growth AI darf lesen; Vorbereitung nur als Entwurf einer neuen Version
    const ai = await t.run<{ findings: unknown[] }>('setter.weakPoints', { days: 30 }, { type: 'ai', userId: t.userId, role: 'owner' });
    expect(ai.data.findings.length).toBe(res.findings.length);
    const rev = await t.run<{ templateId: string; version: number }>('setter.updateTemplate', { templateId: b, body: 'Hallo {{vorname}}, kurze Frage zu deiner Anfrage: Wann passt dir ein Rückruf?' });
    expect(rev.data.version).toBe(2);
    const [orig] = await t.tx((x) => x.select().from(waTemplates).where(eq(waTemplates.id, b)));
    expect(orig).toMatchObject({ status: 'approved', version: 1 });
    const [draft] = await t.tx((x) => x.select().from(waTemplates).where(eq(waTemplates.id, rev.data.templateId)));
    expect(draft).toMatchObject({ status: 'draft', purpose: 'first_message', name: 'erstnachricht_b_v2' });
    // Der Befund verweist jetzt auf den vorhandenen Entwurf statt eine weitere Version anzulegen
    const again = await t.tx((x) => setterWeakPoints(x, from, to));
    expect(again.findings.find((f) => f.key === `template:${b}`)!.action).toMatchObject({ revision: { templateId: rev.data.templateId, name: 'erstnachricht_b_v2', status: 'draft' } });
    // Erneute Überarbeitung der genehmigten Vorlage: nächste freie Nummer der Familie (kein Namenskonflikt)
    const rev3 = await t.run<{ templateId: string; version: number }>('setter.updateTemplate', { templateId: b, body: 'Hallo {{vorname}}, magst du mir kurz sagen, wann du erreichbar bist?' });
    expect(rev3.data.version).toBe(3);
    const [v3] = await t.tx((x) => x.select({ name: waTemplates.name }).from(waTemplates).where(eq(waTemplates.id, rev3.data.templateId)));
    expect(v3!.name).toBe('erstnachricht_b_v3');

    // KI-Vorschlag im Testmodus: ehrlich unverändert, nichts gespeichert
    const proposal = await t.run<{ isSandbox: boolean; changed: boolean; before: string; after: string; note: string; issues: unknown[]; finding: { detail: string } | null }>('setter.proposeTemplateRevision', { templateId: b });
    expect(proposal.data).toMatchObject({ isSandbox: true, changed: false, issues: [] });
    expect(proposal.data.after).toBe(proposal.data.before);
    expect(proposal.data.note).toMatch(/Testmodus/);
    expect(proposal.data.finding?.detail).toMatch(/2 von 15/);
    const count = await t.tx((x) => x.select({ id: waTemplates.id }).from(waTemplates));
    expect(count).toHaveLength(4);

    // Ersetzte Vorlage: veröffentlichte Setter-Version nutzt nur noch A → kein Vorlagenbefund mehr für B
    await t.tx(async (x) => {
      const [cfg] = await x.select().from(setterConfigs);
      const def = structuredClone(cfg!.draft);
      def.firstMessage.templateId = a;
      def.followups = [];
      await x.insert(setterConfigVersions).values({ tenantId: t.tenantId, setterConfigId: cfg!.id, versionNo: 1, definition: def });
      await x.update(setterConfigs).set({ publishedVersionNo: 1 }).where(eq(setterConfigs.id, cfg!.id));
    });
    const after = await t.tx((x) => setterWeakPoints(x, from, to));
    expect(after.findings.map((f) => f.key)).not.toContain(`template:${b}`);

    // Mandantentrennung: ein anderer Mandant sieht weder Gespräche noch Befunde
    const other = await setup();
    const foreign = await other.tx((x) => setterWeakPoints(x, from, to));
    expect(foreign.total).toBe(0);
    expect(foreign.findings).toEqual([]);
  });

  it('unter der Mindeststichprobe keine Befunde, sondern ein Hinweis', async () => {
    const t = await setup();
    const a = await template(t, 'erstnachricht_klein');
    for (let i = 0; i < 5; i++) await conversation(t, { templateId: a, replied: false });
    const res = await t.tx((x) => setterWeakPoints(x, new Date(Date.now() - 7 * 24 * H), new Date(Date.now() + 60_000)));
    expect(res.findings).toEqual([]);
    expect(res.note).toMatch(/Noch zu wenig Gespräche.*\(5 von mindestens 20\)/);
  });
});
