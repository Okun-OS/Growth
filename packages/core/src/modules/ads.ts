/**
 * Anzeigenentwürfe (P12, P18–P23, P32–P34) und natives Leadformular für Meta/Google (P22).
 * Änderungen an Entwürfen sind nie eine Live-Veröffentlichung; veröffentlichte Anzeigen erhalten neue
 * Revisionen, die erst nach erneuter Freigabe übertragen werden.
 */
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { ads, campaignStrategies, campaigns, creatives, creativeVersions, forms, type AdContent, type AdFormat, type FormDefinition, type Tx } from '@okun/db';
import { PLATFORMS, type Platform } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { conflict, notFound, precondition } from '../errors.js';

export const AD_FORMATS: Record<Platform, AdFormat[]> = {
  meta: ['meta_single_image', 'meta_video', 'meta_carousel'],
  google: ['google_rsa', 'google_demand_gen', 'google_pmax_asset_group'],
};

/** Formate, die dieser Build veröffentlichen kann. Weitere Typen erst nach Kontoprüfung/Adapter (P04). */
export const PUBLISHABLE_FORMATS: AdFormat[] = ['meta_single_image', 'google_rsa'];

export const CTA_OPTIONS = ['LEARN_MORE', 'SIGN_UP', 'CONTACT_US', 'GET_QUOTE', 'APPLY_NOW', 'BOOK_NOW', 'DOWNLOAD'] as const;
export const CTA_LABEL: Record<(typeof CTA_OPTIONS)[number], string> = {
  LEARN_MORE: 'Mehr dazu',
  SIGN_UP: 'Registrieren',
  CONTACT_US: 'Kontakt aufnehmen',
  GET_QUOTE: 'Angebot anfordern',
  APPLY_NOW: 'Jetzt bewerben',
  BOOK_NOW: 'Termin buchen',
  DOWNLOAD: 'Herunterladen',
};

export interface AdIssue {
  field: string;
  severity: 'blocker' | 'warning';
  message: string;
}

/** Plattformregeln je Format (vereinfachte, dokumentierte Grenzwerte; Live-Prüfung erfolgt zusätzlich beim Anbieter). */
export function validateAd(ad: { platform: Platform; format: AdFormat; content: AdContent; creativeVersionIds: string[]; destination: string | null; destinationUrl: string | null }): AdIssue[] {
  const issues: AdIssue[] = [];
  const c = ad.content;
  if (!PUBLISHABLE_FORMATS.includes(ad.format)) issues.push({ field: 'format', severity: 'blocker', message: 'Dieses Anzeigenformat kann in diesem Entwicklungsstand noch nicht veröffentlicht werden.' });
  if (ad.platform === 'meta') {
    if (!c.primaryText.trim()) issues.push({ field: 'primaryText', severity: 'blocker', message: 'Primärtext fehlt.' });
    else if (c.primaryText.length > 125) issues.push({ field: 'primaryText', severity: 'warning', message: 'Primärtext über 125 Zeichen wird in vielen Platzierungen gekürzt.' });
    if (!c.headlines[0]?.trim()) issues.push({ field: 'headlines', severity: 'blocker', message: 'Überschrift fehlt.' });
    c.headlines.forEach((h, i) => h.length > 40 && issues.push({ field: `headlines.${i}`, severity: 'warning', message: `Überschrift ${i + 1} über 40 Zeichen wird gekürzt.` }));
    if (ad.format === 'meta_single_image' && ad.creativeVersionIds.length !== 1) issues.push({ field: 'creatives', severity: 'blocker', message: 'Für eine Einzelbild-Anzeige wird genau ein freigegebenes Creative benötigt.' });
  } else {
    const hs = c.headlines.filter((h) => h.trim());
    const ds = c.descriptions.filter((d) => d.trim());
    if (hs.length < 3) issues.push({ field: 'headlines', severity: 'blocker', message: 'Responsive Suchanzeigen benötigen mindestens 3 Anzeigentitel.' });
    if (hs.length > 15) issues.push({ field: 'headlines', severity: 'blocker', message: 'Höchstens 15 Anzeigentitel.' });
    hs.forEach((h, i) => h.length > 30 && issues.push({ field: `headlines.${i}`, severity: 'blocker', message: `Anzeigentitel ${i + 1} ist länger als 30 Zeichen.` }));
    if (ds.length < 2) issues.push({ field: 'descriptions', severity: 'blocker', message: 'Mindestens 2 Beschreibungen erforderlich.' });
    if (ds.length > 4) issues.push({ field: 'descriptions', severity: 'blocker', message: 'Höchstens 4 Beschreibungen.' });
    ds.forEach((d, i) => d.length > 90 && issues.push({ field: `descriptions.${i}`, severity: 'blocker', message: `Beschreibung ${i + 1} ist länger als 90 Zeichen.` }));
    if (new Set(hs.map((h) => h.toLowerCase())).size !== hs.length) issues.push({ field: 'headlines', severity: 'blocker', message: 'Anzeigentitel dürfen sich nicht wiederholen.' });
    if (!c.keywords.length) issues.push({ field: 'keywords', severity: 'blocker', message: 'Suchanzeigen benötigen Keywords.' });
    c.keywords.forEach((k) => k.text.length > 80 && issues.push({ field: 'keywords', severity: 'blocker', message: `Keyword „${k.text.slice(0, 20)}…“ ist zu lang (max. 80 Zeichen).` }));
  }
  if (ad.destination === 'external_url' || ad.destination === 'landing_page') {
    if (!ad.destinationUrl || !/^https:\/\/[^\s]+\.[^\s]+/.test(ad.destinationUrl)) issues.push({ field: 'destinationUrl', severity: 'blocker', message: 'Ziel-URL fehlt oder ist keine gültige https-Adresse.' });
  }
  if (!ad.destination) issues.push({ field: 'destination', severity: 'blocker', message: 'Ziel der Anzeige (Formular oder URL) fehlt.' });
  return issues;
}

