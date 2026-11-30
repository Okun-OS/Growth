/**
 * Wissensbasis (U05, U26–U28, U37, U40, WA17): Kategorien (System + eigene), Einträge mit Quelle, Version,
 * Gültigkeit, Prüfzeitpunkt, zuständiger Person und Status. KI-Antworten nutzen ausschließlich bestätigtes,
 * gültiges Wissen aus nicht archivierten Quellen und ohne offenen Preiswiderspruch (U28, U32).
 * KI-Vorschläge und Importe entstehen immer als Entwurf; bestätigen kann nur ein Mensch.
 */
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { knowledgeCategories, knowledgeChunks, knowledgeConflicts, knowledgeEntries, knowledgeEntryVersions, knowledgeSources, memberships, offers, qcol, users, type Tx } from '@okun/db';
import { contentFingerprint, KNOWLEDGE_SYSTEM_CATEGORIES, KNOWLEDGE_SYSTEM_CATEGORY_KEYS, type KnowledgeSystemCategory } from '@okun/shared';
import { defineAction, type Actor } from '../actions/framework.js';
import { invalid, notFound, precondition } from '../errors.js';
import { detectKnowledgeConflicts } from './knowledge-conflicts.js';

/** Frühere Kurzschlüssel (Setter) werden auf die Systemkategorien abgebildet. */
const LEGACY_KEYS: Record<string, KnowledgeSystemCategory> = { offer: 'offers', faq: 'faq_objections', sales: 'processes', company: 'company' };
const categoryKey = z.preprocess((v) => (typeof v === 'string' && LEGACY_KEYS[v] ? LEGACY_KEYS[v] : v), z.enum(KNOWLEDGE_SYSTEM_CATEGORY_KEYS));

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

export async function systemCategoryId(tx: Tx, tenantId: string, key: KnowledgeSystemCategory): Promise<string> {
  const [existing] = await tx.select({ id: knowledgeCategories.id }).from(knowledgeCategories).where(eq(knowledgeCategories.systemKey, key));
  if (existing) return existing.id;
  const def = KNOWLEDGE_SYSTEM_CATEGORIES.find((c) => c.key === key)!;
  const [row] = await tx
    .insert(knowledgeCategories)
    .values({ tenantId, name: def.label, systemKey: key, sortOrder: (KNOWLEDGE_SYSTEM_CATEGORY_KEYS.indexOf(key) + 1) * 10 })
    .onConflictDoUpdate({ target: [knowledgeCategories.tenantId, knowledgeCategories.name], set: { systemKey: key } })
    .returning({ id: knowledgeCategories.id });
  return row!.id;
}

async function resolveCategory(tx: Tx, tenantId: string, input: { category?: KnowledgeSystemCategory; categoryId?: string | null }): Promise<string> {
  if (input.categoryId) {
    const [c] = await tx.select({ id: knowledgeCategories.id, archivedAt: knowledgeCategories.archivedAt }).from(knowledgeCategories).where(eq(knowledgeCategories.id, input.categoryId));
    if (!c) throw notFound('Die Kategorie');
    if (c.archivedAt) throw precondition('Die Kategorie ist archiviert.');
    return c.id;
  }
  return systemCategoryId(tx, tenantId, input.category ?? 'faq_objections');
}

export async function rechunk(tx: Tx, tenantId: string, entryId: string, version: number, title: string, body: string) {
  await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.entryId, entryId));
  const chunks = chunkText(`${title}\n\n${body}`);
  await tx.insert(knowledgeChunks).values(chunks.map((content, chunkIndex) => ({ tenantId, entryId, entryVersion: version, chunkIndex, content })));
}

function changedByType(actor: Actor): 'user' | 'ai' | 'system' | 'import' {
  return actor.type === 'ai' ? 'ai' : actor.type === 'user' ? 'user' : 'system';
}

