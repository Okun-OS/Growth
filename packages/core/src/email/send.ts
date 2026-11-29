/**
 * E-Mail-Versand mit Protokoll (email_outbox), Unterdrückungsliste und Transportwahl.
 *  - dev_outbox: nur Ablage in der Datenbank, im Entwicklungsmodus unter /dev/mail einsehbar.
 *  - resend:     Versand über Resend mit Idempotenzschlüssel; Auth-Links werden nach dem Versand
 *                aus dem gespeicherten Text entfernt.
 */
import { eq } from 'drizzle-orm';
import { emailOutbox, emailSuppressions, type DbOrTx } from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { renderEmail, type EmailTemplate } from './templates.js';

export interface SendEmailInput {
  tenantId?: string | null;
  to: string;
  template: EmailTemplate;
  data: Record<string, string>;
}

const URL_RE = /https?:\/\/\S+/g;

export async function sendEmail(deps: CoreDeps, input: SendEmailInput, db: DbOrTx = deps.db.system): Promise<{ id: string; status: string }> {
  const rendered = renderEmail(input.template, input.data);
  const [suppressed] = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, input.to));
  const transport = deps.email?.id ?? 'dev_outbox';

  const [row] = await db
    .insert(emailOutbox)
    .values({
      tenantId: input.tenantId ?? null,
      toEmail: input.to,
      template: input.template,
      subject: rendered.subject,
      bodyText: transport === 'dev_outbox' ? rendered.text : rendered.text.replace(URL_RE, '[Link entfernt]'),
      bodyHtml: transport === 'dev_outbox' ? rendered.html : null,
      transport,
      status: suppressed ? 'suppressed' : 'queued',
      containsAuthLink: rendered.containsAuthLink,
    })
    .returning({ id: emailOutbox.id });
  const id = row!.id;

  if (suppressed) {
    deps.log.warn('E-Mail unterdrückt (Bounce/Beschwerde)', { template: input.template });
    return { id, status: 'suppressed' };
  }

  if (!deps.email || deps.email.id === 'dev_outbox') {
    await db.update(emailOutbox).set({ status: 'sent', sentAt: new Date() }).where(eq(emailOutbox.id, id));
    return { id, status: 'sent' };
  }

  try {
    const result = await deps.email.send({
      to: input.to,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      isAuth: rendered.containsAuthLink,
      idempotencyKey: `outbox-${id}`,
      tags: { template: input.template },
    });
    await db.update(emailOutbox).set({ status: 'sent', sentAt: new Date(), providerMessageId: result.providerMessageId }).where(eq(emailOutbox.id, id));
    return { id, status: 'sent' };
  } catch (err) {
    await db.update(emailOutbox).set({ status: 'failed', error: err instanceof Error ? err.message.slice(0, 500) : 'Versand fehlgeschlagen' }).where(eq(emailOutbox.id, id));
    deps.log.error('E-Mail-Versand fehlgeschlagen', { template: input.template });
    return { id, status: 'failed' };
  }
}
