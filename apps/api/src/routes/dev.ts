/**
 * Nur Entwicklung/Test: Einsicht in die E-Mail-Outbox (kein E-Mail-Versand im Dev-Modus).
 * In Produktion wird diese Route nicht registriert.
 */
import type { FastifyInstance } from 'fastify';
import { desc } from 'drizzle-orm';
import { emailOutbox } from '@okun/db';
import type { CoreDeps } from '@okun/core';

export async function registerDevRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/dev/mail', async () => {
    const rows = await deps.db.system.select().from(emailOutbox).orderBy(desc(emailOutbox.createdAt)).limit(50);
    return {
      notice: 'Entwicklungsmodus: E-Mails werden nicht versendet, sondern hier abgelegt.',
      mails: rows.map((r) => ({ id: r.id, to: r.toEmail, subject: r.subject, template: r.template, text: r.bodyText, createdAt: r.createdAt })),
    };
  });
}