export async function recordEntryVersion(tx: Tx, tenantId: string, e: { id: string; version: number; title: string; body: string; status: 'draft' | 'confirmed' | 'outdated' | 'archived' }, by: { userId: string | null; type: 'user' | 'ai' | 'system' | 'import' }) {
  await tx
    .insert(knowledgeEntryVersions)
    .values({ tenantId, entryId: e.id, version: e.version, title: e.title, body: e.body, status: e.status, changedBy: by.userId, changedByType: by.type })
    .onConflictDoUpdate({ target: [knowledgeEntryVersions.entryId, knowledgeEntryVersions.version], set: { title: e.title, body: e.body, status: e.status } });
}

async function assertMember(tx: Tx, userId: string | null | undefined) {
  if (!userId) return;
  const [m] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')));
  if (!m) throw invalid('Die zuständige Person gehört nicht zu deinem Team.');
}

const dateOrNull = z.iso.datetime({ offset: true }).nullable();

const entryInput = z.object({
  title: z.string().trim().min(2).max(160),
  body: z.string().trim().min(2).max(20_000),
  category: categoryKey.default('faq_objections'),
  categoryId: z.uuid().nullable().default(null),
  campaignId: z.uuid().nullable().default(null),
  offerId: z.uuid().nullable().default(null),
  sourceType: z.enum(['manual', 'website', 'document', 'import', 'conversation']).default('manual'),
  sourceUrl: z.url().max(2000).nullable().default(null),
  validFrom: dateOrNull.default(null),
  validUntil: dateOrNull.default(null),
  ownerUserId: z.uuid().nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  /** Nur Menschen: direkt bestätigen statt als Entwurf speichern */
  confirm: z.boolean().default(false),
});

export const createKnowledgeEntry = defineAction({
  name: 'knowledge.createEntry',
  title: 'Wissenseintrag anlegen',
  description:
    'Legt einen Eintrag in der Wissensbasis an (Kategorien: offers = Angebote & Leistungen, sales_material = Verkaufsunterlagen, faq_objections = FAQs & Einwände, processes = Prozesse & Abläufe, company = Unternehmensinformationen, other = Sonstiges). Von Growth AI angelegte Einträge sind Entwürfe und werden erst nach Bestätigung durch einen Menschen in Antworten genutzt.',
  input: entryInput,
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    if (input.offerId) {
      const [o] = await ctx.tx.select({ id: offers.id }).from(offers).where(eq(offers.id, input.offerId));
      if (!o) throw notFound('Das Angebot');
    }
    await assertMember(ctx.tx, input.ownerUserId);
    const cat = await resolveCategory(ctx.tx, ctx.tenantId, input);
    const confirm = input.confirm && ctx.actor.type === 'user';
    const now = new Date();
    const [row] = await ctx.tx
      .insert(knowledgeEntries)
      .values({
        tenantId: ctx.tenantId,
        categoryId: cat,
        campaignId: input.campaignId,
        offerId: input.offerId,
        title: input.title,
        body: input.body,
        status: confirm ? 'confirmed' : 'draft',
        sourceType: ctx.actor.type === 'ai' ? 'ai' : input.sourceType,
        sourceUrl: input.sourceUrl,
        validFrom: input.validFrom ? new Date(input.validFrom) : null,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
        lastReviewedAt: confirm ? now : null,
        tags: input.tags,
        contentHash: contentFingerprint(`${input.title}\n${input.body}`),
        createdBy: ctx.actor.userId,
        ownerUserId: input.ownerUserId ?? ctx.actor.userId,
      })
      .returning({ id: knowledgeEntries.id, status: knowledgeEntries.status });
    await rechunk(ctx.tx, ctx.tenantId, row!.id, 1, input.title, input.body);
    await recordEntryVersion(ctx.tx, ctx.tenantId, { id: row!.id, version: 1, title: input.title, body: input.body, status: row!.status }, { userId: ctx.actor.userId, type: changedByType(ctx.actor) });
    const conflicts = await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    const warn = conflicts.opened ? ` – ${conflicts.opened} möglicher Widerspruch erkannt, bitte prüfen` : '';
    return {
      data: { entryId: row!.id, status: row!.status, conflictsOpened: conflicts.opened },
      summary: confirm ? `Wissenseintrag „${input.title}“ gespeichert und bestätigt${warn}` : `Wissenseintrag „${input.title}“ als Entwurf gespeichert – bitte prüfen und bestätigen${warn}`,
      object: { type: 'knowledge_entry', id: row!.id, linkPath: `/settings/company/knowledge?entry=${row!.id}` },
    };
  },
});

