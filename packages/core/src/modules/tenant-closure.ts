/**
 * Kontoschließung (SA39). Keine pauschale DSGVO-Konformitätsgarantie – Fristen und Aufbewahrung sind Parameter.
 *
 *  1. Antrag: Inhaberin bzw. Inhaber beantragt die Schließung (`account.requestClosure`) oder zieht sie zurück.
 *     Nicht durch Growth AI. Vertrags- und Kündigungsbedingungen sind kommerziell offen und werden von OKUN geprüft.
 *  2. Ausführung durch OKUN (Superadmin, Geschäftsführung): nur ohne laufende Kampagnen und offene Reklamationen.
 *     Konto wird gesperrt (Status „gekündigt“), Verbindungen getrennt und Zugangsdaten entfernt, API-Schlüssel
 *     widerrufen, Webhooks und Setter angehalten; Hintergrundjobs pausieren über den Kontostatus.
 *     Bis zum Löschtermin (TENANT_PURGE_GRACE_DAYS) kann OKUN das Konto wieder aktivieren.
 *  3. Löschung (Worker, Mandanten-Fan-out): alle Mandantendaten und Dateien werden gelöscht. Aufbewahrt bleiben
 *     Rechnungen, Abrechnungsnachweise je Lead (die zugehörigen Leads nur anonymisiert), Reklamationsentscheidungen,
 *     Tarifverträge, das Register der Datenschutzvorgänge, das manipulationsgeschützte Audit-Log und dieser Antrag.
 *     Nutzerkonten ohne weitere Mitgliedschaft werden anonymisiert, Anmeldedaten gelöscht.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  apiKeys,
  assets,
  authIdentities,
  authLocalCredentials,
  authTokens,
  billingLeadRecords,
  campaignPlatforms,
  campaigns,
  contacts,
  integrationConnections,
  invoices,
  leadDisputes,
  leads,
  memberships,
  mfaTotp,
  privacyRequests,
  sessions,
  setterConfigs,
  tenantClosures,
  tenantExports,
  tenants,
  users,
  webhookEndpoints,
  withTenant,
  type TenantClosureResult,
  type Tx,
} from '@okun/db';
import { CLOSURE_REASONS, formatDateTimeDe } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound, precondition } from '../errors.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { INTEGRATION_CATALOG } from './integrations.js';

const ERASED = '[gelöscht]';
/** Bleiben nach der Löschung als Nachweis erhalten (Abrechnung, Verträge, Datenschutzvorgänge, Audit). */
export const CLOSURE_RETAINED_TABLES = ['tenant_closures', 'invoices', 'billing_lead_records', 'billing_lead_adjustments', 'lead_disputes', 'tariff_contracts', 'privacy_requests', 'audit_log'] as const;
const RETAINED = new Set<string>(CLOSURE_RETAINED_TABLES);

const providerName = (p: string) => INTEGRATION_CATALOG.find((c) => c.provider === p)?.name ?? p;
const normalizeName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

// ---------------------------------------------------------------- Voraussetzungen

export interface ClosureBlocker {
  key: 'live_campaigns' | 'open_disputes';
  label: string;
  count: number;
}

/** Was eine Ausführung verhindert: laufende Kampagnen (externe Ausspielung) und offene Reklamationen. */
export async function closureBlockers(tx: Tx): Promise<ClosureBlocker[]> {
  const [live] = await tx
    .select({ n: sql<number>`count(distinct ${campaigns.id})::int` })
    .from(campaigns)
    .leftJoin(campaignPlatforms, eq(campaignPlatforms.campaignId, campaigns.id))
    .where(or(eq(campaigns.status, 'active'), inArray(campaignPlatforms.status, ['submitting', 'in_review', 'active'])));
  const [disputes] = await tx.select({ n: sql<number>`count(*)::int` }).from(leadDisputes).where(inArray(leadDisputes.status, ['open', 'in_review']));
  const out: ClosureBlocker[] = [];
  if (live?.n) out.push({ key: 'live_campaigns', label: `${live.n} laufende Kampagne(n) – bitte zuerst pausieren oder beenden`, count: live.n });
  if (disputes?.n) out.push({ key: 'open_disputes', label: `${disputes.n} offene Reklamation(en) – Entscheidung abwarten`, count: disputes.n });
  return out;
}

