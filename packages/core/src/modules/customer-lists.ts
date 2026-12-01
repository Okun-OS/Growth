/**
 * Kundenlisten (Retargeting Stufe 3): Leads mit ausdrücklicher Werbe-Einwilligung als Custom Audience bei Meta –
 * zum Ausschließen aus neuen Anzeigengruppen (keine Werbung mehr für bereits gewonnene Leads) bzw. zur Nutzung im
 * Werbekonto. Übertragen werden nur SHA-256-Hashes von E-Mail und Telefon. Widerruf, Löschung oder Testlead → die
 * Person wird beim nächsten Abgleich wieder entfernt (stündlich bzw. sofort angestoßen).
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, customerListMembers, customerLists, integrationConnections, leads, withTenant, type Tx } from '@okun/db';
import { ExternalServiceError, metaMemberHashes, type CustomerListMember, type CustomerListProvider } from '@okun/integrations';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound, precondition } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { adAccountsFor } from './integrations.js';

type ListRow = typeof customerLists.$inferSelect;

function providerFor(deps: CoreDeps, list: Pick<ListRow, 'mode'>): CustomerListProvider | null {
  return list.mode === 'sandbox' ? deps.external.customerLists.meta.sandbox : (deps.external.customerLists.meta.live ?? null);
}

async function metaToken(deps: CoreDeps, tx: Tx, connectionId: string | null): Promise<string | null> {
  if (!connectionId) return null;
  const [conn] = await tx.select({ creds: integrationConnections.credentialsEncrypted, status: integrationConnections.status }).from(integrationConnections).where(eq(integrationConnections.id, connectionId));
  if (!conn?.creds || conn.status !== 'connected') return null;
  try {
    return (JSON.parse(deps.crypto.decrypt(conn.creds)) as { accessToken?: string }).accessToken ?? null;
  } catch {
    return null;
  }
}

/** Übersicht für die Einstellungen (ohne Hashes) */
export async function customerListsView(tx: Tx) {
  const lists = await tx.select().from(customerLists);
  const [eligible] = await tx.select({ n: sql<number>`count(distinct ${leads.contactId})::int` }).from(leads).innerJoin(contacts, eq(contacts.id, leads.contactId)).where(eligibleLead());
  return {
    eligibleContacts: eligible?.n ?? 0,
    lists: lists.map((l) => ({ id: l.id, platform: l.platform, mode: l.mode, name: l.name, status: l.status, excludeFromAds: l.excludeFromAds, memberCount: l.memberCount, lastSyncAt: l.lastSyncAt?.toISOString() ?? null, lastError: l.lastError, hasAudience: Boolean(l.externalId) })),
  };
}

/** Lead mit gültiger Werbe-Einwilligung, nicht gelöscht, kein Test, Kontakt mit E-Mail oder Telefon */
function eligibleLead() {
  return and(
    sql`(${leads.consent}->'marketing'->>'granted') = 'true'`,
    eq(leads.isTest, false),
    isNull(leads.erasedAt),
    isNull(contacts.erasedAt),
    sql`(${contacts.email} is not null or ${contacts.phoneNormalized} is not null)`,
  );
}