export const updateKnowledgeEntry = defineAction({
  name: 'knowledge.updateEntry',
  title: 'Wissenseintrag bearbeiten',
  description: 'Ändert Titel, Inhalt, Kategorie, Angebotsbezug, Gültigkeit, zuständige Person oder Tags eines Wissenseintrags. Inhaltliche Änderungen erzeugen eine neue Version und setzen den Eintrag auf Entwurf zurück.',
  input: z.object({
    entryId: z.uuid(),
    title: z.string().trim().min(2).max(160).optional(),
    body: z.string().trim().min(2).max(20_000).optional(),
    category: categoryKey.optional(),
    categoryId: z.uuid().optional(),
    offerId: z.uuid().nullable().optional(),
    campaignId: z.uuid().nullable().optional(),
    validFrom: dateOrNull.optional(),
    validUntil: dateOrNull.optional(),
    ownerUserId: z.uuid().nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [e] = await ctx.tx.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, input.entryId)).for('update');
    if (!e) throw notFound('Der Wissenseintrag');
    if (e.status === 'archived') throw precondition('Archivierte Einträge können nicht bearbeitet werden. Stelle den Eintrag zuerst wieder her.');
    if (input.offerId) {
      const [o] = await ctx.tx.select({ id: offers.id }).from(offers).where(eq(offers.id, input.offerId));
      if (!o) throw notFound('Das Angebot');
    }
    if (input.ownerUserId !== undefined) await assertMember(ctx.tx, input.ownerUserId);
    const contentChanged = (input.title !== undefined && input.title !== e.title) || (input.body !== undefined && input.body !== e.body);
    const version = contentChanged ? e.version + 1 : e.version;
    const title = input.title ?? e.title;
    const body = input.body ?? e.body;
    const categoryId = input.category || input.categoryId ? await resolveCategory(ctx.tx, ctx.tenantId, { category: input.category, categoryId: input.categoryId }) : e.categoryId;
    const status = contentChanged ? ('draft' as const) : e.status;
    await ctx.tx
      .update(knowledgeEntries)
      .set({
        title,
        body,
        version,
        status,
        categoryId,
        contentHash: contentFingerprint(`${title}\n${body}`),
        ...(input.offerId !== undefined ? { offerId: input.offerId } : {}),
        ...(input.campaignId !== undefined ? { campaignId: input.campaignId } : {}),
        ...(input.validFrom !== undefined ? { validFrom: input.validFrom ? new Date(input.validFrom) : null } : {}),
        ...(input.validUntil !== undefined ? { validUntil: input.validUntil ? new Date(input.validUntil) : null } : {}),
        ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        updatedAt: new Date(),
      })
      .where(eq(knowledgeEntries.id, e.id));
    if (contentChanged) {
      await rechunk(ctx.tx, ctx.tenantId, e.id, version, title, body);
      await recordEntryVersion(ctx.tx, ctx.tenantId, { id: e.id, version, title, body, status }, { userId: ctx.actor.userId, type: changedByType(ctx.actor) });
    }
    const conflicts = await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return {
      data: { entryId: e.id, version, status, conflictsOpened: conflicts.opened },
      summary: contentChanged ? `„${title}“ aktualisiert (Version ${version}) – bitte erneut bestätigen` : `„${title}“ aktualisiert`,
      object: { type: 'knowledge_entry', id: e.id, linkPath: `/settings/company/knowledge?entry=${e.id}` },
    };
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
    const [e] = await ctx.tx.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, input.entryId)).for('update');
    if (!e) throw notFound('Der Wissenseintrag');
    if (input.status === 'confirmed' && ctx.actor.type !== 'user') throw precondition('Wissen kann nur durch einen Menschen bestätigt werden.');
    if (input.status === 'confirmed' && e.sourceId) {
      const [s] = await ctx.tx.select({ status: knowledgeSources.status }).from(knowledgeSources).where(eq(knowledgeSources.id, e.sourceId));
      if (s?.status === 'archived') throw precondition('Die Quelle dieses Eintrags ist archiviert. Lege den Inhalt bei Bedarf als neuen Eintrag an.');
    }
    await ctx.tx
      .update(knowledgeEntries)
      .set({ status: input.status, lastReviewedAt: input.status === 'confirmed' ? new Date() : e.lastReviewedAt, updatedAt: new Date() })
      .where(eq(knowledgeEntries.id, e.id));
    await recordEntryVersion(ctx.tx, ctx.tenantId, { id: e.id, version: e.version, title: e.title, body: e.body, status: input.status }, { userId: ctx.actor.userId, type: changedByType(ctx.actor) });
    const conflicts = await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    const label = { draft: 'auf Entwurf gesetzt', confirmed: 'bestätigt', outdated: 'als veraltet markiert', archived: 'archiviert' }[input.status];
    return { data: { ...input, conflictsOpened: conflicts.opened }, summary: `„${e.title}“ ${label}`, object: { type: 'knowledge_entry', id: e.id, linkPath: `/settings/company/knowledge?entry=${e.id}` } };
  },
});

