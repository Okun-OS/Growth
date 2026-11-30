/**
 * Identität, Mandanten, Mitgliedschaften und Sitzungen (O01–O08, D06, SA37).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AutomationMode, TenantRole } from '@okun/shared';
import { citext, createdAt, pk, ts, updatedAt } from './_helpers.js';

export const tenants = pgTable(
  'tenants',
  {
    id: pk(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: text('status').$type<'pending' | 'active' | 'suspended' | 'cancelled'>().notNull().default('active'),
    timezone: text('timezone').notNull().default('Europe/Berlin'),
    currency: text('currency').notNull().default('EUR'),
    locale: text('locale').notNull().default('de-DE'),
    automationModeDefault: text('automation_mode_default').$type<AutomationMode>().notNull().default('copilot'),
    /** Globaler Not-Aus für eigene automatisierte Aktionen dieses Mandanten (A04, P39). */
    automationEmergencyStop: boolean('automation_emergency_stop').notNull().default(false),
    suspendedReason: text('suspended_reason'),
    /**
     * Produktzugang (Vorgabe OKUN): Selbst registrierte Unternehmen starten mit „pending“ und erhalten Zugang erst nach
     * gebuchtem Tarif (sofort) oder nach einer Demo (Freischaltung durch OKUN). Bestehende und von OKUN angelegte
     * Unternehmen sind freigeschaltet.
     */
    access: text('access').$type<'granted' | 'pending'>().notNull().default('granted'),
    accessGrantedAt: ts('access_granted_at'),
    accessGrantedVia: text('access_granted_via').$type<'subscription' | 'demo' | 'staff'>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tenants_slug_uq').on(t.slug),
    check('tenants_status_ck', sql`${t.status} in ('pending','active','suspended','cancelled')`),
    check('tenants_access_ck', sql`${t.access} in ('granted','pending')`),
  ],
);

export const users = pgTable(
  'users',
  {
    id: pk(),
    email: citext('email').notNull(),
    emailVerifiedAt: ts('email_verified_at'),
    displayName: text('display_name').notNull().default(''),
    locale: text('locale').notNull().default('de-DE'),
    themePreference: text('theme_preference').$type<'system' | 'dark' | 'light'>().notNull().default('dark'),
    /** Produkttour beim ersten Login abgeschlossen bzw. übersprungen (null = noch nicht gesehen) */
    tourCompletedAt: ts('tour_completed_at'),
    /** ID beim externen Auth-Provider (z. B. Supabase auth.users.id) */
    authProviderUserId: text('auth_provider_user_id'),
    status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email)],
);

/** Nur für den lokalen Auth-Provider (Entwicklung/Test). Produktion: Supabase Auth. */
export const authLocalCredentials = pgTable('auth_local_credentials', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  updatedAt: updatedAt(),
});

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: pk(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'password' | 'google' | 'microsoft'>().notNull(),
    providerSubject: text('provider_subject').notNull(),
    email: citext('email'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('auth_identities_provider_subject_uq').on(t.provider, t.providerSubject)],
);

/** Einmal-Tokens (E-Mail-Verifizierung, Passwort-Reset, Einladung) – nur Hash gespeichert. */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    email: citext('email'),
    purpose: text('purpose').$type<'verify_email' | 'reset_password' | 'invite' | 'oauth_state'>().notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('auth_tokens_hash_uq').on(t.tokenHash), index('auth_tokens_user_idx').on(t.userId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: pk(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    activeTenantId: uuid('active_tenant_id').references(() => tenants.id),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    userAgent: text('user_agent'),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [uniqueIndex('sessions_token_hash_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId)],
);

export const mfaTotp = pgTable('mfa_totp', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  secretEncrypted: text('secret_encrypted').notNull(),
  confirmedAt: ts('confirmed_at'),
  recoveryCodeHashes: jsonb('recovery_code_hashes').$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    role: text('role').$type<TenantRole>().notNull(),
    status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
    invitedBy: uuid('invited_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('memberships_tenant_user_uq').on(t.tenantId, t.userId),
    index('memberships_user_idx').on(t.userId),
    check('memberships_role_ck', sql`${t.role} in ('owner','admin','marketing','sales','viewer')`),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    email: citext('email').notNull(),
    role: text('role').$type<TenantRole>().notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invitations_token_uq').on(t.tokenHash), index('invitations_tenant_idx').on(t.tenantId)],
);

/** Nachweis über akzeptierte Vertrags-/Datenschutzdokumente mit Version und Zeitpunkt (O06, O13). */
export const legalAcceptances = pgTable(
  'legal_acceptances',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    document: text('document').$type<'agb' | 'datenschutz' | 'avv' | 'tarif'>().notNull(),
    version: text('version').notNull(),
    context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
    acceptedAt: ts('accepted_at').notNull().defaultNow(),
  },
  (t) => [index('legal_acceptances_user_idx').on(t.userId)],
);

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    eventType: text('event_type').notNull(),
    email: boolean('email').notNull().default(true),
    inApp: boolean('in_app').notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('notification_preferences_uq').on(t.tenantId, t.userId, t.eventType)],
);