/** Kommerzielle Hinweise für OKUN (keine Sperre – die Bedingungen sind vertraglich zu klären). */
async function commercialInfo(tx: Tx) {
  const [unbilled] = await tx
    .select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${billingLeadRecords.priceCents}), 0)::int` })
    .from(billingLeadRecords)
    .where(and(eq(billingLeadRecords.status, 'billable'), isNull(billingLeadRecords.invoiceId)));
  const [open] = await tx.select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${invoices.netCents}), 0)::int` }).from(invoices).where(eq(invoices.status, 'open'));
  return { unbilledLeads: unbilled?.n ?? 0, unbilledCents: unbilled?.cents ?? 0, openInvoices: open?.n ?? 0, openInvoiceCents: open?.cents ?? 0 };
}

// ---------------------------------------------------------------- Kundenseite

export async function closureOverview(deps: CoreDeps, tx: Tx) {
  const history = await tx
    .select({
      id: tenantClosures.id,
      status: tenantClosures.status,
      reason: tenantClosures.reason,
      comment: tenantClosures.comment,
      requestedAt: tenantClosures.requestedAt,
      requestedBy: users.displayName,
      decidedAt: tenantClosures.decidedAt,
      decisionNote: tenantClosures.decisionNote,
    })
    .from(tenantClosures)
    .leftJoin(users, eq(users.id, tenantClosures.requestedBy))
    .orderBy(desc(tenantClosures.requestedAt))
    .limit(5);
  const current = history.find((h) => h.status === 'requested') ?? null;
  const lastDeclined = !current && history[0]?.status === 'declined' ? history[0] : null;
  return { current, lastDeclined, blockers: await closureBlockers(tx), graceDays: deps.config.TENANT_PURGE_GRACE_DAYS };
}

export const requestClosure = defineAction({
  name: 'account.requestClosure',
  title: 'Kontoschließung beantragen',
  description: 'Beantragt die Schließung des Unternehmenskontos bei OKUN. Nur Inhaber:innen, nicht durch Growth AI.',
  input: z.object({
    reason: z.enum(CLOSURE_REASONS),
    comment: z.string().trim().max(1000).default(''),
    confirmName: z.string().trim().min(1).max(200),
    acknowledge: z.literal(true),
  }),
  permission: 'account:close',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [t] = await ctx.tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    if (!t) throw notFound('Unternehmen');
    if (normalizeName(input.confirmName) !== normalizeName(t.name)) throw new AppError('validation', 'Bitte gib zur Bestätigung den Unternehmensnamen genau so ein, wie er angezeigt wird.', { fields: { confirmName: 'Name stimmt nicht überein' } });
    const [open] = await ctx.tx.select({ id: tenantClosures.id }).from(tenantClosures).where(inArray(tenantClosures.status, ['requested', 'closed']));
    if (open) throw precondition('Es liegt bereits ein Antrag auf Kontoschließung vor.');
    const [row] = await ctx.tx
      .insert(tenantClosures)
      .values({ tenantId: ctx.tenantId, reason: input.reason, comment: input.comment, requestedBy: ctx.actor.userId })
      .returning({ id: tenantClosures.id });
    return {
      data: { closureId: row!.id },
      summary: 'Antrag auf Kontoschließung gestellt – OKUN prüft ihn und meldet sich bei dir',
      object: { type: 'tenant_closure', id: row!.id, linkPath: '/settings/privacy' },
    };
  },
});

export const withdrawClosure = defineAction({
  name: 'account.withdrawClosure',
  title: 'Antrag auf Kontoschließung zurückziehen',
  description: 'Zieht einen noch nicht ausgeführten Antrag auf Kontoschließung zurück. Nicht durch Growth AI.',
  input: z.object({}),
  permission: 'account:close',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx) {
    const [c] = await ctx.tx.select({ id: tenantClosures.id }).from(tenantClosures).where(eq(tenantClosures.status, 'requested'));
    if (!c) throw precondition('Es liegt kein offener Antrag vor.');
    await ctx.tx.update(tenantClosures).set({ status: 'withdrawn', updatedAt: new Date() }).where(eq(tenantClosures.id, c.id));
    return { data: { closureId: c.id }, summary: 'Antrag auf Kontoschließung zurückgezogen', object: { type: 'tenant_closure', id: c.id, linkPath: '/settings/privacy' } };
  },
});

export const tenantClosureActions = [requestClosure, withdrawClosure];

// ---------------------------------------------------------------- Superadmin

const asTenant = <T>(deps: CoreDeps, tenantId: string, fn: (tx: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId }, fn);