export const restoreKnowledgeVersion = defineAction({
  name: 'knowledge.restoreVersion',
  title: 'Version eines Wissenseintrags wiederherstellen',
  description: 'Übernimmt Titel und Inhalt einer früheren Version als neue Version (Entwurf, muss erneut bestätigt werden).',
  input: z.object({ entryId: z.uuid(), version: z.number().int().min(1) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [e] = await ctx.tx.select().from(knowledgeEntries).where(eq(knowledgeEntries.id, input.entryId)).for('update');
    if (!e) throw notFound('Der Wissenseintrag');
    const [v] = await ctx.tx.select().from(knowledgeEntryVersions).where(and(eq(knowledgeEntryVersions.entryId, e.id), eq(knowledgeEntryVersions.version, input.version)));
    if (!v) throw notFound('Die Version');
    if (v.version === e.version && e.status !== 'archived') throw precondition('Diese Version ist bereits aktuell.');
    const version = e.version + 1;
    await ctx.tx
      .update(knowledgeEntries)
      .set({ title: v.title, body: v.body, version, status: 'draft', contentHash: contentFingerprint(`${v.title}\n${v.body}`), updatedAt: new Date() })
      .where(eq(knowledgeEntries.id, e.id));
    await rechunk(ctx.tx, ctx.tenantId, e.id, version, v.title, v.body);
    await recordEntryVersion(ctx.tx, ctx.tenantId, { id: e.id, version, title: v.title, body: v.body, status: 'draft' }, { userId: ctx.actor.userId, type: changedByType(ctx.actor) });
    await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return { data: { entryId: e.id, version }, summary: `Version ${input.version} von „${v.title}“ als neue Version ${version} wiederhergestellt – bitte bestätigen`, object: { type: 'knowledge_entry', id: e.id, linkPath: `/settings/company/knowledge?entry=${e.id}` } };
  },
});

export const createKnowledgeCategory = defineAction({
  name: 'knowledge.createCategory',
  title: 'Wissenskategorie anlegen',
  description: 'Legt eine eigene Kategorie der Wissensbasis an.',
  input: z.object({ name: z.string().trim().min(2).max(80), description: z.string().trim().max(300).default('') }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [dup] = await ctx.tx.select({ id: knowledgeCategories.id, archivedAt: knowledgeCategories.archivedAt }).from(knowledgeCategories).where(sql`lower(${knowledgeCategories.name}) = lower(${input.name})`);
    if (dup && !dup.archivedAt) throw invalid('Eine Kategorie mit diesem Namen gibt es bereits.');
    if (dup) {
      await ctx.tx.update(knowledgeCategories).set({ archivedAt: null, description: input.description }).where(eq(knowledgeCategories.id, dup.id));
      return { data: { categoryId: dup.id }, summary: `Kategorie „${input.name}“ wiederhergestellt` };
    }
    const [row] = await ctx.tx.insert(knowledgeCategories).values({ tenantId: ctx.tenantId, name: input.name, description: input.description, sortOrder: 200 }).returning({ id: knowledgeCategories.id });
    return { data: { categoryId: row!.id }, summary: `Kategorie „${input.name}“ angelegt`, object: { type: 'knowledge_category', id: row!.id, linkPath: '/settings/company/knowledge' } };
  },
});

export const updateKnowledgeCategory = defineAction({
  name: 'knowledge.updateCategory',
  title: 'Wissenskategorie bearbeiten',
  description: 'Benennt eine eigene Kategorie um oder archiviert sie (nur ohne aktive Einträge). Systemkategorien sind fest.',
  input: z.object({ categoryId: z.uuid(), name: z.string().trim().min(2).max(80).optional(), description: z.string().trim().max(300).optional(), archived: z.boolean().optional() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(knowledgeCategories).where(eq(knowledgeCategories.id, input.categoryId));
    if (!c) throw notFound('Die Kategorie');
    if (c.systemKey && (input.name || input.archived)) throw precondition('Systemkategorien können nicht umbenannt oder archiviert werden.');
    if (input.archived) {
      const [n] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeEntries).where(and(eq(knowledgeEntries.categoryId, c.id), ne(knowledgeEntries.status, 'archived')));
      if ((n?.n ?? 0) > 0) throw precondition('Die Kategorie enthält noch Einträge. Verschiebe oder archiviere sie zuerst.');
    }
    await ctx.tx
      .update(knowledgeCategories)
      .set({ ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}) })
      .where(eq(knowledgeCategories.id, c.id));
    return { data: { categoryId: c.id }, summary: input.archived ? `Kategorie „${c.name}“ archiviert` : `Kategorie „${input.name ?? c.name}“ gespeichert` };
  },
});

