/**
 * Benachrichtigungen (D05, I32): Leads, Termine, KI-Aktivitäten, Freigaben, Anzeigenablehnung,
 * Budget- und Schnittstellenprobleme. E-Mail-Versand nach Präferenzen über die Job-Queue.
 */
import { and, desc, eq, isNull, or, sql, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { notificationReads, notifications, type Tx } from '@okun/db';
import type { NotificationType } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { enqueueJob } from '../jobs.js';

export interface NotifyInput {
  tenantId: string;
  userId?: string | null;
  type: NotificationType;
  title: string;
  body?: string;
  linkPath?: string | null;
  isApproval?: boolean;
  dedupeKey?: string | null;
  email?: boolean;
}

export async function notify(tx: Tx, input: NotifyInput): Promise<string | null> {
  const rows = await tx
    .insert(notifications)
    .values({
      tenantId: input.tenantId,
      userId: input.userId ?? null,
      type: input.type,
      title: input.title,
      body: input.body ?? '',
      linkPath: input.linkPath ?? null,
      isApproval: input.isApproval ?? false,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  const id = rows[0]?.id ?? null;
  if (id && input.email !== false) {
    await enqueueJob(tx, 'notifications.email', { tenantId: input.tenantId, payload: { notificationId: id } });
  }
  return id;
}

export async function listNotifications(tx: Tx, userId: string, filter: 'all' | 'unread' | 'approvals', limit = 30) {
  const visible = or(isNull(notifications.userId), eq(notifications.userId, userId));
  const rows = await tx
    .select({
      id: notifications.id,
      type: notifications.type,
      title: notifications.title,
      body: notifications.body,
      linkPath: notifications.linkPath,
      isApproval: notifications.isApproval,
      createdAt: notifications.createdAt,
      readAt: notificationReads.readAt,
    })
    .from(notifications)
    .leftJoin(notificationReads, and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, userId)))
    .where(and(visible, filter === 'approvals' ? eq(notifications.isApproval, true) : undefined, filter === 'unread' ? isNull(notificationReads.id) : undefined))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
  const [count] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .leftJoin(notificationReads, and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, userId)))
    .where(and(visible, isNull(notificationReads.id)));
  return { items: rows.map((r) => ({ ...r, read: Boolean(r.readAt) })), unreadCount: count?.n ?? 0 };
}

export const markNotificationsRead = defineAction({
  name: 'notification.markRead',
  title: 'Benachrichtigungen als gelesen markieren',
  description: 'Markiert einzelne oder alle Benachrichtigungen des Nutzers als gelesen.',
  input: z.object({ ids: z.array(z.string().uuid()).max(200).optional(), all: z.boolean().optional() }),
  permission: 'tenant:read',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const userId = ctx.actor.userId!;
    let ids = input.ids ?? [];
    if (input.all) {
      const unread = await listNotifications(ctx.tx, userId, 'unread', 500);
      ids = unread.items.map((i) => i.id);
    }
    if (ids.length) {
      const own = await ctx.tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(inArray(notifications.id, ids), or(isNull(notifications.userId), eq(notifications.userId, userId))));
      if (own.length) {
        await ctx.tx
          .insert(notificationReads)
          .values(own.map((n) => ({ tenantId: ctx.tenantId, notificationId: n.id, userId })))
          .onConflictDoNothing();
      }
    }
    return { data: { marked: ids.length }, summary: `${ids.length} Benachrichtigung(en) als gelesen markiert` };
  },
});
