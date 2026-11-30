/**
 * Proaktive Schwachstellenanalyse des WhatsApp-Setters (WA36). Nur aus echten Gesprächen (ohne Simulationen), mit
 * Mindeststichproben und Vergleichen innerhalb der eigenen Daten – keine erfundenen Branchenwerte und keine
 * Prognosezahlen. Jeder Befund nennt Datengrundlage, Nutzen, Vorschläge und Risiken.
 *
 * Vorbereitet werden nur Entwürfe: Eine neue Vorlagenversion entsteht über `setter.updateTemplate` als Entwurf und
 * muss bei WhatsApp geprüft werden – genehmigte Vorlagen bleiben unverändert und aktiv, bis umgestellt wird.
 * Leitfaden-Änderungen bereitet die Growth AI als Entwurf der Setter-Konfiguration vor; die Freigabe bleibt beim Nutzer.
 */
import { and, desc, eq, gt, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, integrationConnections, setterConfigs, setterConfigVersions, waTemplates, type Tx } from '@okun/db';
import { TEMPLATE_VARIABLES, templateFamilyPattern, validateTemplate, type WaTemplateStatus } from '@okun/shared';
import { aiJson } from '../ai/gateway.js';
import { defineAction } from '../actions/framework.js';
import { notFound } from '../errors.js';
import { roleSystemPrompt } from './ai-profiles.js';
import { setterFunnel } from './setter.js';

/** Regelparameter (in OFFENE_PUNKTE dokumentiert, mit Customer Success abzustimmen) */
export const SETTER_INSIGHT_RULES = {
  /** Mindestzahl echter Gespräche im Zeitraum, bevor überhaupt Befunde entstehen */
  minConversations: 20,
  /** Mindestzahl Erstnachrichten je Vorlage für einen Vorlagenvergleich */
  minPerTemplate: 10,
  /** Vorlage auffällig, wenn ihre Antwortquote höchstens 60 % des eigenen Durchschnitts erreicht */
  relativeReplyGap: 0.6,
  /** Antwortquote insgesamt unter 20 % gilt als niedrig */
  lowReplyRate: 0.2,
  /** Phase auffällig, wenn mindestens 30 % der Gespräche, die sie erreichen, dort enden */
  phaseDropShare: 0.3,
  minPhaseReached: 10,
  /** Abmeldungen ab 10 % bzw. Übergaben ab 25 % aller Gespräche */
  optOutShare: 0.1,
  handoverShare: 0.25,
} as const;

export interface TemplateRevisionState {
  templateId: string;
  name: string;
  status: WaTemplateStatus;
  version: number;
  body: string;
}

export type SetterFindingAction =
  /** Neue Version der Vorlage als Entwurf vorbereiten (oder vorhandenen Entwurf weiterbearbeiten) */
  | { type: 'template_revision'; templateId: string; templateName: string; body: string; revision: TemplateRevisionState | null }
  /** Leitfaden-Entwurf mit der Growth AI überarbeiten; Freigabe einer neuen Version durch den Nutzer */
  | { type: 'guide_revision'; label: string; linkPath: string; prompt: string }
  | { type: 'link'; label: string; linkPath: string };

export interface SetterFinding {
  key: string;
  kind: 'template' | 'reply_rate' | 'phase' | 'opt_out' | 'handover';
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  evidence: string;
  benefit: string;
  suggestions: string[];
  risks: string[];
  action: SetterFindingAction | null;
}

const pct = (v: number) => `${Math.round(v * 100)} %`;
const REASON_LABEL = { no_reply: 'ohne Antwort', opt_out: 'durch Abmeldung', handover: 'durch Übergabe an dein Team', closed: 'durch Abschluss ohne Termin' } as const;

/** Neueste Version derselben Vorlagenfamilie oberhalb der genannten (Entwurf, in Prüfung, genehmigt …). */
async function newerRevision(tx: Tx, tpl: { name: string; language: string; version: number }): Promise<TemplateRevisionState | null> {
  const [row] = await tx
    .select({ templateId: waTemplates.id, name: waTemplates.name, status: waTemplates.status, version: waTemplates.version, body: waTemplates.body })
    .from(waTemplates)
    .where(and(eq(waTemplates.language, tpl.language), gt(waTemplates.version, tpl.version), sql`${waTemplates.name} ~ ${templateFamilyPattern(tpl.name)}`))
    .orderBy(desc(waTemplates.version))
    .limit(1);
  // Von WhatsApp pausierte/deaktivierte neuere Versionen blockieren keine weitere Überarbeitung
  return row && row.status !== 'paused' && row.status !== 'disabled' ? row : null;
}

