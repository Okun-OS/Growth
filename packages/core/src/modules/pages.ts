/**
 * KI-Landingpage-Builder (L01–L40): Entwurf je Seite, Versionen (Sicherungen und Veröffentlichungen),
 * Startprüfung, KI-Entwurf aus Strategie/Profil, stabile URL /p/<firma>/<seite>, eingebettete
 * OKUN-Formulare (keine doppelte Datenhaltung, L25), anonyme Funnel-Ereignisse (L33, L36).
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  assets,
  brandProfiles,
  campaignStrategies,
  campaigns,
  companyProfiles,
  formPublications,
  forms,
  funnelEvents,
  integrationConnections,
  landingPageVersions,
  landingPages,
  leads,
  offers,
  tenants,
  withTenant,
  type PageDocument,
  type Tx,
} from '@okun/db';
import { PAGE_ICONS, PLATFORMS, REWRITABLE_SECTION_KINDS, SECTION_LABEL, applyRewrite, defaultPageDocument, newSection, pageAssetIds, pageFormIds, pageSlugify, rewritableTexts, validatePage, type PageCheckContext, type PageSection, type Platform } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { AppError, conflict, notFound, precondition } from '../errors.js';
import type { CoreDeps } from '../deps.js';
import { aiJson } from '../ai/gateway.js';
import { publicTrackingFor } from './tracking.js';
import { previewToken } from './forms.js';
import { roleSystemPrompt } from './ai-profiles.js';
import { campaignAdId, funnelSegments } from './funnel-segments.js';

// ---------------------------------------------------------------- Schema (nur validierte Komponenten, L40)

const sid = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const t = (max: number) => z.string().max(max);
const cta = z.discriminatedUnion('type', [z.object({ type: z.literal('form') }), z.object({ type: z.literal('scroll'), target: sid }), z.object({ type: z.literal('link'), url: t(500) })]);
const base = { id: sid, hidden: z.object({ desktop: z.boolean().optional(), mobile: z.boolean().optional() }).optional(), background: z.enum(['default', 'alt', 'primary', 'dark']).optional() };
const sectionSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('hero'), props: z.object({ eyebrow: t(80), headline: t(140), highlight: t(80), subline: t(400), bullets: z.array(t(120)).max(6), ctaLabel: t(40), cta, imageAssetId: z.uuid().optional(), imageAlt: t(200), layout: z.enum(['split', 'centered', 'background']) }) }),
  z.object({ ...base, kind: z.literal('benefits'), props: z.object({ title: t(120), subtitle: t(300), items: z.array(z.object({ icon: z.enum(PAGE_ICONS), title: t(80), text: t(300) })).max(9) }) }),
  z.object({ ...base, kind: z.literal('process'), props: z.object({ title: t(120), subtitle: t(300), steps: z.array(z.object({ title: t(80), text: t(300) })).max(6) }) }),
  z.object({ ...base, kind: z.literal('testimonials'), props: z.object({ title: t(120), items: z.array(z.object({ quote: t(500), author: t(120), role: t(120), source: t(300), confirmed: z.boolean() })).max(9) }) }),
  z.object({ ...base, kind: z.literal('faq'), props: z.object({ title: t(120), items: z.array(z.object({ q: t(200), a: t(1500) })).max(15) }) }),
  z.object({ ...base, kind: z.literal('cta'), props: z.object({ headline: t(140), text: t(400), ctaLabel: t(40), cta }) }),
  z.object({ ...base, kind: z.literal('form'), props: z.object({ title: t(120), text: t(400), formId: z.uuid().nullable() }) }),
  z.object({ ...base, kind: z.literal('text'), props: z.object({ title: t(140), body: t(5000), align: z.enum(['left', 'center']) }) }),
  z.object({ ...base, kind: z.literal('image'), props: z.object({ assetId: z.uuid().optional(), alt: t(200), caption: t(200), width: z.enum(['contained', 'full']) }) }),
  z.object({ ...base, kind: z.literal('video'), props: z.object({ provider: z.enum(['youtube', 'vimeo']), videoId: z.string().max(20).regex(/^[A-Za-z0-9_-]*$/), title: t(120) }) }),
  z.object({ ...base, kind: z.literal('countdown'), props: z.object({ title: t(120), endsAt: t(40), hideWhenEnded: z.boolean() }) }),
  z.object({ ...base, kind: z.literal('booking'), props: z.object({ title: t(120), text: t(400) }) }),
  z.object({ ...base, kind: z.literal('divider'), props: z.object({}).strict() }),
  z.object({ ...base, kind: z.literal('spacer'), props: z.object({ size: z.enum(['sm', 'md', 'lg']) }) }),
  z.object({ ...base, kind: z.literal('footer'), props: z.object({ text: t(300) }) }),
]);
export const pageDocumentSchema = z.object({
  sections: z.array(sectionSchema).max(40),
  theme: z.object({ primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/), background: z.enum(['dark', 'light']), fontFamily: t(60), radius: z.number().int().min(0).max(28), logoAssetId: z.uuid().optional() }),
  meta: z.object({ title: t(70), description: t(160), indexable: z.boolean(), language: t(5) }),
  legal: z.object({ imprintUrl: t(500), privacyUrl: t(500) }),
  tracking: z.object({ metaPixelId: z.string().max(30).regex(/^\d*$/).optional(), googleTagId: z.string().max(30).regex(/^[A-Z0-9-]*$/).optional(), consentRequired: z.boolean() }),
});

// ---------------------------------------------------------------- Hilfen

async function tenantSlug(tx: Tx) {
  const [tn] = await tx.select({ slug: tenants.slug }).from(tenants).limit(1);
  return tn?.slug ?? '';
}

export function pageUrl(deps: CoreDeps, tenant: string, slug: string) {
  return `${deps.config.PAGES_BASE_URL.replace(/\/$/, '')}/${tenant}/${slug}`;
}

async function loadPage(tx: Tx, pageId: string) {
  const [p] = await tx.select().from(landingPages).where(eq(landingPages.id, pageId));
  if (!p) throw notFound('Seite');
  return p;
}

async function uniqueSlug(tx: Tx, wanted: string, exceptId?: string) {
  const base = pageSlugify(wanted);
  for (let i = 1; i < 200; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const [hit] = await tx.select({ id: landingPages.id }).from(landingPages).where(and(eq(landingPages.slug, slug), exceptId ? ne(landingPages.id, exceptId) : undefined));
    if (!hit) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Bilder müssen dem Mandanten gehören und Rasterbilder sein (keine SVG auf öffentlichen Seiten). */
