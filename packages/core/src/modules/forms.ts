/**
 * Leadformular- & Quiz-Builder (F01–F36) für OKUN-Webformulare: ein Entwurf je Formular, veröffentlichte
 * Versionen, Regeln, Scoring und öffentliche Einreichung. Native Plattformformulare (Meta-Sofortformular,
 * Google-Lead-Formular) pflegt der Anzeigenmanager über `form.saveNative` (Kanal „native“).
 *
 * Die Ablauflogik (Pfade, Pflichtfelder, Score, Endseite) liegt in @okun/shared – Server, Builder-Vorschau
 * und öffentlicher Renderer rechnen identisch. Bewertet wird immer serverseitig gegen die veröffentlichte Version.
 */
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  assets,
  ads,
  brandProfiles,
  campaigns,
  companyProfiles,
  formPublications,
  formTemplates,
  formVersions,
  forms,
  funnelEvents,
  landingPageVersions,
  leads,
  memberships,
  tenants,
  withTenant,
  type FormDefinition,
  type LeadAnswer,
  type Tx,
} from '@okun/db';
import {
  PLATFORMS,
  SENSITIVE_DATA_RE,
  defaultFormDefinition,
  formAssetIds,
  formPath,
  resolveEnding,
  stepAnswerErrors,
  validateFormDefinition,
  type FormAnswers,
  type Platform,
  submissionTrackingSchema,
} from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { AppError, conflict, notFound, precondition } from '../errors.js';
import type { CoreDeps } from '../deps.js';
import { aiJson } from '../ai/gateway.js';
import { ingestLead } from './leads.js';
import { roleSystemPrompt } from './ai-profiles.js';
import { campaignAdId, funnelSegments } from './funnel-segments.js';
import { publicTrackingFor, scheduleLeadConversion, trackingConsentRecord, trackingRow } from './tracking.js';

export { validateFormDefinition };

// ---------------------------------------------------------------- Schema der Definition (Eingabeprüfung)

const elId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const optionSchema = z.object({ id: elId, label: z.string().trim().max(120), points: z.number().int().min(-100).max(100).default(0), imageAssetId: z.uuid().optional() });
const questionSchema = z.object({
  id: elId,
  type: z.enum(['single_choice', 'multi_choice', 'short_text', 'long_text', 'number', 'date', 'contact']),
  label: z.string().trim().max(200),
  description: z.string().trim().max(300).optional(),
  required: z.boolean(),
  options: z.array(optionSchema).max(12).default([]),
  contactField: z.enum(['first_name', 'last_name', 'full_name', 'email', 'phone', 'company', 'job_title', 'city', 'zip']).optional(),
  key: z.string().regex(/^[a-z0-9_]{1,40}$/, 'Schlüssel: nur Kleinbuchstaben, Ziffern und _'),
});
const stepSchema = z.object({
  id: elId,
  kind: z.enum(['intro', 'questions', 'contact', 'end']),
  title: z.string().trim().max(120),
  description: z.string().trim().max(500).optional(),
  imageAssetId: z.uuid().optional(),
  questions: z.array(questionSchema).max(10).default([]),
  ctaLabel: z.string().trim().max(40).optional(),
});
const endKey = z.enum(['qualified', 'not_qualified', 'default']);
export const formDefinitionSchema = z.object({
  steps: z.array(stepSchema).min(2).max(15),
  rules: z
    .array(z.object({ id: elId, when: z.object({ questionId: elId, optionIds: z.array(elId).min(1).max(12) }), then: z.object({ action: z.enum(['goto_step', 'end']), targetStepId: elId.optional(), endKey: endKey.optional() }) }))
    .max(50)
    .default([]),
  scoring: z.object({ qualifiedThreshold: z.number().int().min(0).max(10_000), maxScore: z.number().int().min(0).max(10_000) }),
  endings: z
    .array(z.object({ key: endKey, title: z.string().trim().max(120), text: z.string().trim().max(600), ctaLabel: z.string().trim().max(40).optional(), ctaUrl: z.string().trim().max(500).optional(), bookingEnabled: z.boolean().optional() }))
    .min(1)
    .max(3),
  design: z.object({ primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/), logoAssetId: z.uuid().optional(), backgroundAssetId: z.uuid().optional(), fontFamily: z.string().max(60), theme: z.enum(['dark', 'light']) }),
  settings: z.object({ language: z.string().max(5), privacyUrl: z.string().trim().max(500), consentText: z.string().trim().max(600), whatsappOptInText: z.string().trim().max(400), whatsappOptInEnabled: z.boolean(), adConsentEnabled: z.boolean().optional(), adConsentText: z.string().trim().max(600).optional(), ownerUserId: z.uuid().optional() }),
});

export function publicFormUrl(deps: CoreDeps, formId: string) {
  return `${deps.config.PAGES_BASE_URL.replace(/\/$/, '')}/f/${formId}`;
}

async function loadWebForm(tx: Tx, formId: string) {
  const [f] = await tx.select().from(forms).where(and(eq(forms.id, formId), eq(forms.channel, 'web')));
  if (!f) throw notFound('Formular');
  return f;
}

/** Referenzierte Bilder müssen zum Mandanten gehören (RLS) – sonst nicht übernehmen. */
async function assertOwnAssets(tx: Tx, def: FormDefinition) {
  const ids = formAssetIds(def);
  if (!ids.length) return;
  const own = await tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, ids));
  if (own.length !== ids.length) throw precondition('Ein Bild im Formular ist nicht (mehr) verfügbar. Bitte wähle es erneut aus.');
  if (own.some((a) => !a.mime.startsWith('image/') || a.mime === 'image/svg+xml')) throw precondition('Im Formular sind nur Rasterbilder (PNG, JPG, WebP) erlaubt.');
}

