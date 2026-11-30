/**
 * Unternehmens-Workspace (O07), Mitglieder & Rollen (D06 „Team & Berechtigungen“), Einladungen.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  aiProfiles,
  billingSettings,
  brandProfiles,
  companyProfiles,
  invitations,
  knowledgeCategories,
  memberships,
  onboardingProgress,
  setterConfigs,
  tenants,
  users,
  withTenant,
  type Tx,
} from '@okun/db';
import { KNOWLEDGE_SYSTEM_CATEGORIES, RESERVED_PAGE_SLUGS, ROLE_LABEL, type TenantRole } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { AppError, invalid } from '../errors.js';
import { writeAudit } from '../audit.js';
import { randomToken } from '../crypto.js';
import { sendEmail } from '../email/send.js';
import { defaultSetterDefinition } from './setter-defaults.js';

export const DEFAULT_KNOWLEDGE_CATEGORIES: { name: string; systemKey: string; sortOrder: number }[] = KNOWLEDGE_SYSTEM_CATEGORIES.map((c, i) => ({ name: c.label, systemKey: c.key, sortOrder: (i + 1) * 10 }));

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'unternehmen'
  );
}

/** Eindeutigen Slug über die Systemrolle ermitteln (Slugs sind global eindeutig und Teil öffentlicher Seiten-URLs /p/<slug>/<seite>). */
export async function uniqueTenantSlug(deps: CoreDeps, name: string): Promise<string> {
  let base = slugify(name);
  if (RESERVED_PAGE_SLUGS.has(base) || base.length < 3) base = `${base}-unternehmen`.slice(0, 48);
  let slug = base;
  for (let i = 2; i < 200; i++) {
    const [hit] = await deps.db.system.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
    if (!hit) break;
    slug = `${base}-${i}`;
  }
  return slug;
}

export async function createTenant(deps: CoreDeps, userId: string, input: { name: string; timezone?: string; access?: 'granted' | 'pending' }): Promise<{ tenantId: string }> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw invalid('Bitte gib einen Unternehmensnamen mit 2–120 Zeichen an.');
  const [user] = await deps.db.system.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AppError('unauthenticated', 'Bitte melde dich an.');
  if (!user.emailVerifiedAt) throw new AppError('precondition_failed', 'Bitte bestätige zuerst deine E-Mail-Adresse.');

  const slug = await uniqueTenantSlug(deps, name);

  const tenantId = randomUUID();
  await withTenant(deps.db.app, { tenantId, userId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name, slug, timezone: input.timezone ?? 'Europe/Berlin', access: input.access ?? 'granted', ...(input.access === 'pending' ? {} : { accessGrantedAt: new Date(), accessGrantedVia: 'staff' as const }) });
    await tx.insert(memberships).values({ tenantId, userId, role: 'owner' });
    await seedTenantDefaults(tx, tenantId, name, userId);
    await writeAudit(tx, { tenantId, actorType: 'user', actorId: userId, action: 'tenant.create', targetType: 'tenant', targetId: tenantId, changes: { name, slug } });
  });
  return { tenantId };
}

export async function seedTenantDefaults(tx: Tx, tenantId: string, name: string, userId: string | null) {
  // Den bei der Registrierung eingegebenen Namen hat der Nutzer selbst angegeben – gilt als bestätigt.
  // Von OKUN angelegte Unternehmen (SA10): Name ist ein Vorschlag, den der Kunde bestätigt.
  await tx.insert(companyProfiles).values({ tenantId, legalName: name, confirmedFields: userId ? ['legalName'] : [], updatedBy: userId });
  await tx.insert(brandProfiles).values({ tenantId });
  await tx.insert(billingSettings).values({ tenantId });
  await tx.insert(onboardingProgress).values({ tenantId });
  await tx.insert(knowledgeCategories).values(DEFAULT_KNOWLEDGE_CATEGORIES.map((c) => ({ tenantId, ...c })));
  // Standardprofile gelten als freigegebene Ausgangsfassung (Version 1) und können angepasst werden
  const publishedAt = new Date();
  await tx.insert(aiProfiles).values([
    { tenantId, role: 'strategy', name: 'Growth AI (Strategie)', status: 'active', publishedAt, tone: { address: 'du', language: 'de', style: 'analytisch, strategisch, proaktiv', length: 'medium', emoji: 'none', terms: [], avoidTerms: [] }, instructions: 'Analytisch, strategisch, proaktiv. Keine erfundenen Zahlen oder Referenzen.' },
    { tenantId, role: 'creative', name: 'Content & Creatives', status: 'active', publishedAt, tone: { address: 'du', language: 'de', style: 'kreativ, aufmerksamkeitsstark, markenkonform', length: 'short', emoji: 'sparse', terms: [], avoidTerms: [] }, instructions: 'Kreativ, aufmerksamkeitsstark, markenkonform. Keine unbelegten Versprechen.' },
    {
      tenantId,
      role: 'setter',
      status: 'active',
      publishedAt,
      tone: { address: 'du', language: 'de', style: 'vertrieblich, lösungsorientiert, professionell', length: 'short', emoji: 'sparse', terms: [], avoidTerms: [] },
      name: 'WhatsApp-Setter',
      instructions: 'Vertrieblich, lösungsorientiert, professionell. Gibt sich als digitaler Assistent zu erkennen.',
      boundaries: ['Keine Preise, Rabatte oder Garantien zusagen, die nicht freigegeben sind', 'Bei Unklarheit an einen Menschen übergeben'],
    },
  ]);
  await tx.insert(setterConfigs).values({ tenantId, campaignId: null, status: 'draft', draft: defaultSetterDefinition(name) });
}

