/**
 * Unternehmensprofil, Angebote, Zielgruppen (U01–U22, O17–O23).
 * Änderungen werden versioniert; laufende Kampagnen werden nicht unbemerkt geändert (U19, U37).
 */
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  aiProfiles,
  brandProfiles,
  campaigns,
  companyProfiles,
  companyProfileVersions,
  knowledgeEntries,
  offerVersions,
  offers,
  personas,
  type Claim,
  type Tx,
  qcol,
} from '@okun/db';
import { defineAction } from '../actions/framework.js';
import { diffSnapshots, OFFER_VERSION_FIELDS, PROFILE_VERSION_FIELDS } from '@okun/shared';
import { notFound, precondition } from '../errors.js';
import { detectKnowledgeConflicts } from './knowledge-conflicts.js';

const claimInput = z.object({ id: z.string().max(64).optional(), title: z.string().trim().max(120), text: z.string().trim().max(600), confirmed: z.boolean().default(false) });

const PROFILE_FIELDS = ['legalName', 'legalForm', 'industry', 'website', 'location', 'sizeRange', 'contactEmail', 'contactPhone', 'responsiblePerson', 'description'] as const;
/** Pflichtfelder für den Profilstatus (U08); optionale Angaben blockieren nicht. */
export const PROFILE_REQUIRED: (typeof PROFILE_FIELDS)[number][] = ['legalName', 'industry', 'description'];

export async function getCompanyProfile(tx: Tx, tenantId: string) {
  const [p] = await tx.select().from(companyProfiles).where(eq(companyProfiles.tenantId, tenantId));
  if (!p) throw notFound('Unternehmensprofil');
  return p;
}

export async function profileStatus(tx: Tx, tenantId: string) {
  const p = await getCompanyProfile(tx, tenantId);
  const [offerCount] = await tx.select({ n: sql<number>`count(*)::int` }).from(offers).where(and(eq(offers.tenantId, tenantId), ne(offers.status, 'archived')));
  const [personaCount] = await tx.select({ n: sql<number>`count(*)::int` }).from(personas).where(and(eq(personas.tenantId, tenantId), ne(personas.status, 'archived')));
  const [brand] = await tx.select().from(brandProfiles).where(eq(brandProfiles.tenantId, tenantId));
  const [knowledgeCount] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeEntries).where(eq(knowledgeEntries.status, 'confirmed'));
  const profileRows = await tx.select({ status: aiProfiles.status }).from(aiProfiles);
  const checks = [
    { key: 'company', label: 'Unternehmensdaten', done: PROFILE_REQUIRED.every((f) => String(p[f] ?? '').trim().length > 0), required: true },
    { key: 'offers', label: 'Angebote & Leistungen', done: (offerCount?.n ?? 0) > 0, required: true },
    { key: 'personas', label: 'Zielgruppen & Personas', done: (personaCount?.n ?? 0) > 0, required: false },
    { key: 'brand', label: 'Marke & Branding', done: Boolean(brand && (brand.colors.length > 0 || brand.logoAssetIds.length > 0)), required: false },
    { key: 'knowledge', label: 'Wissensbasis (Dokumente & Inhalte)', done: (knowledgeCount?.n ?? 0) > 0, required: false },
    { key: 'ai_profiles', label: 'KI-Profile & Tonalität', done: profileRows.length >= 3 && profileRows.every((r) => r.status === 'active'), required: false },
  ];
  const required = checks.filter((c) => c.required);
  const percent = Math.round((required.filter((c) => c.done).length / required.length) * 100);
  const missing = checks.filter((c) => !c.done);
  return { percent, checks, missing };
}

