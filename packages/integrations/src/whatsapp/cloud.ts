/**
 * WhatsApp Cloud API (Meta Graph). Graph-Version per Konfiguration (META_GRAPH_VERSION, vor Release prüfen).
 * Nicht live getestet: Tech-Provider-Onboarding, WABA und Vorlagen stehen aus.
 */
import { createHmac } from 'node:crypto';
import type { WaSendContext, WhatsAppProvider } from './types.js';
import { fetchJson, ExternalServiceError } from '../types.js';

export class WhatsAppCloudApi implements WhatsAppProvider {
  readonly mode = 'live' as const;
  constructor(
    private readonly graphVersion: string,
    private readonly opts: { appSecret?: string; graphBase?: string } = {},
  ) {}

  /** Basis-URL inkl. appsecret_proof (Pflicht, wenn in der Meta-App „App-Geheimnis erforderlich“ aktiv ist) */
  private base() {
    return `${(this.opts.graphBase ?? 'https://graph.facebook.com').replace(/\/$/, '')}/${this.graphVersion}`;
  }

  private url(ctx: WaSendContext, path: string, query: Record<string, string> = {}) {
    const u = new URL(`${this.base()}/${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    if (this.opts.appSecret && ctx.accessToken) u.searchParams.set('appsecret_proof', createHmac('sha256', this.opts.appSecret).update(ctx.accessToken).digest('hex'));
    return u.toString();
  }

  private auth(ctx: WaSendContext) {
    if (!ctx.accessToken) throw new ExternalServiceError('whatsapp', 'no_token', 'Kein gültiges Zugriffstoken für WhatsApp.', false);
    return { Authorization: `Bearer ${ctx.accessToken}`, 'Content-Type': 'application/json' };
  }

  async sendText(ctx: WaSendContext, input: { to: string; body: string; idempotencyKey: string }) {
    const res = await fetchJson<{ messages?: { id: string }[] }>('whatsapp', this.url(ctx, `${ctx.phoneNumberId}/messages`), {
      method: 'POST',
      headers: this.auth(ctx),
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: input.to.replace(/^\+/, ''), type: 'text', text: { body: input.body, preview_url: false }, biz_opaque_callback_data: input.idempotencyKey }),
    });
    const id = res.messages?.[0]?.id;
    if (!id) throw new ExternalServiceError('whatsapp', 'no_message_id', 'WhatsApp lieferte keine Nachrichten-ID.', false, true);
    return { externalMessageId: id };
  }

  async sendTemplate(ctx: WaSendContext, input: { to: string; templateName: string; language: string; params: string[]; idempotencyKey: string }) {
    const res = await fetchJson<{ messages?: { id: string }[] }>('whatsapp', this.url(ctx, `${ctx.phoneNumberId}/messages`), {
      method: 'POST',
      headers: this.auth(ctx),
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: input.to.replace(/^\+/, ''),
        type: 'template',
        template: {
          name: input.templateName,
          language: { code: input.language },
          components: input.params.length ? [{ type: 'body', parameters: input.params.map((p) => ({ type: 'text', text: p })) }] : [],
        },
        biz_opaque_callback_data: input.idempotencyKey,
      }),
    });
    const id = res.messages?.[0]?.id;
    if (!id) throw new ExternalServiceError('whatsapp', 'no_message_id', 'WhatsApp lieferte keine Nachrichten-ID.', false, true);
    return { externalMessageId: id };
  }

  async submitTemplate(ctx: WaSendContext, input: { name: string; language: string; category: 'marketing' | 'utility' | 'authentication'; body: string; examples: string[] }) {
    const res = await fetchJson<{ id: string; status: string }>('whatsapp', this.url(ctx, `${ctx.wabaId}/message_templates`), {
      method: 'POST',
      headers: this.auth(ctx),
      body: JSON.stringify({
        name: input.name,
        language: input.language,
        category: input.category.toUpperCase(),
        components: [{ type: 'BODY', text: input.body, ...(input.examples.length ? { example: { body_text: [input.examples] } } : {}) }],
      }),
    });
    const st = res.status?.toUpperCase();
    return { externalId: res.id, status: st === 'APPROVED' ? ('approved' as const) : st === 'REJECTED' ? ('rejected' as const) : ('submitted' as const) };
  }

  async fetchTemplateStatus(ctx: WaSendContext, input: { externalId: string }) {
    const res = await fetchJson<{ status: string; rejected_reason?: string }>('whatsapp', this.url(ctx, input.externalId, { fields: 'status,rejected_reason' }), { headers: this.auth(ctx) });
    const map: Record<string, 'submitted' | 'approved' | 'rejected' | 'paused' | 'disabled'> = { APPROVED: 'approved', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'disabled', PENDING: 'submitted', IN_APPEAL: 'submitted' };
    return { status: map[res.status?.toUpperCase()] ?? 'submitted', reason: res.rejected_reason && res.rejected_reason !== 'NONE' ? res.rejected_reason : null };
  }
}

/** Prüft X-Hub-Signature-256 (Meta-Webhooks: WhatsApp, Lead Ads). */
export function verifyMetaSignature(appSecret: string, rawBody: string, header: string | undefined): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  if (expected.length !== header.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}