async function assertOwnPageAssets(tx: Tx, doc: PageDocument) {
  const ids = pageAssetIds(doc);
  if (!ids.length) return;
  const own = await tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, ids));
  if (own.length !== ids.length) throw precondition('Ein Bild der Seite ist nicht (mehr) verfügbar. Bitte wähle es erneut aus.');
  if (own.some((a) => !a.mime.startsWith('image/') || a.mime === 'image/svg+xml')) throw precondition('Auf Seiten sind nur Rasterbilder (PNG, JPG, WebP) erlaubt.');
}

/** Startprüfungs-Kontext: Formulare der Kampagne (Webformulare) und echter Kalender. */
export async function pageCheckContext(tx: Tx, campaignId: string): Promise<PageCheckContext> {
  const rows = await tx.select({ id: forms.id, name: forms.name, status: forms.status }).from(forms).where(and(eq(forms.campaignId, campaignId), eq(forms.channel, 'web'), ne(forms.status, 'archived')));
  const [cal] = await tx
    .select({ id: integrationConnections.id })
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, ['google_calendar', 'microsoft_calendar', 'calcom']), eq(integrationConnections.status, 'connected'), eq(integrationConnections.mode, 'live')))
    .limit(1);
  return { forms: Object.fromEntries(rows.map((r) => [r.id, { name: r.name, live: r.status === 'ready' }])), calendarConnected: Boolean(cal) };
}

async function snapshot(tx: Tx, tenantId: string, page: typeof landingPages.$inferSelect, note: string, userId: string | null) {
  const versionNo = page.latestVersionNo + 1;
  await tx.insert(landingPageVersions).values({ tenantId, pageId: page.id, versionNo, document: page.draft, note, createdBy: userId });
  await tx.update(landingPages).set({ latestVersionNo: versionNo }).where(eq(landingPages.id, page.id));
  return versionNo;
}

// ---------------------------------------------------------------- Aktionen

export const createPage = defineAction({
  name: 'page.create',
  title: 'Seite anlegen',
  description: 'Legt eine Landingpage, Quiz-, Termin- oder Danke-Seite in einer Kampagne an (Entwurf mit Grundgerüst). Stabile Adresse aus dem Namen.',
  input: z.object({ campaignId: z.uuid(), pageType: z.enum(['landing', 'quiz', 'appointment', 'thank_you']), name: z.string().trim().min(2).max(120) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [brand] = await ctx.tx.select().from(brandProfiles).limit(1);
    const logos = brand?.logoAssetIds.length ? await ctx.tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, brand.logoAssetIds)) : [];
    const logo = brand?.logoAssetIds.find((id) => logos.some((l) => l.id === id && l.mime.startsWith('image/') && l.mime !== 'image/svg+xml'));
    // Rechtliche Links nicht erfinden: zuletzt im Unternehmen verwendete Angaben übernehmen
    const [prev] = await ctx.tx.select({ legal: sql<{ imprintUrl: string; privacyUrl: string }>`${landingPages.draft}->'legal'` }).from(landingPages).orderBy(desc(landingPages.updatedAt)).limit(1);
    const [prevForm] = await ctx.tx.select({ url: sql<string>`${forms.draft}->'settings'->>'privacyUrl'` }).from(forms).where(sql`coalesce(${forms.draft}->'settings'->>'privacyUrl', '') <> ''`).orderBy(desc(forms.updatedAt)).limit(1);
    const doc = defaultPageDocument({ title: input.name, pageType: input.pageType, primaryColor: brand?.colors.find((x) => x.role === 'primary')?.hex, logoAssetId: logo, imprintUrl: prev?.legal?.imprintUrl ?? '', privacyUrl: prev?.legal?.privacyUrl || prevForm?.url || '' });
    // Vorhandenes veröffentlichtes Webformular der Kampagne verknüpfen (L25)
    const [liveForm] = await ctx.tx.select({ id: forms.id }).from(forms).where(and(eq(forms.campaignId, c.id), eq(forms.channel, 'web'), eq(forms.status, 'ready'))).orderBy(desc(forms.updatedAt)).limit(1);
    if (liveForm) for (const s of doc.sections) if (s.kind === 'form') s.props.formId = liveForm.id;
    const slug = await uniqueSlug(ctx.tx, input.name);
    const [p] = await ctx.tx.insert(landingPages).values({ tenantId: ctx.tenantId, campaignId: c.id, name: input.name, pageType: input.pageType, slug, status: 'draft', draft: doc, linkedFormId: liveForm?.id ?? null, createdBy: ctx.actor.userId }).returning({ id: landingPages.id });
    return { data: { pageId: p!.id, slug }, summary: `Seite „${input.name}“ als Entwurf angelegt`, object: { type: 'landing_page', id: p!.id, linkPath: `/campaigns/${c.id}/pages/${p!.id}` } };
  },
});