export const enableCustomerList = defineAction({
  name: 'customerList.enable',
  title: 'Kundenliste bei Meta einrichten',
  description: 'Legt im verbundenen Meta-Werbekonto eine Kundenliste an und hält sie mit allen Leads mit Werbe-Einwilligung abgeglichen (nur gehashte E-Mail/Telefon).',
  input: z.object({ platform: z.literal('meta'), excludeFromAds: z.boolean().default(true) }),
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, i) {
    const [existing] = await ctx.tx.select().from(customerLists).where(eq(customerLists.platform, i.platform));
    if (existing && existing.status !== 'disabled') throw precondition('Die Kundenliste ist bereits eingerichtet.');
    const [acc] = (await adAccountsFor(ctx.tx, 'meta')).filter((a) => a.permissionsOk);
    if (!acc) throw precondition('Bitte zuerst Meta im Integrationscenter verbinden und ein Werbekonto auswählen.');
    const list = { mode: acc.mode === 'sandbox' ? ('sandbox' as const) : ('live' as const) };
    const provider = providerFor(ctx.deps, list);
    if (!provider) throw new AppError('not_configured', 'Die Live-Anbindung an Meta ist in dieser Umgebung nicht eingerichtet.');
    const token = list.mode === 'live' ? await metaToken(ctx.deps, ctx.tx, acc.connectionId) : null;
    if (list.mode === 'live' && !token) throw precondition('Die Meta-Anmeldung ist abgelaufen. Bitte Meta im Integrationscenter erneut verbinden.');
    const name = 'OKUN Growth – Leads mit Werbe-Einwilligung';
    let audienceId: string;
    try {
      audienceId = (await provider.create(token, acc.externalId, name)).id;
    } catch (err) {
      if (err instanceof ExternalServiceError && /terms|tos\b/i.test(err.message)) throw precondition('Meta: Bitte im Werbekonto einmalig die Nutzungsbedingungen für Custom Audiences akzeptieren (Werbeanzeigenmanager → Zielgruppen).');
      throw err;
    }
    const values = { connectionId: acc.connectionId, mode: list.mode, externalId: audienceId, name, status: 'active' as const, excludeFromAds: i.excludeFromAds, memberCount: 0, lastError: null, lastSyncAt: null, createdBy: ctx.actor.userId, updatedAt: new Date() };
    const [row] = existing
      ? await ctx.tx.update(customerLists).set(values).where(eq(customerLists.id, existing.id)).returning()
      : await ctx.tx.insert(customerLists).values({ tenantId: ctx.tenantId, platform: i.platform, ...values }).returning();
    if (existing) await ctx.tx.delete(customerListMembers).where(eq(customerListMembers.listId, existing.id));
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'customer_list.enabled', targetType: 'customer_list', targetId: row!.id, changes: { platform: i.platform, mode: list.mode, excludeFromAds: i.excludeFromAds } });
    await enqueueJob(ctx.tx, 'customerLists.sync', { tenantId: ctx.tenantId, payload: { listId: row!.id }, singletonKey: `clist:${row!.id}:${Date.now()}` });
    return { data: { listId: row!.id, mode: list.mode }, summary: `Kundenliste bei Meta eingerichtet${list.mode === 'sandbox' ? ' (Testmodus – keine echte Übertragung)' : ''} – nur Leads mit Werbe-Einwilligung werden übertragen`, object: { type: 'customer_list', id: row!.id, linkPath: '/settings/tracking' } };
  },
});

export const updateCustomerList = defineAction({
  name: 'customerList.update',
  title: 'Kundenliste einstellen',
  description: 'Legt fest, ob Personen der Kundenliste von neuen Anzeigengruppen ausgeschlossen werden.',
  input: z.object({ listId: z.uuid(), excludeFromAds: z.boolean() }),
  permission: 'integration:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, i) {
    const [l] = await ctx.tx.select().from(customerLists).where(eq(customerLists.id, i.listId));
    if (!l) throw notFound('Kundenliste');
    await ctx.tx.update(customerLists).set({ excludeFromAds: i.excludeFromAds, updatedAt: new Date() }).where(eq(customerLists.id, l.id));
    return { data: { listId: l.id }, summary: i.excludeFromAds ? 'Leads der Kundenliste werden von neuen Anzeigengruppen ausgeschlossen' : 'Kundenliste wird nicht mehr zum Ausschließen genutzt' };
  },
});

export const disableCustomerList = defineAction({
  name: 'customerList.disable',
  title: 'Kundenliste löschen',
  description: 'Löscht die Kundenliste beim Anbieter und die gespeicherten Hashes bei OKUN.',
  input: z.object({ listId: z.uuid(), confirm: z.literal(true) }),
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, i) {
    const [l] = await ctx.tx.select().from(customerLists).where(eq(customerLists.id, i.listId));
    if (!l) throw notFound('Kundenliste');
    const provider = providerFor(ctx.deps, l);
    if (provider && l.externalId) {
      const token = l.mode === 'live' ? await metaToken(ctx.deps, ctx.tx, l.connectionId) : null;
      if (l.mode === 'live' && !token) throw precondition('Die Meta-Anmeldung ist abgelaufen – die Liste kann erst nach erneuter Verbindung gelöscht werden.');
      await provider.drop(token, l.externalId);
    }
    await ctx.tx.delete(customerListMembers).where(eq(customerListMembers.listId, l.id));
    await ctx.tx.update(customerLists).set({ status: 'disabled', externalId: null, memberCount: 0, updatedAt: new Date() }).where(eq(customerLists.id, l.id));
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'customer_list.deleted', targetType: 'customer_list', targetId: l.id, changes: { platform: l.platform } });
    return { data: { listId: l.id }, summary: 'Kundenliste beim Anbieter gelöscht, gespeicherte Hashes entfernt' };
  },
});

