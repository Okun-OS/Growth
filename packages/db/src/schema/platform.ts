/**
 * Plattforminfrastruktur: Aktionsausführung, Audit, Freigaben, Jobs, Benachrichtigungen,
 * Webhook-Eingang, E-Mail-Ausgang, Feature Flags, Releases, Vorfälle.
 */
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ActorType, NotificationType } from '@okun/shared';
import { citext, createdAt, pk, ts, updatedAt } from './_helpers.js';
import { tenants, users } from './identity.js';

/**
 * Jede über die gemeinsame Aktionsschnittstelle ausgeführte Aktion (UI, Growth AI, System).
 * Eindeutiger Idempotenzschlüssel verhindert doppelte Ausführung (D08, E19, AI02).
 */
export const actionExecutions = pgTable(
  'action_executions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    actionName: text('action_name').notNull(),
    actorType: text('actor_type').$type<ActorType>().notNull(),
    actorId: uuid('actor_id'),
    onBehalfOfUserId: uuid('on_behalf_of_user_id'),
    aiConversationId: uuid('ai_conversation_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    inputHash: text('input_hash').notNull(),
    input: jsonb('input').$type<unknown>(),
    status: text('status').$type<'running' | 'succeeded' | 'failed' | 'pending_approval' | 'rejected'>().notNull(),
    result: jsonb('result').$type<unknown>(),
    error: jsonb('error').$type<{ code: string; message: string } | null>(),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    uniqueIndex('action_executions_idem_uq').on(t.tenantId, t.actionName, t.idempotencyKey),
    index('action_executions_tenant_created_idx').on(t.tenantId, t.createdAt),
  ],
);

/**
 * Revisionssicheres Audit-Log (SA38). Append-only: App-Rolle hat nur INSERT/SELECT.
 * hash = sha256(prev_hash || Inhalt) bildet eine manipulationserkennbare Kette je Mandant.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    actorType: text('actor_type').$type<ActorType>().notNull(),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    changes: jsonb('changes').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    prevHash: text('prev_hash'),
    hash: text('hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('audit_log_tenant_idx').on(t.tenantId, t.id), index('audit_log_target_idx').on(t.targetType, t.targetId)],
);

/**
 * Freigaben für externe Aktionen und Kosten (E19, P28, D20).
 * Die Freigabe ist an einen Snapshot (Hash) der konkreten Entwurfsversion gebunden.
 */
export const approvals = pgTable(
  'approvals',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    kind: text('kind').$type<'publish' | 'budget_change' | 'recommendation' | 'external_message' | 'cost_generation' | 'page_publish' | 'form_publish'>().notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    requestedBy: uuid('requested_by'),
    requestedByType: text('requested_by_type').$type<ActorType>().notNull().default('user'),
    decision: text('decision').$type<'pending' | 'approved' | 'rejected' | 'expired'>().notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: ts('decided_at'),
    expiresAt: ts('expires_at'),
    createdAt: createdAt(),
  },
  (t) => [index('approvals_tenant_subject_idx').on(t.tenantId, t.subjectType, t.subjectId)],
);

/**
 * Dauerhafte Job-Warteschlange (Outbox-Muster): wird in derselben Transaktion wie die
 * Domänenänderung geschrieben und vom Worker mit FOR UPDATE SKIP LOCKED verarbeitet (API14).
 */
