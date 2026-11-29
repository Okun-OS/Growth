/**
 * WhatsApp Business Cloud API (API06, WA38). Unternehmensinitiierter Kontakt nur mit Opt-in und
 * genehmigter Vorlage; freie Antworten nur im 24-Stunden-Servicefenster (Prüfung im Core).
 */
import type { AdapterMode } from '../types.js';

export interface WaSendContext {
  connectionId: string;
  mode: AdapterMode;
  accessToken: string | null;
  phoneNumberId: string;
  wabaId: string;
}

export interface WhatsAppProvider {
  readonly mode: AdapterMode;
  sendText(ctx: WaSendContext, input: { to: string; body: string; idempotencyKey: string }): Promise<{ externalMessageId: string }>;
  sendTemplate(ctx: WaSendContext, input: { to: string; templateName: string; language: string; params: string[]; idempotencyKey: string }): Promise<{ externalMessageId: string }>;
  submitTemplate(ctx: WaSendContext, input: { name: string; language: string; category: 'marketing' | 'utility' | 'authentication'; body: string; examples: string[] }): Promise<{ externalId: string; status: 'submitted' | 'approved' | 'rejected' }>;
  fetchTemplateStatus(ctx: WaSendContext, input: { externalId: string }): Promise<{ status: 'submitted' | 'approved' | 'rejected' | 'paused' | 'disabled'; reason: string | null }>;
}