export const dismissKnowledgeConflict = defineAction({
  name: 'knowledge.dismissConflict',
  title: 'Widerspruch als geprüft markieren',
  description: 'Markiert einen erkannten Widerspruch nach Prüfung als „kein Widerspruch“ (z. B. unterschiedliche Pakete). Ändern sich die Werte, wird er erneut angezeigt.',
  input: z.object({ conflictId: z.uuid(), note: z.string().trim().max(300).optional() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(knowledgeConflicts).where(eq(knowledgeConflicts.id, input.conflictId));
    if (!c) throw notFound('Der Widerspruch');
    if (c.status !== 'open') throw precondition('Der Widerspruch ist nicht mehr offen.');
    await ctx.tx.update(knowledgeConflicts).set({ status: 'dismissed', resolvedBy: ctx.actor.userId, resolvedAt: new Date(), updatedAt: new Date() }).where(eq(knowledgeConflicts.id, c.id));
    return { data: { conflictId: c.id }, summary: `„${c.subject}“ als geprüft markiert` };
  },
});

export const knowledgeActions = [createKnowledgeEntry, updateKnowledgeEntry, setKnowledgeStatus, restoreKnowledgeVersion, createKnowledgeCategory, updateKnowledgeCategory, dismissKnowledgeConflict];

// ---------------------------------------------------------------- Abfragen

/** Einträge in offenen Preiswidersprüchen werden nicht als Fakt an die KI gegeben (U28, U32). */
const notInOpenPriceConflict = sql`not exists (select 1 from knowledge_conflicts kc where kc.status = 'open' and kc.kind = 'price' and kc.refs @> jsonb_build_array(jsonb_build_object('type', 'entry', 'id', ${qcol(knowledgeEntries.id)}::text)))`;
const sourceNotArchived = sql`(${qcol(knowledgeEntries.sourceId)} is null or exists (select 1 from knowledge_sources ks where ks.id = ${qcol(knowledgeEntries.sourceId)} and ks.status <> 'archived'))`;

export function usableKnowledge() {
  const now = new Date();
  return and(
    eq(knowledgeEntries.status, 'confirmed'),
    or(isNull(knowledgeEntries.validUntil), gt(knowledgeEntries.validUntil, now)),
    or(isNull(knowledgeEntries.validFrom), lte(knowledgeEntries.validFrom, now)),
    sourceNotArchived,
    notInOpenPriceConflict,
  );
}

export interface KnowledgeListFilter {
  campaignId?: string | null;
  categoryId?: string | null;
  status?: 'draft' | 'confirmed' | 'outdated' | 'archived' | 'review' | null;
  sourceId?: string | null;
  q?: string | null;
  includeArchived?: boolean;
}

export async function listKnowledge(tx: Tx, f: KnowledgeListFilter = {}) {
  const conds = [
    f.status === 'review'
      ? or(eq(knowledgeEntries.status, 'draft'), eq(knowledgeEntries.status, 'outdated'))
      : f.status
        ? eq(knowledgeEntries.status, f.status)
        : f.includeArchived
          ? undefined
          : inArray(knowledgeEntries.status, ['draft', 'confirmed', 'outdated']),
    f.campaignId ? or(isNull(knowledgeEntries.campaignId), eq(knowledgeEntries.campaignId, f.campaignId)) : undefined,
    f.categoryId ? eq(knowledgeEntries.categoryId, f.categoryId) : undefined,
    f.sourceId ? eq(knowledgeEntries.sourceId, f.sourceId) : undefined,
    f.q ? or(ilike(knowledgeEntries.title, `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`), ilike(knowledgeEntries.body, `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`), sql`${f.q} = any(select jsonb_array_elements_text(${knowledgeEntries.tags}))`) : undefined,
  ];
  const rows = await tx
    .select({
      id: knowledgeEntries.id,
      title: knowledgeEntries.title,
      body: knowledgeEntries.body,
      status: knowledgeEntries.status,
      sourceType: knowledgeEntries.sourceType,
      sourceUrl: knowledgeEntries.sourceUrl,
      sourceRef: knowledgeEntries.sourceRef,
      sourceId: knowledgeEntries.sourceId,
      sourceTitle: knowledgeSources.title,
      sourceStatus: knowledgeSources.status,
      campaignId: knowledgeEntries.campaignId,
      offerId: knowledgeEntries.offerId,
      offerName: offers.name,
      categoryId: knowledgeEntries.categoryId,
      validFrom: knowledgeEntries.validFrom,
      validUntil: knowledgeEntries.validUntil,
      version: knowledgeEntries.version,
      tags: knowledgeEntries.tags,
      ownerUserId: knowledgeEntries.ownerUserId,
      ownerName: users.displayName,
      createdAt: knowledgeEntries.createdAt,
      updatedAt: knowledgeEntries.updatedAt,
      lastReviewedAt: knowledgeEntries.lastReviewedAt,
      retrievedAt: knowledgeEntries.retrievedAt,
      categoryKey: knowledgeCategories.systemKey,
      categoryName: knowledgeCategories.name,
      openConflicts: sql<number>`(select count(*)::int from knowledge_conflicts kc where kc.status = 'open' and kc.refs @> jsonb_build_array(jsonb_build_object('type', 'entry', 'id', ${qcol(knowledgeEntries.id)}::text)))`,
    })
    .from(knowledgeEntries)
    .leftJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeEntries.categoryId))
    .leftJoin(knowledgeSources, eq(knowledgeSources.id, knowledgeEntries.sourceId))
    .leftJoin(offers, eq(offers.id, knowledgeEntries.offerId))
    .leftJoin(users, eq(users.id, knowledgeEntries.ownerUserId))
    .where(and(...conds))
    .orderBy(desc(knowledgeEntries.updatedAt))
    .limit(500);
  const now = Date.now();
  return rows.map((r) => ({ ...r, expired: r.validUntil ? r.validUntil.getTime() <= now : false, usable: r.status === 'confirmed' && (!r.validUntil || r.validUntil.getTime() > now) && r.sourceStatus !== 'archived' && r.openConflicts === 0 }));
}