export const savePage = defineAction({
  name: 'page.save',
  title: 'Seite speichern',
  description: 'Speichert Abschnitte, Inhalte, Design, SEO, Rechtstexte-Links und Einstellungen des Seitenentwurfs. Die Live-Version bleibt unverändert.',
  input: z.object({ pageId: z.uuid(), expectedRevision: z.number().int().positive().optional(), name: z.string().trim().min(2).max(120).optional(), pageType: z.enum(['landing', 'quiz', 'appointment', 'thank_you']).optional(), document: pageDocumentSchema }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    if (p.status === 'archived') throw precondition('Archivierte Seiten können nicht bearbeitet werden.');
    if (input.expectedRevision && input.expectedRevision !== p.revision) throw conflict('Die Seite wurde zwischenzeitlich geändert. Bitte lade sie neu.');
    const doc = input.document as PageDocument;
    if (new Set(doc.sections.map((s) => s.id)).size !== doc.sections.length) throw new AppError('validation', 'Abschnitts-IDs sind nicht eindeutig.');
    await assertOwnPageAssets(ctx.tx, doc);
    const formIds = pageFormIds(doc);
    if (formIds.length) {
      const own = await ctx.tx.select({ id: forms.id }).from(forms).where(and(inArray(forms.id, formIds), eq(forms.campaignId, p.campaignId), eq(forms.channel, 'web')));
      if (own.length !== formIds.length) throw precondition('Eingebettete Formulare müssen Webformulare dieser Kampagne sein.');
    }
    const [u] = await ctx.tx
      .update(landingPages)
      .set({ draft: doc, name: input.name ?? p.name, pageType: input.pageType ?? p.pageType, linkedFormId: formIds[0] ?? null, revision: p.revision + 1, updatedAt: new Date() })
      .where(eq(landingPages.id, p.id))
      .returning({ revision: landingPages.revision });
    const issues = validatePage(doc, await pageCheckContext(ctx.tx, p.campaignId));
    return { data: { pageId: p.id, revision: u!.revision, issues }, summary: `Seite „${input.name ?? p.name}“ gespeichert`, object: { type: 'landing_page', id: p.id, linkPath: `/campaigns/${p.campaignId}/pages/${p.id}` } };
  },
});

