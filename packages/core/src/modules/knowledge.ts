/**
 * Wissensbasis (U26–U28, WA17): Einträge mit Quelle, Version, Gültigkeit und Status. Nur bestätigte,
 * gültige Einträge fließen in KI-Antworten ein (Setter, Growth AI). Volltextsuche über Abschnitte.
 * KI-Vorschläge entstehen immer als Entwurf; bestätigen kann nur ein Mensch.
 */
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { knowledgeCategories, knowledgeChunks, knowledgeEntries, offers, type Tx } from '@okun/db';
import { defineAction } from '../actions/framework.js';
import { notFound, precondition } from '../errors.js';

export const KNOWLEDGE_CATEGORY_KEYS = {
  offer: 'Angebot & Leistungen',
  company: 'Unternehmensinfos',
  faq: 'FAQs & Einwände',
  sales: 'Vertriebsprozess',
} as const;
export type KnowledgeCategoryKey = keyof typeof KNOWLEDGE_CATEGORY_KEYS;

/** Text in Abschnitte von etwa 800 Zeichen an Absatzgrenzen teilen. */
export function chunkText(body: string, size = 800): string[] {
  const paras = body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > size) {
      out.push(cur);
      cur = '';
    }
    if (p.length > size) {
      for (let i = 0; i < p.length; i += size) out.push(p.slice(i, i + size));
      continue;
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out.length ? out : [body.slice(0, size)];
}

async function categoryId(tx: Tx, tenantId: string, key: KnowledgeCategoryKey): Promise<string> {
  const name = KNOWLEDGE_CATEGORY_KEYS[key];
  const [existing] = await tx.select({ id: knowledgeCategories.id }).from(knowledgeCategories).where(eq(knowledgeCategories.systemKey, key));
  if (existing) return existing.id;
  const [row] = await tx
    .insert(knowledgeCategories)
    .values({ tenantId, name, systemKey: key })
    .onConflictDoUpdate({ target: [knowledgeCategories.tenantId, knowledgeCategories.name], set: { systemKey: key } })
    .returning({ id: knowledgeCategories.id });
  return row!.id;
}

async function rechunk(tx: Tx, tenantId: string, entryId: string, version: number, title: string, body: string) {
  await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.entryId, entryId));
  const chunks = chunkText(`${title}\n\n${body}`);
  await tx.insert(knowledgeChunks).values(chunks.map((content, chunkIndex) => ({ tenantId, entryId, entryVersion: version, chunkIndex, content })));
}

const entryInput = z.object({
  title: z.string().trim().min(2).max(160),
  body: z.string().trim().min(2).max(20_000),
  category: z.enum(Object.keys(KNOWLEDGE_CATEGORY_KEYS) as [KnowledgeCategoryKey, ...KnowledgeCategoryKey[]]).default('faq'),
  campaignId: z.uuid().nullable().default(null),
  offerId: z.uuid().nullable().default(null),
  sourceType: z.enum(['manual', 'website', 'document', 'import', 'conversation']).default('manual'),
  sourceUrl: z.url().max(2000).nullable().default(null),
  validUntil: z.iso.datetime({ offset: true }).nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
});

export const createKnowledgeEntry = defineAction({
  name: 'knowledge.createEntry',
  title: 'Wissenseintrag anlegen',
  description:
    'Legt einen Eintrag in der Wissensbasis an (Angebot, Unternehmensinfos, FAQ/Einwände, Vertriebsprozess). Von Growth AI angelegte Einträge sind Entwürfe und werden erst nach Bestätigung durch einen Menschen in Antworten genutzt.',
  input: entryInput,
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    if (input.offerId) {
      const [o] = await ctx.tx.select({ id: offers.id }).from(offers).where(eq(offers.id, input.offerId));
      if (!o) throw notFound('Das Angebot');
    }
    const cat = await categoryId(ctx.tx, ctx.tenantId, input.category);
    const [row] = await ctx.tx
      .insert(knowledgeEntries)
      .values({
        tenantId: ctx.tenantId,
        categoryId: cat,
        campaignId: input.campaignId,
        offerId: input.offerId,
        title: input.title,
        body: input.body,
        status: 'draft',
        sourceType: ctx.actor.type === 'ai' ? 'ai' : input.sourceType,
        sourceUrl: input.sourceUrl,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
        tags: input.tags,
        createdBy: ctx.actor.userId,
        ownerUserId: ctx.actor.userId,
      })
      .returning({ id: knowledgeEntries.id });
    await rechunk(ctx.tx, ctx.tenantId, row!.id, 1, input.title, input.body);
    return { data: { entryId: row!.id }, summary: `Wissenseintrag „${input.title}“ als Entwurf gespeichert – bitte prüfen und bestätigen`, object: { type: 'knowledge_entry', id: row!.id, linkPath: '/leads/setter/knowledge' } };
  },
});

