/**
 * Job-Handler des Workers. Kritische Hintergrundprozesse (Veröffentlichung, Synchronisierung,
 * Optimierung, Setter, E-Mail) laufen hier – unabhängig von offenen Browserfenstern (API14).
 */
import { and, eq, lt, or, isNull } from 'drizzle-orm';
import { authTokens, memberships, notificationPreferences, notifications, users } from '@okun/db';
import type { CoreDeps } from '../deps.js';
import type { JobHandler } from '../jobs.js';
import { sendEmail } from '../email/send.js';
import { reportBillableLead } from '../modules/billing.js';

export type HandlerRegistry = Record<string, JobHandler>;

const extraHandlers: ((deps: CoreDeps) => HandlerRegistry)[] = [];

/** Module registrieren ihre Job-Handler hier (vermeidet zirkuläre Importe). */
export function registerJobHandlers(factory: (deps: CoreDeps) => HandlerRegistry) {
  extraHandlers.push(factory);
}

export function buildJobHandlers(deps: CoreDeps): HandlerRegistry {
  const base: HandlerRegistry = {
    'notifications.email': async (job) => {
      const notificationId = String(job.payload.notificationId ?? '');
      const [n] = await deps.db.system.select().from(notifications).where(eq(notifications.id, notificationId));
      if (!n) return { skipped: 'not_found' };
      const recipients = await deps.db.system
        .select({ userId: users.id, email: users.email, pref: notificationPreferences.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .leftJoin(
          notificationPreferences,
          and(eq(notificationPreferences.userId, users.id), eq(notificationPreferences.tenantId, n.tenantId), eq(notificationPreferences.eventType, n.type)),
        )
        .where(and(eq(memberships.tenantId, n.tenantId), eq(memberships.status, 'active'), n.userId ? eq(users.id, n.userId) : undefined));
      let sent = 0;
      for (const r of recipients) {
        // Standard: E-Mail nur für Freigaben, Integrationsfehler und Budgetwarnungen; sonst nur bei aktivierter Präferenz
        const defaultOn = ['approval_required', 'integration_error', 'budget_alert', 'ad_rejected'].includes(n.type);
        if (r.pref === false || (r.pref === null && !defaultOn)) continue;
        await sendEmail(deps, {
          tenantId: n.tenantId,
          to: r.email,
          template: 'notification',
          data: { title: n.title, body: n.body, url: n.linkPath ? `${deps.config.APP_BASE_URL}${n.linkPath}` : '' },
        });
        sent++;
      }
      return { sent };
    },
    'billing.reportLead': async (job) => {
      const result = await reportBillableLead(deps, String(job.tenantId), String(job.payload.recordId));
      return { result };
    },
    'maintenance.purge': async () => {
      // Abgelaufene Einmal-Tokens entfernen (Datensparsamkeit)
      const res = await deps.db.system
        .delete(authTokens)
        .where(or(lt(authTokens.expiresAt, new Date(Date.now() - 7 * 86400_000)), and(isNull(authTokens.consumedAt), lt(authTokens.expiresAt, new Date(Date.now() - 30 * 86400_000)))))
        .returning({ id: authTokens.id });
      return { purgedTokens: res.length };
    },
  };
  for (const f of extraHandlers) Object.assign(base, f(deps));
  return base;
}