/** Vorlagen, die eine veröffentlichte Setter-Version als Erstnachricht oder Follow-up verwendet. */
async function templatesInUse(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .select({ def: setterConfigVersions.definition })
    .from(setterConfigVersions)
    .innerJoin(setterConfigs, and(eq(setterConfigs.id, setterConfigVersions.setterConfigId), eq(setterConfigs.publishedVersionNo, setterConfigVersions.versionNo)));
  return new Set(rows.flatMap((r) => [r.def.firstMessage?.templateId, ...(r.def.followups ?? []).map((f) => f.templateId)]).filter((x): x is string => Boolean(x)));
}

export async function setterWeakPoints(tx: Tx, from: Date, to: Date, precomputed?: Awaited<ReturnType<typeof setterFunnel>>) {
  const R = SETTER_INSIGHT_RULES;
  const funnel = precomputed ?? (await setterFunnel(tx, from, to));
  const period = `${from.toISOString().slice(0, 10)} bis ${to.toISOString().slice(0, 10)}`;
  // Testmodus: alle Gespräche über Testverbindungen (bzw. ohne Live-Verbindung)
  const modes = await tx
    .select({ mode: integrationConnections.mode, n: sql<number>`count(*)::int` })
    .from(conversations)
    .leftJoin(integrationConnections, eq(integrationConnections.id, conversations.connectionId))
    .where(and(eq(conversations.isSimulation, false), gte(conversations.createdAt, from), lt(conversations.createdAt, to)))
    .groupBy(integrationConnections.mode);
  const sandbox = modes.length > 0 && modes.every((m) => m.mode !== 'live');
  if (funnel.total < R.minConversations) {
    return { total: funnel.total, minConversations: R.minConversations, sandbox, period, findings: [] as SetterFinding[], note: `Noch zu wenig Gespräche für eine belastbare Analyse (${funnel.total} von mindestens ${R.minConversations}).` };
  }
  const findings: SetterFinding[] = [];

  // 1) Antwortquote je Erstnachricht-Vorlage (erste Vorlage je Gespräch, Antwort = eingehende Nachricht danach)
  const perTemplate = await tx.execute<{ template_id: string; sent: number; replied: number }>(sql`
    with firsts as (
      select distinct on (m.conversation_id) m.conversation_id, m.template_id, m.created_at
      from messages m
      join conversations c on c.id = m.conversation_id
      where m.direction = 'out' and m.kind = 'template' and m.template_id is not null and m.is_simulation = false
        and m.status in ('sent', 'delivered', 'read')
        and c.is_simulation = false and c.created_at >= ${from} and c.created_at < ${to}
      order by m.conversation_id, m.created_at asc
    )
    select f.template_id, count(*)::int as sent,
      count(*) filter (where exists (select 1 from messages i where i.conversation_id = f.conversation_id and i.direction = 'in' and i.created_at > f.created_at))::int as replied
    from firsts f group by f.template_id
  `);
  const rows = perTemplate.rows;
  const totalSent = rows.reduce((s, r) => s + r.sent, 0);
  const totalReplied = rows.reduce((s, r) => s + r.replied, 0);
  const avg = totalSent ? totalReplied / totalSent : null;
  const tplRows = rows.length
    ? await tx.select({ id: waTemplates.id, name: waTemplates.name, body: waTemplates.body, language: waTemplates.language, version: waTemplates.version }).from(waTemplates).where(inArray(waTemplates.id, rows.map((r) => r.template_id)))
    : [];
  const inUse = await templatesInUse(tx);
  // Bereits ersetzte Vorlagen (eine veröffentlichte Version nutzt andere) sind kein Handlungsfeld mehr
  const replaced = (id: string) => inUse.size > 0 && !inUse.has(id);
  const templateAction = async (id: string | undefined): Promise<SetterFindingAction | null> => {
    const t = tplRows.find((x) => x.id === id);
    return t ? { type: 'template_revision', templateId: t.id, templateName: t.name, body: t.body, revision: await newerRevision(tx, t) } : null;
  };
  const templateBenefit = 'Mehr Antworten auf die Erstnachricht bedeuten mehr Gespräche, in denen der Setter qualifizieren und Termine vereinbaren kann.';
  const templateSuggestions = ['Kürzer formulieren und mit genau einer konkreten Frage enden', 'Persönlich ansprechen ({{vorname}}) und den Bezug zur Anfrage nennen', 'Nutzen für die Person vor die Frage stellen statt Verkaufsdruck'];
  const templateRisks = [
    'Eine neue Vorlagenversion muss von WhatsApp geprüft werden – bis zur Genehmigung und Umstellung bleibt die bisherige aktiv.',
    'Werbliche Formulierungen können dazu führen, dass WhatsApp eine Service-Vorlage als Marketing einstuft – das ändert die Kosten pro Nachricht.',
    'Unterschiede bei kleinen Stichproben können zufällig sein.',
  ];
  if (avg !== null && rows.length > 1) {
    for (const r of rows) {
      const rate = r.sent ? r.replied / r.sent : 0;
      if (r.sent < R.minPerTemplate || rate > avg * R.relativeReplyGap || replaced(r.template_id)) continue;
      const t = tplRows.find((x) => x.id === r.template_id);
      findings.push({
        key: `template:${r.template_id}`,
        kind: 'template',
        severity: 'high',
        title: `Erstnachricht „${t?.name ?? 'Vorlage'}“ wird selten beantwortet`,
        detail: `${pct(rate)} Antworten (${r.replied} von ${r.sent}) – dein Durchschnitt über alle Erstnachrichten liegt bei ${pct(avg)}.`,
        evidence: `Erste Vorlage je Gespräch, ${period}, ohne Simulationen`,
        benefit: templateBenefit,
        suggestions: templateSuggestions,
        risks: templateRisks,
        action: await templateAction(r.template_id),
      });
    }
  }
  if (avg !== null && totalSent >= R.minConversations && avg < R.lowReplyRate && !findings.some((f) => f.kind === 'template')) {
    const top = [...rows].filter((r) => !replaced(r.template_id)).sort((a, b) => b.sent - a.sent)[0];
    findings.push({
      key: 'reply_rate',
      kind: 'reply_rate',
      severity: 'high',
      title: 'Wenige Antworten auf die Erstnachricht',
      detail: `${pct(avg)} der angeschriebenen Leads antworten (${totalReplied} von ${totalSent}) – Regel: unter ${pct(R.lowReplyRate)} gilt als niedrig.`,
      evidence: `Erste Vorlage je Gespräch, ${period}, ohne Simulationen`,
      benefit: templateBenefit,
      suggestions: [...templateSuggestions, 'Zeitpunkt prüfen: Erstnachricht möglichst kurz nach der Anfrage'],
      risks: templateRisks,
      action: await templateAction(top?.template_id),
    });
  }

  // 2) Phase mit dem größten Abbruch
  const phases = funnel.phases.filter((p) => p.reached >= R.minPhaseReached);
  const worst = phases
    .map((p) => {
      const dropped = p.dropped.no_reply + p.dropped.opt_out + p.dropped.handover + p.dropped.closed;
      const reason = (Object.entries(p.dropped) as [keyof typeof REASON_LABEL, number][]).sort((a, b) => b[1] - a[1])[0]!;
      return { p, dropped, share: dropped / p.reached, reason };
    })
    .sort((a, b) => b.share - a.share)[0];
  if (worst && worst.share >= R.phaseDropShare) {
    const byReason: Record<keyof typeof REASON_LABEL, string[]> = {
      no_reply: ['Die Frage dieser Phase einfacher stellen oder Antwortmöglichkeiten anbieten', 'Weniger Fragen auf einmal stellen', 'Follow-up für diese Phase prüfen'],
      opt_out: ['Ton dieser Phase prüfen und den Nutzen vor der Frage nennen', 'Die Frage später im Gespräch stellen'],
      handover: ['Häufige Rückfragen in der Wissensbasis beantworten', 'Übergaberegeln dieser Phase prüfen'],
      closed: ['Abschlussgründe in den Gesprächen prüfen', 'Qualifizierungsfrage gegebenenfalls lockern'],
    };
    const detail = `${pct(worst.share)} der Gespräche, die diese Phase erreichen, enden hier (${worst.dropped} von ${worst.p.reached}) – überwiegend ${REASON_LABEL[worst.reason[0]]}.`;
    findings.push({
      key: `phase:${worst.p.key}`,
      kind: 'phase',
      severity: worst.share >= 0.5 ? 'high' : 'medium',
      title: `In der Phase „${worst.p.label}“ enden viele Gespräche`,
      detail,
      evidence: `Phasenverlauf der Gespräche, ${period}`,
      benefit: 'Weniger Abbrüche in dieser Phase führen mehr Gespräche bis zur Terminvereinbarung.',
      suggestions: byReason[worst.reason[0]],
      risks: ['Änderungen am Gesprächsleitfaden gelten erst nach der Freigabe einer neuen Version.', 'Wer Fragen streicht, erhält weniger Angaben zur Qualifizierung.'],
      action: {
        type: 'guide_revision',
        label: 'Gesprächsablauf öffnen',
        linkPath: '/leads/setter/automation',
        prompt: `Schwachstelle in meinem KI-WhatsApp-Setter, Phase „${worst.p.label}“: ${detail} Analysiere den Gesprächsablauf dieser Phase und bereite einen überarbeiteten Entwurf vor. Erkläre Nutzen und Risiken der Änderungen – Freigabe und Aktivierung übernehme ich selbst.`,
      },
    });
  }

  // 3) Abmeldungen und 4) Übergaben gesamt
  const optShare = funnel.outcomes.opt_out / funnel.total;
  if (optShare >= R.optOutShare) {
    findings.push({
      key: 'opt_out',
      kind: 'opt_out',
      severity: optShare >= 0.2 ? 'high' : 'medium',
      title: 'Viele Abmeldungen',
      detail: `${pct(optShare)} der Gespräche enden mit einer Abmeldung (${funnel.outcomes.opt_out} von ${funnel.total}).`,
      evidence: `Alle Gespräche, ${period}`,
      benefit: 'Weniger Abmeldungen halten mehr Leads erreichbar; viele Abmeldungen und Blockierungen können außerdem die Qualitätsbewertung deiner WhatsApp-Nummer verschlechtern.',
      suggestions: ['Anzahl und Abstand der Follow-ups prüfen', 'Tonalität der Erstnachricht prüfen', 'Erwartung im Formular klarer setzen (WhatsApp-Kontakt nach der Anfrage)'],
      risks: ['Abmeldungen sind verbindlich – betroffene Kontakte werden nicht erneut angeschrieben.', 'Weniger Follow-ups können auch weniger Antworten bedeuten.'],
      action: { type: 'link', label: 'Follow-ups prüfen', linkPath: '/leads/setter/automation' },
    });
  }
  const handShare = funnel.outcomes.handover / funnel.total;
  if (handShare >= R.handoverShare) {
    findings.push({
      key: 'handover',
      kind: 'handover',
      severity: 'medium',
      title: 'Häufige Übergaben an dein Team',
      detail: `${pct(handShare)} der Gespräche werden übergeben (${funnel.outcomes.handover} von ${funnel.total}).`,
      evidence: `Alle Gespräche, ${period}`,
      benefit: 'Kann der Setter häufige Fragen selbst beantworten, entlastet das dein Team und Leads bekommen schneller eine Antwort.',
      suggestions: ['Wiederkehrende Fragen in der Wissensbasis beantworten', 'Übergabegründe in den Gesprächen prüfen'],
      risks: ['Weniger Übergaben bedeuten mehr automatische Antworten – nur mit bestätigtem Wissen.'],
      action: { type: 'link', label: 'Wissen des Setters öffnen', linkPath: '/leads/setter/knowledge' },
    });
  }
  return { total: funnel.total, minConversations: R.minConversations, sandbox, period, findings, note: findings.length ? null : 'Keine auffälligen Schwachstellen in diesem Zeitraum.' };
}