export const updateKnowledgeEntry = defineAction({
  name: 'knowledge.updateEntry',
  title: 'Wissenseintrag bearbeiten',
  description: 'Ändert Titel, Inhalt oder Gültigkeit eines Wissenseintrags. Inhaltliche Änderungen erzeugen eine neue Version und setzen den Eintrag auf Entwurf zurück.',
  input: z.object({ entryId: z.uuid(), title: z.string().trim().min(2).max(160).optional(), body: z.string().trim().min(2).max(20_000).optional(), validUntil: z.iso.datetime({ offset: true }).nullable().optional(), tags: z.array(z.string().trim().min(1).max(40)).max(10).optional() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [e] = await ctx.tx.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, input.entryId)).for('update');
    if (!e) throw notFound('Der Wissenseintrag');
    const contentChanged = (input.title !== undefined && input.title !== e.title) || (input.body !== undefined && input.body !== e.body);
    const version = contentChanged ? e.version + 1 : e.version;
    const title = input.title ?? e.title;
    const body = input.body ?? e.body;
    await ctx.tx
      .update(knowledgeEntries)
      .set({
        title,
        body,
        version,
        ...(input.validUntil !== undefined ? { validUntil: input.validUntil ? new Date(input.validUntil) : null } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(contentChanged ? { status: 'draft' as const } : {}),
        updatedAt: new Date(),
      })
      .where(eq(knowledgeEntries.id, e.id));
    if (contentChanged) await rechunk(ctx.tx, ctx.tenantId, e.id, version, title, body);
    return { data: { entryId: e.id, version }, summary: contentChanged ? `„${title}“ aktualisiert (Version ${version}) – bitte erneut bestätigen` : `„${title}“ aktualisiert`, object: { type: 'knowledge_entry', id: e.id, linkPath: '/leads/setter/knowledge' } };
  },
});

export const setKnowledgeStatus = defineAction({
  name: 'knowledge.setStatus',
  title: 'Wissenseintrag bestätigen oder archivieren',
  description: 'Bestätigt, markiert als veraltet oder archiviert einen Wissenseintrag. Nur bestätigte, gültige Einträge werden in KI-Antworten genutzt.',
  input: z.object({ entryId: z.uuid(), status: z.enum(['draft', 'confirmed', 'outdated', 'archived']) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [e] = await ctx.tx.select({ id: knowledgeEntries.id, title: knowledgeEntries.title }).from(knowledgeEntries).where(eq(knowledgeEntries.id, input.entryId));
    if (!e) throw notFound('Der Wissenseintrag');
    if (input.status === 'confirmed' && ctx.actor.type !== 'user') throw precondition('Wissen kann nur durch einen Menschen bestätigt werden.');
    await ctx.tx
      .update(knowledgeEntries)
      .set({ status: input.status, lastReviewedAt: input.status === 'confirmed' ? new Date() : undefined, updatedAt: new Date() })
      .where(eq(knowledgeEntries.id, e.id));
    const label = { draft: 'auf Entwurf gesetzt', confirmed: 'bestätigt', outdated: 'als veraltet markiert', archived: 'archiviert' }[input.status];
    return { data: input, summary: `„${e.title}“ ${label}`, object: { type: 'knowledge_entry', id: e.id, linkPath: '/leads/setter/knowledge' } };
  },
});

export const knowledgeActions = [createKnowledgeEntry, updateKnowledgeEntry, setKnowledgeStatus];

// ---------------------------------------------------------------- Abfragen

export async function listKnowledge(tx: Tx, opts: { campaignId?: string | null } = {}) {
  const rows = await tx
    .select({
      id: knowledgeEntries.id,
      title: knowledgeEntries.title,
      body: knowledgeEntries.body,
      status: knowledgeEntries.status,
      sourceType: knowledgeEntries.sourceType,
      sourceUrl: knowledgeEntries.sourceUrl,
      campaignId: knowledgeEntries.campaignId,
      offerId: knowledgeEntries.offerId,
      validUntil: knowledgeEntries.validUntil,
      version: knowledgeEntries.version,
      updatedAt: knowledgeEntries.updatedAt,
      lastReviewedAt: knowledgeEntries.lastReviewedAt,
      categoryKey: knowledgeCategories.systemKey,
      categoryName: knowledgeCategories.name,
    })
    .from(knowledgeEntries)
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeEntries.categoryId))
    .where(and(inArray(knowledgeEntries.status, ['draft', 'confirmed', 'outdated']), opts.campaignId ? or(isNull(knowledgeEntries.campaignId), eq(knowledgeEntries.campaignId, opts.campaignId)) : undefined))
    .orderBy(desc(knowledgeEntries.updatedAt))
    .limit(300);
  const now = Date.now();
  return rows.map((r) => ({ ...r, expired: r.validUntil ? r.validUntil.getTime() <= now : false }));
}

