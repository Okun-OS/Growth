/**
 * Eingehende Webhooks der Werbeplattformen (F31, API02, API03). Kein CSRF-Header (Server-zu-Server),
 * stattdessen Signatur bzw. Schlüssel je Verbindung; Rohkörper für die Signaturprüfung.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { metaVerifyChallenge, receiveGoogleLeadWebhook, receiveMetaLeadgenWebhook, type CoreDeps } from '@okun/core';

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

  // Google: Lead-Formular-Webhook je Verbindung (google_key)
  app.post<{ Params: { connectionId: string } }>('/api/webhooks/google-leads/:connectionId', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 256 * 1024 }, async (req) => {
    const { connectionId } = z.object({ connectionId: z.string().uuid() }).parse(req.params);
    await receiveGoogleLeadWebhook(deps, connectionId, req.body);
    return {};
  });
}