const keywordInput = z.object({ text: z.string().trim().min(1).max(80), match: z.enum(['broad', 'phrase', 'exact']) });
const contentInput = z.object({
  headlines: z.array(z.string().trim().max(255)).max(15).default([]),
  descriptions: z.array(z.string().trim().max(255)).max(5).default([]),
  primaryText: z.string().trim().max(2200).default(''),
  cta: z.enum(CTA_OPTIONS).default('LEARN_MORE'),
  displayUrl: z.string().trim().max(60).optional(),
  keywords: z.array(keywordInput).max(50).default([]),
  negativeKeywords: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
});

async function loadAd(tx: Tx, id: string) {
  const [a] = await tx.select().from(ads).where(eq(ads.id, id));
  if (!a) throw notFound('Anzeige');
  return a;
}

/** Ziel aus dem Conversion-Weg der Kampagne ableiten (P22). */
function destinationFor(c: typeof campaigns.$inferSelect, platform: Platform): { destination: 'meta_instant_form' | 'google_lead_form' | 'external_url' | 'landing_page' | null; url: string | null } {
  const cp = c.conversionPaths[platform];
  if (!cp?.path) return { destination: null, url: null };
  if (cp.path === 'meta_instant_form') return { destination: 'meta_instant_form', url: null };
  if (cp.path === 'google_lead_form') return { destination: 'google_lead_form', url: cp.url ?? null };
  if (cp.path === 'external_website') return { destination: 'external_url', url: cp.url ?? null };
  return { destination: 'landing_page', url: cp.url ?? null };
}

