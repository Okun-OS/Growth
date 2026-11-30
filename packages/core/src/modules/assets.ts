/**
 * Medien & Dateien (S14, U11, U23, LC28): Upload-Prüfung (tatsächlicher Dateityp, Größe, Zweck),
 * private Ablage mandantengebunden, Originale bleiben erhalten. SVG-Uploads sind wegen möglicher
 * Skripte nicht erlaubt. Ein Virenscanner ist als offener Punkt dokumentiert (scanStatus).
 */
import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { assets, companyProfiles, offers, transcriptions, withTenant } from '@okun/db';
import { detectDocumentType, KNOWLEDGE_DOC_MIME, sniffMimeType, ExternalServiceError } from '@okun/integrations';
import type { CoreDeps } from '../deps.js';
import { AppError, notFound } from '../errors.js';
import { recordUsage, resolveRoute, reserveCost, settleReservation } from '../ai/gateway.js';

export type AssetPurpose = (typeof assets.$inferInsert)['purpose'];

const ALLOWED: Record<string, { kinds: string[]; maxBytes: number }> = {
  image: { kinds: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], maxBytes: 20 * 1024 * 1024 },
  document: { kinds: ['application/pdf', 'text/plain', KNOWLEDGE_DOC_MIME.docx, KNOWLEDGE_DOC_MIME.pptx], maxBytes: 25 * 1024 * 1024 },
  video: { kinds: ['video/mp4', 'video/webm'], maxBytes: 25 * 1024 * 1024 },
};

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  [KNOWLEDGE_DOC_MIME.docx]: 'docx',
  [KNOWLEDGE_DOC_MIME.pptx]: 'pptx',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'image/svg+xml': 'svg',
};

function kindOf(mime: string): 'image' | 'document' | 'video' | null {
  for (const [k, v] of Object.entries(ALLOWED)) if (v.kinds.includes(mime)) return k as 'image' | 'document' | 'video';
  return null;
}

export interface StoreUploadInput {
  buffer: Buffer;
  filename: string;
  declaredMime: string;
  purpose: AssetPurpose;
  campaignId?: string | null;
  rightsStatus?: 'owned' | 'licensed' | 'unknown';
}

export async function storeUpload(deps: CoreDeps, scope: { tenantId: string; userId: string | null }, input: StoreUploadInput) {
  if (!input.buffer.length) throw new AppError('validation', 'Die Datei ist leer.');
  let mime = sniffMimeType(input.buffer);
  if (!mime && input.declaredMime === 'text/plain' && !input.buffer.subarray(0, 4096).includes(0)) mime = 'text/plain';
  // Wissensdokumente (U11): Office-Dateien und Markdown anhand des Inhalts erkennen; Makros und Verschlüsselung ablehnen
  if (input.purpose === 'knowledge' && (!mime || mime === 'application/zip' || mime === 'text/plain')) {
    const d = detectDocumentType(input.buffer, input.filename);
    if ('error' in d) throw new AppError('validation', d.error);
    mime = d.mime;
  }
  if (mime === 'image/svg+xml') throw new AppError('validation', 'SVG-Dateien sind aus Sicherheitsgründen nicht erlaubt. Bitte lade PNG, JPG oder WebP hoch.');
  const kind = mime ? kindOf(mime) : null;
  if (!mime || !kind) throw new AppError('validation', input.purpose === 'knowledge' ? 'Dateityp nicht unterstützt. Erlaubt: PDF, PPTX, DOCX, TXT, Markdown.' : 'Dateityp nicht unterstützt. Erlaubt: PNG, JPG, WebP, GIF, PDF, TXT, MP4, WebM.');
  if (input.buffer.length > ALLOWED[kind]!.maxBytes) throw new AppError('validation', `Die Datei ist zu groß (max. ${Math.round(ALLOWED[kind]!.maxBytes / 1024 / 1024)} MB).`);
  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const now = new Date();
  const key = `tenants/${scope.tenantId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${EXT[mime]}`;
  await deps.storage.put(key, input.buffer, mime);
  return withTenant(deps.db.app, scope, async (tx) => {
    const [row] = await tx
      .insert(assets)
      .values({
        tenantId: scope.tenantId,
        campaignId: input.campaignId ?? null,
        kind: kind === 'document' ? 'document' : kind === 'video' ? 'video' : input.purpose === 'brand' ? 'logo' : 'image',
        storageKey: key,
        mimeType: mime,
        sizeBytes: input.buffer.length,
        sha256,
        originalFilename: input.filename.slice(0, 200),
        purpose: input.purpose,
        rightsStatus: input.rightsStatus ?? 'unknown',
        source: 'upload',
        scanStatus: 'not_scanned',
        createdBy: scope.userId,
      })
      .returning();
    return row!;
  });
}

