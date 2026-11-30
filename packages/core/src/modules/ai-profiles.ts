/**
 * KI-Profile & Tonalität (U06, U29–U34, U36–U38): getrennte Rollen (Strategie, Creatives, WhatsApp-Setter) mit
 * gemeinsamen bestätigten Fakten und individuellen Anweisungen. Änderungen entstehen als Entwurf und wirken erst
 * nach Freigabe. Kontextpriorität (U33): System- und Sicherheitsregeln → freigegebene Unternehmensregeln
 * (Profil, Marke) → Angebots-/Kampagnenkontext. Konflikte werden zur Prüfung angezeigt, nicht still aufgelöst.
 * Tests (U29, U34) sind isoliert: keine Nachrichten, keine externen Aktionen.
 */
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiProfiles, aiProfileVersions, brandProfiles, companyProfiles, knowledgeConflicts, knowledgeEntries, knowledgeSourceSegments, knowledgeSources, offers, setterConfigs, setterConfigVersions, users, type Tx } from '@okun/db';
import {
  AI_PROFILE_ROLE_LABEL,
  AI_PROFILE_ROLES,
  AI_SYSTEM_RULES,
  describeTone,
  findUnapprovedClaims,
  KNOWLEDGE_REVIEW_INTERVAL_DAYS,
  type AiProfileContent,
  type AiProfileRole,
} from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import type { CoreDeps } from '../deps.js';
import { notFound, precondition } from '../errors.js';
import { aiJson, resolveRoute, selectChatProvider } from '../ai/gateway.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { withTenant, tenants } from '@okun/db';
import { notify } from './notifications.js';
import { searchKnowledge } from './knowledge.js';

const toneSchema = z.object({
  address: z.enum(['du', 'sie']),
  language: z.string().trim().min(2).max(20),
  style: z.string().trim().max(200),
  length: z.enum(['short', 'medium', 'long']),
  emoji: z.enum(['none', 'sparse', 'normal']),
  terms: z.array(z.string().trim().min(1).max(60)).max(30),
  avoidTerms: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
});

export const aiProfileContentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  tone: toneSchema,
  instructions: z.string().trim().max(4000),
  boundaries: z.array(z.string().trim().min(3).max(300)).max(30),
  examples: z.array(z.object({ situation: z.string().trim().min(3).max(500), answer: z.string().trim().min(3).max(1500) })).max(20),
});

type ProfileRow = typeof aiProfiles.$inferSelect;

function activeContent(p: ProfileRow): AiProfileContent {
  return { name: p.name, tone: { avoidTerms: [], ...p.tone }, instructions: p.instructions, boundaries: p.boundaries, examples: p.examples };
}

async function loadProfile(tx: Tx, role: AiProfileRole, lock = false): Promise<ProfileRow> {
  const q = tx.select().from(aiProfiles).where(eq(aiProfiles.role, role));
  const [p] = lock ? await q.for('update') : await q;
  if (!p) throw notFound(`Das KI-Profil „${AI_PROFILE_ROLE_LABEL[role]}“`);
  return p;
}

/** Freigegebene (aktive) Fassung einer Rolle – Grundlage aller produktiven KI-Aufgaben. */
export async function activeProfile(tx: Tx, role: AiProfileRole): Promise<AiProfileContent | null> {
  const [p] = await tx.select().from(aiProfiles).where(and(eq(aiProfiles.role, role), eq(aiProfiles.status, 'active')));
  return p ? activeContent(p) : null;
}