export const publishPage = defineAction({
  name: 'page.publish',
  title: 'Seite online veröffentlichen',
  description: 'Veröffentlicht den aktuellen Entwurf als neue Version unter der stabilen Adresse – nur ohne Blocker der Startprüfung. Getrennt von Anzeigenfreigabe, keine Werbeausgaben.',
  input: z.object({ pageId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    if (p.status === 'archived') throw precondition('Archivierte Seiten können nicht veröffentlicht werden.');
    const issues = validatePage(p.draft, await pageCheckContext(ctx.tx, p.campaignId));
    const blockers = issues.filter((i) => i.severity === 'blocker');
    if (blockers.length) throw precondition(`Veröffentlichung nicht möglich: ${blockers.map((b) => b.message).join(' · ')}`, { issues: blockers });
    await assertOwnPageAssets(ctx.tx, p.draft);
    const versionNo = p.latestVersionNo + 1;
    const [v] = await ctx.tx
      .insert(landingPageVersions)
      .values({ tenantId: ctx.tenantId, pageId: p.id, versionNo, document: p.draft, note: `Veröffentlicht aus Entwurfsstand ${p.revision}`, createdBy: ctx.actor.userId, publishedAt: new Date() })
      .returning({ id: landingPageVersions.id });
    await ctx.tx.update(landingPages).set({ status: 'published', publishedVersionId: v!.id, latestVersionNo: versionNo, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    const url = pageUrl(ctx.deps, await tenantSlug(ctx.tx), p.slug);
    return { data: { pageId: p.id, versionNo, url }, summary: `„${p.name}“ ist online (Version ${versionNo})`, object: { type: 'landing_page', id: p.id, linkPath: `/campaigns/${p.campaignId}/pages/${p.id}` } };
  },
});

export const unpublishPage = defineAction({
  name: 'page.unpublish',
  title: 'Seite offline nehmen',
  description: 'Nimmt die öffentliche Seite offline (die Adresse bleibt reserviert). Versionen bleiben erhalten.',
  input: z.object({ pageId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    await ctx.tx.update(landingPages).set({ status: 'unpublished', publishedVersionId: null, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return { data: { pageId: p.id }, summary: `„${p.name}“ ist offline` };
  },
});

export const rollbackPage = defineAction({
  name: 'page.rollback',
  title: 'Auf frühere Version zurücksetzen',
  description: 'Setzt die Live-Seite auf eine frühere veröffentlichte Version zurück (Rollback, L32). Der Entwurf bleibt unverändert.',
  input: z.object({ pageId: z.uuid(), versionId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const [v] = await ctx.tx.select().from(landingPageVersions).where(and(eq(landingPageVersions.id, input.versionId), eq(landingPageVersions.pageId, p.id), isNotNull(landingPageVersions.publishedAt)));
    if (!v) throw precondition('Nur bereits veröffentlichte Versionen können wieder live geschaltet werden.');
    await ctx.tx.update(landingPages).set({ status: 'published', publishedVersionId: v.id, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return { data: { pageId: p.id, versionNo: v.versionNo }, summary: `Live-Seite auf Version ${v.versionNo} zurückgesetzt` };
  },
});

export const restorePageVersion = defineAction({
  name: 'page.restoreVersion',
  title: 'Version als Entwurf wiederherstellen',
  description: 'Übernimmt eine frühere Version oder Sicherung als aktuellen Entwurf (L27). Die Live-Seite ändert sich erst bei erneuter Veröffentlichung.',
  input: z.object({ pageId: z.uuid(), versionId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const [v] = await ctx.tx.select().from(landingPageVersions).where(and(eq(landingPageVersions.id, input.versionId), eq(landingPageVersions.pageId, p.id)));
    if (!v) throw notFound('Version');
    await snapshot(ctx.tx, ctx.tenantId, p, 'Sicherung vor Wiederherstellung', ctx.actor.userId);
    await ctx.tx.update(landingPages).set({ draft: v.document, revision: p.revision + 1, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return { data: { pageId: p.id, revision: p.revision + 1 }, summary: `Version ${v.versionNo} als Entwurf wiederhergestellt` };
  },
});

export const duplicatePage = defineAction({
  name: 'page.duplicate',
  title: 'Seite duplizieren',
  description: 'Kopiert den Entwurf als neue Seite derselben Kampagne (neue Adresse).',
  input: z.object({ pageId: z.uuid() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const name = `${p.name} (Kopie)`.slice(0, 120);
    const slug = await uniqueSlug(ctx.tx, `${p.slug}-kopie`);
    const [copy] = await ctx.tx.insert(landingPages).values({ tenantId: ctx.tenantId, campaignId: p.campaignId, name, pageType: p.pageType, slug, status: 'draft', draft: p.draft, linkedFormId: p.linkedFormId, createdBy: ctx.actor.userId }).returning({ id: landingPages.id });
    return { data: { pageId: copy!.id }, summary: `Kopie „${name}“ angelegt`, object: { type: 'landing_page', id: copy!.id, linkPath: `/campaigns/${p.campaignId}/pages/${copy!.id}` } };
  },
});

export const renamePage = defineAction({
  name: 'page.rename',
  title: 'Seite umbenennen / Adresse festlegen',
  description: 'Ändert den Namen; die Adresse (Slug) nur, solange die Seite nie veröffentlicht war – danach bleibt die URL stabil (L31).',
  input: z.object({ pageId: z.uuid(), name: z.string().trim().min(2).max(120).optional(), slug: z.string().trim().min(2).max(60).optional() }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    let slug = p.slug;
    if (input.slug && pageSlugify(input.slug) !== p.slug) {
      const everPublished = (await ctx.tx.select({ id: landingPageVersions.id }).from(landingPageVersions).where(and(eq(landingPageVersions.pageId, p.id), isNotNull(landingPageVersions.publishedAt))).limit(1)).length > 0;
      if (everPublished) throw precondition('Die Adresse einer bereits veröffentlichten Seite bleibt stabil, damit Anzeigen und Links weiter funktionieren.');
      slug = await uniqueSlug(ctx.tx, input.slug, p.id);
    }
    await ctx.tx.update(landingPages).set({ name: input.name ?? p.name, slug, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return { data: { pageId: p.id, slug }, summary: `Seite gespeichert (Adresse: /${slug})` };
  },
});

export const archivePage = defineAction({
  name: 'page.archive',
  title: 'Seite archivieren',
  description: 'Nimmt die Seite offline und archiviert sie; nie veröffentlichte, ungenutzte Entwürfe werden gelöscht (deleteIfUnused).',
  input: z.object({ pageId: z.uuid(), deleteIfUnused: z.boolean().default(false) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const published = (await ctx.tx.select({ id: landingPageVersions.id }).from(landingPageVersions).where(and(eq(landingPageVersions.pageId, p.id), isNotNull(landingPageVersions.publishedAt))).limit(1)).length > 0;
    if (input.deleteIfUnused && !published) {
      const [used] = await ctx.tx.select({ id: leads.id }).from(leads).where(eq(leads.pageId, p.id)).limit(1);
      if (!used) {
        await ctx.tx.delete(funnelEvents).where(eq(funnelEvents.pageId, p.id));
        await ctx.tx.delete(landingPageVersions).where(eq(landingPageVersions.pageId, p.id));
        await ctx.tx.delete(landingPages).where(eq(landingPages.id, p.id));
        return { data: { pageId: p.id, deleted: true }, summary: `Ungenutzter Entwurf „${p.name}“ gelöscht` };
      }
    }
    await ctx.tx.update(landingPages).set({ status: 'archived', publishedVersionId: null, archivedAt: new Date(), updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return { data: { pageId: p.id, deleted: false }, summary: `„${p.name}“ archiviert` };
  },
});

/** L38: veröffentlichte Seite als Ziel der Anzeigen; Live-Anzeigen nur als geändert markiert (Freigabe nötig). */
export const usePageAsDestination = defineAction({
  name: 'page.useAsDestination',
  title: 'Seite als Anzeigenziel verwenden',
  description: 'Setzt die veröffentlichte Seite als Conversion-Ziel der gewählten Plattformen und als Ziel-URL der zugehörigen Anzeigen (Live-Anzeigen erst nach Freigabe).',
  input: z.object({ pageId: z.uuid(), platforms: z.array(z.enum(PLATFORMS)).min(1).max(2) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    if (p.status !== 'published' || !p.publishedVersionId) throw precondition('Bitte veröffentliche die Seite zuerst – erst dann gibt es eine erreichbare Adresse.');
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, p.campaignId));
    if (!c) throw notFound('Kampagne');
    const url = pageUrl(ctx.deps, await tenantSlug(ctx.tx), p.slug);
    const next = { ...c.conversionPaths };
    let changedAds = 0;
    let liveAds = 0;
    for (const pl of input.platforms as Platform[]) {
      if (!c.platforms.includes(pl)) throw precondition(`${pl === 'meta' ? 'Meta' : 'Google'} ist für diese Kampagne nicht ausgewählt.`);
      next[pl] = { ...next[pl], path: 'okun_landing_page', ref: p.id, url };
      const list = await ctx.tx.select().from(ads).where(and(eq(ads.campaignId, c.id), eq(ads.platform, pl), ne(ads.status, 'archived')));
      for (const a of list) {
        if (a.destinationUrl === url && a.destination === 'landing_page') continue;
        await ctx.tx.update(ads).set({ destination: 'landing_page', destinationUrl: url, revision: a.revision + 1, updatedAt: new Date() }).where(eq(ads.id, a.id));
        changedAds++;
        if (a.publishedRevision) liveAds++;
      }
    }
    await ctx.tx.update(campaigns).set({ conversionPaths: next, revision: c.revision + 1, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
    return {
      data: { url, changedAds, liveAds },
      summary: `„${p.name}“ ist Ziel für ${input.platforms.map((x) => (x === 'meta' ? 'Meta' : 'Google')).join(' und ')} (${changedAds} Anzeige(n) angepasst)${liveAds ? ` – ${liveAds} Live-Anzeige(n) erst nach deiner Freigabe im Anzeigenmanager` : ''}.`,
      object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}/ads` },
    };
  },
});

// ---------------------------------------------------------------- KI-Entwurf (L01, L13, L15)

export const aiPageSchema = z.object({
  headline: z.string().max(140),
  highlight: z.string().max(80),
  subline: z.string().max(400),
  bullets: z.array(z.string().max(120)).max(4),
  benefits: z.array(z.object({ icon: z.enum(PAGE_ICONS), title: z.string().max(80), text: z.string().max(300) })).max(6),
  steps: z.array(z.object({ title: z.string().max(80), text: z.string().max(300) })).max(5),
  faq: z.array(z.object({ q: z.string().max(200), a: z.string().max(800) })).max(6),
  ctaLabel: z.string().max(40),
  ctaHeadline: z.string().max(140),
  metaTitle: z.string().max(70),
  metaDescription: z.string().max(160),
  openPoints: z.array(z.string().max(300)).max(6),
});

export const generatePage = defineAction({
  name: 'page.generate',
  title: 'Seite mit KI erstellen',
  description:
    'Erstellt aus Kampagnenstrategie, Angebot, Zielgruppe und Unternehmensprofil einen editierbaren Seitenentwurf (Hero, Vorteile, Ablauf, Formular, FAQ, CTA). Keine erfundenen Referenzen, Zahlen oder Garantien. Der vorherige Entwurf wird als Version gesichert.',
  input: z.object({ pageId: z.uuid(), guidance: z.string().trim().max(1000).optional() }),
  permission: 'campaign:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, p.campaignId));
    const [strategy] = await ctx.tx.select({ content: campaignStrategies.content }).from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, p.campaignId), eq(campaignStrategies.status, 'accepted'))).limit(1);
    const [company] = await ctx.tx.select({ name: companyProfiles.legalName, industry: companyProfiles.industry, description: companyProfiles.description }).from(companyProfiles).limit(1);
    const [offer] = c?.offerId
      ? await ctx.tx.select({ name: offers.name, description: offers.description, benefits: offers.benefits, sellingPoints: offers.sellingPoints, priceText: offers.priceText, audience: offers.targetAudienceText }).from(offers).where(eq(offers.id, c.offerId))
      : [];
    const res = await aiJson<z.infer<typeof aiPageSchema>>(ctx.deps, { tenantId: ctx.tenantId, campaignId: p.campaignId, actionName: 'page.generate' }, 'copy', {
      schemaName: 'landing_page',
      schema: z.toJSONSchema(aiPageSchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: await roleSystemPrompt(
        ctx.tx,
        'creative',
        'Du schreibst Landingpage-Texte für kleine und mittlere Unternehmen (Deutsch, Du-Ansprache, klar und konkret). Erfinde keine Kundenstimmen, Kundenzahlen, Auszeichnungen, Prozentwerte oder Garantien. Wenn Belege fehlen, formuliere neutral und nenne in openPoints, was der Nutzer ergänzen oder prüfen muss. Kurze Überschriften, konkreter Nutzen, ein klarer Call-to-Action.'
      ),
      instructions: `Erstelle den Seitenentwurf (Seitentyp: ${p.pageType}).${input.guidance ? ` Vorgaben des Nutzers: ${input.guidance}` : ''}`,
      input: {
        campaign: c ? { name: c.name, goal: c.goalType, audience: c.audience } : null,
        offer: offer ?? null,
        company: company ?? null,
        strategy: strategy?.content ? { positioning: strategy.content.positioning, messages: strategy.content.messages.slice(0, 4), leadOffer: strategy.content.leadOffer } : null,
      },
      maxTokens: 3500,
    });
    const g = aiPageSchema.parse(res.data);
    await snapshot(ctx.tx, ctx.tenantId, p, 'Sicherung vor KI-Erstellung', ctx.actor.userId);
    const doc = structuredClone(p.draft);
    const keepForm = doc.sections.find((s) => s.kind === 'form');
    const keepFooter = doc.sections.find((s) => s.kind === 'footer');
    const testimonials = doc.sections.filter((s) => s.kind === 'testimonials');
    const hero = newSection('hero') as Extract<PageSection, { kind: 'hero' }>;
    const old = doc.sections.find((s) => s.kind === 'hero') as Extract<PageSection, { kind: 'hero' }> | undefined;
    hero.props = { ...hero.props, headline: g.headline, highlight: g.highlight, subline: g.subline, bullets: g.bullets, ctaLabel: g.ctaLabel || 'Jetzt anfragen', imageAssetId: old?.props.imageAssetId, imageAlt: old?.props.imageAlt ?? '', layout: old?.props.layout ?? 'split' };
    const sections: PageSection[] = [hero];
    if (g.benefits.length) sections.push({ ...(newSection('benefits') as Extract<PageSection, { kind: 'benefits' }>), props: { title: 'Deine Vorteile', subtitle: '', items: g.benefits } });
    if (g.steps.length) sections.push({ ...(newSection('process') as Extract<PageSection, { kind: 'process' }>), props: { title: 'So läuft es ab', subtitle: '', steps: g.steps } });
    sections.push(...testimonials); // echte Referenzen bleiben erhalten, KI erzeugt keine
    sections.push(keepForm ?? newSection('form'));
    if (g.faq.length) sections.push({ ...(newSection('faq') as Extract<PageSection, { kind: 'faq' }>), props: { title: 'Häufige Fragen', items: g.faq } });
    sections.push({ ...(newSection('cta') as Extract<PageSection, { kind: 'cta' }>), props: { headline: g.ctaHeadline || 'Bereit für den nächsten Schritt?', text: '', ctaLabel: g.ctaLabel || 'Jetzt anfragen', cta: { type: 'form' } } });
    sections.push(keepFooter ?? newSection('footer'));
    doc.sections = sections;
    doc.meta = { ...doc.meta, title: g.metaTitle || doc.meta.title, description: g.metaDescription };
    await ctx.tx.update(landingPages).set({ draft: doc, revision: p.revision + 1, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return {
      data: { pageId: p.id, revision: p.revision + 1, openPoints: g.openPoints, isSandbox: res.isSandbox },
      summary: `Seitenentwurf erstellt${res.isSandbox ? ' (Testmodus – Platzhaltertexte ohne Sprachmodell)' : ''} – bitte prüfen; vorheriger Stand ist als Version gesichert`,
      object: { type: 'landing_page', id: p.id, linkPath: `/campaigns/${p.campaignId}/pages/${p.id}` },
    };
  },
});

// ---------------------------------------------------------------- KI-Bearbeitung einzelner Abschnitte (L24)

export const rewriteResultSchema = z.object({
  texts: z.array(z.object({ path: z.string().max(60), text: z.string().max(4000) })).max(60),
  note: z.string().max(500).default(''),
});

export const rewriteSection = defineAction({
  name: 'page.rewriteSection',
  title: 'Abschnitt mit KI umformulieren',
  description:
    'Formuliert die Texte eines Abschnitts (oder ausgewählte Texte daraus) nach einer Vorgabe um und liefert einen Vorschlag mit alt/neu je Feld. Ändert nichts – übernommen wird erst nach Prüfung. Keine neuen Fakten, Zahlen, Garantien oder Kundenstimmen.',
  input: z.object({ pageId: z.uuid(), sectionId: z.string().min(1).max(64), instruction: z.string().trim().min(3).max(500), paths: z.array(z.string().max(60)).max(60).optional() }),
  permission: 'campaign:write',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    const section = p.draft.sections.find((s) => s.id === input.sectionId);
    if (!section) throw notFound('Abschnitt');
    if (!REWRITABLE_SECTION_KINDS.includes(section.kind)) throw precondition(section.kind === 'testimonials' ? 'Kundenstimmen sind echte Zitate und werden nicht von der KI umformuliert.' : `Der Abschnitt „${SECTION_LABEL[section.kind]}“ enthält keine umformulierbaren Texte.`);
    let texts = rewritableTexts(section);
    if (input.paths?.length) {
      const unknown = input.paths.filter((x) => !texts.some((t) => t.path === x));
      if (unknown.length) throw new AppError('validation', 'Mindestens ein gewähltes Feld gehört nicht zu diesem Abschnitt.', { fields: { paths: unknown.join(', ') } });
      texts = texts.filter((t) => input.paths!.includes(t.path));
    }
    if (!texts.length) throw precondition('Der Abschnitt enthält noch keine Texte zum Umformulieren.');
    const [c] = await ctx.tx.select({ name: campaigns.name, offerId: campaigns.offerId }).from(campaigns).where(eq(campaigns.id, p.campaignId));
    const [offer] = c?.offerId ? await ctx.tx.select({ name: offers.name }).from(offers).where(eq(offers.id, c.offerId)) : [];
    const res = await aiJson<z.infer<typeof rewriteResultSchema>>(ctx.deps, { tenantId: ctx.tenantId, campaignId: p.campaignId, actionName: 'page.rewriteSection' }, 'copy', {
      schemaName: 'page_section_rewrite',
      schema: z.toJSONSchema(rewriteResultSchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: await roleSystemPrompt(
        ctx.tx,
        'creative',
        'Du überarbeitest Texte einer Landingpage (Deutsch, Du-Ansprache). Formuliere ausschließlich die übergebenen Texte um und gib für jeden Pfad genau einen Text zurück. Erfinde keine Fakten, Zahlen, Kundenstimmen, Auszeichnungen oder Garantien und lass vorhandene Angaben nicht weg, die für das Angebot wesentlich sind. Halte die Länge ungefähr bei, außer die Vorgabe verlangt etwas anderes.',
      ),
      instructions: `Vorgabe des Nutzers für den Abschnitt „${SECTION_LABEL[section.kind]}“: ${input.instruction}`,
      input: { pageType: p.pageType, section: SECTION_LABEL[section.kind], offer: offer?.name ?? null, texts: texts.map((t) => ({ path: t.path, label: t.label, text: t.text })) },
      maxTokens: 2500,
    });
    const out = rewriteResultSchema.parse(res.data);
    const changes = texts
      .map((t) => {
        const next = out.texts.find((x) => x.path === t.path)?.text?.trim();
        return next && next !== t.text ? { path: t.path, label: t.label, before: t.text, after: next.slice(0, Math.max(400, t.text.length * 3)) } : null;
      })
      .filter((x): x is { path: string; label: string; before: string; after: string } => Boolean(x));
    return {
      data: { pageId: p.id, sectionId: section.id, sectionLabel: SECTION_LABEL[section.kind], baseRevision: p.revision, changes, note: out.note, isSandbox: res.isSandbox },
      summary: changes.length ? `${changes.length} Textvorschlag/-vorschläge für „${SECTION_LABEL[section.kind]}“${res.isSandbox ? ' (Testmodus – nicht umformuliert, nur markiert)' : ''} – bitte prüfen und übernehmen` : 'Keine Änderungsvorschläge',
      object: { type: 'landing_page', id: p.id, linkPath: `/campaigns/${p.campaignId}/pages/${p.id}` },
    };
  },
});

export const applySectionRewrite = defineAction({
  name: 'page.applySectionRewrite',
  title: 'KI-Vorschlag für Abschnitt übernehmen',
  description: 'Übernimmt geprüfte Texte in genau einen Abschnitt des Entwurfs; der vorherige Stand wird als Version gesichert. Andere Abschnitte und Felder bleiben unverändert.',
  input: z.object({ pageId: z.uuid(), sectionId: z.string().min(1).max(64), baseRevision: z.number().int().positive(), changes: z.array(z.object({ path: z.string().max(60), text: z.string().trim().min(1).max(4000) })).min(1).max(60) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await loadPage(ctx.tx, input.pageId);
    if (p.revision !== input.baseRevision) throw conflict('Die Seite wurde inzwischen geändert. Bitte den Vorschlag neu erstellen.');
    const idx = p.draft.sections.findIndex((s) => s.id === input.sectionId);
    if (idx < 0) throw notFound('Abschnitt');
    const section = p.draft.sections[idx]!;
    let next: PageSection;
    try {
      next = applyRewrite(section, input.changes);
    } catch (err) {
      throw new AppError('validation', err instanceof Error ? err.message : 'Ungültiges Feld.');
    }
    await snapshot(ctx.tx, ctx.tenantId, p, `Sicherung vor KI-Bearbeitung „${SECTION_LABEL[section.kind]}“`, ctx.actor.userId);
    const doc = structuredClone(p.draft);
    doc.sections[idx] = next;
    await ctx.tx.update(landingPages).set({ draft: doc, revision: p.revision + 1, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
    return {
      data: { pageId: p.id, revision: p.revision + 1 },
      summary: `${input.changes.length} Text(e) in „${SECTION_LABEL[section.kind]}“ übernommen – vorheriger Stand als Version gesichert`,
      object: { type: 'landing_page', id: p.id, linkPath: `/campaigns/${p.campaignId}/pages/${p.id}` },
    };
  },
});

// ---------------------------------------------------------------- Abfragen

export async function pageStats(tx: Tx, pageIds: string[], since?: Date) {
  const out = new Map<string, { views: number; sessions: number; ctaClicks: number; leads: number; qualified: number }>();
  if (!pageIds.length) return out;
  const ev = await tx
    .select({ pageId: funnelEvents.pageId, type: funnelEvents.eventType, n: sql<number>`count(distinct ${funnelEvents.sessionId})::int` })
    .from(funnelEvents)
    .where(and(inArray(funnelEvents.pageId, pageIds), eq(funnelEvents.isTest, false), since ? sql`${funnelEvents.occurredAt} >= ${since}` : undefined))
    .groupBy(funnelEvents.pageId, funnelEvents.eventType);
  const ld = await tx
    .select({ pageId: leads.pageId, n: sql<number>`count(*)::int`, q: sql<number>`(count(*) filter (where ${leads.qualificationStatus} = 'qualified'))::int` })
    .from(leads)
    .where(and(inArray(leads.pageId, pageIds), eq(leads.isTest, false), isNull(leads.duplicateOfLeadId), since ? sql`${leads.submittedAt} >= ${since}` : undefined))
    .groupBy(leads.pageId);
  for (const id of pageIds) {
    const n = (t: string) => ev.find((e) => e.pageId === id && e.type === t)?.n ?? 0;
    const l = ld.find((x) => x.pageId === id);
    out.set(id, { views: n('page_view'), sessions: n('page_view'), ctaClicks: n('cta_click'), leads: l?.n ?? 0, qualified: l?.q ?? 0 });
  }
  return out;
}

export async function listPages(deps: CoreDeps, tx: Tx, campaignId: string) {
  const rows = await tx.select().from(landingPages).where(and(eq(landingPages.campaignId, campaignId), ne(landingPages.status, 'archived'))).orderBy(desc(landingPages.updatedAt));
  const stats = await pageStats(
    tx,
    rows.map((r) => r.id),
  );
  const ctx = await pageCheckContext(tx, campaignId);
  const slug = await tenantSlug(tx);
  return rows.map((r) => ({ id: r.id, name: r.name, pageType: r.pageType, status: r.status, slug: r.slug, url: pageUrl(deps, slug, r.slug), latestVersionNo: r.latestVersionNo, updatedAt: r.updatedAt, issues: validatePage(r.draft, ctx), stats: stats.get(r.id)! }));
}

export async function pageDetail(deps: CoreDeps, tx: Tx, pageId: string) {
  const p = await loadPage(tx, pageId);
  const [c] = await tx.select({ id: campaigns.id, name: campaigns.name, platforms: campaigns.platforms, conversionPaths: campaigns.conversionPaths }).from(campaigns).where(eq(campaigns.id, p.campaignId));
  const [strategy] = await tx.select({ content: campaignStrategies.content }).from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, p.campaignId), eq(campaignStrategies.status, 'accepted'))).limit(1);
  const versions = await tx
    .select({ id: landingPageVersions.id, versionNo: landingPageVersions.versionNo, note: landingPageVersions.note, createdAt: landingPageVersions.createdAt, publishedAt: landingPageVersions.publishedAt })
    .from(landingPageVersions)
    .where(eq(landingPageVersions.pageId, p.id))
    .orderBy(desc(landingPageVersions.versionNo))
    .limit(60);
  const ctx = await pageCheckContext(tx, p.campaignId);
  const formsOfCampaign = Object.entries(ctx.forms).map(([id, f]) => ({ id, ...f }));
  const since = new Date(Date.now() - 30 * 86400_000);
  const stats = (await pageStats(tx, [p.id], since)).get(p.id)!;
  const segments = await funnelSegments(tx, { pageId: p.id }, since);
  const slug = await tenantSlug(tx);
  const [brand] = await tx.select({ logoAssetIds: brandProfiles.logoAssetIds, colors: brandProfiles.colors }).from(brandProfiles).limit(1);
  const logoRows = brand?.logoAssetIds.length ? await tx.select({ id: assets.id, mime: assets.mimeType }).from(assets).where(inArray(assets.id, brand.logoAssetIds)) : [];
  const [company] = await tx.select({ name: companyProfiles.legalName }).from(companyProfiles).limit(1);
  const usedBy = c ? (Object.entries(c.conversionPaths) as [Platform, { path: string; ref?: string | null } | undefined][]).filter(([, v]) => v?.path === 'okun_landing_page' && v.ref === p.id).map(([pl]) => pl) : [];
  const live = p.publishedVersionId ? versions.find((v) => v.id === p.publishedVersionId) ?? null : null;
  const liveDoc = p.publishedVersionId ? (await tx.select({ document: landingPageVersions.document }).from(landingPageVersions).where(eq(landingPageVersions.id, p.publishedVersionId)))[0]?.document : null;
  return {
    page: { id: p.id, name: p.name, pageType: p.pageType, status: p.status, slug: p.slug, revision: p.revision, latestVersionNo: p.latestVersionNo, draft: p.draft, updatedAt: p.updatedAt, campaignId: p.campaignId },
    campaign: c ? { id: c.id, name: c.name, platforms: c.platforms } : null,
    url: pageUrl(deps, slug, p.slug),
    live: live ? { versionId: live.id, versionNo: live.versionNo, since: live.publishedAt, draftChanged: JSON.stringify(liveDoc) !== JSON.stringify(p.draft) } : null,
    versions,
    issues: validatePage(p.draft, ctx),
    forms: formsOfCampaign,
    calendarConnected: ctx.calendarConnected,
    recommendation: strategy?.content?.conversionRecommendation ?? [],
    usedBy,
    company: company?.name ?? '',
    brand: { primaryColor: brand?.colors.find((x) => x.role === 'primary')?.hex ?? null, logos: (brand?.logoAssetIds ?? []).map((id) => ({ id, usable: logoRows.some((l) => l.id === id && l.mime.startsWith('image/') && l.mime !== 'image/svg+xml') })) },
    stats: { periodDays: 30, ...stats },
    segments,
  };
}

// ---------------------------------------------------------------- Öffentliche Auslieferung (L03, L30–L34)

/** Routing über Systemrolle (Mandanten-Slug → Seite), Inhalte danach strikt mandantengebunden. */
export async function publishedPage(deps: CoreDeps, tenantSlugValue: string, pageSlug: string) {
  const [row] = await deps.db.system
    .select({ tenantId: tenants.id, tenantStatus: tenants.status, pageId: landingPages.id, campaignId: landingPages.campaignId, versionId: landingPageVersions.id, document: landingPageVersions.document })
    .from(landingPages)
    .innerJoin(tenants, eq(tenants.id, landingPages.tenantId))
    .innerJoin(landingPageVersions, eq(landingPageVersions.id, landingPages.publishedVersionId))
    .where(and(eq(tenants.slug, tenantSlugValue), eq(landingPages.slug, pageSlug), eq(landingPages.status, 'published'), isNull(landingPages.archivedAt)))
    .limit(1);
  if (!row || row.tenantStatus !== 'active') return null;
  const company = await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const [c] = await tx.select({ name: companyProfiles.legalName }).from(companyProfiles).limit(1);
    return c?.name ?? '';
  });
  // Tracking des Unternehmens (Einwilligungsbanner, Pixel, Google-Tag) – nur mit Datenschutz-Link der Seite
  const tracking = await publicTrackingFor(deps, row.tenantId, { privacyUrl: row.document.legal.privacyUrl, company });
  return { ...row, company, tracking };
}

export async function publicPageAsset(deps: CoreDeps, tenantSlugValue: string, pageSlug: string, assetId: string) {
  const row = await publishedPage(deps, tenantSlugValue, pageSlug);
  if (!row || !pageAssetIds(row.document).includes(assetId)) return null;
  const a = await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const [x] = await tx.select().from(assets).where(eq(assets.id, assetId));
    return x ?? null;
  });
  if (!a || !a.mimeType.startsWith('image/') || a.mimeType === 'image/svg+xml') return null;
  return { mimeType: a.mimeType, buffer: await deps.storage.get(a.storageKey) };
}

export const pageEventSchema = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.enum(['page_view', 'cta_click']),
  stepKey: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  device: z.enum(['mobile', 'tablet', 'desktop', 'unknown']).default('unknown'),
  versionId: z.uuid(),
  utmSource: z.string().max(200).optional(),
  /** Nur Kennzeichen, ob eine Klick-ID der Plattform vorlag – der Wert wird nicht übertragen */
  fbclid: z.boolean().optional(),
  gclid: z.boolean().optional(),
  /** Anzeigen-ID aus dem Parameter `oa` (nur beim Seitenaufruf; wird gegen die Kampagne geprüft) */
  adRef: z.uuid().optional(),
  testToken: z.string().max(200).optional(),
});

export async function recordPageEvent(deps: CoreDeps, tenantSlugValue: string, pageSlug: string, input: z.infer<typeof pageEventSchema>) {
  const row = await publishedPage(deps, tenantSlugValue, pageSlug);
  if (!row || row.versionId !== input.versionId) return false;
  if (input.stepKey && !row.document.sections.some((s) => s.id === input.stepKey)) return false;
  const isTest = Boolean(input.testToken && deps.crypto.verifySignature(`page-test:${row.pageId}`, input.testToken));
  await withTenant(deps.db.app, { tenantId: row.tenantId, userId: null }, async (tx) => {
    const adId = input.type === 'page_view' ? await campaignAdId(tx, input.adRef, row.campaignId) : null;
    await tx
      .insert(funnelEvents)
      .values({
        tenantId: row.tenantId,
        campaignId: row.campaignId,
        pageId: row.pageId,
        pageVersionId: row.versionId,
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

/** Vorschau-Kontext (angemeldet): Entwurf, Testtoken je eingebettetem Formular (Einreichungen = Testleads). */
export async function pagePreviewData(deps: CoreDeps, tx: Tx, pageId: string) {
  const p = await loadPage(tx, pageId);
  const ctx = await pageCheckContext(tx, p.campaignId);
  const [company] = await tx.select({ name: companyProfiles.legalName }).from(companyProfiles).limit(1);
  const live = await tx.select({ formId: formPublications.formId }).from(formPublications).where(and(inArray(formPublications.formId, pageFormIds(p.draft).length ? pageFormIds(p.draft) : ['00000000-0000-0000-0000-000000000000']), eq(formPublications.status, 'ready')));
  return {
    page: p,
    company: company?.name ?? '',
    formNames: Object.fromEntries(Object.entries(ctx.forms).map(([id, f]) => [id, f.name])),
    formTestTokens: Object.fromEntries(live.map((l) => [l.formId, previewToken(deps, l.formId)])),
  };
}

export const pageActions = [createPage, savePage, publishPage, unpublishPage, rollbackPage, restorePageVersion, duplicatePage, renamePage, archivePage, usePageAsDestination, generatePage, rewriteSection, applySectionRewrite];