// ---------------------------------------------------------------- Aktionen

export const createForm = defineAction({
  name: 'form.create',
  title: 'Formular anlegen',
  description: 'Legt ein OKUN-Webformular in einer Kampagne an: Leadformular (einstufig), Quiz-Funnel (mehrstufig) oder Terminformular – als Entwurf. Optional aus einer gespeicherten Vorlage.',
  input: z.object({ campaignId: z.uuid(), type: z.enum(['contact', 'quiz', 'appointment']), name: z.string().trim().min(2).max(120), templateId: z.uuid().optional() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [brand] = await ctx.tx.select().from(brandProfiles).limit(1);
    // Datenschutz-URL nicht erfinden: nur die zuletzt im Unternehmen verwendete Adresse vorbelegen
    const [prev] = await ctx.tx
      .select({ url: sql<string>`${forms.draft}->'settings'->>'privacyUrl'` })
      .from(forms)
      .where(sql`coalesce(${forms.draft}->'settings'->>'privacyUrl', '') <> ''`)
      .orderBy(desc(forms.updatedAt))
      .limit(1);
    // Nur Rasterlogos übernehmen (SVG wird in öffentlichen Formularen aus Sicherheitsgründen nicht ausgeliefert)
    const logos = brand?.logoAssetIds.length ? await ctx.tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, brand.logoAssetIds)) : [];
    const logo = brand?.logoAssetIds.find((id) => logos.some((l) => l.id === id && l.mime.startsWith('image/') && l.mime !== 'image/svg+xml'));
    let def = defaultFormDefinition(input.type, input.name, { primaryColor: brand?.colors.find((x) => x.role === 'primary')?.hex, privacyUrl: prev?.url ?? '', logoAssetId: logo });
    if (input.templateId) {
      const [t] = await ctx.tx.select().from(formTemplates).where(eq(formTemplates.id, input.templateId));
      if (!t) throw notFound('Vorlage');
      def = structuredClone(t.definition);
    }
    const [f] = await ctx.tx.insert(forms).values({ tenantId: ctx.tenantId, campaignId: c.id, name: input.name, type: input.type, channel: 'web', status: 'draft', draft: def, createdBy: ctx.actor.userId }).returning({ id: forms.id });
    return { data: { formId: f!.id, issues: validateFormDefinition(def) }, summary: `Formular „${input.name}“ als Entwurf angelegt`, object: { type: 'form', id: f!.id, linkPath: `/campaigns/${c.id}/forms/${f!.id}` } };
  },
});

export const saveForm = defineAction({
  name: 'form.save',
  title: 'Formular speichern',
  description: 'Speichert Schritte, Fragen, Antworten, Regeln, Scoring, Endseiten, Design und Einstellungen eines Formularentwurfs. Veröffentlichte Versionen bleiben unverändert, bis erneut veröffentlicht wird.',
  input: z.object({ formId: z.uuid(), expectedRevision: z.number().int().positive().optional(), name: z.string().trim().min(2).max(120).optional(), type: z.enum(['contact', 'quiz', 'appointment']).optional(), definition: formDefinitionSchema }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    if (f.status === 'archived') throw precondition('Archivierte Formulare können nicht bearbeitet werden.');
    if (input.expectedRevision && input.expectedRevision !== f.revision) throw conflict('Das Formular wurde zwischenzeitlich geändert. Bitte lade es neu.');
    const def = input.definition as FormDefinition;
    await assertOwnAssets(ctx.tx, def);
    if (def.settings.ownerUserId) {
      const [m] = await ctx.tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, def.settings.ownerUserId), eq(memberships.status, 'active')));
      if (!m) throw precondition('Die zuständige Person gehört nicht (mehr) zu deinem Team.');
    }
    const [u] = await ctx.tx
      .update(forms)
      .set({ draft: def, name: input.name ?? f.name, type: input.type ?? f.type, revision: f.revision + 1, updatedAt: new Date() })
      .where(eq(forms.id, f.id))
      .returning({ revision: forms.revision });
    return { data: { formId: f.id, revision: u!.revision, issues: validateFormDefinition(def) }, summary: `Formular „${input.name ?? f.name}“ gespeichert`, object: { type: 'form', id: f.id, linkPath: `/campaigns/${f.campaignId}/forms/${f.id}` } };
  },
});