export async function knowledgeEntryDetail(tx: Tx, entryId: string) {
  const [entry] = (await listKnowledge(tx, { includeArchived: true })).filter((e) => e.id === entryId);
  const row = entry ?? null;
  if (!row) {
    const [exists] = await tx.select({ id: knowledgeEntries.id }).from(knowledgeEntries).where(eq(knowledgeEntries.id, entryId));
    if (!exists) throw notFound('Der Wissenseintrag');
  }
  const [full] = await tx.select({ sourceExcerpt: knowledgeEntries.sourceExcerpt }).from(knowledgeEntries).where(eq(knowledgeEntries.id, entryId));
  const versions = await tx
    .select({ version: knowledgeEntryVersions.version, title: knowledgeEntryVersions.title, body: knowledgeEntryVersions.body, status: knowledgeEntryVersions.status, changedByType: knowledgeEntryVersions.changedByType, changedByName: users.displayName, createdAt: knowledgeEntryVersions.createdAt })
    .from(knowledgeEntryVersions)
    .leftJoin(users, eq(users.id, knowledgeEntryVersions.changedBy))
    .where(eq(knowledgeEntryVersions.entryId, entryId))
    .orderBy(desc(knowledgeEntryVersions.version))
    .limit(50);
  const conflicts = await tx
    .select()
    .from(knowledgeConflicts)
    .where(and(inArray(knowledgeConflicts.status, ['open', 'dismissed']), sql`${knowledgeConflicts.refs} @> jsonb_build_array(jsonb_build_object('type', 'entry', 'id', ${entryId}::text))`))
    .orderBy(desc(knowledgeConflicts.updatedAt));
  return { entry: row, sourceExcerpt: full?.sourceExcerpt ?? null, versions, conflicts };
}