export const syncCustomerListsNow = defineAction({
  name: 'customerList.syncNow',
  title: 'Kundenliste jetzt abgleichen',
  description: 'Gleicht die Kundenliste sofort ab (neue Einwilligungen hinzufügen, Widerrufe und Löschungen entfernen).',
  input: z.object({}),
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx) {
    const lists = await ctx.tx.select({ id: customerLists.id }).from(customerLists).where(eq(customerLists.status, 'active'));
    for (const l of lists) await enqueueJob(ctx.tx, 'customerLists.sync', { tenantId: ctx.tenantId, payload: { listId: l.id }, singletonKey: `clist:${l.id}:${Date.now()}` });
    return { data: { lists: lists.length }, summary: lists.length ? 'Abgleich gestartet' : 'Keine aktive Kundenliste' };
  },
});

/** Werbe-Einwilligung einer Person widerrufen (alle ihre Anfragen) – Entfernung aus Kundenlisten beim nächsten Abgleich */
export const revokeAdConsent = defineAction({
  name: 'lead.revokeAdConsent',
  title: 'Werbe-Einwilligung widerrufen',
  description: 'Vermerkt den Widerruf der Werbe-Einwilligung für alle Anfragen der Person und entfernt sie aus den Kundenlisten.',
  input: z.object({ leadId: z.uuid() }),
  permission: 'lead:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, i) {
    const [lead] = await ctx.tx.select({ id: leads.id, contactId: leads.contactId }).from(leads).where(eq(leads.id, i.leadId));
    if (!lead) throw notFound('Lead');
    const now = new Date().toISOString();
    const res = await ctx.tx
      .update(leads)
      .set({ consent: sql`jsonb_set(${leads.consent}, '{marketing}', coalesce(${leads.consent}->'marketing', '{}'::jsonb) || ${JSON.stringify({ granted: false, revokedAt: now })}::jsonb)`, updatedAt: new Date() })
      .where(and(eq(leads.contactId, lead.contactId), sql`${leads.consent} ? 'marketing'`))
      .returning({ id: leads.id });
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'lead.ad_consent_revoked', targetType: 'lead', targetId: lead.id, changes: { leads: res.length } });
    const lists = await ctx.tx.select({ id: customerLists.id }).from(customerLists).where(eq(customerLists.status, 'active'));
    for (const l of lists) await enqueueJob(ctx.tx, 'customerLists.sync', { tenantId: ctx.tenantId, payload: { listId: l.id }, singletonKey: `clist:${l.id}:${Date.now()}` });
    return { data: { leads: res.length }, summary: res.length ? 'Werbe-Einwilligung widerrufen – die Person wird aus den Kundenlisten entfernt' : 'Für diese Person lag keine Werbe-Einwilligung vor' };
  },
});

