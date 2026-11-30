/**
 * Interner OKUN-Superadmin (SA01–SA40): getrennte Identitäten, Sitzungen, Supportfälle
 * und befristeter, protokollierter Supportzugriff.
 */
import { boolean, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { StaffRole } from '@okun/shared';
import { citext, createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants } from './identity.js';

export const staffUsers = pgTable(
  'staff_users',
  {
    id: pk(),
    email: citext('email').notNull(),
    displayName: text('display_name').notNull(),
    roles: jsonb('roles').$type<StaffRole[]>().notNull().default([]),
    passwordHash: text('password_hash').notNull(),
    mfaSecretEncrypted: text('mfa_secret_encrypted'),
    mfaConfirmedAt: ts('mfa_confirmed_at'),
    status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('staff_users_email_uq').on(t.email)],
);

export const staffSessions = pgTable(
  'staff_sessions',
  {
    id: pk(),
    staffId: uuid('staff_id').notNull().references(() => staffUsers.id),
    tokenHash: text('token_hash').notNull(),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [uniqueIndex('staff_sessions_token_uq').on(t.tokenHash)],
);

/** Befristete, begründete Zugriffssitzung, standardmäßig lesend (SA16). */
export const supportAccessSessions = pgTable(
  'support_access_sessions',
  {
    id: pk(),
    staffId: uuid('staff_id').notNull().references(() => staffUsers.id),
    targetTenantId: uuid('target_tenant_id').notNull().references(() => tenants.id),
    reason: text('reason').notNull(),
    ticketId: uuid('ticket_id'),
    mode: text('mode').$type<'read' | 'write'>().notNull().default('read'),
    approvedByStaffId: uuid('approved_by_staff_id'),
    startsAt: ts('starts_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    endedAt: ts('ended_at'),
  },
  (t) => [index('support_access_tenant_idx').on(t.targetTenantId)],
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: pk(),
    targetTenantId: uuid('target_tenant_id').notNull().references(() => tenants.id),
    subject: text('subject').notNull(),
    status: text('status').$type<'open' | 'in_progress' | 'waiting' | 'resolved' | 'closed'>().notNull().default('open'),
    priority: text('priority').$type<'low' | 'normal' | 'high' | 'urgent'>().notNull().default('normal'),
    assigneeStaffId: uuid('assignee_staff_id'),
    dueAt: ts('due_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('support_tickets_tenant_idx').on(t.targetTenantId)],
);

export const supportTicketEvents = pgTable('support_ticket_events', {
  id: pk(),
  ticketId: uuid('ticket_id').notNull().references(() => supportTickets.id),
  staffId: uuid('staff_id'),
  kind: text('kind').$type<'note' | 'status' | 'assignment' | 'escalation'>().notNull(),
  body: text('body').notNull().default(''),
  createdAt: createdAt(),
});

export interface EmergencyTarget {
  tenantId: string;
  tenantName: string;
  campaignId: string;
  campaignName: string;
  campaignPlatformId: string;
  platform: 'meta' | 'google';
  statusBefore: string;
}

/**
 * Notfall-Pausierung externer Kampagnen (SA40): getrennt vom globalen Job-Stopp. Hält fest, welche
 * Plattformkampagnen pausiert werden sollten; der Status je Ziel ergibt sich aus der Bestätigung der Plattform.
 */
export const emergencyStops = pgTable('emergency_stops', {
  id: pk(),
  scope: text('scope').$type<'tenant' | 'all'>().notNull(),
  tenantId: uuid('tenant_id_scope'),
  reason: text('reason').notNull(),
  targets: jsonb('targets').$type<EmergencyTarget[]>().notNull().default([]),
  createdByStaffId: uuid('created_by_staff_id').notNull(),
  createdAt: createdAt(),
});
