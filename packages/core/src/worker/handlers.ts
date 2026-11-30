/**
 * Job-Handler des Workers. Kritische Hintergrundprozesse (Veröffentlichung, Synchronisierung,
 * Optimierung, Setter, E-Mail) laufen hier – unabhängig von offenen Browserfenstern (API14).
 */
import { and, eq, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { assets, authTokens, billingLeadRecords, memberships, notificationPreferences, notifications, users, webhookDeliveries } from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { enqueueJob, type JobHandler } from '../jobs.js';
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
        const defaultOn = ['approval_required', 'integration_error', 'budget_alert', 'ad_rejected', 'hot_lead', 'setter_report'].includes(n.type);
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
    /** Zeitplan „billing-report“: noch nicht gemeldete abrechenbare Performance-Leads erneut einplanen (idempotent, B06). */
    'billing.report': async () => {
      const pending = await deps.db.system
        .select({ id: billingLeadRecords.id, tenantId: billingLeadRecords.tenantId })
        .from(billingLeadRecords)
        .where(and(eq(billingLeadRecords.status, 'billable'), eq(billingLeadRecords.tariffAtEntry, 'performance'), isNull(billingLeadRecords.reportedAt), lt(billingLeadRecords.createdAt, new Date(Date.now() - 5 * 60_000))))
        .limit(500);
      for (const r of pending) await enqueueJob(deps.db.system, 'billing.reportLead', { tenantId: r.tenantId, payload: { recordId: r.id }, singletonKey: `billing:${r.id}` });
      return { requeued: pending.length };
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
      // Nutzdaten endgültig fehlgeschlagener Webhook-Zustellungen nach 30 Tagen entfernen (Protokoll bleibt erhalten)
      const wh = await deps.db.system
        .update(webhookDeliveries)
        .set({ payload: null })
        .where(and(eq(webhookDeliveries.status, 'failed'), lt(webhookDeliveries.createdAt, new Date(Date.now() - 30 * 86400_000)), sql`${webhookDeliveries.payload} is not null`))
        .returning({ id: webhookDeliveries.id });
      // Zur Löschung vorgemerkte Dateien endgültig aus dem Speicher entfernen (Lead-Anhänge, abgelehnte Uploads)
      const due = await deps.db.system
        .select({ id: assets.id, key: assets.storageKey })
        .from(assets)
        .where(and(isNotNull(assets.purgeAt), lte(assets.purgeAt, new Date()), sql`${assets.storageKey} not like 'purged/%'`))
        .limit(500);
      let purgedFiles = 0;
      for (const a of due) {
        try {
          await deps.storage.delete(a.key);
        } catch (err) {
          deps.log.warn('Datei konnte nicht gelöscht werden – nächster Lauf versucht es erneut', { assetId: a.id, error: String(err) });
          continue;
        }
        await deps.db.system.update(assets).set({ storageKey: `purged/${a.id}` }).where(eq(assets.id, a.id));
        purgedFiles++;
      }
      return { purgedTokens: res.length, purgedWebhookPayloads: wh.length, purgedFiles };
    },
  };
  for (const f of extraHandlers) Object.assign(base, f(deps));
  return base;
}
