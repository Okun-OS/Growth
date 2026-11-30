/**
 * Team & Berechtigungen, Benachrichtigungseinstellungen und Markenprofil (D06, O07, O22, S37/U25).
 * Alle Schreibvorgänge laufen über das Aktionsregister (Rollenprüfung, Audit, Idempotenz).
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { brandProfiles, invitations, memberships, notificationPreferences, tenants, users, type Tx } from '@okun/db';
import { NOTIFICATION_TYPES, ROLE_LABEL, TENANT_ROLES } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { AppError, forbidden, notFound, precondition } from '../errors.js';
import { randomToken } from '../crypto.js';
import { sendEmail } from '../email/send.js';

const assignableRole = z.enum(TENANT_ROLES).exclude(['owner']);

// ---------------------------------------------------------------- Team

export async function listInvitations(tx: Tx) {
  return tx
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt })
    .from(invitations)
    .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
}

export const inviteTeamMember = defineAction({
  name: 'team.invite',
  title: 'Teammitglied einladen',
  description: 'Lädt eine Person per E-Mail in das Unternehmen ein (Rolle: Admin, Marketing, Vertrieb oder Nur lesen). Versendet eine E-Mail an eine externe Adresse.',
  input: z.object({ email: z.email().max(254), role: assignableRole }),
  permission: 'tenant:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const email = input.email.trim().toLowerCase();
    const existing = await ctx.tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(users.email, email), eq(memberships.status, 'active')));
    if (existing.length) throw precondition('Diese Person ist bereits Mitglied des Unternehmens.');
    const open = (await listInvitations(ctx.tx)).find((i) => i.email.toLowerCase() === email);
    if (open) throw precondition('Für diese Adresse besteht bereits eine offene Einladung. Widerrufe sie, um neu einzuladen.');
    const token = randomToken();
    const [inv] = await ctx.tx
      .insert(invitations)
      .values({ tenantId: ctx.tenantId, email, role: input.role, tokenHash: ctx.deps.crypto.hashToken(token), invitedBy: ctx.actor.userId, expiresAt: new Date(Date.now() + 7 * 86400_000) })
      .returning({ id: invitations.id });
    const [t] = await ctx.tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    const [inviter] = await ctx.tx.select({ name: users.displayName, email: users.email }).from(users).where(eq(users.id, ctx.actor.userId!));
    // Versand vor dem Commit: scheitert er, wird die Einladung nicht angelegt (Erfolg erst nach Bestätigung).
    const sent = await sendEmail(ctx.deps, {
      tenantId: ctx.tenantId,
      to: email,
      template: 'invite',
      data: { inviter: inviter?.name || inviter?.email || 'Ein Teammitglied', tenant: t?.name ?? '', role: ROLE_LABEL[input.role], url: `${ctx.deps.config.APP_BASE_URL}/auth/invite?token=${token}` },
    });
    if (sent.status === 'failed') throw new AppError('external_error', 'Die Einladungs-E-Mail konnte nicht versendet werden. Bitte später erneut versuchen.');
    if (sent.status === 'suppressed') throw precondition('An diese Adresse werden keine E-Mails mehr zugestellt (Bounce oder Beschwerde).');
    return { data: { invitationId: inv!.id }, summary: `Einladung an ${email} versendet (gültig 7 Tage)`, object: { type: 'invitation', id: inv!.id, linkPath: '/settings/team' } };
  },
});

export const revokeInvitation = defineAction({
  name: 'team.revokeInvitation',
  title: 'Einladung widerrufen',
  description: 'Widerruft eine noch nicht angenommene Einladung.',
  input: z.object({ invitationId: z.uuid() }),
  permission: 'tenant:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [inv] = await ctx.tx.select().from(invitations).where(eq(invitations.id, input.invitationId));
    if (!inv) throw notFound('Einladung');
    if (inv.acceptedAt) throw precondition('Die Einladung wurde bereits angenommen.');
    await ctx.tx.update(invitations).set({ revokedAt: new Date() }).where(eq(invitations.id, inv.id));
    return { data: { invitationId: inv.id }, summary: `Einladung an ${inv.email} widerrufen` };
  },
});

export const changeTeamRole = defineAction({
  name: 'team.changeRole',
  title: 'Rolle ändern',
  description: 'Ändert die Rolle eines Teammitglieds. Die Inhaberrolle kann hier nicht vergeben oder entzogen werden.',
  input: z.object({ membershipId: z.uuid(), role: assignableRole }),
  permission: 'tenant:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [m] = await ctx.tx.select().from(memberships).where(eq(memberships.id, input.membershipId));
    if (!m) throw notFound('Teammitglied');
    if (m.role === 'owner') throw forbidden('Die Inhaberrolle kann hier nicht geändert werden.');
    if (m.userId === ctx.actor.userId) throw forbidden('Die eigene Rolle kann nicht selbst geändert werden.');
    await ctx.tx.update(memberships).set({ role: input.role, updatedAt: new Date() }).where(eq(memberships.id, m.id));
    return { data: { membershipId: m.id, from: m.role, to: input.role }, summary: `Rolle auf „${ROLE_LABEL[input.role]}“ geändert` };
  },
});

export const removeTeamMember = defineAction({
  name: 'team.remove',
  title: 'Teammitglied entfernen',
  description: 'Entzieht einem Mitglied den Zugriff auf dieses Unternehmen (Historie bleibt erhalten).',
  input: z.object({ membershipId: z.uuid() }),
  permission: 'tenant:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [m] = await ctx.tx.select().from(memberships).where(eq(memberships.id, input.membershipId));
    if (!m) throw notFound('Teammitglied');
    if (m.role === 'owner') throw forbidden('Inhaber:innen können nicht entfernt werden.');
    if (m.userId === ctx.actor.userId) throw forbidden('Du kannst dich nicht selbst entfernen.');
    // Laufende Sitzungen verlieren den Zugriff sofort: resolveSession berücksichtigt nur aktive Mitgliedschaften.
    await ctx.tx.update(memberships).set({ status: 'disabled', updatedAt: new Date() }).where(eq(memberships.id, m.id));
    return { data: { membershipId: m.id }, summary: 'Zugriff entzogen' };
  },
});

// ---------------------------------------------------------------- Benachrichtigungen

const DEFAULT_EMAIL_ON = new Set(['approval_required', 'integration_error', 'budget_alert', 'ad_rejected']);

export async function notificationSettings(tx: Tx, userId: string) {
  const rows = await tx.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  return NOTIFICATION_TYPES.map((type) => {
    const r = rows.find((x) => x.eventType === type);
    return { type, email: r ? r.email : DEFAULT_EMAIL_ON.has(type), inApp: r ? r.inApp : true, isDefault: !r };
  });
}

export const setNotificationPreferences = defineAction({
  name: 'notification.setPreferences',
  title: 'Benachrichtigungen einstellen',
  description: 'Legt fest, welche Ereignisse per E-Mail bzw. in der App gemeldet werden (persönliche Einstellung).',
  input: z.object({ preferences: z.array(z.object({ type: z.enum(NOTIFICATION_TYPES), email: z.boolean(), inApp: z.boolean() })).min(1).max(NOTIFICATION_TYPES.length) }),
  permission: 'tenant:read',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    for (const p of input.preferences) {
      // Freigaben bleiben in der App immer sichtbar – sonst könnten Entscheidungen unbemerkt liegen bleiben
      const inApp = p.type === 'approval_required' ? true : p.inApp;
      await ctx.tx
        .insert(notificationPreferences)
        .values({ tenantId: ctx.tenantId, userId: ctx.actor.userId!, eventType: p.type, email: p.email, inApp })
        .onConflictDoUpdate({ target: [notificationPreferences.tenantId, notificationPreferences.userId, notificationPreferences.eventType], set: { email: p.email, inApp, updatedAt: new Date() } });
    }
    return { data: { count: input.preferences.length }, summary: 'Benachrichtigungseinstellungen gespeichert' };
  },
});

// ---------------------------------------------------------------- Markenprofil

export async function getBrandProfile(tx: Tx, tenantId: string) {
  const [b] = await tx.select().from(brandProfiles).where(eq(brandProfiles.tenantId, tenantId));
  return b ?? null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export const updateBrandProfile = defineAction({
  name: 'brand.update',
  title: 'Markenprofil speichern',
  description: 'Speichert Farben, Schriften, Tonalität, Logos und Designregeln. Vorschläge der KI bleiben Entwurf, bis sie bestätigt werden.',
  input: z.object({
    colors: z.array(z.object({ name: z.string().trim().max(60), hex: z.string().regex(HEX), role: z.enum(['primary', 'secondary', 'accent', 'background', 'text']) })).max(12).optional(),
    fonts: z.array(z.object({ family: z.string().trim().min(1).max(80), role: z.enum(['heading', 'body']), licensed: z.boolean() })).max(4).optional(),
    tone: z.string().trim().max(2000).optional(),
    logoAssetIds: z.array(z.uuid()).max(6).optional(),
    rules: z.array(z.object({ id: z.string().max(40).optional(), text: z.string().trim().min(2).max(300), binding: z.boolean() })).max(30).optional(),
    confirm: z.boolean().default(false),
  }),
  permission: 'brand:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const current = await getBrandProfile(ctx.tx, ctx.tenantId);
    // KI darf nur Entwürfe anlegen – bestätigt wird ausschließlich durch Menschen (O22, O23)
    const confirm = input.confirm && ctx.actor.type === 'user';
    const values = {
      ...(input.colors ? { colors: input.colors } : {}),
      ...(input.fonts ? { fonts: input.fonts } : {}),
      ...(input.tone !== undefined ? { tone: input.tone } : {}),
      ...(input.logoAssetIds ? { logoAssetIds: input.logoAssetIds } : {}),
      ...(input.rules ? { rules: input.rules.map((r) => ({ id: r.id ?? randomUUID().slice(0, 8), text: r.text, binding: r.binding })) } : {}),
      status: confirm ? ('confirmed' as const) : ('draft' as const),
      version: (current?.version ?? 0) + 1,
      updatedBy: ctx.actor.userId,
      updatedAt: new Date(),
    };
    if (current) await ctx.tx.update(brandProfiles).set(values).where(eq(brandProfiles.tenantId, ctx.tenantId));
    else await ctx.tx.insert(brandProfiles).values({ tenantId: ctx.tenantId, ...values });
    return {
      data: { status: values.status, version: values.version },
      summary: confirm ? 'Markenprofil bestätigt – gilt für alle Module' : 'Markenprofil als Entwurf gespeichert',
      object: { type: 'brand_profile', id: ctx.tenantId, linkPath: '/settings/company/brand' },
    };
  },
});

export const teamActions = [inviteTeamMember, revokeInvitation, changeTeamRole, removeTeamMember, setNotificationPreferences, updateBrandProfile];
