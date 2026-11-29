/**
 * WHATSAPP-TESTADAPTER – versendet keine Nachrichten. Protokolliert „gesendete“ Nachrichten
 * im Speicher (für Tests von Opt-out, Servicefenster, Übernahme und Doppelversand).
 */
import { randomUUID } from 'node:crypto';
import type { WaSendContext, WhatsAppProvider } from './types.js';

export class SandboxWhatsApp implements WhatsAppProvider {
  readonly mode = 'sandbox' as const;
  readonly sent: { to: string; kind: 'text' | 'template'; body: string; idempotencyKey: string; externalMessageId: string }[] = [];
  private readonly templates = new Map<string, { status: 'submitted' | 'approved' | 'rejected' | 'paused' | 'disabled'; reason: string | null }>();

  private record(to: string, kind: 'text' | 'template', body: string, idempotencyKey: string) {
    const existing = this.sent.find((s) => s.idempotencyKey === idempotencyKey);
    if (existing) return { externalMessageId: existing.externalMessageId };
    const externalMessageId = `sbx_wamid_${randomUUID().slice(0, 12)}`;
    this.sent.push({ to, kind, body, idempotencyKey, externalMessageId });
    return { externalMessageId };
  }

  async sendText(_ctx: WaSendContext, input: { to: string; body: string; idempotencyKey: string }) {
    return this.record(input.to, 'text', input.body, input.idempotencyKey);
  }

  async sendTemplate(_ctx: WaSendContext, input: { to: string; templateName: string; params: string[]; idempotencyKey: string }) {
    return this.record(input.to, 'template', `${input.templateName}(${input.params.join(', ')})`, input.idempotencyKey);
  }

  async submitTemplate(_ctx: WaSendContext, input: { name: string; body: string }) {
    const externalId = `sbx_tpl_${randomUUID().slice(0, 10)}`;
    // Testmodus-Regel: Vorlagen mit dem Wort "ABLEHNEN" werden abgelehnt, sonst genehmigt
    const rejected = /ABLEHNEN/i.test(input.body);
    this.templates.set(externalId, { status: rejected ? 'rejected' : 'approved', reason: rejected ? 'Testmodus: simulierte Ablehnung' : null });
    return { externalId, status: 'submitted' as const };
  }

  async fetchTemplateStatus(_ctx: WaSendContext, input: { externalId: string }) {
    return this.templates.get(input.externalId) ?? { status: 'rejected' as const, reason: 'Unbekannte Vorlage' };
  }
}