export const publishWebForm = defineAction({
  name: 'form.publishWeb',
  title: 'Webformular veröffentlichen',
  description: 'Veröffentlicht den aktuellen Entwurf als neue Version unter der öffentlichen Formular-Adresse. Nur ohne blockierende Prüfhinweise; frühere Versionen bleiben in der Historie.',
  input: z.object({ formId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    if (f.status === 'archived') throw precondition('Archivierte Formulare können nicht veröffentlicht werden.');
    const issues = validateFormDefinition(f.draft);
    const blockers = issues.filter((i) => i.severity === 'blocker');
    if (blockers.length) throw precondition(`Veröffentlichung nicht möglich: ${blockers.map((b) => b.message).join(' · ')}`, { issues: blockers });
    await assertOwnAssets(ctx.tx, f.draft);
    const versionNo = f.latestVersionNo + 1;
    const [v] = await ctx.tx.insert(formVersions).values({ tenantId: ctx.tenantId, formId: f.id, versionNo, definition: f.draft, note: `Veröffentlicht aus Entwurfsstand ${f.revision}`, createdBy: ctx.actor.userId }).returning({ id: formVersions.id });
    await ctx.tx.update(formPublications).set({ status: 'archived', updatedAt: new Date() }).where(and(eq(formPublications.formId, f.id), eq(formPublications.target, 'okun_web'), eq(formPublications.status, 'ready')));
    await ctx.tx.insert(formPublications).values({ tenantId: ctx.tenantId, formId: f.id, formVersionId: v!.id, target: 'okun_web', status: 'ready', compatibility: { ok: true, issues: issues.map((i) => ({ code: i.severity, message: i.message })) } });
    await ctx.tx.update(forms).set({ status: 'ready', latestVersionNo: versionNo, updatedAt: new Date() }).where(eq(forms.id, f.id));
    const url = publicFormUrl(ctx.deps, f.id);
    return {
      data: { formId: f.id, versionNo, url },
      summary: `Formular „${f.name}“ als Version ${versionNo} veröffentlicht`,
      object: { type: 'form', id: f.id, linkPath: `/campaigns/${f.campaignId}/forms/${f.id}` },
    };
  },
});

export const unpublishWebForm = defineAction({
  name: 'form.unpublishWeb',
  title: 'Webformular offline nehmen',
  description: 'Nimmt das öffentliche Webformular offline. Bereits eingegangene Leads und alle Versionen bleiben erhalten.',
  input: z.object({ formId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    await ctx.tx.update(formPublications).set({ status: 'archived', updatedAt: new Date() }).where(and(eq(formPublications.formId, f.id), eq(formPublications.target, 'okun_web'), eq(formPublications.status, 'ready')));
    await ctx.tx.update(forms).set({ status: 'draft', updatedAt: new Date() }).where(eq(forms.id, f.id));
    return { data: { formId: f.id }, summary: `Formular „${f.name}“ ist offline` };
  },
});

export const restoreFormVersion = defineAction({
  name: 'form.restoreVersion',
  title: 'Version in den Entwurf übernehmen',
  description: 'Übernimmt eine frühere veröffentlichte Version als aktuellen Entwurf (die Live-Version ändert sich erst bei erneuter Veröffentlichung).',
  input: z.object({ formId: z.uuid(), versionId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    const [v] = await ctx.tx.select().from(formVersions).where(and(eq(formVersions.id, input.versionId), eq(formVersions.formId, f.id)));
    if (!v) throw notFound('Version');
    await ctx.tx.update(forms).set({ draft: v.definition, revision: f.revision + 1, updatedAt: new Date() }).where(eq(forms.id, f.id));
    return { data: { formId: f.id, revision: f.revision + 1 }, summary: `Version ${v.versionNo} in den Entwurf übernommen` };
  },
});

export const duplicateForm = defineAction({
  name: 'form.duplicate',
  title: 'Formular duplizieren',
  description: 'Kopiert den Entwurf als neues Formular in derselben Kampagne.',
  input: z.object({ formId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    const [copy] = await ctx.tx.insert(forms).values({ tenantId: ctx.tenantId, campaignId: f.campaignId, name: `${f.name} (Kopie)`.slice(0, 120), type: f.type, channel: 'web', status: 'draft', draft: f.draft, createdBy: ctx.actor.userId }).returning({ id: forms.id });
    return { data: { formId: copy!.id }, summary: `Kopie von „${f.name}“ angelegt`, object: { type: 'form', id: copy!.id, linkPath: `/campaigns/${f.campaignId}/forms/${copy!.id}` } };
  },
});

export const renameForm = defineAction({
  name: 'form.rename',
  title: 'Formular umbenennen',
  description: 'Ändert den internen Namen eines Formulars.',
  input: z.object({ formId: z.uuid(), name: z.string().trim().min(2).max(120) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    await ctx.tx.update(forms).set({ name: input.name, updatedAt: new Date() }).where(eq(forms.id, f.id));
    return { data: { formId: f.id }, summary: `Formular in „${input.name}“ umbenannt` };
  },
});

export const archiveForm = defineAction({
  name: 'form.archive',
  title: 'Formular archivieren',
  description: 'Archiviert ein Formular und nimmt es offline. Versionen und Leads bleiben erhalten. Ungenutzte Entwürfe (nie veröffentlicht, keine Leads) werden stattdessen gelöscht, wenn `deleteIfUnused` gesetzt ist.',
  input: z.object({ formId: z.uuid(), deleteIfUnused: z.boolean().default(false) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    if (input.deleteIfUnused && f.latestVersionNo === 0) {
      const [used] = await ctx.tx.select({ id: leads.id }).from(leads).where(eq(leads.formId, f.id)).limit(1);
      if (!used) {
        await ctx.tx.delete(funnelEvents).where(eq(funnelEvents.formId, f.id));
        await ctx.tx.delete(forms).where(eq(forms.id, f.id));
        return { data: { formId: f.id, deleted: true }, summary: `Ungenutzter Entwurf „${f.name}“ gelöscht` };
      }
    }
    await ctx.tx.update(formPublications).set({ status: 'archived', updatedAt: new Date() }).where(and(eq(formPublications.formId, f.id), eq(formPublications.status, 'ready')));
    await ctx.tx.update(forms).set({ status: 'archived', archivedAt: new Date(), updatedAt: new Date() }).where(eq(forms.id, f.id));
    return { data: { formId: f.id, deleted: false }, summary: `„${f.name}“ archiviert` };
  },
});

export const saveFormTemplate = defineAction({
  name: 'form.saveAsTemplate',
  title: 'Als Vorlage speichern',
  description: 'Speichert den Formularentwurf als wiederverwendbare Vorlage des Unternehmens (nach Ziel und Branche).',
  input: z.object({ formId: z.uuid(), name: z.string().trim().min(2).max(120), goal: z.string().trim().max(120).default(''), industry: z.string().trim().max(120).default('') }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    const [t] = await ctx.tx.insert(formTemplates).values({ tenantId: ctx.tenantId, name: input.name, goal: input.goal, industry: input.industry, definition: f.draft, createdBy: ctx.actor.userId }).returning({ id: formTemplates.id });
    return { data: { templateId: t!.id }, summary: `Vorlage „${input.name}“ gespeichert` };
  },
});

export const deleteFormTemplate = defineAction({
  name: 'form.deleteTemplate',
  title: 'Vorlage löschen',
  description: 'Löscht eine eigene Formularvorlage. Bereits daraus erstellte Formulare bleiben unverändert.',
  input: z.object({ templateId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [t] = await ctx.tx.delete(formTemplates).where(eq(formTemplates.id, input.templateId)).returning({ name: formTemplates.name });
    if (!t) throw notFound('Vorlage');
    return { data: { templateId: input.templateId }, summary: `Vorlage „${t.name}“ gelöscht` };
  },
});

/**
 * Formular als Conversion-Ziel einer Plattform verwenden (F06): setzt den Conversion-Weg und richtet die
 * Ziel-URL der nicht archivierten Anzeigen dieser Plattform darauf aus. Live-Anzeigen werden dadurch nur als
 * geändert markiert – übertragen wird erst nach Freigabe im Anzeigenmanager (keine unbemerkte Zieländerung).
 */
export const useFormAsDestination = defineAction({
  name: 'form.useAsDestination',
  title: 'Formular als Anzeigenziel verwenden',
  description: 'Verknüpft ein veröffentlichtes Webformular als Conversion-Ziel für die gewählten Plattformen der Kampagne und setzt die Ziel-URL der zugehörigen Anzeigen (Live-Anzeigen erst nach Freigabe).',
  input: z.object({ formId: z.uuid(), platforms: z.array(z.enum(PLATFORMS)).min(1).max(2) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    if (f.status !== 'ready') throw precondition('Bitte veröffentliche das Formular zuerst – erst dann gibt es eine erreichbare Adresse.');
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, f.campaignId));
    if (!c) throw notFound('Kampagne');
    const url = publicFormUrl(ctx.deps, f.id);
    const next = { ...c.conversionPaths };
    let changedAds = 0;
    let liveAds = 0;
    for (const p of input.platforms as Platform[]) {
      if (!c.platforms.includes(p)) throw precondition(`${p === 'meta' ? 'Meta' : 'Google'} ist für diese Kampagne nicht ausgewählt.`);
      next[p] = { ...next[p], path: 'okun_form', ref: f.id, url };
      const list = await ctx.tx.select().from(ads).where(and(eq(ads.campaignId, c.id), eq(ads.platform, p), ne(ads.status, 'archived')));
      for (const a of list) {
        if (a.destinationUrl === url && a.destination === 'landing_page') continue;
        await ctx.tx.update(ads).set({ destination: 'landing_page', destinationUrl: url, revision: a.revision + 1, updatedAt: new Date() }).where(eq(ads.id, a.id));
        changedAds++;
        if (a.publishedRevision) liveAds++;
      }
    }
    await ctx.tx.update(campaigns).set({ conversionPaths: next, revision: c.revision + 1, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
    const live = liveAds ? ` ${liveAds} bereits veröffentlichte Anzeige(n) werden erst nach deiner Freigabe im Anzeigenmanager umgestellt.` : '';
    return {
      data: { url, changedAds, liveAds },
      summary: `Formular „${f.name}“ ist Ziel für ${input.platforms.map((p) => (p === 'meta' ? 'Meta' : 'Google')).join(' und ')} (${changedAds} Anzeige(n) angepasst).${live}`,
      object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}/ads` },
    };
  },
});

export const questionSuggestion = z.object({
  questions: z
    .array(z.object({ label: z.string().max(200), type: z.enum(['single_choice', 'multi_choice']), options: z.array(z.string().max(120)).min(2).max(6), points: z.array(z.number().int().min(-100).max(100)).max(6), reason: z.string().max(300) }))
    .max(5),
});

export const suggestFormQuestions = defineAction({
  name: 'form.suggestQuestions',
  title: 'Fragen vorschlagen',
  description: 'Schlägt kurze Qualifizierungsfragen mit Antworten und begründeten Punkten vor (Ziel, Angebot, Zielgruppe). Nichts wird automatisch übernommen.',
  input: z.object({ formId: z.uuid(), guidance: z.string().trim().max(500).optional() }),
  permission: 'campaign:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const f = await loadWebForm(ctx.tx, input.formId);
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, f.campaignId));
    const existing = f.draft.steps.flatMap((s) => s.questions.filter((q) => q.type !== 'contact').map((q) => q.label));
    const res = await aiJson<z.infer<typeof questionSuggestion>>(ctx.deps, { tenantId: ctx.tenantId, campaignId: f.campaignId, actionName: 'form.suggestQuestions' }, 'copy', {
      schemaName: 'form_questions',
      schema: z.toJSONSchema(questionSuggestion, { target: 'draft-7' }) as Record<string, unknown>,
      system: await roleSystemPrompt(
        ctx.tx,
        'creative',
        'Du formulierst kurze, faire Qualifizierungsfragen für Leadformulare (Du-Ansprache). Höchstens 4 Fragen mit 2–5 Antworten. Keine Fragen zu Gesundheit, Religion, Herkunft, politischer Meinung, Gewerkschaft, Sexualleben oder Straftaten. Keine Versprechen. Punkte nur, wenn sie sachlich zur Qualifizierung passen; begründe sie kurz.'
      ),
      instructions: `Schlage Qualifizierungsfragen vor.${input.guidance ? ` Vorgabe des Nutzers: ${input.guidance}` : ''}`,
      input: { goal: c?.goalType ?? null, audience: c?.audience ?? null, formType: f.type, existingQuestions: existing },
      maxTokens: 2000,
    });
    const parsed = questionSuggestion.parse(res.data);
    const safe = parsed.questions.filter((q) => !SENSITIVE_DATA_RE.test(q.label) && !q.options.some((o) => SENSITIVE_DATA_RE.test(o)));
    return { data: { questions: safe, isSandbox: res.isSandbox }, summary: `${safe.length} Fragen vorgeschlagen${res.isSandbox ? ' (Testmodus-Beispiele)' : ''} – bitte prüfen und übernehmen` };
  },
});

// ---------------------------------------------------------------- Abfragen

type FormStat = { views: number; starts: number; submits: number; qualified: number; leads: number };

export async function formStats(tx: Tx, formIds: string[], since?: Date) {
  const out = new Map<string, FormStat>();
  if (!formIds.length) return out;
  const ev = await tx
    .select({ formId: funnelEvents.formId, type: funnelEvents.eventType, n: sql<number>`count(distinct ${funnelEvents.sessionId})::int` })
    .from(funnelEvents)
    .where(and(inArray(funnelEvents.formId, formIds), eq(funnelEvents.isTest, false), since ? sql`${funnelEvents.occurredAt} >= ${since}` : undefined))
    .groupBy(funnelEvents.formId, funnelEvents.eventType);
  const ld = await tx
    .select({ formId: leads.formId, n: sql<number>`count(*)::int`, q: sql<number>`(count(*) filter (where ${leads.qualificationStatus} = 'qualified'))::int` })
    .from(leads)
    .where(and(inArray(leads.formId, formIds), eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), since ? sql`${leads.submittedAt} >= ${since}` : undefined))
    .groupBy(leads.formId);
  for (const id of formIds) {
    const n = (t: string) => ev.find((e) => e.formId === id && e.type === t)?.n ?? 0;
    const l = ld.find((x) => x.formId === id);
    out.set(id, { views: n('page_view'), starts: n('form_start'), submits: n('form_submit'), leads: l?.n ?? 0, qualified: l?.q ?? 0 });
  }
  return out;
}

export async function listWebForms(tx: Tx, campaignId: string) {
  const rows = await tx.select().from(forms).where(and(eq(forms.campaignId, campaignId), eq(forms.channel, 'web'), ne(forms.status, 'archived'))).orderBy(desc(forms.updatedAt));
  const stats = await formStats(
    tx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ id: r.id, name: r.name, type: r.type, status: r.status, revision: r.revision, latestVersionNo: r.latestVersionNo, updatedAt: r.updatedAt, issues: validateFormDefinition(r.draft), stats: stats.get(r.id)! }));
}

export async function webFormDetail(deps: CoreDeps, tx: Tx, formId: string) {
  const f = await loadWebForm(tx, formId);
  const [c] = await tx.select({ id: campaigns.id, name: campaigns.name, platforms: campaigns.platforms, conversionPaths: campaigns.conversionPaths }).from(campaigns).where(eq(campaigns.id, f.campaignId));
  const versions = await tx.select({ id: formVersions.id, versionNo: formVersions.versionNo, note: formVersions.note, createdAt: formVersions.createdAt }).from(formVersions).where(eq(formVersions.formId, f.id)).orderBy(desc(formVersions.versionNo)).limit(50);
  const [pub] = await tx
    .select({ versionId: formPublications.formVersionId, since: formPublications.createdAt, definition: formVersions.definition })
    .from(formPublications)
    .innerJoin(formVersions, eq(formVersions.id, formPublications.formVersionId))
    .where(and(eq(formPublications.formId, f.id), eq(formPublications.target, 'okun_web'), eq(formPublications.status, 'ready')))
    .limit(1);
  const templates = await tx.select({ id: formTemplates.id, name: formTemplates.name, goal: formTemplates.goal, industry: formTemplates.industry, createdAt: formTemplates.createdAt }).from(formTemplates).orderBy(desc(formTemplates.createdAt)).limit(50);
  const since = new Date(Date.now() - 30 * 86400_000);
  const stats = (await formStats(tx, [f.id], since)).get(f.id)!;
  const stepViews = await tx
    .select({ stepKey: funnelEvents.stepKey, n: sql<number>`count(distinct ${funnelEvents.sessionId})::int` })
    .from(funnelEvents)
    .where(and(eq(funnelEvents.formId, f.id), eq(funnelEvents.eventType, 'step_view'), eq(funnelEvents.isTest, false), sql`${funnelEvents.occurredAt} >= ${since}`))
    .groupBy(funnelEvents.stepKey);
  const [brand] = await tx.select({ logoAssetIds: brandProfiles.logoAssetIds }).from(brandProfiles).limit(1);
  const logoRows = brand?.logoAssetIds.length ? await tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, brand.logoAssetIds)) : [];
  const brandLogos = (brand?.logoAssetIds ?? []).map((id) => {
    const mime = logoRows.find((l) => l.id === id)?.mime ?? '';
    return { id, usable: mime.startsWith('image/') && mime !== 'image/svg+xml' };
  });
  const usedBy = c ? (Object.entries(c.conversionPaths) as [Platform, { path: string; ref?: string | null } | undefined][]).filter(([, v]) => v?.path === 'okun_form' && v.ref === f.id).map(([p]) => p) : [];
  return {
    form: { id: f.id, name: f.name, type: f.type, status: f.status, revision: f.revision, latestVersionNo: f.latestVersionNo, draft: f.draft, updatedAt: f.updatedAt, campaignId: f.campaignId },
    campaign: c ? { id: c.id, name: c.name, platforms: c.platforms } : null,
    issues: validateFormDefinition(f.draft),
    versions,
    // jsonb normalisiert die Schlüsselreihenfolge – gleicher Inhalt ergibt dieselbe Serialisierung
    live: pub ? { versionId: pub.versionId, since: pub.since, url: publicFormUrl(deps, f.id), draftChanged: JSON.stringify(pub.definition) !== JSON.stringify(f.draft) } : null,
    usedBy,
    templates,
    brandLogos,
    stats: { periodDays: 30, ...stats, stepViews: stepViews.filter((s) => s.stepKey).map((s) => ({ stepKey: s.stepKey!, sessions: s.n })) },
    segments: await funnelSegments(tx, { formId: f.id }, since),
    testToken: previewToken(deps, f.id),
  };
}

// ---------------------------------------------------------------- Öffentliche Auslieferung (F29–F31, F36)

/** Auflösung über die Systemrolle nur zum Routing (Formular → Mandant); alles Weitere strikt mandantengebunden. */
async function publishedForm(deps: CoreDeps, formId: string) {
  const [row] = await deps.db.system
    .select({ formId: forms.id, tenantId: forms.tenantId, campaignId: forms.campaignId, type: forms.type, versionId: formVersions.id, definition: formVersions.definition })
    .from(formPublications)
    .innerJoin(forms, eq(forms.id, formPublications.formId))
    .innerJoin(formVersions, eq(formVersions.id, formPublications.formVersionId))
    .innerJoin(tenants, eq(tenants.id, forms.tenantId))
    .where(and(eq(formPublications.formId, formId), eq(formPublications.target, 'okun_web'), eq(formPublications.status, 'ready'), eq(forms.channel, 'web'), isNull(forms.archivedAt), eq(tenants.status, 'active')))
    .orderBy(desc(formVersions.versionNo))
    .limit(1);
  return row ?? null;
}

const MIN_FILL_SECONDS = 3;
const TOKEN_TTL_SECONDS = 24 * 3600;

function issueRenderToken(deps: CoreDeps, versionId: string) {
  const issued = Math.floor(Date.now() / 1000);
  return `${issued}.${deps.crypto.sign(`form:${versionId}:${issued}`, issued + TOKEN_TTL_SECONDS)}`;
}

function checkRenderToken(deps: CoreDeps, versionId: string, token: string): 'ok' | 'invalid' | 'too_fast' {
  const [issuedStr, ...rest] = token.split('.');
  const issued = Number(issuedStr);
  if (!Number.isFinite(issued) || !deps.crypto.verifySignature(`form:${versionId}:${issued}`, rest.join('.'))) return 'invalid';
  if (Math.floor(Date.now() / 1000) - issued < MIN_FILL_SECONDS) return 'too_fast';
  return 'ok';
}

/** Token für Testeinreichungen aus dem Builder (Leads werden als Test markiert und nie abgerechnet). */
export function previewToken(deps: CoreDeps, formId: string) {
  return deps.crypto.sign(`form-test:${formId}`, Math.floor(Date.now() / 1000) + 12 * 3600);
}

function isTestToken(deps: CoreDeps, formId: string, token: string | null | undefined) {
  return Boolean(token && deps.crypto.verifySignature(`form-test:${formId}`, token));
}

/** Öffentliche Sicht: ohne Punkte, Schwellen, Regeln zu Endseiten und interne Felder. */
export function publicDefinition(def: FormDefinition): FormDefinition {
  return {
    steps: def.steps.map((s) => ({ ...s, questions: s.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ id: o.id, label: o.label, points: 0, ...(o.imageAssetId ? { imageAssetId: o.imageAssetId } : {}) })) })) })),
    rules: def.rules.map((r) => ({ id: r.id, when: r.when, then: { action: r.then.action, targetStepId: r.then.targetStepId } })),
    scoring: { qualifiedThreshold: 0, maxScore: 0 },
    endings: def.endings.map((e) => ({ key: e.key, title: e.title, text: e.text, ctaLabel: e.ctaLabel, ctaUrl: e.ctaUrl })),
    design: def.design,
    settings: { language: def.settings.language, privacyUrl: def.settings.privacyUrl, consentText: def.settings.consentText, whatsappOptInEnabled: def.settings.whatsappOptInEnabled, whatsappOptInText: def.settings.whatsappOptInText, adConsentEnabled: Boolean(def.settings.adConsentEnabled), adConsentText: def.settings.adConsentText ?? '' },
  };
}

export async function publicFormView(deps: CoreDeps, formId: string) {
  const row = await publishedForm(deps, formId);
  if (!row) return null;
  const company = await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const [c] = await tx.select({ name: companyProfiles.legalName }).from(companyProfiles).limit(1);
    return c?.name ?? '';
  });
  // Tracking des Unternehmens (Einwilligungsbanner, Pixel, Google-Tag) – nur mit Datenschutz-Link des Formulars
  const tracking = await publicTrackingFor(deps, row.tenantId, { privacyUrl: row.definition.settings.privacyUrl, company });
  return { formId: row.formId, versionId: row.versionId, type: row.type, company, renderToken: issueRenderToken(deps, row.versionId), definition: publicDefinition(row.definition), tracking };
}

/** Öffentlich ausgelieferte Bilder: nur solche, die die veröffentlichte Version referenziert. */
export async function publicFormAsset(deps: CoreDeps, formId: string, assetId: string) {
  const row = await publishedForm(deps, formId);
  if (!row || !formAssetIds(row.definition).includes(assetId)) return null;
  const a = await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const [x] = await tx.select().from(assets).where(eq(assets.id, assetId));
    return x ?? null;
  });
  if (!a || !a.mimeType.startsWith('image/') || a.mimeType === 'image/svg+xml') return null;
  return { mimeType: a.mimeType, buffer: await deps.storage.get(a.storageKey) };
}

export const submissionSchema = z.object({
  renderToken: z.string().min(10).max(300),
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  answers: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), z.union([z.string().max(2000), z.array(z.string().max(60)).max(12)])),
  consent: z.object({ privacy: z.literal(true), whatsapp: z.boolean().default(false), ads: z.boolean().optional() }),
  utm: z.object({ utm_source: z.string().max(200), utm_medium: z.string().max(200), utm_campaign: z.string().max(200), utm_content: z.string().max(200), utm_term: z.string().max(200) }).partial().default({}),
  clickIds: z.object({ fbclid: z.string().max(500), gclid: z.string().max(500), wbraid: z.string().max(500), gbraid: z.string().max(500) }).partial().default({}),
  adRef: z.string().max(60).optional(),
  /** Version der Landingpage, in die das Formular eingebettet ist (L25, L34) */
  pageRef: z.uuid().optional(),
  hp: z.string().max(200).optional(),
  testToken: z.string().max(200).optional(),
  device: z.enum(['mobile', 'tablet', 'desktop', 'unknown']).default('unknown'),
  /** Einwilligung im Banner und Ereignis-ID (Pixel/Conversions API) – nur gesetzt, wenn eingewilligt wurde */
  tracking: submissionTrackingSchema.optional(),
});

export type PublicSubmission = z.infer<typeof submissionSchema>;

export async function submitPublicForm(deps: CoreDeps, formId: string, input: PublicSubmission, request: { ip: string | null; userAgent: string | null } = { ip: null, userAgent: null }) {
  const row = await publishedForm(deps, formId);
  if (!row) throw notFound('Formular');
  const def = row.definition;
  const token = checkRenderToken(deps, row.versionId, input.renderToken);
  if (token === 'invalid') throw new AppError('precondition_failed', 'Das Formular ist abgelaufen. Bitte lade die Seite neu.', { reason: 'token' });
  const spamSignals: string[] = [];
  if (input.hp?.trim()) spamSignals.push('honeypot');
  if (token === 'too_fast') spamSignals.push('zu_schnell_ausgefuellt');

  // Nur Antworten auf dem tatsächlich durchlaufenen Pfad zählen; Pflichtfelder je besuchtem Schritt prüfen
  const answers: FormAnswers = input.answers;
  const path = formPath(def, answers);
  const errors: Record<string, string> = {};
  for (const idx of path.visited) Object.assign(errors, stepAnswerErrors(def.steps[idx]!, answers));
  if (Object.keys(errors).length) throw new AppError('validation', 'Bitte prüfe deine Angaben.', { fields: errors });
  const visitedQuestions = path.visited.flatMap((idx) => def.steps[idx]!.questions);
  const contact: Record<string, string> = {};
  for (const q of visitedQuestions) {
    const v = answers[q.id];
    if (q.type === 'contact' && q.contactField && typeof v === 'string' && v.trim()) contact[q.contactField] = v.trim().slice(0, 254);
  }
  if (!contact.email && !contact.phone) throw new AppError('validation', 'Bitte gib eine E-Mail-Adresse oder Telefonnummer an.', { fields: {} });

  const { ending, qualified, score } = resolveEnding(def, answers, path.endKey, path.visited);
  const answerList: LeadAnswer[] = visitedQuestions
    .filter((q) => q.type !== 'contact')
    .flatMap((q): LeadAnswer[] => {
      const a = answers[q.id];
      if (a === undefined || a === '' || (Array.isArray(a) && !a.length)) return [];
      if (q.type === 'single_choice' || q.type === 'multi_choice') {
        const ids = Array.isArray(a) ? a : [a];
        const opts = q.options.filter((o) => ids.includes(o.id));
        return [{ questionId: q.id, key: q.key, label: q.label, value: q.type === 'single_choice' ? (opts[0]?.label ?? null) : opts.map((o) => o.label), points: opts.reduce((n, o) => n + o.points, 0) }];
      }
      return [{ questionId: q.id, key: q.key, label: q.label, value: typeof a === 'string' ? a.slice(0, 2000) : null }];
    });

  const isTest = isTestToken(deps, row.formId, input.testToken);
  const now = new Date();
  const result = await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    // Anzeigenbezug: `oa`-Parameter der Ziel-URL (Anzeigen-ID) → nur Anzeigen dieser Kampagne
    const page = input.pageRef ? await embeddingPage(tx, input.pageRef, row.formId) : null;
    const adId = await campaignAdId(tx, input.adRef, row.campaignId);
    const trk = await trackingRow(tx);
    const trackingConsent = trackingConsentRecord(input.tracking, trk?.enabled ? trk.consentVersion : null);
    const lead = await ingestLead(tx, row.tenantId, {
      platform: 'okun',
      source: page ? 'okun_page' : 'okun_form',
      conversionPath: page ? 'okun_landing_page' : 'okun_form',
      campaignId: row.campaignId,
      adId,
      formId: row.formId,
      formVersionId: row.versionId,
      pageId: page?.pageId ?? null,
      pageVersionId: page?.versionId ?? null,
      externalEventId: `form:${row.formId}:${input.sessionId}`,
      submittedAt: now,
      contact: { fullName: contact.full_name, firstName: contact.first_name, lastName: contact.last_name, email: contact.email ?? null, phone: contact.phone ?? null, company: contact.company, jobTitle: contact.job_title, city: contact.city },
      answers: answerList,
      consent: {
        privacy: { accepted: true, textVersion: `form-version:${row.versionId}`, at: now.toISOString() },
        ...(def.settings.whatsappOptInEnabled && input.consent.whatsapp ? { whatsapp: { granted: true, at: now.toISOString(), source: `okun_form:${row.formId}`, scope: 'Kontaktaufnahme zur Anfrage', text: def.settings.whatsappOptInText } } : {}),
        ...(trackingConsent ? { tracking: trackingConsent } : {}),
        // Freiwillige Werbe-Einwilligung (Kundenlisten) mit Wortlaut als Nachweis
        ...(def.settings.adConsentEnabled && def.settings.adConsentText?.trim() && input.consent.ads ? { marketing: { granted: true, at: now.toISOString(), source: `okun_form:${row.formId}`, text: def.settings.adConsentText.trim() } } : {}),
      },
      utm: Object.fromEntries(Object.entries(input.utm).filter((e): e is [string, string] => Boolean(e[1]))),
      clickIds: Object.fromEntries(Object.entries(input.clickIds).filter((e): e is [string, string] => Boolean(e[1]))),
      isTest,
      spamSignals,
      score: score ? { points: score.points, threshold: score.threshold, details: score.details } : null,
      qualification: qualified === null ? null : qualified ? 'qualified' : 'not_qualified',
    });
    await tx
      .insert(funnelEvents)
      .values({
        tenantId: row.tenantId,
        campaignId: row.campaignId,
        formId: row.formId,
        formVersionId: row.versionId,
        pageId: page?.pageId ?? null,
        pageVersionId: page?.versionId ?? null,
        eventId: `form_submit:${input.sessionId}`,
        sessionId: input.sessionId,
        eventType: 'form_submit',
        deviceClass: input.device,
        isTest,
        source: { ...(input.utm.utm_source ? { utm_source: input.utm.utm_source } : {}), ...(input.utm.utm_campaign ? { utm_campaign: input.utm.utm_campaign } : {}), fbclid: Boolean(input.clickIds.fbclid), gclid: Boolean(input.clickIds.gclid || input.clickIds.wbraid || input.clickIds.gbraid), ...(adId ? { oa: adId } : {}) },
      })
      .onConflictDoNothing();
    // Anfrage-Ereignis für die Meta Conversions API (nur mit Marketing-Einwilligung, Testleads und Spam nie)
    await scheduleLeadConversion(deps, tx, row.tenantId, { leadId: lead.leadId, tracking: input.tracking, ip: request.ip, userAgent: request.userAgent, created: lead.created, isTest, spam: spamSignals.length > 0 });
    return lead;
  });
  return { ok: true as const, test: isTest, duplicate: !result.created, ending: { key: ending.key, title: ending.title, text: ending.text, ctaLabel: ending.ctaLabel ?? null, ctaUrl: ending.ctaUrl ?? null } };
}

export const formEventSchema = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.enum(['page_view', 'form_start', 'step_view', 'form_error']),
  stepKey: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  device: z.enum(['mobile', 'tablet', 'desktop', 'unknown']).default('unknown'),
  testToken: z.string().max(200).optional(),
  utmSource: z.string().max(200).optional(),
  /** Nur Kennzeichen, ob eine Klick-ID der Plattform vorlag – der Wert wird nicht übertragen */
  fbclid: z.boolean().optional(),
  gclid: z.boolean().optional(),
  /** Anzeigen-ID aus dem Parameter `oa` (nur beim Seitenaufruf; wird gegen die Kampagne geprüft) */
  adRef: z.uuid().optional(),
  pageRef: z.uuid().optional(),
});

/** Funnel-Ereignisse ohne personenbezogene Daten (nur Sitzungs-ID, Schritt, Geräteklasse, Quelle/Anzeige). */
export async function recordFormEvent(deps: CoreDeps, formId: string, input: z.infer<typeof formEventSchema>) {
  const row = await publishedForm(deps, formId);
  if (!row) return false;
  if (input.stepKey && !row.definition.steps.some((s) => s.id === input.stepKey)) return false;
  const isTest = isTestToken(deps, row.formId, input.testToken);
  await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const page = input.pageRef ? await embeddingPage(tx, input.pageRef, row.formId) : null;
    const adId = input.type === 'page_view' ? await campaignAdId(tx, input.adRef, row.campaignId) : null;
    await tx
      .insert(funnelEvents)
      .values({
        tenantId: row.tenantId,
        campaignId: row.campaignId,
        formId: row.formId,
        formVersionId: row.versionId,
        pageId: page?.pageId ?? null,
        pageVersionId: page?.versionId ?? null,
        eventId: `${input.type}:${input.sessionId}:${input.stepKey ?? ''}`,
        sessionId: input.sessionId,
        eventType: input.type,
        stepKey: input.stepKey ?? null,
        deviceClass: input.device,
        isTest,
        source: input.type === 'page_view' ? { ...(input.utmSource ? { utm_source: input.utmSource } : {}), ...(input.fbclid ? { fbclid: true } : {}), ...(input.gclid ? { gclid: true } : {}), ...(adId ? { oa: adId } : {}) } : {},
      })
      .onConflictDoNothing();
  });
  return true;
}

/** Seitenversion nur übernehmen, wenn sie zum Mandanten gehört und dieses Formular tatsächlich einbettet. */
async function embeddingPage(tx: Tx, pageVersionId: string, formId: string) {
  const [v] = await tx.select({ versionId: landingPageVersions.id, pageId: landingPageVersions.pageId, document: landingPageVersions.document }).from(landingPageVersions).where(eq(landingPageVersions.id, pageVersionId));
  if (!v || !v.document.sections.some((s) => s.kind === 'form' && s.props.formId === formId)) return null;
  return { pageId: v.pageId, versionId: v.versionId };
}

export const formActions = [createForm, saveForm, publishWebForm, unpublishWebForm, restoreFormVersion, duplicateForm, renameForm, archiveForm, saveFormTemplate, deleteFormTemplate, useFormAsDestination, suggestFormQuestions];