export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    queue: text('queue').notNull(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').$type<'queued' | 'running' | 'succeeded' | 'failed' | 'dead' | 'cancelled'>().notNull().default('queued'),
    priority: integer('priority').notNull().default(0),
    runAt: ts('run_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    singletonKey: text('singleton_key'),
    lockedBy: text('locked_by'),
    lockedUntil: ts('locked_until'),
    lastError: text('last_error'),
    result: jsonb('result').$type<unknown>(),
    createdAt: createdAt(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('jobs_pick_idx').on(t.status, t.queue, t.runAt),
    uniqueIndex('jobs_singleton_uq').on(t.queue, t.singletonKey).where(sql`${t.singletonKey} is not null and ${t.status} in ('queued','running')`),
    check('jobs_status_ck', sql`${t.status} in ('queued','running','succeeded','failed','dead','cancelled')`),
  ],
);

/** Wiederkehrende Jobs (Scheduler): Monitoring, Synchronisierung, Follow-ups. */
export const jobSchedules = pgTable('job_schedules', {
  name: text('name').primaryKey(),
  queue: text('queue').notNull(),
  intervalSeconds: integer('interval_seconds').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean('enabled').notNull().default(true),
  lastEnqueuedAt: ts('last_enqueued_at'),
  updatedAt: updatedAt(),
});

/** In-App-Benachrichtigungen (D05). userId null = an alle berechtigten Mitglieder. */
export const notifications = pgTable(
  'notifications',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').references(() => users.id),
    type: text('type').$type<NotificationType>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    linkPath: text('link_path'),
    isApproval: boolean('is_approval').notNull().default(false),
    dedupeKey: text('dedupe_key'),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_tenant_created_idx').on(t.tenantId, t.createdAt),
    uniqueIndex('notifications_dedupe_uq').on(t.tenantId, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
  ],
);

export const notificationReads = pgTable(
  'notification_reads',
  {
    id: pk(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    notificationId: uuid('notification_id').notNull().references(() => notifications.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id),
    readAt: ts('read_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('notification_reads_uq').on(t.notificationId, t.userId)],
);

/** Datensparsame Produkt-Ereignisse (O40, SA34): keine Freitexte, keine Zugangsdaten. */
export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    event: text('event').notNull(),
    step: text('step'),
    props: jsonb('props').$type<Record<string, string | number | boolean>>().notNull().default({}),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
  },
  (t) => [index('analytics_events_event_idx').on(t.event, t.occurredAt)],
);

/**
 * Eingehende Webhooks aller Anbieter (Meta, Google, WhatsApp, Stripe, Kalender, CRM).
 * Eindeutige externe Ereignis-ID → Replay/Duplikate werden erkannt (LC33, I31, API11).
 */
export const inboundWebhookEvents = pgTable(
  'inbound_webhook_events',
  {
    id: pk(),
    provider: text('provider').notNull(),
    externalEventId: text('external_event_id').notNull(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    eventType: text('event_type').notNull(),
    signatureValid: boolean('signature_valid').notNull(),
    status: text('status').$type<'received' | 'processed' | 'ignored' | 'failed' | 'duplicate'>().notNull().default('received'),
    payloadRedacted: jsonb('payload_redacted').$type<unknown>(),
    error: text('error'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [uniqueIndex('inbound_webhook_events_uq').on(t.provider, t.externalEventId)],
);

/**
 * Ausgehende System-E-Mails. Im Entwicklungsmodus ersetzt die Outbox den Versand (klar gekennzeichnet);
 * produktiv protokolliert sie den Versand über Resend inkl. Zustellstatus (API07/API08).
 */
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    toEmail: citext('to_email').notNull(),
    template: text('template').notNull(),
    subject: text('subject').notNull(),
    /** Gerenderter Text – Auth-Links werden nur im Dev-Modus gespeichert, nie geloggt. */
    bodyText: text('body_text').notNull(),
    bodyHtml: text('body_html'),
    transport: text('transport').$type<'dev_outbox' | 'resend'>().notNull(),
    status: text('status').$type<'queued' | 'sent' | 'failed' | 'bounced' | 'complained' | 'suppressed'>().notNull().default('queued'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    containsAuthLink: boolean('contains_auth_link').notNull().default(false),
    createdAt: createdAt(),
    sentAt: ts('sent_at'),
  },
  (t) => [index('email_outbox_to_idx').on(t.toEmail, t.createdAt)],
);

export const emailSuppressions = pgTable('email_suppressions', {
  email: citext('email').primaryKey(),
  reason: text('reason').$type<'bounce' | 'complaint' | 'manual'>().notNull(),
  createdAt: createdAt(),
});

/** Feature Flags für schrittweise Freischaltung (SA29). */
export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  description: text('description').notNull().default(''),
  defaultEnabled: boolean('default_enabled').notNull().default(false),
  dependsOn: jsonb('depends_on').$type<string[]>().notNull().default([]),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

export const featureFlagAssignments = pgTable(
  'feature_flag_assignments',
  {
    id: pk(),
    flagKey: text('flag_key').notNull().references(() => featureFlags.key),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    enabled: boolean('enabled').notNull(),
    updatedBy: uuid('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('feature_flag_assignments_uq').on(t.flagKey, t.tenantId)],
);

/**
 * Versionen und Änderungen (SA30, SA32). Dient als Änderungsprotokoll: Einträge werden dokumentiert, veröffentlicht
 * oder zurückgenommen; Kundeneinträge erscheinen unter „Neuigkeiten“. Die Auslieferung selbst (Deployment) erfolgt
 * außerhalb der Anwendung über den Release-Prozess des Hostings.
 */
export const systemReleases = pgTable('system_releases', {
  id: pk(),
  version: text('version').notNull(),
  title: text('title').notNull().default(''),
  notes: text('notes').notNull().default(''),
  audience: text('audience').$type<'internal' | 'customers'>().notNull().default('internal'),
  statusReason: text('status_reason'),
  status: text('status').$type<'planned' | 'approved' | 'rolling_out' | 'released' | 'rolled_back'>().notNull().default('planned'),
  testStatus: text('test_status').$type<'unknown' | 'passed' | 'failed'>().notNull().default('unknown'),
  rolloutPercent: integer('rollout_percent').notNull().default(0),
  createdBy: uuid('created_by'),
  approvedBy: uuid('approved_by'),
  createdAt: createdAt(),
  releasedAt: ts('released_at'),
});

/** Vorfälle mit Beginn, Auswirkung und Wiederherstellung (SA26). */
export const incidents = pgTable('incidents', {
  id: pk(),
  title: text('title').notNull(),
  severity: text('severity').$type<'low' | 'medium' | 'high' | 'critical'>().notNull(),
  component: text('component').notNull(),
  impact: text('impact').notNull().default(''),
  startedAt: ts('started_at').notNull().defaultNow(),
  resolvedAt: ts('resolved_at'),
  createdBy: uuid('created_by'),
});
