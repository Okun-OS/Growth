/**
 * E-Mail-Versand über Resend (API07/API08). Auth-Links werden nicht getrackt;
 * Tokens erscheinen nie in Logs. Der Dev-Outbox-Transport lebt im Core (schreibt in die DB).
 */
import { Resend } from 'resend';
import { ExternalServiceError } from '../types.js';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Kennzeichnet Auth-E-Mails: kein Klick-/Öffnungstracking */
  isAuth: boolean;
  idempotencyKey: string;
  tags?: Record<string, string>;
}

export interface EmailTransport {
  readonly id: 'resend' | 'dev_outbox';
  send(mail: OutgoingEmail): Promise<{ providerMessageId: string | null }>;
}

export class ResendTransport implements EmailTransport {
  readonly id = 'resend' as const;
  private readonly client: Resend;

  constructor(apiKey: string, private readonly from: string) {
    this.client = new Resend(apiKey);
  }

  async send(mail: OutgoingEmail): Promise<{ providerMessageId: string | null }> {
    const { data, error } = await this.client.emails.send(
      {
        from: this.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
        tags: Object.entries(mail.tags ?? {}).map(([name, value]) => ({ name, value })),
      },
      { idempotencyKey: mail.idempotencyKey },
    );
    if (error) {
      throw new ExternalServiceError('resend', error.name ?? 'send_failed', error.message, true);
    }
    return { providerMessageId: data?.id ?? null };
  }
}