/** Offene Anträge für die Kundenliste (alle Superadmin-Rollen lesend). */
export async function adminClosureQueue(deps: CoreDeps, staff: StaffSession | null) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  return deps.db.system
    .select({ id: tenantClosures.id, tenantId: tenantClosures.tenantId, tenantName: tenants.name, status: tenantClosures.status, reason: tenantClosures.reason, requestedAt: tenantClosures.requestedAt, purgeAfter: tenantClosures.purgeAfter })
    .from(tenantClosures)
    .innerJoin(tenants, eq(tenants.id, tenantClosures.tenantId))
    .where(inArray(tenantClosures.status, ['requested', 'closed']))
    .orderBy(tenantClosures.requestedAt);
}

export async function adminTenantClosure(deps: CoreDeps, staff: StaffSession | null, tenantId: string) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const [t] = await deps.db.system.select({ id: tenants.id, name: tenants.name, status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('Kunde');
  const history = await deps.db.system
    .select({
      id: tenantClosures.id,
      status: tenantClosures.status,
      reason: tenantClosures.reason,
      comment: tenantClosures.comment,
      requestedAt: tenantClosures.requestedAt,
      requestedBy: users.displayName,
      decidedAt: tenantClosures.decidedAt,
      decisionNote: tenantClosures.decisionNote,
      closedAt: tenantClosures.closedAt,
      purgeAfter: tenantClosures.purgeAfter,
      purgedAt: tenantClosures.purgedAt,
      result: tenantClosures.result,
    })
    .from(tenantClosures)
    .leftJoin(users, eq(users.id, tenantClosures.requestedBy))
    .where(eq(tenantClosures.tenantId, tenantId))
    .orderBy(desc(tenantClosures.requestedAt));
  const open = history.find((h) => h.status === 'requested' || h.status === 'closed') ?? null;
  // Voraussetzungen nur für offene Anträge; nach der Löschung gibt es keine Mandantendaten mehr
  const checks = open?.status === 'requested' ? await asTenant(deps, tenantId, async (tx) => ({ blockers: await closureBlockers(tx), commercial: await commercialInfo(tx) })) : { blockers: [] as ClosureBlocker[], commercial: null };
  return { tenant: t, open, history, ...checks, graceDays: deps.config.TENANT_PURGE_GRACE_DAYS };
}

export const closureDecisionInput = z.object({ tenantId: z.uuid(), note: z.string().trim().min(5, 'Bitte begründe die Entscheidung kurz.').max(1000), confirmName: z.string().trim().max(200).optional() });

/** Führt einen beantragten Abschluss aus: Konto sperren, Verbindungen trennen, Löschung terminieren. */
export async function executeTenantClosure(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management']);
  const input = closureDecisionInput.parse(raw);
  const [t] = await deps.db.system.select().from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Kunde');
  if (normalizeName(input.confirmName ?? '') !== normalizeName(t.name)) throw new AppError('validation', 'Bitte bestätige mit dem exakten Kundennamen.', { fields: { confirmName: 'Name stimmt nicht überein' } });
  const [c] = await deps.db.system.select().from(tenantClosures).where(and(eq(tenantClosures.tenantId, t.id), eq(tenantClosures.status, 'requested')));
  if (!c) throw precondition('Für diesen Kunden liegt kein offener Antrag vor.');
  const now = new Date();
  const purgeAfter = new Date(now.getTime() + deps.config.TENANT_PURGE_GRACE_DAYS * 86400_000);
  const stopped = await asTenant(deps, t.id, async (tx) => {
    const blockers = await closureBlockers(tx);
    if (blockers.length) throw precondition(`Schließung noch nicht möglich: ${blockers.map((b) => b.label).join('; ')}.`);
    const conns = await tx
      .update(integrationConnections)
      .set({ status: 'disconnected', credentialsEncrypted: null, updatedAt: now })
      .where(or(ne(integrationConnections.status, 'disconnected'), isNotNull(integrationConnections.credentialsEncrypted)))
      .returning({ provider: integrationConnections.provider, mode: integrationConnections.mode });
    const keys = await tx.update(apiKeys).set({ revokedAt: now }).where(isNull(apiKeys.revokedAt)).returning({ id: apiKeys.id });
    const hooks = await tx.update(webhookEndpoints).set({ status: 'disabled' }).where(eq(webhookEndpoints.status, 'active')).returning({ id: webhookEndpoints.id });
    const setter = await tx.update(setterConfigs).set({ status: 'paused' }).where(eq(setterConfigs.status, 'active')).returning({ id: setterConfigs.id });
    return { connections: conns, apiKeys: keys.length, webhooks: hooks.length, setters: setter.length };
  });
  const followUps = [...new Set(stopped.connections.filter((x) => x.mode !== 'sandbox').map((x) => x.provider))].map((p) => ({
    system: providerName(p),
    detail: 'Zugangsdaten in OKUN entfernt. Den Zugriff von OKUN beim Anbieter widerrufen bzw. die Verknüpfung dort lösen.',
  }));
  const result: TenantClosureResult = { stopped: { connections: stopped.connections.length, apiKeys: stopped.apiKeys, webhooks: stopped.webhooks, setters: stopped.setters }, manualFollowUps: followUps };
  await deps.db.system.transaction(async (tx) => {
    await tx.update(tenants).set({ status: 'cancelled', suspendedReason: 'Konto geschlossen', updatedAt: now }).where(eq(tenants.id, t.id));
    await tx
      .update(tenantClosures)
      .set({ status: 'closed', decidedByStaffId: s.staffId, decidedAt: now, decisionNote: input.note, closedAt: now, purgeAfter, result, updatedAt: now })
      .where(eq(tenantClosures.id, c.id));
    await writeAudit(tx, { tenantId: t.id, actorType: 'staff', actorId: s.staffId, action: 'tenant.closed', targetType: 'tenant', targetId: t.id, changes: { from: t.status, to: 'cancelled', closureId: c.id, purgeAfter: purgeAfter.toISOString(), note: input.note, stopped: result.stopped } });
  });
  return { ok: true, purgeAfter, manualFollowUps: followUps };
}

/** Antrag nicht ausführen (z. B. Vertragslaufzeit) – die Begründung sieht der Kunde. */
export async function declineTenantClosure(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management', 'finance', 'support']);
  const input = closureDecisionInput.parse(raw);
  const [c] = await deps.db.system.select().from(tenantClosures).where(and(eq(tenantClosures.tenantId, input.tenantId), eq(tenantClosures.status, 'requested')));
  if (!c) throw precondition('Für diesen Kunden liegt kein offener Antrag vor.');
  await deps.db.system.transaction(async (tx) => {
    await tx.update(tenantClosures).set({ status: 'declined', decidedByStaffId: s.staffId, decidedAt: new Date(), decisionNote: input.note, updatedAt: new Date() }).where(eq(tenantClosures.id, c.id));
    await writeAudit(tx, { tenantId: input.tenantId, actorType: 'staff', actorId: s.staffId, action: 'tenant.closure_declined', targetType: 'tenant_closure', targetId: c.id, changes: { note: input.note } });
  });
  return { ok: true };
}

/** Geschlossenes Konto vor der Löschung wieder aktivieren. Verbindungen müssen neu hergestellt werden. */
export async function revertTenantClosure(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management']);
  const input = closureDecisionInput.parse(raw);
  const [c] = await deps.db.system.select().from(tenantClosures).where(and(eq(tenantClosures.tenantId, input.tenantId), eq(tenantClosures.status, 'closed')));
  if (!c) throw precondition('Für diesen Kunden gibt es keine geschlossene, noch nicht gelöschte Schließung.');
  await deps.db.system.transaction(async (tx) => {
    await tx.update(tenants).set({ status: 'active', suspendedReason: null, updatedAt: new Date() }).where(eq(tenants.id, input.tenantId));
    await tx.update(tenantClosures).set({ status: 'reverted', decisionNote: `${c.decisionNote}\nWieder aktiviert: ${input.note}`.trim(), updatedAt: new Date() }).where(eq(tenantClosures.id, c.id));
    await writeAudit(tx, { tenantId: input.tenantId, actorType: 'staff', actorId: s.staffId, action: 'tenant.closure_reverted', targetType: 'tenant', targetId: input.tenantId, changes: { closureId: c.id, note: input.note } });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- Endgültige Löschung

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Reihenfolge: referenzierende Tabellen vor den referenzierten (Fremdschlüssel aus dem Katalog). */
export function deletionOrder(tables: string[], edges: { child: string; parent: string }[]): string[] {
  const set = new Set(tables);
  const children = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const e of edges) if (set.has(e.child) && set.has(e.parent) && e.child !== e.parent) children.get(e.parent)!.add(e.child);
  const order: string[] = [];
  const done = new Set<string>();
  while (order.length < tables.length) {
    const ready = tables.filter((t) => !done.has(t) && [...children.get(t)!].every((c) => done.has(c))).sort();
    if (!ready.length) throw new Error(`Zyklische Fremdschlüssel verhindern die Löschung: ${tables.filter((t) => !done.has(t)).join(', ')}`);
    for (const t of ready) {
      order.push(t);
      done.add(t);
    }
  }
  return order;
}

/** Löscht alle Daten eines geschlossenen Kontos (außer den Nachweisen, siehe Kopfkommentar). Idempotent. */
export async function purgeTenant(deps: CoreDeps, closureId: string) {
  const [c] = await deps.db.system.select().from(tenantClosures).where(eq(tenantClosures.id, closureId));
  if (!c || c.status !== 'closed') return { skipped: 'not_closed' as const };
  const [t] = await deps.db.system.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, c.tenantId));
  if (t?.status !== 'cancelled') return { skipped: 'tenant_not_cancelled' as const };
  if (!c.purgeAfter || c.purgeAfter.getTime() > Date.now()) return { skipped: 'grace_period' as const };
  const tenantId = c.tenantId;

  // 1) Dateien aus dem Speicher entfernen (vor dem Löschen der Zeilen, damit nichts verwaist)
  const files = await asTenant(deps, tenantId, async (tx) => [
    ...(await tx.select({ id: assets.id, key: assets.storageKey }).from(assets).where(sql`${assets.storageKey} not like 'purged/%'`)).map((f) => ({ ...f, kind: 'asset' as const })),
    ...(await tx.select({ id: tenantExports.id, key: tenantExports.storageKey }).from(tenantExports).where(and(isNotNull(tenantExports.storageKey), sql`${tenantExports.storageKey} not like 'purged/%'`))).map((f) => ({ ...f, key: f.key!, kind: 'export' as const })),
  ]);
  for (const f of files) {
    await deps.storage.delete(f.key);
    await asTenant(deps, tenantId, (tx) =>
      f.kind === 'asset' ? tx.update(assets).set({ storageKey: `purged/${f.id}` }).where(eq(assets.id, f.id)) : tx.update(tenantExports).set({ storageKey: `purged/${f.id}` }).where(eq(tenantExports.id, f.id)),
    );
  }

  // 2) Mandantendaten löschen – mit Mandantenkontext (RLS als zweite Sicherung)
  const { purged, retained, memberIds } = await asTenant(deps, tenantId, async (tx) => {
    const memberIds = (await tx.select({ userId: memberships.userId }).from(memberships)).map((m) => m.userId);
    const catalog = await tx.execute<{ table_name: string }>(sql`
      select distinct c.table_name::text as table_name
      from information_schema.columns c
      join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
      where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE'
        and has_table_privilege(current_user, format('%I.%I', c.table_schema, c.table_name), 'DELETE')
    `);
    const tables = catalog.rows.map((r) => r.table_name).filter((n) => !RETAINED.has(n));
    const fks = await tx.execute<{ child: string; parent: string }>(sql`
      select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
      from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace
    `);
    const order = deletionOrder(tables, fks.rows);

    // Verweise aus aufbewahrten Nachweisen lösen bzw. auf den Nachweis beschränken
    await tx.update(privacyRequests).set({ contactId: null }).where(isNotNull(privacyRequests.contactId));
    const keepLeads = sql`(select ${billingLeadRecords.leadId} from ${billingLeadRecords} union select ${leadDisputes.leadId} from ${leadDisputes})`;
    await tx.update(leads).set({ campaignId: null, assigneeUserId: null }).where(sql`${leads.id} in ${keepLeads}`);

    const purged: Record<string, number> = {};
    for (const table of order) {
      const extra = table === 'leads' ? sql` and id not in ${keepLeads}` : table === 'contacts' ? sql` and id not in (select contact_id from leads)` : sql``;
      const res = await tx.execute(sql`delete from ${sql.raw(quoteIdent(table))} where tenant_id = ${tenantId}${extra}`);
      if (res.rowCount) purged[table] = res.rowCount;
    }

    // Verbleibende Leads/Kontakte (Abrechnungsnachweis) vollständig anonymisieren, Reklamationstexte bereinigen
    const now = new Date();
    await tx
      .update(leads)
      .set({ answers: [], consent: {}, clickIds: {}, utm: {}, scoreDetails: [], score: null, nextStep: null, lostReason: null, favorite: false, contactStop: true, externalLeadId: null, externalEventId: null, revenueCents: null, revenueCurrency: null, revenueSource: null, archivedAt: sql`coalesce(${leads.archivedAt}, now())`, erasedAt: sql`coalesce(${leads.erasedAt}, now())`, updatedAt: now })
      .where(eq(leads.tenantId, tenantId));
    await tx
      .update(contacts)
      .set({ firstName: '', lastName: '', company: '', jobTitle: '', email: null, emailNormalized: null, phone: null, phoneNormalized: null, city: '', country: '', tags: [], mergedIntoId: null, erasedAt: sql`coalesce(${contacts.erasedAt}, now())`, updatedAt: now })
      .where(eq(contacts.tenantId, tenantId));
    await tx
      .update(leadDisputes)
      .set({ description: ERASED, evidence: [], decisionReason: sql`case when ${leadDisputes.decisionReason} is null then null else ${ERASED} end` })
      .where(eq(leadDisputes.tenantId, tenantId));

    const retained: Record<string, number> = {};
    for (const table of [...CLOSURE_RETAINED_TABLES, 'leads', 'contacts']) {
      const r = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(quoteIdent(table))} where tenant_id = ${tenantId}`);
      if (r.rows[0]?.n) retained[table] = r.rows[0].n;
    }
    return { purged, retained, memberIds };
  });

  // 3) Nutzerkonten ohne weitere Mitgliedschaft anonymisieren, Anmeldedaten löschen (Auth-Dienst: Systemrolle)
  let anonymizedUsers = 0;
  if (memberIds.length) {
    const stillMember = (await deps.db.system.select({ userId: memberships.userId }).from(memberships).where(inArray(memberships.userId, memberIds))).map((m) => m.userId);
    const orphaned = memberIds.filter((id) => !stillMember.includes(id));
    if (orphaned.length) {
      await deps.db.system.transaction(async (tx) => {
        await tx.delete(sessions).where(inArray(sessions.userId, orphaned));
        await tx.delete(authLocalCredentials).where(inArray(authLocalCredentials.userId, orphaned));
        await tx.delete(authIdentities).where(inArray(authIdentities.userId, orphaned));
        await tx.delete(authTokens).where(inArray(authTokens.userId, orphaned));
        await tx.delete(mfaTotp).where(inArray(mfaTotp.userId, orphaned));
        for (const id of orphaned) {
          await tx.update(users).set({ email: `geloescht-${id}@konto-geloescht.invalid`, displayName: '', authProviderUserId: null, status: 'disabled', emailVerifiedAt: null, lastLoginAt: null, updatedAt: new Date() }).where(eq(users.id, id));
        }
      });
      anonymizedUsers = orphaned.length;
    }
  }

  const result: TenantClosureResult = { ...c.result, purged: { ...purged, files: files.length, anonymizedUsers }, retained };
  await deps.db.system.transaction(async (tx) => {
    await tx.update(tenantClosures).set({ status: 'purged', purgedAt: new Date(), result, updatedAt: new Date() }).where(eq(tenantClosures.id, c.id));
    await writeAudit(tx, { tenantId, actorType: 'system', action: 'tenant.purged', targetType: 'tenant', targetId: tenantId, changes: { closureId: c.id, purged: result.purged, retained } });
  });
  return { purged: result.purged, retained };
}

registerJobHandlers((deps) => ({
  /** Mandanten-Fan-out: geschlossene Konten nach Ablauf der Karenzzeit löschen. Fehler bleiben am Antrag sichtbar. */
  'lifecycle.purgeClosedTenants': async () => {
    const due = await deps.db.system
      .select({ id: tenantClosures.id, tenantId: tenantClosures.tenantId, result: tenantClosures.result })
      .from(tenantClosures)
      .where(and(eq(tenantClosures.status, 'closed'), lte(tenantClosures.purgeAfter, new Date())))
      .limit(5);
    let purged = 0;
    for (const d of due) {
      try {
        const r = await purgeTenant(deps, d.id);
        if ('purged' in r) purged++;
      } catch (err) {
        deps.log.error('Löschung eines geschlossenen Kontos fehlgeschlagen – nächster Lauf versucht es erneut', { tenantId: d.tenantId, error: String(err) });
        await deps.db.system
          .update(tenantClosures)
          .set({ result: { ...d.result, error: `Löschung fehlgeschlagen (${formatDateTimeDe(new Date())}) – wird automatisch erneut versucht` }, updatedAt: new Date() })
          .where(eq(tenantClosures.id, d.id));
      }
    }
    return { due: due.length, purged };
  },
}));