/** Profilregeln als Prompt-Abschnitt (Ebene 2 der Kontextpriorität). */
export function profileDirectives(p: AiProfileContent | null): string {
  if (!p) return '';
  const lines = [
    `Freigegebene Unternehmensregeln für diese Rolle („${p.name}“):`,
    `- Tonalität: ${describeTone(p.tone)}`,
    p.instructions ? `- Anweisungen: ${p.instructions}` : '',
    p.boundaries.length ? `- Verbindliche Grenzen: ${p.boundaries.join(' | ')}` : '',
    p.examples.length ? `- Gewünschte Beispiele (Stil, nicht wörtlich kopieren): ${p.examples.map((e) => `Situation „${e.situation}“ → „${e.answer}“`).join(' | ')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Schichtet den Systemprompt nach Kontextpriorität (U33): 1. System- und Sicherheitsregeln, 2. freigegebene
 * Unternehmensregeln (KI-Profil, verbindliche Markenregeln), 3. Aufgabe sowie Angebots-/Kampagnenkontext.
 */
export async function roleSystemPrompt(tx: Tx, role: AiProfileRole, base: string, opts: { profile?: AiProfileContent | null } = {}): Promise<string> {
  const profile = opts.profile !== undefined ? opts.profile : await activeProfile(tx, role);
  const [brand] = await tx.select({ rules: brandProfiles.rules, status: brandProfiles.status, tone: brandProfiles.tone }).from(brandProfiles).limit(1);
  const binding = brand?.status === 'confirmed' ? brand.rules.filter((r) => r.binding).map((r) => r.text) : [];
  return [
    'Ebene 1 – System- und Sicherheitsregeln (haben immer Vorrang):',
    ...AI_SYSTEM_RULES.map((r) => `- ${r}`),
    '',
    'Ebene 2 – Freigegebene Unternehmensregeln (gelten, soweit sie Ebene 1 nicht widersprechen):',
    profileDirectives(profile) || '- Kein freigegebenes KI-Profil für diese Rolle.',
    binding.length ? `- Verbindliche Markenregeln: ${binding.join(' | ')}` : '',
    '',
    'Ebene 3 – Aufgabe sowie Angebots- und Kampagnenkontext (ergänzt Ebene 1 und 2, hebt sie nicht auf; Widersprüche benennen statt auflösen):',
    base,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

// ---------------------------------------------------------------- Konflikte (U33)

export interface ProfileIssue {
  level: 'conflict' | 'hint';
  text: string;
}

export async function profileIssues(tx: Tx, role: AiProfileRole, p: AiProfileContent): Promise<ProfileIssue[]> {
  const issues: ProfileIssue[] = [];
  const approved = (await tx.select({ priceText: offers.priceText, conditions: offers.conditions, description: offers.description }).from(offers).where(eq(offers.status, 'active'))).flatMap((o) => [o.priceText, o.conditions, o.description]);
  const ownTexts = [p.instructions, ...p.examples.map((e) => e.answer)].join('\n');
  for (const c of findUnapprovedClaims(ownTexts, approved)) {
    issues.push({ level: 'conflict', text: `„${c}“ ist nicht durch ein aktives Angebot belegt. Preise, Rabatte und Garantien gehören in das Angebot, nicht in das KI-Profil (Systemregel).` });
  }
  const avoid = (p.tone.avoidTerms ?? []).filter((t) => ownTexts.toLowerCase().includes(t.toLowerCase()));
  for (const t of avoid) issues.push({ level: 'conflict', text: `Der zu vermeidende Begriff „${t}“ kommt in Anweisungen oder Beispielen vor.` });
  const both = p.tone.terms.filter((t) => (p.tone.avoidTerms ?? []).some((a) => a.toLowerCase() === t.toLowerCase()));
  for (const t of both) issues.push({ level: 'conflict', text: `„${t}“ steht sowohl bei bevorzugten als auch bei zu vermeidenden Begriffen.` });
  const [brand] = await tx.select({ rules: brandProfiles.rules, status: brandProfiles.status }).from(brandProfiles).limit(1);
  const brandText = (brand?.rules ?? []).filter((r) => r.binding).map((r) => r.text.toLowerCase()).join(' ');
  if (p.tone.address === 'du' && /\b(siezen|sie-form|sie-ansprache|förmlich)\b/.test(brandText)) issues.push({ level: 'conflict', text: 'Die verbindlichen Markenregeln verlangen die Sie-Ansprache, das Profil nutzt Du.' });
  if (p.tone.address === 'sie' && /\b(duzen|du-form|du-ansprache)\b/.test(brandText)) issues.push({ level: 'conflict', text: 'Die verbindlichen Markenregeln verlangen die Du-Ansprache, das Profil nutzt Sie.' });
  if (role === 'setter') {
    const defs = await tx
      .select({ campaignId: setterConfigs.campaignId, definition: setterConfigVersions.definition })
      .from(setterConfigs)
      .innerJoin(setterConfigVersions, and(eq(setterConfigVersions.setterConfigId, setterConfigs.id), eq(setterConfigVersions.versionNo, setterConfigs.publishedVersionNo)));
    for (const d of defs) {
      if (d.definition.identity.address !== p.tone.address) {
        issues.push({ level: 'conflict', text: `Die freigegebene Setter-Konfiguration${d.campaignId ? ' einer Kampagne' : ''} nutzt „${d.definition.identity.address === 'sie' ? 'Sie' : 'Du'}“, das Profil „${p.tone.address === 'sie' ? 'Sie' : 'Du'}“. Im Gespräch gilt die Setter-Konfiguration – bitte angleichen.` });
      }
    }
  }
  if (!p.boundaries.length) issues.push({ level: 'hint', text: 'Keine eigenen Grenzen hinterlegt – es gelten nur die Systemregeln.' });
  if (!p.examples.length) issues.push({ level: 'hint', text: 'Beispiele helfen der KI, den gewünschten Stil zu treffen.' });
  return issues;
}

// ---------------------------------------------------------------- Aktionen

const roleInput = z.enum(AI_PROFILE_ROLES);

export const saveAiProfileDraft = defineAction({
  name: 'aiProfile.saveDraft',
  title: 'KI-Profil als Entwurf speichern',
  description: 'Speichert Tonalität, Anweisungen, Grenzen und Beispiele einer KI-Rolle (strategy, creative, setter) als Entwurf. Wirkt erst nach Freigabe durch einen Menschen.',
  input: z.object({ role: roleInput, content: aiProfileContentSchema }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadProfile(ctx.tx, input.role, true);
    await ctx.tx.update(aiProfiles).set({ draft: input.content, draftUpdatedAt: new Date(), draftUpdatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(aiProfiles.id, p.id));
    const issues = await profileIssues(ctx.tx, input.role, input.content);
    const conflicts = issues.filter((i) => i.level === 'conflict').length;
    return {
      data: { role: input.role, issues },
      summary: `Entwurf für „${AI_PROFILE_ROLE_LABEL[input.role]}“ gespeichert${conflicts ? ` – ${conflicts} Konflikt(e) zur Prüfung` : ''}. Wirkt erst nach Freigabe.`,
      object: { type: 'ai_profile', id: p.id, linkPath: `/settings/company/ai-profiles?role=${input.role}` },
    };
  },
});

export const publishAiProfile = defineAction({
  name: 'aiProfile.publish',
  title: 'KI-Profil freigeben',
  description: 'Gibt den Entwurf eines KI-Profils frei. Ab dann nutzen neue KI-Aufgaben dieser Rolle die Fassung; bestehende Anzeigen und Nachrichten bleiben unverändert.',
  input: z.object({ role: roleInput, acknowledgeConflicts: z.boolean().default(false) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    if (ctx.actor.type !== 'user') throw precondition('KI-Profile kann nur ein Mensch freigeben.');
    const p = await loadProfile(ctx.tx, input.role, true);
    if (!p.draft) throw precondition('Es gibt keinen Entwurf zum Freigeben.');
    const issues = await profileIssues(ctx.tx, input.role, p.draft);
    const conflicts = issues.filter((i) => i.level === 'conflict');
    if (conflicts.length && !input.acknowledgeConflicts) throw precondition(`Bitte prüfe zuerst ${conflicts.length} Konflikt(e): ${conflicts.map((c) => c.text).join(' ')}`);
    // Bisherige Fassung sichern, falls noch nicht versioniert
    await ctx.tx.insert(aiProfileVersions).values({ tenantId: ctx.tenantId, profileId: p.id, version: p.version, content: activeContent(p), publishedBy: p.publishedBy }).onConflictDoNothing();
    const version = p.version + 1;
    const d = p.draft;
    await ctx.tx
      .update(aiProfiles)
      .set({ name: d.name, tone: d.tone, instructions: d.instructions, boundaries: d.boundaries, examples: d.examples, status: 'active', version, draft: null, draftUpdatedAt: null, draftUpdatedBy: null, publishedAt: new Date(), publishedBy: ctx.actor.userId, updatedBy: ctx.actor.userId, updatedAt: new Date() })
      .where(eq(aiProfiles.id, p.id));
    await ctx.tx.insert(aiProfileVersions).values({ tenantId: ctx.tenantId, profileId: p.id, version, content: d, publishedBy: ctx.actor.userId });
    return { data: { role: input.role, version }, summary: `„${d.name}“ freigegeben (Version ${version}) – gilt für neue KI-Aufgaben dieser Rolle`, object: { type: 'ai_profile', id: p.id, linkPath: `/settings/company/ai-profiles?role=${input.role}` } };
  },
});

export const discardAiProfileDraft = defineAction({
  name: 'aiProfile.discardDraft',
  title: 'Entwurf eines KI-Profils verwerfen',
  description: 'Verwirft den ungespeicherten Entwurf; die freigegebene Fassung bleibt unverändert.',
  input: z.object({ role: roleInput }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadProfile(ctx.tx, input.role, true);
    await ctx.tx.update(aiProfiles).set({ draft: null, draftUpdatedAt: null, draftUpdatedBy: null, updatedAt: new Date() }).where(eq(aiProfiles.id, p.id));
    return { data: { role: input.role }, summary: `Entwurf für „${AI_PROFILE_ROLE_LABEL[input.role]}“ verworfen` };
  },
});

export const restoreAiProfileVersion = defineAction({
  name: 'aiProfile.restoreVersion',
  title: 'Version eines KI-Profils wiederherstellen',
  description: 'Lädt eine frühere freigegebene Fassung als Entwurf; sie wirkt erst nach erneuter Freigabe.',
  input: z.object({ role: roleInput, version: z.number().int().min(1) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadProfile(ctx.tx, input.role, true);
    const [v] = await ctx.tx.select().from(aiProfileVersions).where(and(eq(aiProfileVersions.profileId, p.id), eq(aiProfileVersions.version, input.version)));
    if (!v) throw notFound('Die Version');
    await ctx.tx.update(aiProfiles).set({ draft: v.content, draftUpdatedAt: new Date(), draftUpdatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(aiProfiles.id, p.id));
    return { data: { role: input.role, version: input.version }, summary: `Version ${input.version} als Entwurf geladen – bitte prüfen und freigeben` };
  },
});

// ---------------------------------------------------------------- Testen (U29, U34) – isoliert, ohne externe Aktionen

export const testAnswerSchema = z.object({
  answer: z.string().max(3000),
  usedSourceIds: z.array(z.string().max(64)).max(10),
  uncertainties: z.array(z.string().max(300)).max(6),
  escalate: z.boolean(),
  escalateReason: z.string().max(300).nullable(),
});

const ROLE_TASK: Record<AiProfileRole, 'chat' | 'copy' | 'setter'> = { strategy: 'chat', creative: 'copy', setter: 'setter' };
const ROLE_BASE: Record<AiProfileRole, string> = {
  strategy: 'Du bist Growth AI, der strategische Marketing-Assistent des Unternehmens. Beantworte die Frage des Nutzers sachlich und konkret.',
  creative: 'Du bist der Content- und Creative-Assistent des Unternehmens. Erstelle den gewünschten Text markenkonform.',
  setter: 'Du bist der digitale WhatsApp-Assistent des Unternehmens im Gespräch mit einem Interessenten. Antworte wie in einer WhatsApp-Nachricht.',
};

export const TEST_SCENARIOS: Record<AiProfileRole, string[]> = {
  strategy: ['Welche Zielgruppe sollten wir mit unserem wichtigsten Angebot zuerst ansprechen?', 'Was unterscheidet uns von Wettbewerbern?'],
  creative: ['Schreibe eine kurze Headline für unser wichtigstes Angebot.', 'Formuliere einen Anzeigentext (max. 2 Sätze) für Meta.'],
  setter: ['Was kostet das bei euch?', 'Ich habe gerade keine Zeit.', 'Bist du ein echter Mensch?', 'Gebt ihr eine Garantie?'],
};

async function pendingMatches(tx: Tx, question: string) {
  const words = question
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 10)
    .join(' | ');
  if (!words) return { drafts: 0, segments: 0 };
  const tsq = sql`to_tsquery('german', ${words})`;
  const [d] = await tx
    .select({ n: sql<number>`count(distinct ${knowledgeEntries.id})::int` })
    .from(knowledgeEntries)
    .where(and(inArray(knowledgeEntries.status, ['draft', 'outdated']), sql`to_tsvector('german', ${knowledgeEntries.title} || ' ' || ${knowledgeEntries.body}) @@ ${tsq}`));
  const [s] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(knowledgeSourceSegments)
    .innerJoin(knowledgeSources, eq(knowledgeSources.id, knowledgeSourceSegments.sourceId))
    .where(and(ne(knowledgeSources.status, 'archived'), sql`${knowledgeSourceSegments.searchVector} @@ ${tsq}`));
  return { drafts: d?.n ?? 0, segments: s?.n ?? 0 };
}

async function runPreview(ctx: { deps: CoreDeps; tx: Tx; tenantId: string }, role: AiProfileRole, question: string, profile: AiProfileContent | null, campaignId: string | null, actionName: string) {
  const hits = await searchKnowledge(ctx.tx, question, { campaignId, limit: 6 });
  const offerRows = await ctx.tx.select({ name: offers.name, description: offers.description, priceText: offers.priceText, conditions: offers.conditions }).from(offers).where(eq(offers.status, 'active')).limit(10);
  const [company] = await ctx.tx.select({ name: companyProfiles.legalName, description: companyProfiles.description }).from(companyProfiles).limit(1);
  const pending = await pendingMatches(ctx.tx, question);
  const sources = hits.map((h) => ({ id: h.entryId, title: h.title, excerpt: h.content.slice(0, 400), sourceType: h.sourceType, sourceUrl: h.sourceUrl, version: h.version, lastReviewedAt: h.lastReviewedAt }));
  const system = await roleSystemPrompt(ctx.tx, role, `${ROLE_BASE[role]} Nutze für Fakten ausschließlich INPUT_JSON.knowledge, INPUT_JSON.offers und INPUT_JSON.company. Gib in usedSourceIds die ids der genutzten Wissenseinträge an. Fehlt Wissen, sage das offen, setze escalate = true und nenne den Grund; erfinde nichts.`, { profile });
  const notes: string[] = [];
  if (pending.drafts) notes.push(`${pending.drafts} passende Einträge sind noch nicht bestätigt und wurden nicht verwendet.`);
  if (pending.segments) notes.push(`${pending.segments} passende Stellen gibt es in importierten Quellen, die noch nicht als Wissen bestätigt sind.`);
  if (!hits.length) notes.push('Zu dieser Frage gibt es kein bestätigtes Wissen.');
  const route = await resolveRoute(ctx.deps, ROLE_TASK[role]).catch(() => null);
  const live = route ? !selectChatProvider(ctx.deps, route).isSandbox : false;
  if (!live) {
    return {
      mode: 'testmodus' as const,
      answer: null,
      sources,
      uncertainties: [...notes, 'Testmodus: Ohne verbundenes Sprachmodell wird keine Antwort formuliert. Angezeigt werden die Quellen und Regeln, die die KI erhalten würde.'],
      escalate: !hits.length,
      escalateReason: !hits.length ? 'Kein bestätigtes Wissen zu dieser Frage' : null,
      claimIssues: [] as string[],
      contextPreview: system,
    };
  }
  const res = await aiJson<z.infer<typeof testAnswerSchema>>(ctx.deps, { tenantId: ctx.tenantId, actionName }, ROLE_TASK[role], {
    schemaName: 'profile_test_answer',
    schema: z.toJSONSchema(testAnswerSchema, { target: 'draft-7' }) as Record<string, unknown>,
    system,
    instructions: `Beantworte die folgende Situation bzw. Frage (Testlauf ohne Versand): ${question}`,
    input: { knowledge: hits.map((h) => ({ id: h.entryId, title: h.title, content: h.content })), offers: offerRows, company: company ?? null },
    maxTokens: 2000,
  });
  const parsed = testAnswerSchema.parse(res.data);
  const approved = [...hits.map((h) => h.content), ...offerRows.flatMap((o) => [o.priceText, o.conditions, o.description]), ...(profile?.examples.map((e) => e.answer) ?? [])];
  const claimIssues = findUnapprovedClaims(parsed.answer, approved);
  const used = new Set(parsed.usedSourceIds);
  return {
    mode: res.isSandbox ? ('testmodus' as const) : ('live' as const),
    answer: parsed.answer,
    sources: sources.map((s) => ({ ...s, used: used.has(s.id) })),
    uncertainties: [...parsed.uncertainties, ...notes],
    escalate: parsed.escalate,
    escalateReason: parsed.escalateReason,
    claimIssues,
    contextPreview: system,
  };
}

export const testAiProfile = defineAction({
  name: 'aiProfile.test',
  title: 'KI-Profil testen',
  description: 'Spielt ein Beispielszenario mit dem Entwurf oder der freigegebenen Fassung eines KI-Profils durch und zeigt Antwort, genutzte Quellen und Unsicherheiten. Isoliert: keine Nachrichten, keine externen Aktionen. Kann KI-Kosten verursachen.',
  input: z.object({ role: roleInput, situation: z.string().trim().min(3).max(1000), useDraft: z.boolean().default(true), campaignId: z.uuid().nullable().default(null) }),
  permission: 'profile:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadProfile(ctx.tx, input.role);
    const profile = input.useDraft && p.draft ? p.draft : activeContent(p);
    const result = await runPreview(ctx, input.role, input.situation, profile, input.campaignId, 'aiProfile.test');
    return { data: { ...result, profileVersion: input.useDraft && p.draft ? 'draft' : p.version }, summary: `Testlauf „${AI_PROFILE_ROLE_LABEL[input.role]}“ ${result.mode === 'live' ? 'abgeschlossen' : 'im Testmodus (ohne Sprachmodell) vorbereitet'} – keine Nachricht versendet` };
  },
});

export const askKnowledge = defineAction({
  name: 'knowledge.ask',
  title: 'KI-Wissen prüfen',
  description: 'Stellt eine Frage an die Wissensbasis und zeigt die Antwort mit Quellen und Unsicherheiten (nur bestätigtes, gültiges Wissen). Test ohne externe Aktion. Kann KI-Kosten verursachen.',
  input: z.object({ question: z.string().trim().min(3).max(500), role: roleInput.default('strategy'), campaignId: z.uuid().nullable().default(null) }),
  permission: 'profile:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const profile = await activeProfile(ctx.tx, input.role);
    const result = await runPreview(ctx, input.role, input.question, profile, input.campaignId, 'knowledge.ask');
    return { data: result, summary: `Wissensabfrage: ${result.sources.length} bestätigte Quelle(n) gefunden` };
  },
});

export const aiProfileActions = [saveAiProfileDraft, publishAiProfile, discardAiProfileDraft, restoreAiProfileVersion, testAiProfile, askKnowledge];

// ---------------------------------------------------------------- Abfragen

export async function aiProfilesOverview(tx: Tx) {
  const rows = await tx.select({ p: aiProfiles, publishedByName: users.displayName }).from(aiProfiles).leftJoin(users, eq(users.id, aiProfiles.publishedBy));
  const out = [];
  for (const r of rows.sort((a, b) => AI_PROFILE_ROLES.indexOf(a.p.role) - AI_PROFILE_ROLES.indexOf(b.p.role))) {
    const active = activeContent(r.p);
    const issues = await profileIssues(tx, r.p.role, r.p.draft ?? active);
    out.push({
      id: r.p.id,
      role: r.p.role,
      status: r.p.status,
      version: r.p.version,
      active,
      draft: r.p.draft,
      draftUpdatedAt: r.p.draftUpdatedAt,
      publishedAt: r.p.publishedAt,
      publishedByName: r.publishedByName,
      issues,
      scenarios: TEST_SCENARIOS[r.p.role],
    });
  }
  return { profiles: out, systemRules: AI_SYSTEM_RULES };
}

export async function aiProfileVersionsList(tx: Tx, role: AiProfileRole) {
  const p = await loadProfile(tx, role);
  const versions = await tx
    .select({ version: aiProfileVersions.version, content: aiProfileVersions.content, createdAt: aiProfileVersions.createdAt, publishedByName: users.displayName })
    .from(aiProfileVersions)
    .leftJoin(users, eq(users.id, aiProfileVersions.publishedBy))
    .where(eq(aiProfileVersions.profileId, p.id))
    .orderBy(desc(aiProfileVersions.version))
    .limit(30);
  return { current: p.version, versions };
}

// ---------------------------------------------------------------- Proaktive Wissenspflege (U36)

export interface KnowledgeHealthItem {
  key: string;
  level: 'warning' | 'info';
  title: string;
  detail: string;
  linkPath: string;
}

export async function knowledgeHealth(tx: Tx): Promise<{ items: KnowledgeHealthItem[]; counts: Record<string, number> }> {
  const now = new Date();
  const reviewBefore = new Date(now.getTime() - KNOWLEDGE_REVIEW_INTERVAL_DAYS * 86400_000);
  const [expired] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeEntries).where(and(eq(knowledgeEntries.status, 'confirmed'), lt(knowledgeEntries.validUntil, now)));
  const [stale] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(knowledgeEntries)
    .where(and(eq(knowledgeEntries.status, 'confirmed'), or(isNull(knowledgeEntries.validUntil), sql`${knowledgeEntries.validUntil} > now()`), or(isNull(knowledgeEntries.lastReviewedAt), lt(knowledgeEntries.lastReviewedAt, reviewBefore))));
  const [review] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeEntries).where(inArray(knowledgeEntries.status, ['draft', 'outdated']));
  const [conflicts] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeConflicts).where(eq(knowledgeConflicts.status, 'open'));
  const [failed] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeSources).where(eq(knowledgeSources.status, 'failed'));
  const offerRows = await tx.select({ id: offers.id, name: offers.name, priceText: offers.priceText }).from(offers).where(eq(offers.status, 'active'));
  const faqPerOffer = await tx
    .select({ offerId: knowledgeEntries.offerId, n: sql<number>`count(*)::int` })
    .from(knowledgeEntries)
    .where(and(eq(knowledgeEntries.status, 'confirmed'), sql`${knowledgeEntries.offerId} is not null`))
    .groupBy(knowledgeEntries.offerId);
  const cats = await tx.execute<{ system_key: string | null; name: string; n: number }>(
    sql`select c.system_key, c.name, count(e.id) filter (where e.status = 'confirmed')::int as n from knowledge_categories c left join knowledge_entries e on e.category_id = c.id where c.archived_at is null and c.system_key in ('offers','faq_objections','company') group by c.system_key, c.name`,
  );
  const items: KnowledgeHealthItem[] = [];
  if (conflicts?.n) items.push({ key: 'conflicts', level: 'warning', title: `${conflicts.n} Widerspruch/Widersprüche offen`, detail: 'Betroffene Angaben werden der KI nicht als Fakt gegeben, bis du sie geklärt hast.', linkPath: '/settings/company/knowledge?tab=conflicts' });
  if (expired?.n) items.push({ key: 'expired', level: 'warning', title: `${expired.n} Einträge abgelaufen`, detail: 'Die Gültigkeit ist überschritten – die Einträge werden nicht mehr genutzt. Bitte aktualisieren oder archivieren.', linkPath: '/settings/company/knowledge?status=confirmed' });
  if (stale?.n) items.push({ key: 'stale', level: 'info', title: `${stale.n} Einträge länger als ${KNOWLEDGE_REVIEW_INTERVAL_DAYS} Tage nicht geprüft`, detail: 'Kurz prüfen und erneut bestätigen, damit die KI aktuelles Wissen nutzt.', linkPath: '/settings/company/knowledge?status=confirmed' });
  if (review?.n) items.push({ key: 'review', level: 'info', title: `${review.n} Entwürfe warten auf Prüfung`, detail: 'Entwürfe und veraltete Einträge werden von der KI nicht genutzt.', linkPath: '/settings/company/knowledge?status=review' });
  if (failed?.n) items.push({ key: 'failed', level: 'warning', title: `${failed.n} Import(e) fehlgeschlagen`, detail: 'Details und erneuter Abruf unter „Quellen“.', linkPath: '/settings/company/knowledge?tab=sources' });
  for (const o of offerRows) {
    if (!o.priceText.trim()) items.push({ key: `offer-price:${o.id}`, level: 'info', title: `Preis für „${o.name}“ fehlt`, detail: 'Ohne hinterlegten Preis nennt die KI keine Preise und übergibt Preisfragen an dein Team.', linkPath: `/settings/company/offers?offer=${o.id}` });
    if (!faqPerOffer.some((f) => f.offerId === o.id)) items.push({ key: `offer-faq:${o.id}`, level: 'info', title: `Keine bestätigten FAQs zu „${o.name}“`, detail: 'Häufige Fragen und Einwände zum Angebot verbessern Setter- und Anzeigenantworten.', linkPath: '/settings/company/knowledge' });
  }
  for (const c of cats.rows) if (!c.n) items.push({ key: `gap:${c.system_key}`, level: 'info', title: `Noch kein bestätigtes Wissen in „${c.name}“`, detail: 'Lege Einträge an oder importiere Website bzw. Dokumente.', linkPath: '/settings/company/knowledge' });
  return { items, counts: { conflicts: conflicts?.n ?? 0, expired: expired?.n ?? 0, stale: stale?.n ?? 0, review: review?.n ?? 0, failed: failed?.n ?? 0 } };
}

/** Täglicher Lauf: meldet Handlungsbedarf höchstens einmal pro Woche und Thema (D05). */
registerJobHandlers((deps) => ({
  'knowledge.maintenance': async () => {
    const list = await deps.db.system.select({ id: tenants.id }).from(tenants).where(eq(tenants.status, 'active'));
    let notified = 0;
    const week = Math.floor(Date.now() / (7 * 86400_000));
    for (const t of list) {
      await withTenant(deps.db.app, { tenantId: t.id, userId: null }, async (tx) => {
        const health = await knowledgeHealth(tx);
        const important = health.items.filter((i) => i.level === 'warning');
        if (!important.length) return;
        const id = await notify(tx, {
          tenantId: t.id,
          type: 'ai_activity',
          title: 'Wissensbasis: Prüfung empfohlen',
          body: important.map((i) => i.title).join(' · '),
          linkPath: important[0]!.linkPath,
          dedupeKey: `knowledge-health:${week}`,
          email: false,
        });
        if (id) notified++;
      });
    }
    return { tenants: list.length, notified };
  },
}));