export const createAdDraft = defineAction({
  name: 'ad.createDraft',
  title: 'Anzeigenentwurf anlegen',
  description: 'Legt einen plattformspezifischen Anzeigenentwurf in einer Kampagne an (Meta: Einzelbild; Google: responsive Suchanzeige). Nicht live.',
  input: z.object({
    campaignId: z.uuid(),
    platform: z.enum(PLATFORMS),
    format: z.enum(['meta_single_image', 'meta_video', 'meta_carousel', 'google_rsa', 'google_demand_gen', 'google_pmax_asset_group']).optional(),
    name: z.string().trim().min(2).max(120),
    content: contentInput.default({ headlines: [], descriptions: [], primaryText: '', cta: 'LEARN_MORE', keywords: [], negativeKeywords: [] }),
    creativeVersionIds: z.array(z.uuid()).max(10).default([]),
    destinationUrl: z.string().trim().max(500).nullable().optional(),
  }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    if (!c.platforms.includes(input.platform)) throw precondition(`${input.platform === 'meta' ? 'Meta' : 'Google'} ist für diese Kampagne nicht ausgewählt.`);
    const format = input.format ?? (input.platform === 'meta' ? 'meta_single_image' : 'google_rsa');
    if (!AD_FORMATS[input.platform].includes(format)) throw precondition('Dieses Format passt nicht zur Plattform.');
    if (input.creativeVersionIds.length) {
      const own = await ctx.tx.select({ id: creativeVersions.id }).from(creativeVersions).innerJoin(creatives, eq(creatives.id, creativeVersions.creativeId)).where(eq(creatives.campaignId, c.id));
      if (input.creativeVersionIds.some((id) => !own.some((o) => o.id === id))) throw precondition('Creatives müssen aus dieser Kampagne stammen.');
    }
    const dest = destinationFor(c, input.platform);
    const [ad] = await ctx.tx
      .insert(ads)
      .values({
        tenantId: ctx.tenantId,
        campaignId: c.id,
        platform: input.platform,
        name: input.name,
        format,
        status: 'draft',
        content: input.content as AdContent,
        creativeVersionIds: input.creativeVersionIds,
        destination: dest.destination,
        destinationUrl: input.destinationUrl ?? dest.url,
        createdBy: ctx.actor.userId,
      })
      .returning();
    return { data: { adId: ad!.id, issues: validateAd(ad!) }, summary: `Anzeigenentwurf „${ad!.name}“ angelegt (nicht veröffentlicht)`, object: { type: 'ad', id: ad!.id, linkPath: `/campaigns/${c.id}/ads?ad=${ad!.id}` } };
  },
});