/** Abgleich einer Liste: neue Einwilligungen hinzufügen, Widerrufe/Löschungen/geänderte Daten entfernen */
export async function syncCustomerList(deps: CoreDeps, tenantId: string, listId: string) {
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [list] = await tx.select().from(customerLists).where(eq(customerLists.id, listId));
    if (!list || list.status === 'disabled' || !list.externalId) return null;
    const eligibleRows = await tx.selectDistinct({ contactId: contacts.id, email: contacts.email, phone: contacts.phoneNormalized }).from(leads).innerJoin(contacts, eq(contacts.id, leads.contactId)).where(eligibleLead());
    const members = await tx.select().from(customerListMembers).where(eq(customerListMembers.listId, list.id));
    const token = list.mode === 'live' ? await metaToken(deps, tx, list.connectionId) : null;
    return { list, eligibleRows, members, token };
  });
  if (!data) return { skipped: 'inactive' };
  const { list, eligibleRows, members, token } = data;
  const provider = providerFor(deps, list);
  if (!provider || (list.mode === 'live' && !token)) {
    await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.update(customerLists).set({ status: 'error', lastError: { message: 'Meta-Verbindung fehlt oder ist abgelaufen – bitte erneut verbinden.', at: new Date().toISOString() } }).where(eq(customerLists.id, list.id)));
    return { failed: 'no_connection' };
  }
  const eligible = new Map<string, CustomerListMember>();
  for (const r of eligibleRows) {
    const h = metaMemberHashes(r.email ? String(r.email) : null, r.phone);
    if (h.email || h.phone) eligible.set(r.contactId, h);
  }
  const current = new Map(members.map((m) => [m.contactId, { email: m.emailHash, phone: m.phoneHash } as CustomerListMember]));
  const same = (a: CustomerListMember, b: CustomerListMember) => a.email === b.email && a.phone === b.phone;
  const toRemove = [...current.entries()].filter(([id, h]) => !eligible.has(id) || !same(eligible.get(id)!, h));
  const toAdd = [...eligible.entries()].filter(([id, h]) => !current.has(id) || !same(current.get(id)!, h));
  try {
    // Zuerst entfernen (Widerruf hat Vorrang), dann hinzufügen
    if (toRemove.length) await provider.remove(token, list.externalId!, toRemove.map(([, h]) => h));
    if (toAdd.length) await provider.add(token, list.externalId!, toAdd.map(([, h]) => h));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unbekannter Fehler';
    await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => tx.update(customerLists).set({ status: 'error', lastError: { message: message.slice(0, 500), at: new Date().toISOString() }, updatedAt: new Date() }).where(eq(customerLists.id, list.id)));
    if (err instanceof ExternalServiceError && err.retryable) throw err;
    return { failed: err instanceof ExternalServiceError ? err.code : 'error' };
  }
  await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    for (const [id] of toRemove) await tx.delete(customerListMembers).where(and(eq(customerListMembers.listId, list.id), eq(customerListMembers.contactId, id)));
    for (const [id, h] of toAdd) {
      await tx
        .insert(customerListMembers)
        .values({ tenantId, listId: list.id, contactId: id, emailHash: h.email, phoneHash: h.phone })
        .onConflictDoUpdate({ target: [customerListMembers.listId, customerListMembers.contactId], set: { emailHash: h.email, phoneHash: h.phone, syncedAt: new Date() } });
    }
    await tx.update(customerLists).set({ status: 'active', memberCount: eligible.size, lastSyncAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(customerLists.id, list.id));
  });
  return { added: toAdd.length, removed: toRemove.length, members: eligible.size, mode: list.mode };
}

/** Stündlicher Abgleich aller aktiven Listen (Systemrolle nur für die Verteilung) */
async function fanOutCustomerListSync(deps: CoreDeps) {
  const rows = await deps.db.system.select({ id: customerLists.id, tenantId: customerLists.tenantId }).from(customerLists).where(eq(customerLists.status, 'active'));
  for (const r of rows) await enqueueJob(deps.db.system, 'customerLists.sync', { tenantId: r.tenantId, payload: { listId: r.id }, singletonKey: `clist:${r.id}` });
  return { scheduled: rows.length };
}

/** Für die Veröffentlichung: Kundenliste, die neue Meta-Anzeigengruppen ausschließen sollen */
export async function metaExclusionAudience(tx: Tx): Promise<string | null> {
  const [l] = await tx.select({ externalId: customerLists.externalId, status: customerLists.status, exclude: customerLists.excludeFromAds }).from(customerLists).where(eq(customerLists.platform, 'meta'));
  return l?.externalId && l.status !== 'disabled' && l.exclude ? l.externalId : null;
}

registerJobHandlers((deps) => ({
  'customerLists.sync': async (job) => syncCustomerList(deps, String(job.tenantId), String(job.payload.listId)),
  'customerLists.syncAll': async () => fanOutCustomerListSync(deps),
}));

export const customerListActions = [enableCustomerList, updateCustomerList, disableCustomerList, syncCustomerListsNow, revokeAdConsent];
