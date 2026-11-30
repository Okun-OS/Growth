/**
 * Growth AI Workspace (D08), Transkription (D07) und Datei-Uploads.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  createConversation,
  getConversation,
  listConversations,
  readAsset,
  sendMessage,
  storeGenerated,
  storeUpload,
  transcribeAudio,
  type CoreDeps,
} from '@okun/core';
import { sniffMimeType } from '@okun/integrations';
import { campaigns, withTenant } from '@okun/db';
import { eq } from 'drizzle-orm';
import { requireTenant } from '../server.js';

const CONTEXT_TYPES = ['global', 'campaign', 'campaign_creation', 'lead_center', 'setter', 'profile', 'onboarding', 'studio', 'forms', 'pages', 'ads', 'billing', 'integrations'] as const;

export async function registerAiRoutes(app: FastifyInstance, deps: CoreDeps) {
  const scopeOf = (req: Parameters<typeof requireTenant>[0]) => {
    const a = requireTenant(req);
    if (!['owner', 'admin', 'marketing', 'sales'].includes(a.role)) throw new AppError('forbidden', 'Growth AI ist für deine Rolle nicht freigegeben.');
    return { tenantId: a.tenantId, userId: a.userId, role: a.role };
  };

  app.post('/api/ai/conversations', async (req) => {
    const scope = scopeOf(req);
    const body = z.object({ contextType: z.enum(CONTEXT_TYPES).default('global'), contextId: z.string().uuid().nullable().optional(), title: z.string().max(120).optional() }).parse(req.body);
    const conv = await createConversation(deps, scope, body);
    return { id: conv.id };
  });

  app.get('/api/ai/conversations', async (req) => {
    const scope = scopeOf(req);
    const q = z.object({ contextType: z.enum(CONTEXT_TYPES).optional(), contextId: z.string().uuid().optional() }).parse(req.query);
    return listConversations(deps, scope, q.contextType, q.contextId);
  });

  app.get<{ Params: { id: string } }>('/api/ai/conversations/:id', async (req) => {
    const scope = scopeOf(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return { ...(await getConversation(deps, scope, id)), adapterMode: deps.ai.chat.openai || deps.ai.chat.anthropic ? 'live' : 'sandbox' };
  });

  app.post<{ Params: { id: string } }>('/api/ai/conversations/:id/messages', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const scope = scopeOf(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        text: z.string().min(1).max(20000),
        attachments: z.array(z.object({ assetId: z.string().uuid(), name: z.string().max(200), mimeType: z.string().max(100) })).max(5).default([]),
        transcribed: z.boolean().default(false),
        focus: z.enum(['performance', 'appointments', 'analysis', 'setter', 'profile', 'integrations', 'billing']).optional(),
      })
      .parse(req.body);
    return sendMessage(deps, scope, id, body);
  });

  app.post('/api/ai/transcribe', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const scope = scopeOf(req);
    const file = await req.file();
    if (!file) throw new AppError('validation', 'Keine Audiodatei empfangen.');
    const buffer = await file.toBuffer();
    return transcribeAudio(deps, scope, { audio: buffer, mimeType: file.mimetype || 'audio/webm' });
  });

  app.post('/api/assets', async (req) => {
    const a = requireTenant(req);
    const parts = req.parts();
    let fileBuf: Buffer | null = null;
    let filename = 'datei';
    let declared = 'application/octet-stream';
    const fields: Record<string, string> = {};
    for await (const part of parts) {
      if (part.type === 'file') {
        fileBuf = await part.toBuffer();
        filename = part.filename;
        declared = part.mimetype;
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
    if (!fileBuf) throw new AppError('validation', 'Keine Datei empfangen.');
    // Kampagnenbezug nur zu einer Kampagne des eigenen Unternehmens
    if (fields.campaignId) {
      const cid = z.string().uuid().safeParse(fields.campaignId);
      const exists = cid.success && (await withTenant(deps.db.app, { tenantId: a.tenantId, userId: a.userId }, (tx) => tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, cid.data)))).length > 0;
      if (!exists) throw new AppError('validation', 'Unbekannte Kampagne.');
    }
    // Im Editor gerenderte Creative-Fassung (S31): nur PNG, als Render-Datei gespeichert
    if (fields.purpose === 'render') {
      if (sniffMimeType(fileBuf) !== 'image/png') throw new AppError('validation', 'Gerenderte Creatives müssen als PNG übertragen werden.');
      if (fileBuf.length > 15 * 1024 * 1024) throw new AppError('validation', 'Die Datei ist zu groß.');
      const width = fileBuf.readUInt32BE(16);
      const height = fileBuf.readUInt32BE(20);
      const row = await storeGenerated(deps, { tenantId: a.tenantId, userId: a.userId }, { buffer: fileBuf, mimeType: 'image/png', campaignId: fields.campaignId || null, width, height, source: 'render' });
      return { assetId: row.id, name: 'render.png', mimeType: 'image/png', sizeBytes: fileBuf.length };
    }
    const purpose = z.enum(['unchanged', 'background', 'template', 'style_reference', 'product', 'brand', 'knowledge', 'lead_attachment', 'reference']).catch('unchanged').parse(fields.purpose);
    const row = await storeUpload(deps, { tenantId: a.tenantId, userId: a.userId }, { buffer: fileBuf, filename, declaredMime: declared, purpose: purpose === 'reference' ? 'style_reference' : purpose, campaignId: fields.campaignId || null });
    return { assetId: row.id, name: row.originalFilename, mimeType: row.mimeType, sizeBytes: row.sizeBytes };
  });

  app.get<{ Params: { id: string } }>('/api/assets/:id', async (req, reply) => {
    const a = requireTenant(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { row, buffer } = await readAsset(deps, { tenantId: a.tenantId, userId: a.userId }, id);
    reply.header('Content-Type', row.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=3600');
    reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(row.originalFilename || 'datei')}"`);
    if (row.mimeType === 'image/svg+xml') reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return reply.send(buffer);
  });
}