export const setterWeakPointsAction = defineAction({
  name: 'setter.weakPoints',
  title: 'Schwachstellen des Setters analysieren',
  description:
    'Analysiert echte Setter-Gespräche (Antwortquote je Erstnachricht, Abbruch je Phase, Abmeldungen, Übergaben) und liefert Befunde mit Datengrundlage, Nutzen, Vorschlägen und Risiken. Ändert nichts; neue Vorlagenversionen entstehen nur als Entwurf.',
  input: z.object({ days: z.number().int().min(7).max(180).default(30) }),
  permission: 'setter:read',
  effect: 'read',
  aiExposed: true,
  async handler(ctx, input) {
    const to = new Date();
    const res = await setterWeakPoints(ctx.tx, new Date(to.getTime() - input.days * 86400_000), to);
    const titles = res.findings.map((f) => f.title).join(' · ');
    return { data: res, summary: res.findings.length ? `${res.findings.length} Befund(e) aus ${res.total} echten Gesprächen: ${titles}`.slice(0, 600) : (res.note ?? 'Keine Befunde') };
  },
});

// ---------------------------------------------------------------- KI-Vorschlag für eine neue Vorlagenversion

const PURPOSE_LABEL: Record<string, string> = { first_message: 'Erstnachricht', followup: 'Follow-up', reminder: 'Terminerinnerung', booking_confirmation: 'Terminbestätigung' };