export async function getTenant(tx: Tx, tenantId: string) {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
  return t ?? null;
}

export async function listMembers(tx: Tx) {
  return tx
    .select({ id: memberships.id, userId: users.id, email: users.email, displayName: users.displayName, role: memberships.role, status: memberships.status })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId));
}

export async function inviteMember(
  deps: CoreDeps,
  scope: { tenantId: string; userId: string },
  input: { email: string; role: TenantRole },
): Promise<{ invitationId: string }> {
  if (input.role === 'owner') throw invalid('Die Inhaberrolle kann nicht per Einladung vergeben werden.');
  const email = input.email.trim().toLowerCase();
  const token = randomToken();
  const { invitationId, tenantName, inviterName } = await withTenant(deps.db.app, scope, async (tx) => {
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, scope.tenantId));
    const [inviter] = await tx.select().from(users).where(eq(users.id, scope.userId));
    const [inv] = await tx
      .insert(invitations)
      .values({ tenantId: scope.tenantId, email, role: input.role, tokenHash: deps.crypto.hashToken(token), invitedBy: scope.userId, expiresAt: new Date(Date.now() + 7 * 86400_000) })
      .returning({ id: invitations.id });
    await writeAudit(tx, { tenantId: scope.tenantId, actorType: 'user', actorId: scope.userId, action: 'member.invite', targetType: 'invitation', targetId: inv!.id, changes: { role: input.role } });
    return { invitationId: inv!.id, tenantName: t?.name ?? '', inviterName: inviter?.displayName || inviter?.email || 'Ein Teammitglied' };
  });
  await sendEmail(deps, {
    tenantId: scope.tenantId,
    to: email,
    template: 'invite',
    data: { inviter: inviterName, tenant: tenantName, role: ROLE_LABEL[input.role], url: `${deps.config.APP_BASE_URL}/auth/invite?token=${token}` },
  });
  return { invitationId };
}

/** Einladung annehmen: angemeldeter Nutzer mit passender E-Mail wird Mitglied. */
export async function acceptInvitation(deps: CoreDeps, userId: string, userEmail: string, token: string): Promise<{ tenantId: string }> {
  return deps.db.system.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invitations)
      .where(and(eq(invitations.tokenHash, deps.crypto.hashToken(token)), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
    if (!inv) throw new AppError('precondition_failed', 'Die Einladung ist ungültig oder abgelaufen.');
    if (inv.email.toLowerCase() !== userEmail.toLowerCase()) {
      throw new AppError('forbidden', 'Diese Einladung gilt für eine andere E-Mail-Adresse.');
    }
    await tx
      .insert(memberships)
      .values({ tenantId: inv.tenantId, userId, role: inv.role, invitedBy: inv.invitedBy })
      .onConflictDoNothing();
    await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, inv.id));
    await writeAudit(tx, { tenantId: inv.tenantId, actorType: 'user', actorId: userId, action: 'member.join', targetType: 'invitation', targetId: inv.id });
    return { tenantId: inv.tenantId };
  });
}

export async function changeMemberRole(deps: CoreDeps, scope: { tenantId: string; userId: string }, membershipId: string, role: TenantRole): Promise<void> {
  await withTenant(deps.db.app, scope, async (tx) => {
    const [m] = await tx.select().from(memberships).where(eq(memberships.id, membershipId));
    if (!m) throw new AppError('not_found', 'Mitglied nicht gefunden.');
    if (m.role === 'owner' || role === 'owner') throw new AppError('forbidden', 'Die Inhaberrolle kann hier nicht geändert werden.');
    await tx.update(memberships).set({ role, updatedAt: new Date() }).where(eq(memberships.id, membershipId));
    await writeAudit(tx, { tenantId: scope.tenantId, actorType: 'user', actorId: scope.userId, action: 'member.role_change', targetType: 'membership', targetId: membershipId, changes: { from: m.role, to: role } });
  });
}