export const updateCompanyProfile = defineAction({
  name: 'company.updateProfile',
  title: 'Unternehmensprofil speichern',
  description: 'Speichert Stammdaten, Beschreibung, USPs oder Referenzen des Unternehmensprofils. Nur bestätigte Angaben als bestätigt markieren.',
  input: z.object({
    legalName: z.string().trim().max(160).optional(),
    legalForm: z.string().trim().max(60).optional(),
    industry: z.string().trim().max(120).optional(),
    website: z.string().trim().max(300).optional(),
    location: z.string().trim().max(160).optional(),
    sizeRange: z.string().trim().max(60).optional(),
    contactEmail: z.string().trim().max(254).optional(),
    contactPhone: z.string().trim().max(60).optional(),
    responsiblePerson: z.string().trim().max(120).optional(),
    description: z.string().trim().max(4000).optional(),
    usps: z.array(claimInput).max(20).optional(),
    references: z.array(claimInput).max(30).optional(),
    confirmFields: z.array(z.enum(PROFILE_FIELDS)).max(12).optional(),
  }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const current = await getCompanyProfile(ctx.tx, ctx.tenantId);
    await ctx.tx.insert(companyProfileVersions).values({
      tenantId: ctx.tenantId,
      version: current.version,
      snapshot: current as unknown as Record<string, unknown>,
      changedBy: ctx.actor.userId,
      changedByType: ctx.actor.type === 'ai' ? 'ai' : 'user',
    }).onConflictDoNothing();
    const { confirmFields, usps, references, ...fields } = input;
    const normClaims = (list?: z.infer<typeof claimInput>[]): Claim[] | undefined =>
      list?.map((c) => ({ id: c.id ?? randomUUID(), title: c.title, text: c.text, confirmed: ctx.actor.type === 'ai' ? false : c.confirmed }));
    // KI-Änderungen gelten als unbestätigt, bis der Nutzer bestätigt (O23)
    const changedKeys = Object.keys(fields);
    let confirmed = current.confirmedFields.filter((f) => !changedKeys.includes(f) || ctx.actor.type !== 'ai');
    // Eigene Eingaben des Nutzers gelten als bestätigt; KI-Vorschläge bleiben unbestätigt, bis der Nutzer sie bestätigt.
    if (ctx.actor.type !== 'ai') {
      const own = changedKeys.filter((k) => (PROFILE_FIELDS as readonly string[]).includes(k));
      confirmed = [...new Set([...confirmed, ...own, ...(confirmFields ?? [])])];
    }
    const [updated] = await ctx.tx
      .update(companyProfiles)
      .set({
        ...fields,
        ...(usps ? { usps: normClaims(usps) } : {}),
        ...(references ? { references: normClaims(references) } : {}),
        confirmedFields: confirmed,
        version: current.version + 1,
        updatedBy: ctx.actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(companyProfiles.tenantId, ctx.tenantId))
      .returning();
    return {
      data: updated!,
      summary: ctx.actor.type === 'ai' ? 'Unternehmensprofil als Entwurf aktualisiert (bitte prüfen und bestätigen)' : 'Unternehmensprofil gespeichert',
      object: { type: 'company_profile', id: ctx.tenantId, linkPath: '/settings/company' },
    };
  },
});

// ---------------------------------------------------------------- Angebote

const offerInput = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).default(''),
  services: z.array(z.string().trim().max(200)).max(30).default([]),
  benefits: z.array(z.string().trim().max(300)).max(30).default([]),
  priceText: z.string().trim().max(300).default(''),
  conditions: z.string().trim().max(1000).default(''),
  targetAudienceText: z.string().trim().max(1000).default(''),
  exclusions: z.string().trim().max(1000).default(''),
  sellingPoints: z.array(z.string().trim().max(300)).max(20).default([]),
});