export const updateAd = defineAction({
  name: 'ad.update',
  title: 'Anzeigenentwurf bearbeiten',
  description: 'Ändert einen Anzeigenentwurf. Bei bereits veröffentlichten Anzeigen entsteht eine neue Revision, die erst nach erneuter Freigabe übertragen wird.',
  input: z.object({
    adId: z.uuid(),
    expectedRevision: z.number().int().positive().optional(),
    name: z.string().trim().min(2).max(120).optional(),
    content: contentInput.partial().optional(),
    creativeVersionIds: z.array(z.uuid()).max(10).optional(),
    destinationUrl: z.string().trim().max(500).nullable().optional(),
  }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const a = await loadAd(ctx.tx, input.adId);
    if (a.status === 'archived') throw precondition('Archivierte Anzeigen können nicht bearbeitet werden.');
    if (input.expectedRevision && input.expectedRevision !== a.revision) throw conflict('Die Anzeige wurde zwischenzeitlich geändert. Bitte neu laden.');
    if (input.creativeVersionIds?.length) {
      const own = await ctx.tx.select({ id: creativeVersions.id }).from(creativeVersions).innerJoin(creatives, eq(creatives.id, creativeVersions.creativeId)).where(eq(creatives.campaignId, a.campaignId));
      if (input.creativeVersionIds.some((id) => !own.some((o) => o.id === id))) throw precondition('Creatives müssen aus dieser Kampagne stammen.');
    }
    const content = { ...a.content, ...(input.content ?? {}) } as AdContent;
    const [u] = await ctx.tx
      .update(ads)
      .set({
        ...(input.name ? { name: input.name } : {}),
        content,
        ...(input.creativeVersionIds ? { creativeVersionIds: input.creativeVersionIds } : {}),
        ...(input.destinationUrl !== undefined ? { destinationUrl: input.destinationUrl } : {}),
        revision: a.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(ads.id, a.id))
      .returning();
    const live = a.publishedRevision !== null;
    return {
      data: { adId: a.id, revision: u!.revision, issues: validateAd(u!) },
      summary: live ? `Neue Version von „${u!.name}“ gespeichert – wird erst nach erneuter Freigabe übertragen` : `Anzeigenentwurf „${u!.name}“ gespeichert`,
      object: { type: 'ad', id: a.id, linkPath: `/campaigns/${a.campaignId}/ads?ad=${a.id}` },
    };
  },
});

export const archiveAd = defineAction({
  name: 'ad.archive',
  title: 'Anzeige archivieren',
  description: 'Archiviert einen Anzeigenentwurf. Bereits veröffentlichte Anzeigen müssen zuerst pausiert werden; Historie und externe IDs bleiben erhalten.',
  input: z.object({ adId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const a = await loadAd(ctx.tx, input.adId);
    if (['active', 'in_review', 'submitting'].includes(a.status)) throw precondition('Diese Anzeige läuft bzw. wird geprüft. Pausiere sie zuerst.');
    await ctx.tx.update(ads).set({ status: 'archived', archivedAt: new Date(), updatedAt: new Date() }).where(eq(ads.id, a.id));
    return { data: { adId: a.id }, summary: `Anzeige „${a.name}“ archiviert` };
  },
});

export const duplicateAd = defineAction({
  name: 'ad.duplicate',
  title: 'Anzeige duplizieren',
  description: 'Erstellt eine Kopie als neuen Entwurf (ohne externe IDs).',
  input: z.object({ adId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const a = await loadAd(ctx.tx, input.adId);
    const [copy] = await ctx.tx
      .insert(ads)
      .values({ tenantId: ctx.tenantId, campaignId: a.campaignId, platform: a.platform, name: `${a.name} (Kopie)`.slice(0, 120), format: a.format, status: 'draft', content: a.content, creativeVersionIds: a.creativeVersionIds, destination: a.destination, destinationUrl: a.destinationUrl, targeting: a.targeting, createdBy: ctx.actor.userId })
      .returning();
    return { data: { adId: copy!.id }, summary: `Kopie „${copy!.name}“ als Entwurf angelegt`, object: { type: 'ad', id: copy!.id, linkPath: `/campaigns/${a.campaignId}/ads?ad=${copy!.id}` } };
  },
});

/**
 * Anzeigenentwürfe aus der übernommenen Strategie ableiten (P19, P21) – deterministisch, ohne
 * erfundene Aussagen: Botschaften werden plattformgerecht gekürzt und zugeordnet.
 */
export const deriveAdsFromStrategy = defineAction({
  name: 'ad.deriveFromStrategy',
  title: 'Anzeigenentwürfe aus Strategie ableiten',
  description: 'Erstellt je ausgewählter Plattform einen Anzeigenentwurf aus den Botschaften der übernommenen Strategie (Meta: Einzelbild, Google: responsive Suchanzeige). Inhalte bitte prüfen.',
  input: z.object({ campaignId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [s] = await ctx.tx.select().from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, c.id), eq(campaignStrategies.status, 'accepted'))).orderBy(desc(campaignStrategies.version)).limit(1);
    if (!s) throw precondition('Bitte zuerst eine Strategie übernehmen.');
    const msgs = s.content.messages;
    const created: string[] = [];
    const cut = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
    const firstCreative = await ctx.tx
      .select({ versionId: creatives.currentVersionId })
      .from(creatives)
      .where(and(eq(creatives.campaignId, c.id), ne(creatives.status, 'archived')))
      .orderBy(asc(creatives.createdAt))
      .limit(1);
    for (const platform of c.platforms) {
      const dest = destinationFor(c, platform);
      const content: AdContent =
        platform === 'meta'
          ? { headlines: [cut(msgs[0]?.headline ?? '', 40)], descriptions: [], primaryText: msgs[0]?.text ?? '', cta: dest.destination === 'meta_instant_form' ? 'SIGN_UP' : 'LEARN_MORE', keywords: [], negativeKeywords: [] }
          : {
              headlines: [...new Set(msgs.flatMap((m) => [m.headline, m.angle]).map((h) => cut(h.trim(), 30)).filter(Boolean))].slice(0, 15),
              descriptions: [...new Set(msgs.map((m) => cut(m.text.trim(), 90)).filter(Boolean))].slice(0, 4),
              primaryText: '',
              cta: 'LEARN_MORE',
              keywords: [],
              negativeKeywords: [],
            };
      const [ad] = await ctx.tx
        .insert(ads)
        .values({
          tenantId: ctx.tenantId,
          campaignId: c.id,
          platform,
          name: `${platform === 'meta' ? 'Meta' : 'Google'} · ${msgs[0]?.angle ?? 'Anzeige'}`.slice(0, 120),
          format: platform === 'meta' ? 'meta_single_image' : 'google_rsa',
          status: 'draft',
          content,
          creativeVersionIds: platform === 'meta' && firstCreative[0]?.versionId ? [firstCreative[0].versionId] : [],
          destination: dest.destination,
          destinationUrl: dest.url,
          createdBy: ctx.actor.userId,
        })
        .returning({ id: ads.id });
      created.push(ad!.id);
    }
    return { data: { adIds: created }, summary: `${created.length} Anzeigenentwurf/-entwürfe aus Strategie v${s.version} abgeleitet – bitte Texte, Keywords und Creatives prüfen`, object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}/ads` } };
  },
});

// ---------------------------------------------------------------- Natives Leadformular (P22, F-Modul)

export const NATIVE_FORM_FIELDS = ['full_name', 'email', 'phone', 'company', 'job_title', 'city'] as const;

export const saveNativeForm = defineAction({
  name: 'form.saveNative',
  title: 'Natives Leadformular speichern',
  description: 'Speichert das Leadformular, das bei Meta (Sofortformular) bzw. Google (Lead-Formular-Asset) angelegt wird: Kontaktfelder, bis zu drei Qualifizierungsfragen, Datenschutz-URL.',
  input: z.object({
    campaignId: z.uuid(),
    headline: z.string().trim().min(2).max(60),
    intro: z.string().trim().max(300).default(''),
    contactFields: z.array(z.enum(NATIVE_FORM_FIELDS)).min(1).max(6),
    questions: z.array(z.object({ label: z.string().trim().min(2).max(120), options: z.array(z.string().trim().min(1).max(60)).max(6).default([]) })).max(3).default([]),
    privacyUrl: z.string().trim().regex(/^https:\/\/\S+\.\S+/, 'Bitte eine gültige https-Adresse angeben.'),
    thankYou: z.string().trim().max(200).default('Danke! Wir melden uns in Kürze.'),
  }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    if (!input.contactFields.includes('email') && !input.contactFields.includes('phone')) throw precondition('Mindestens E-Mail oder Telefon muss abgefragt werden.');
    const definition: FormDefinition = {
      steps: [
        { id: 'intro', kind: 'intro', title: input.headline, description: input.intro, questions: [] },
        {
          id: 'questions',
          kind: 'questions',
          title: 'Fragen',
          questions: input.questions.map((q, i) => ({ id: `q${i + 1}`, type: q.options.length ? 'single_choice' : 'short_text', label: q.label, required: true, key: `q${i + 1}`, options: q.options.map((o, j) => ({ id: `q${i + 1}o${j + 1}`, label: o, points: 0 })) })),
        },
        {
          id: 'contact',
          kind: 'contact',
          title: 'Kontaktdaten',
          questions: input.contactFields.map((f) => ({ id: f, type: 'contact', label: f, required: f === 'email' || f === 'phone' || f === 'full_name', key: f, contactField: f, options: [] })),
        },
        { id: 'end', kind: 'end', title: input.thankYou, questions: [] },
      ],
      rules: [],
      scoring: { qualifiedThreshold: 0, maxScore: 0 },
      endings: [{ key: 'default', title: input.thankYou, text: '' }],
      design: { primaryColor: '#ff7900', fontFamily: 'Inter', theme: 'light' },
      settings: { language: 'de', privacyUrl: input.privacyUrl, consentText: '', whatsappOptInText: '', whatsappOptInEnabled: false },
    };
    const [existing] = await ctx.tx.select().from(forms).where(and(eq(forms.campaignId, c.id), eq(forms.channel, 'native'), ne(forms.status, 'archived'))).limit(1);
    if (existing) {
      await ctx.tx.update(forms).set({ draft: definition, revision: existing.revision + 1, updatedAt: new Date() }).where(eq(forms.id, existing.id));
      return { data: { formId: existing.id }, summary: 'Leadformular gespeichert', object: { type: 'form', id: existing.id, linkPath: `/campaigns/${c.id}/ads` } };
    }
    const [f] = await ctx.tx.insert(forms).values({ tenantId: ctx.tenantId, campaignId: c.id, name: input.headline, type: 'contact', channel: 'native', status: 'draft', draft: definition, createdBy: ctx.actor.userId }).returning({ id: forms.id });
    return { data: { formId: f!.id }, summary: 'Leadformular angelegt', object: { type: 'form', id: f!.id, linkPath: `/campaigns/${c.id}/ads` } };
  },
});

export async function nativeFormFor(tx: Tx, campaignId: string) {
  const [f] = await tx.select().from(forms).where(and(eq(forms.campaignId, campaignId), eq(forms.channel, 'native'), ne(forms.status, 'archived'))).limit(1);
  return f ?? null;
}

export const adActions = [createAdDraft, updateAd, archiveAd, duplicateAd, deriveAdsFromStrategy, saveNativeForm];