/** Intern erzeugte Dateien (KI-Bilder, Renderings) – Typ ist bekannt, SVG erlaubt (eigene Erzeugung). */
export async function storeGenerated(
  deps: CoreDeps,
  scope: { tenantId: string; userId: string | null },
  input: { buffer: Buffer; mimeType: string; campaignId?: string | null; width?: number; height?: number; source: 'ai' | 'render'; altText?: string },
) {
  const now = new Date();
  const key = `tenants/${scope.tenantId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${EXT[input.mimeType] ?? 'bin'}`;
  await deps.storage.put(key, input.buffer, input.mimeType);
  return withTenant(deps.db.app, scope, async (tx) => {
    const [row] = await tx
      .insert(assets)
      .values({
        tenantId: scope.tenantId,
        campaignId: input.campaignId ?? null,
        kind: input.source === 'render' ? 'render' : 'image',
        storageKey: key,
        mimeType: input.mimeType,
        sizeBytes: input.buffer.length,
        width: input.width ?? null,
        height: input.height ?? null,
        sha256: createHash('sha256').update(input.buffer).digest('hex'),
        purpose: 'unchanged',
        rightsStatus: input.source === 'ai' ? 'ai_generated' : 'owned',
        source: input.source,
        scanStatus: 'clean',
        altText: input.altText ?? '',
        createdBy: scope.userId,
      })
      .returning();
    return row!;
  });
}

export async function readAsset(deps: CoreDeps, scope: { tenantId: string; userId?: string | null }, assetId: string) {
  const row = await withTenant(deps.db.app, scope, async (tx) => {
    const [a] = await tx.select().from(assets).where(and(eq(assets.id, assetId)));
    return a ?? null;
  });
  if (!row) throw notFound('Datei');
  // Zur Löschung vorgemerkte oder bereits gelöschte Dateien werden nicht mehr ausgeliefert (SA39)
  if (row.storageKey.startsWith('purged/') || (row.purgeAt && row.purgeAt.getTime() <= Date.now())) throw notFound('Datei');
  const buffer = await deps.storage.get(row.storageKey);
  return { row, buffer };
}

/**
 * Professionelle Transkription (D07.1–D07.4, S13, U12, O18). Audio wird nur im Speicher verarbeitet
 * und nicht abgelegt; protokolliert werden nur Metadaten (Dauer, Anbieter, Status).
 */
export async function transcribeAudio(deps: CoreDeps, scope: { tenantId: string; userId: string }, input: { audio: Buffer; mimeType: string; durationMs?: number }) {
  if (input.audio.length > 25 * 1024 * 1024) throw new AppError('validation', 'Die Aufnahme ist zu lang (max. 25 MB).');
  const route = await resolveRoute(deps, 'transcription');
  const provider = deps.ai.transcription.openai ?? deps.ai.transcription.sandbox;
  const isSandbox = provider.mode === 'sandbox';
  const vocabulary = await withTenant(deps.db.app, scope, async (tx) => {
    const [p] = await tx.select({ legalName: companyProfiles.legalName, industry: companyProfiles.industry }).from(companyProfiles).where(eq(companyProfiles.tenantId, scope.tenantId));
    const o = await tx.select({ name: offers.name }).from(offers).limit(20);
    return [p?.legalName, p?.industry, ...o.map((x) => x.name)].filter((v): v is string => Boolean(v));
  });
  const minutes = input.durationMs ? input.durationMs / 60000 : input.audio.length / (16_000 * 60); // grobe Schätzung bei ~128 kbit/s
  const reservation = isSandbox ? null : await reserveCost(deps, scope.tenantId, 'transcription', Math.ceil((route.prices.perMinuteMicros ?? 0) * minutes));
  try {
    const res = await provider.transcribe({ model: route.modelId, audio: input.audio, mimeType: input.mimeType, language: 'de', vocabulary });
    await recordUsage(deps, { tenantId: scope.tenantId, actionName: 'ai.transcribe' }, route, provider.id, res.model, { minutes }, 'succeeded', isSandbox);
    await settleReservation(deps, reservation, true);
    await withTenant(deps.db.app, scope, (tx) => tx.insert(transcriptions).values({ tenantId: scope.tenantId, userId: scope.userId, durationMs: input.durationMs ?? null, text: null, provider: provider.id, model: res.model, status: 'succeeded', isSandbox }));
    return { text: res.text };
  } catch (err) {
    await settleReservation(deps, reservation, false);
    await withTenant(deps.db.app, scope, (tx) =>
      tx.insert(transcriptions).values({ tenantId: scope.tenantId, userId: scope.userId, durationMs: input.durationMs ?? null, text: null, provider: provider.id, model: route.modelId, status: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : 'Fehler', isSandbox }),
    );
    if (err instanceof ExternalServiceError) throw new AppError(err.code === 'not_configured' ? 'not_configured' : 'external_error', err.message);
    throw err;
  }
}