export async function knowledgeCategoriesOverview(tx: Tx) {
  return tx
    .select({
      id: knowledgeCategories.id,
      name: knowledgeCategories.name,
      systemKey: knowledgeCategories.systemKey,
      description: knowledgeCategories.description,
      sortOrder: knowledgeCategories.sortOrder,
      total: sql<number>`count(${knowledgeEntries.id}) filter (where ${knowledgeEntries.status} <> 'archived')::int`,
      confirmed: sql<number>`count(${knowledgeEntries.id}) filter (where ${knowledgeEntries.status} = 'confirmed')::int`,
      review: sql<number>`count(${knowledgeEntries.id}) filter (where ${knowledgeEntries.status} in ('draft','outdated'))::int`,
    })
    .from(knowledgeCategories)
    .leftJoin(knowledgeEntries, eq(knowledgeEntries.categoryId, knowledgeCategories.id))
    .where(isNull(knowledgeCategories.archivedAt))
    .groupBy(knowledgeCategories.id)
    .orderBy(asc(knowledgeCategories.sortOrder), asc(knowledgeCategories.name));
}

export async function listConflicts(tx: Tx, status: 'open' | 'all' = 'open') {
  return tx
    .select()
    .from(knowledgeConflicts)
    .where(status === 'open' ? eq(knowledgeConflicts.status, 'open') : undefined)
    .orderBy(desc(knowledgeConflicts.updatedAt))
    .limit(100);
}

/**
 * Quellengebundene Suche über nutzbares Wissen (Unternehmen + passende Kampagne).
 * Ohne Treffer: die zuletzt bestätigten Einträge als Grundkontext.
 */