export const revisionResultSchema = z.object({
  body: z.string().max(1500),
  rationale: z.string().max(800).default(''),
  note: z.string().max(500).default(''),
});

export const proposeTemplateRevision = defineAction({
  name: 'setter.proposeTemplateRevision',
  title: 'Neue Vorlagenversion vorschlagen',
  description:
    'Schlägt auf Basis der Schwachstellenanalyse einen überarbeiteten Text für eine WhatsApp-Vorlage vor (z. B. bei niedriger Antwortquote) und begründet ihn. Ändert nichts – gespeichert wird erst nach Prüfung als Entwurf über setter.updateTemplate; einreichen bei WhatsApp kann nur der Nutzer.',
  input: z.object({ templateId: z.uuid(), goal: z.string().trim().max(500).optional() }),
  permission: 'setter:manage',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const [tpl] = await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, input.templateId));
    if (!tpl) throw notFound('Die Vorlage');
    const to = new Date();
    const wp = await setterWeakPoints(ctx.tx, new Date(to.getTime() - 30 * 86400_000), to);
    const finding = wp.findings.find((f) => f.action?.type === 'template_revision' && f.action.templateId === tpl.id) ?? null;
    const res = await aiJson<z.infer<typeof revisionResultSchema>>(ctx.deps, { tenantId: ctx.tenantId, actionName: 'setter.proposeTemplateRevision' }, 'copy', {
      schemaName: 'setter_template_revision',
      schema: z.toJSONSchema(revisionResultSchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: await roleSystemPrompt(
        ctx.tx,
        'setter',
        'Du überarbeitest eine WhatsApp-Nachrichtenvorlage eines Unternehmens. Behalte Sprache und Anredeform der Vorlage bei. Verwende ausschließlich die erlaubten Variablen in doppelten geschweiften Klammern; eine Variable darf nicht am Anfang oder Ende stehen, zwischen zwei Variablen muss Text stehen. Höchstens 1024 Zeichen. Erfinde keine Angebote, Preise, Rabatte, Fristen oder Garantien und mache den Text nicht werblicher, als er ist. Gib im Feld rationale kurz an, was du geändert hast und warum.',
      ),
      instructions: finding
        ? `Befund aus echten Gesprächen: ${finding.detail} Hinweise: ${finding.suggestions.join('; ')}.${input.goal ? ` Zusätzliche Vorgabe: ${input.goal}` : ''}`
        : `Überarbeite die Vorlage, damit mehr Leads antworten.${input.goal ? ` Zusätzliche Vorgabe: ${input.goal}` : ''}`,
      input: { zweck: PURPOSE_LABEL[tpl.purpose] ?? tpl.purpose, kategorie: tpl.category === 'utility' ? 'Service' : 'Marketing', text: tpl.body, erlaubteVariablen: Object.keys(TEMPLATE_VARIABLES).map((v) => `{{${v}}}`) },
      maxTokens: 900,
    });
    const out = revisionResultSchema.parse(res.data);
    const after = out.body.trim().slice(0, 1024);
    const issues = validateTemplate({ name: tpl.name, body: after });
    const changed = after !== tpl.body.trim();
    return {
      data: { templateId: tpl.id, templateName: tpl.name, status: tpl.status, before: tpl.body, after, changed, issues, rationale: out.rationale, note: out.note, isSandbox: res.isSandbox, finding: finding ? { title: finding.title, detail: finding.detail } : null },
      summary: changed ? `Textvorschlag für „${tpl.name}“ – bitte prüfen; gespeichert wird erst als Entwurf` : res.isSandbox ? 'Testmodus – kein Textvorschlag ohne verbundenes Sprachmodell' : 'Kein abweichender Textvorschlag',
      object: { type: 'wa_template', id: tpl.id, linkPath: '/leads/setter/automation' },
    };
  },
});
