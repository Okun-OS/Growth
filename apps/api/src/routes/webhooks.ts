/**
 * Eingehende Webhooks der Werbeplattformen (F31, API02, API03), von Stripe (Rechnungen, Abo-Status) und Resend
 * (Bounces, Beschwerden). Kein CSRF-Header (Server-zu-Server),
 * stattdessen Signatur bzw. Schlüssel je Verbindung; Rohkörper für die Signaturprüfung.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { handleMetaDeauthorization, metaVerifyChallenge, receiveGoogleLeadWebhook, receiveMetaLeadgenWebhook, receiveResendWebhook, receiveStripeWebhook, type CoreDeps } from '@okun/core';

export async function registerWebhookRoutes(app: FastifyInstance, deps: CoreDeps) {
  // Meta: Abo-Bestätigung (hub.challenge)
  app.get('/api/webhooks/meta', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const challenge = metaVerifyChallenge(deps, req.query as Record<string, unknown>);
    if (!challenge) return reply.code(403).type('text/plain; charset=utf-8').send('Verifizierung fehlgeschlagen');
    return reply.type('text/plain; charset=utf-8').send(challenge);
  });

  // Meta: leadgen-Ereignisse (nur IDs; Abruf der Lead-Daten im Worker)
  app.post('/api/webhooks/meta', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 512 * 1024 }, async (req) => {
    const result = await receiveMetaLeadgenWebhook(deps, req.rawBody ?? '', req.headers['x-hub-signature-256'] as string | undefined);
    return { ok: true, ...result };
  });

  // Meta: App bei Meta entfernt (Deautorisierung) bzw. Datenlöschung angefordert – signed_request mit App-Geheimnis
  const signedRequestOf = (body: unknown) => String((body as Record<string, unknown> | null)?.signed_request ?? '');
  app.post('/api/webhooks/meta/deauthorize', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, bodyLimit: 64 * 1024 }, async (req) => {
    await handleMetaDeauthorization(deps, signedRequestOf(req.body), 'deauthorize');
    return { ok: true };
  });
  app.post('/api/webhooks/meta/data-deletion', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, bodyLimit: 64 * 1024 }, async (req) => {
    const r = await handleMetaDeauthorization(deps, signedRequestOf(req.body), 'data_deletion');
    // Von Meta erwartetes Antwortformat: Status-URL und Bestätigungscode für die betroffene Person
    return { url: r.statusUrl, confirmation_code: r.confirmationCode };
  });

  // Stripe: Rechnungen und Abo-Status (Signatur über STRIPE_WEBHOOK_SECRET; Verarbeitung im Worker)
  app.post('/api/webhooks/stripe', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 1024 * 1024 }, async (req) => {
    const result = await receiveStripeWebhook(deps, req.rawBody ?? '', req.headers['stripe-signature'] as string | undefined);
    return { received: true, ...result };
  });

  // Resend: Bounces und Beschwerden (Svix-Signatur über RESEND_WEBHOOK_SECRET)
  app.post('/api/webhooks/resend', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 256 * 1024 }, async (req) => {
    const h = (name: string) => (req.headers[name] as string | undefined) ?? undefined;
    const result = await receiveResendWebhook(deps, req.rawBody ?? '', { id: h('svix-id'), timestamp: h('svix-timestamp'), signature: h('svix-signature') });
    return { received: true, ...result };
  });

  // Google: Lead-Formular-Webhook je Verbindung (google_key)
  app.post<{ Params: { connectionId: string } }>('/api/webhooks/google-leads/:connectionId', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 256 * 1024 }, async (req) => {
    const { connectionId } = z.object({ connectionId: z.string().uuid() }).parse(req.params);
    await receiveGoogleLeadWebhook(deps, connectionId, req.body);
    return {};
  });
}