export async function searchKnowledge(tx: Tx, query: string, opts: { campaignId?: string | null; limit?: number } = {}) {
  const limit = opts.limit ?? 6;
  const scope = opts.campaignId ? or(isNull(knowledgeEntries.campaignId), eq(knowledgeEntries.campaignId, opts.campaignId)) : isNull(knowledgeEntries.campaignId);
  const q = query.replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().slice(0, 300);
  let hits: { entryId: string; title: string; content: string; sourceType: string; sourceUrl: string | null; version: number; lastReviewedAt: Date | null }[] = [];
  const cols = { entryId: knowledgeEntries.id, title: knowledgeEntries.title, sourceType: knowledgeEntries.sourceType, sourceUrl: knowledgeEntries.sourceUrl, version: knowledgeEntries.version, lastReviewedAt: knowledgeEntries.lastReviewedAt };
  if (q) {
    // Wörter mit ODER verknüpfen, damit natürliche Fragen Treffer liefern; Relevanz über ts_rank
    const tsq = sql`to_tsquery('german', ${q
      .split(/\s+/)
      .filter((w) => w.length > 2)
      .slice(0, 12)
      .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
      .filter(Boolean)
      .join(' | ') || 'x'})`;
    hits = await tx
      .select({ ...cols, content: knowledgeChunks.content })
      .from(knowledgeChunks)
      .innerJoin(knowledgeEntries, and(eq(knowledgeEntries.id, knowledgeChunks.entryId), eq(knowledgeEntries.version, knowledgeChunks.entryVersion)))
      .where(and(usableKnowledge(), scope, sql`${knowledgeChunks.searchVector} @@ ${tsq}`))
      .orderBy(sql`ts_rank(${knowledgeChunks.searchVector}, ${tsq}) desc`)
      .limit(limit * 2);
    const seen = new Set<string>();
    hits = hits.filter((h) => (seen.has(h.entryId) ? false : (seen.add(h.entryId), true))).slice(0, limit);
  }
  if (hits.length < 2) {
    const base = await tx
      .select({ ...cols, content: knowledgeEntries.body })
      .from(knowledgeEntries)
      .where(and(usableKnowledge(), scope))
      .orderBy(desc(knowledgeEntries.lastReviewedAt))
      .limit(limit);
    const seen = new Set(hits.map((h) => h.entryId));
    hits = [...hits, ...base.filter((b) => !seen.has(b.entryId)).map((b) => ({ ...b, content: b.content.slice(0, 1200) }))].slice(0, limit);
  }
  return hits;
}

/** Status je Wissensbereich für die Setter-Übersicht (✓ nur bei nutzbarem Inhalt). */
const SETTER_AREAS = [
  { key: 'offer', label: 'Angebot & Leistungen', categories: ['offers'] },
  { key: 'company', label: 'Unternehmensinfos', categories: ['company'] },
  { key: 'faq', label: 'FAQs & Einwände', categories: ['faq_objections'] },
  { key: 'sales', label: 'Vertriebsprozess', categories: ['processes', 'sales_material'] },
] as const;

export async function knowledgeCoverage(tx: Tx) {
  const rows = await tx
    .select({ key: knowledgeCategories.systemKey, n: sql<number>`count(*)::int` })
    .from(knowledgeEntries)
    .innerJoin(knowledgeCategories, eq(knowledgeCategories.id, knowledgeEntries.categoryId))
    .where(usableKnowledge())
    .groupBy(knowledgeCategories.systemKey);
  const [activeOffers] = await tx.select({ n: sql<number>`count(*)::int` }).from(offers).where(eq(offers.status, 'active'));
  const by = new Map(rows.map((r) => [r.key, r.n]));
  return SETTER_AREAS.map((a) => {
    const entries = a.categories.reduce((n, c) => n + (by.get(c) ?? 0), 0);
    const extra = a.key === 'offer' ? (activeOffers?.n ?? 0) : 0;
    return { key: a.key, label: a.label, confirmedEntries: entries, activeOffers: extra, ready: entries + extra > 0 };
  });
}