export const createOffer = defineAction({
  name: 'offer.create',
  title: 'Angebot anlegen',
  description: 'Legt ein Angebot (Leistung/Produkt) im Unternehmensprofil an. Keine Preise erfinden; unbekannte Preise leer lassen.',
  input: offerInput.extend({ activate: z.boolean().default(false) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { activate, ...data } = input;
    const [offer] = await ctx.tx
      .insert(offers)
      .values({ tenantId: ctx.tenantId, ...data, status: activate && ctx.actor.type !== 'ai' ? 'active' : 'draft', source: ctx.actor.type === 'ai' ? 'ai' : 'manual', createdBy: ctx.actor.userId })
      .returning();
    await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return { data: offer!, summary: `Angebot „${offer!.name}“ ${offer!.status === 'active' ? 'angelegt und aktiviert' : 'als Entwurf angelegt'}`, object: { type: 'offer', id: offer!.id, linkPath: `/settings/company/offers?offer=${offer!.id}` } };
  },
});

export const updateOffer = defineAction({
  name: 'offer.update',
  title: 'Angebot bearbeiten',
  description: 'Ändert ein bestehendes Angebot. Die vorherige Version wird gesichert; laufende Kampagnen behalten ihre Angebotsversion.',
  input: offerInput.partial().extend({ offerId: z.string().uuid(), status: z.enum(['draft', 'active', 'archived']).optional() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { offerId, status, ...patch } = input;
    const [cur] = await ctx.tx.select().from(offers).where(eq(offers.id, offerId));
    if (!cur) throw notFound('Angebot');
    await ctx.tx.insert(offerVersions).values({ tenantId: ctx.tenantId, offerId, version: cur.version, snapshot: cur as unknown as Record<string, unknown>, changedBy: ctx.actor.userId }).onConflictDoNothing();
    const nextStatus = status && ctx.actor.type === 'ai' && status === 'active' ? cur.status : status;
    const [updated] = await ctx.tx
      .update(offers)
      .set({ ...patch, ...(nextStatus ? { status: nextStatus } : {}), version: cur.version + 1, updatedAt: new Date(), ...(nextStatus === 'archived' ? { archivedAt: new Date() } : {}) })
      .where(eq(offers.id, offerId))
      .returning();
    await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return { data: updated!, summary: `Angebot „${updated!.name}“ gespeichert (Version ${updated!.version})`, object: { type: 'offer', id: offerId, linkPath: `/settings/company/offers?offer=${offerId}` } };
  },
});

export async function listOffers(tx: Tx, includeArchived = false) {
  const rows = await tx
    .select({
      offer: offers,
      activeCampaigns: sql<number>`(select count(*)::int from campaigns c where c.offer_id = ${qcol(offers.id)} and c.status in ('active','paused','draft'))`,
    })
    .from(offers)
    .where(includeArchived ? undefined : ne(offers.status, 'archived'))
    .orderBy(desc(offers.updatedAt));
  return rows.map((r) => ({ ...r.offer, activeCampaigns: r.activeCampaigns }));
}

// ---------------------------------------------------------------- Zielgruppen

const personaInput = z.object({
  name: z.string().trim().min(2).max(120),
  offerId: z.string().uuid().nullable().optional(),
  industry: z.string().trim().max(200).default(''),
  companySize: z.string().trim().max(120).default(''),
  role: z.string().trim().max(200).default(''),
  region: z.string().trim().max(200).default(''),
  needs: z.string().trim().max(1000).default(''),
  motivations: z.string().trim().max(1000).default(''),
  exclusions: z.string().trim().max(1000).default(''),
});

export const createPersona = defineAction({
  name: 'persona.create',
  title: 'Zielgruppe anlegen',
  description: 'Legt ein Wunschkundenprofil (Persona) an. Strategische Zielgruppe, nicht das technische Plattform-Targeting.',
  input: personaInput,
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [p] = await ctx.tx
      .insert(personas)
      .values({ tenantId: ctx.tenantId, ...input, offerId: input.offerId ?? null, source: ctx.actor.type === 'ai' ? 'ai' : 'manual', status: ctx.actor.type === 'ai' ? 'draft' : 'confirmed' })
      .returning();
    return { data: p!, summary: `Zielgruppe „${p!.name}“ ${p!.status === 'draft' ? 'als Vorschlag' : ''} angelegt`.replace('  ', ' '), object: { type: 'persona', id: p!.id, linkPath: '/settings/company/personas' } };
  },
});

export const updatePersona = defineAction({
  name: 'persona.update',
  title: 'Zielgruppe bearbeiten',
  description: 'Ändert oder bestätigt eine Zielgruppe.',
  input: personaInput.partial().extend({ personaId: z.string().uuid(), status: z.enum(['draft', 'confirmed', 'archived']).optional() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const { personaId, status, ...patch } = input;
    const nextStatus = status === 'confirmed' && ctx.actor.type === 'ai' ? undefined : status;
    const [p] = await ctx.tx.update(personas).set({ ...patch, ...(nextStatus ? { status: nextStatus } : {}), updatedAt: new Date() }).where(eq(personas.id, personaId)).returning();
    if (!p) throw notFound('Zielgruppe');
    return { data: p, summary: `Zielgruppe „${p.name}“ gespeichert`, object: { type: 'persona', id: p.id, linkPath: '/settings/company/personas' } };
  },
});

export async function listPersonas(tx: Tx) {
  return tx.select().from(personas).where(ne(personas.status, 'archived')).orderBy(desc(personas.updatedAt));
}

export async function campaignsUsingOffer(tx: Tx, offerId: string) {
  return tx.select({ id: campaigns.id, name: campaigns.name, status: campaigns.status }).from(campaigns).where(and(eq(campaigns.offerId, offerId), isNull(campaigns.archivedAt)));
}

// ---------------------------------------------------------------- Versionsverlauf & Wiederherstellung (U37)

const PROFILE_CONTENT_KEYS = [...PROFILE_FIELDS, 'usps', 'references'] as const;
const OFFER_CONTENT_KEYS = ['name', 'description', 'services', 'benefits', 'priceText', 'conditions', 'targetAudienceText', 'exclusions', 'sellingPoints'] as const;
const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

interface VersionState {
  version: number;
  content: Record<string, unknown>;
  savedAt: string | null;
  changedBy: string | null;
  changedByType: string | null;
}

/** Stände in aufsteigender Reihenfolge; je Stand die Änderungen gegenüber dem Vorgänger und wer sie gemacht hat. */
function historyEntries(states: VersionState[], fields: typeof PROFILE_VERSION_FIELDS, currentVersion: number) {
  return states
    .map((st, i) => ({
      version: st.version,
      isCurrent: st.version === currentVersion,
      // Die Änderung zu diesem Stand speichert der Vorgänger (Zeitpunkt und Person der Änderung)
      changedAt: i > 0 ? states[i - 1]!.savedAt : null,
      changedBy: i > 0 ? states[i - 1]!.changedBy : null,
      changedByType: i > 0 ? states[i - 1]!.changedByType : null,
      changes: diffSnapshots(i > 0 ? states[i - 1]!.content : null, st.content, fields),
    }))
    .reverse();
}

export async function companyProfileHistory(tx: Tx, tenantId: string) {
  const current = await getCompanyProfile(tx, tenantId);
  const rows = await tx
    .select({ version: companyProfileVersions.version, snapshot: companyProfileVersions.snapshot, createdAt: companyProfileVersions.createdAt, changedByType: companyProfileVersions.changedByType, changedBy: sql<string | null>`(select u.display_name from users u where u.id = ${qcol(companyProfileVersions.changedBy)})` })
    .from(companyProfileVersions)
    .orderBy(desc(companyProfileVersions.version))
    .limit(50);
  const states: VersionState[] = [...rows].reverse().filter((r) => r.version < current.version).map((r) => ({ version: r.version, content: pick(r.snapshot, PROFILE_CONTENT_KEYS), savedAt: r.createdAt.toISOString(), changedBy: r.changedBy, changedByType: r.changedByType }));
  states.push({ version: current.version, content: pick(current as unknown as Record<string, unknown>, PROFILE_CONTENT_KEYS), savedAt: null, changedBy: null, changedByType: null });
  return { currentVersion: current.version, entries: historyEntries(states, PROFILE_VERSION_FIELDS, current.version) };
}

export async function offerHistory(tx: Tx, offerId: string) {
  const [cur] = await tx.select().from(offers).where(eq(offers.id, offerId));
  if (!cur) throw notFound('Angebot');
  const rows = await tx
    .select({ version: offerVersions.version, snapshot: offerVersions.snapshot, createdAt: offerVersions.createdAt, changedBy: sql<string | null>`(select u.display_name from users u where u.id = ${qcol(offerVersions.changedBy)})` })
    .from(offerVersions)
    .where(eq(offerVersions.offerId, offerId))
    .orderBy(desc(offerVersions.version))
    .limit(50);
  const states: VersionState[] = [...rows].reverse().filter((r) => r.version < cur.version).map((r) => ({ version: r.version, content: pick(r.snapshot, OFFER_CONTENT_KEYS), savedAt: r.createdAt.toISOString(), changedBy: r.changedBy, changedByType: null }));
  states.push({ version: cur.version, content: pick(cur as unknown as Record<string, unknown>, OFFER_CONTENT_KEYS), savedAt: null, changedBy: null, changedByType: null });
  const [usage] = await tx.select({ n: sql<number>`count(*)::int` }).from(campaigns).where(and(eq(campaigns.offerId, offerId), ne(campaigns.status, 'archived')));
  return { currentVersion: cur.version, campaignsUsingOffer: usage?.n ?? 0, entries: historyEntries(states, OFFER_VERSION_FIELDS, cur.version) };
}

export const restoreCompanyVersion = defineAction({
  name: 'company.restoreVersion',
  title: 'Profilstand wiederherstellen',
  description: 'Stellt einen früheren Stand des Unternehmensprofils als neue Version wieder her. Der aktuelle Stand bleibt im Verlauf erhalten.',
  input: z.object({ version: z.number().int().positive() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const current = await getCompanyProfile(ctx.tx, ctx.tenantId);
    if (input.version >= current.version) throw precondition('Dieser Stand ist bereits aktuell.');
    const [row] = await ctx.tx.select().from(companyProfileVersions).where(eq(companyProfileVersions.version, input.version));
    if (!row) throw notFound('Version');
    await ctx.tx.insert(companyProfileVersions).values({ tenantId: ctx.tenantId, version: current.version, snapshot: current as unknown as Record<string, unknown>, changedBy: ctx.actor.userId, changedByType: 'user' }).onConflictDoNothing();
    const snap = row.snapshot;
    const [updated] = await ctx.tx
      .update(companyProfiles)
      .set({ ...(pick(snap, PROFILE_CONTENT_KEYS) as Partial<typeof companyProfiles.$inferInsert>), confirmedFields: Array.isArray(snap.confirmedFields) ? (snap.confirmedFields as string[]) : current.confirmedFields, version: current.version + 1, updatedBy: ctx.actor.userId, updatedAt: new Date() })
      .where(eq(companyProfiles.tenantId, ctx.tenantId))
      .returning({ version: companyProfiles.version });
    await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return { data: { version: updated!.version }, summary: `Stand von Version ${input.version} als Version ${updated!.version} wiederhergestellt`, object: { type: 'company_profile', id: ctx.tenantId, linkPath: '/settings/company' } };
  },
});

export const restoreOfferVersion = defineAction({
  name: 'offer.restoreVersion',
  title: 'Angebotsstand wiederherstellen',
  description: 'Stellt einen früheren Stand eines Angebots als neue Version wieder her. Status und laufende Kampagnen (feste Angebotsversion) bleiben unverändert.',
  input: z.object({ offerId: z.uuid(), version: z.number().int().positive() }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [cur] = await ctx.tx.select().from(offers).where(eq(offers.id, input.offerId)).for('update');
    if (!cur) throw notFound('Angebot');
    if (input.version >= cur.version) throw precondition('Dieser Stand ist bereits aktuell.');
    const [row] = await ctx.tx.select().from(offerVersions).where(and(eq(offerVersions.offerId, cur.id), eq(offerVersions.version, input.version)));
    if (!row) throw notFound('Version');
    await ctx.tx.insert(offerVersions).values({ tenantId: ctx.tenantId, offerId: cur.id, version: cur.version, snapshot: cur as unknown as Record<string, unknown>, changedBy: ctx.actor.userId }).onConflictDoNothing();
    const [updated] = await ctx.tx
      .update(offers)
      .set({ ...(pick(row.snapshot, OFFER_CONTENT_KEYS) as Partial<typeof offers.$inferInsert>), version: cur.version + 1, updatedAt: new Date() })
      .where(eq(offers.id, cur.id))
      .returning({ version: offers.version, name: offers.name });
    await detectKnowledgeConflicts(ctx.tx, ctx.tenantId);
    return { data: { version: updated!.version }, summary: `„${updated!.name}“: Stand von Version ${input.version} als Version ${updated!.version} wiederhergestellt`, object: { type: 'offer', id: cur.id, linkPath: `/settings/company/offers?offer=${cur.id}` } };
  },
});

export const companyActions = [updateCompanyProfile, createOffer, updateOffer, createPersona, updatePersona, restoreCompanyVersion, restoreOfferVersion];