function validNow() {
  const now = new Date();
  return and(eq(knowledgeEntries.status, 'confirmed'), or(isNull(knowledgeEntries.validUntil), gt(knowledgeEntries.validUntil, now)), or(isNull(knowledgeEntries.validFrom), lte(knowledgeEntries.validFrom, now)));
}

/**
 * Quellengebundene Suche über bestätigtes, gültiges Wissen (Unternehmen + passende Kampagne).
 * Ohne Treffer: die zuletzt bestätigten Einträge als Grundkontext.
 */
export async function searchKnowledge(tx: Tx, query: string, opts: { campaignId?: string | null; limit?: number } = {}) {
  const limit = opts.limit ?? 6;
  const scope = opts.campaignId ? or(isNull(knowledgeEntries.campaignId), eq(knowledgeEntries.campaignId, opts.campaignId)) : isNull(knowledgeEntries.campaignId);
  const q = query.replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().slice(0, 300);
  let hits: { entryId: string; title: string; content: string; sourceType: string; sourceUrl: string | null }[] = [];
  if (q) {
    hits = await tx
      .select({ entryId: knowledgeEntries.id, title: knowledgeEntries.title, content: knowledgeChunks.content, sourceType: knowledgeEntries.sourceType, sourceUrl: knowledgeEntries.sourceUrl })
      .from(knowledgeChunks)
      .innerJoin(knowledgeEntries, and(eq(knowledgeEntries.id, knowledgeChunks.entryId), eq(knowledgeEntries.version, knowledgeChunks.entryVersion)))
      .where(and(validNow(), scope, sql`${knowledgeChunks.searchVector} @@ websearch_to_tsquery('german', ${q})`))
      .orderBy(sql`ts_rank(${knowledgeChunks.searchVector}, websearch_to_tsquery('german', ${q})) desc`)
      .limit(limit);
  }
  if (hits.length < 2) {
    const base = await tx
      .select({ entryId: knowledgeEntries.id, title: knowledgeEntries.title, content: knowledgeEntries.body, sourceType: knowledgeEntries.sourceType, sourceUrl: knowledgeEntries.sourceUrl })
      .from(knowledgeEntries)
      .where(and(validNow(), scope))
      .orderBy(desc(knowledgeEntries.lastReviewedAt))
      .limit(limit);
    const seen = new Set(hits.map((h) => h.entryId));
    hits = [...hits, ...base.filter((b) => !seen.has(b.entryId)).map((b) => ({ ...b, content: b.content.slice(0, 1200) }))].slice(0, limit);
  }
  return hits;
}

/** Status je Wissensbereich für die Setter-Übersicht (✓ nur bei bestätigtem, gültigem Inhalt). */
export async function knowledgeCoverage(tx: Tx) {
  const rows = await tx
    .select({ key: knowledgeCategories.systemKey, n: sql<number>`count(*)::int` })
    .from(knowledgeEntries)
    .innerJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeEntries.categoryId))
    .where(validNow())
    .groupBy(knowledgeCategories.systemKey);
  const [activeOffers] = await tx.select({ n: sql<number>`count(*)::int` }).from(offers).where(eq(offers.status, 'active'));
  const by = new Map(rows.map((r) => [r.key, r.n]));
  return (Object.keys(KNOWLEDGE_CATEGORY_KEYS) as KnowledgeCategoryKey[]).map((key) => {
    const entries = by.get(key) ?? 0;
    const extra = key === 'offer' ? (activeOffers?.n ?? 0) : 0;
    return { key, label: KNOWLEDGE_CATEGORY_KEYS[key], confirmedEntries: entries, activeOffers: extra, ready: entries + extra > 0 };
  });
}
