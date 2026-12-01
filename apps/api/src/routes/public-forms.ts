/**
 * Öffentliche Formularseiten (F29–F31, F36) unter /p/f/:formId plus Builder-Vorschau.
 * - Mandant wird nur zum Routing über die Systemrolle ermittelt, alles Weitere läuft mandantengebunden.
 * - CSP mit Nonce, Skript als unveränderliche Datei, Rate-Limits je IP, Herkunftsprüfung beim Absenden.
 * - Live-Formulare dürfen eingebettet werden (Landingpages/Websites), die Vorschau nur in der App.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { forms, withTenant, companyProfiles } from '@okun/db';
import { AppError, formEventSchema, publicFormAsset, publicFormView, recordFormEvent, submissionSchema, submitPublicForm, type CoreDeps } from '@okun/core';
import { formClientBundle, formCsp, pageClientBundle, renderFormDocument, renderMessagePage, trackingCsp } from '@okun/renderer';
import { roleHas } from '@okun/shared';
import { requireTenant } from '../server.js';

const formParams = z.object({ formId: z.string().uuid() });

function nonce() {
  return randomBytes(16).toString('base64');
}

function sendHtml(reply: FastifyReply, html: string, csp: string, opts: { embeddable: boolean; status?: number }) {
  reply.code(opts.status ?? 200);
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('Content-Security-Policy', csp);
  reply.header('Cache-Control', 'no-store');
  reply.header('X-Robots-Tag', 'noindex, nofollow');
  if (opts.embeddable) reply.removeHeader('X-Frame-Options');
  return reply.send(html);
}

/** Absenden nur aus eigenen Formularseiten (Browser senden Origin bei POST). */
function assertOrigin(req: FastifyRequest, deps: CoreDeps) {
  const origin = req.headers.origin;
  if (!origin) return;
  const allowed = new Set([new URL(deps.config.PAGES_BASE_URL).origin, new URL(deps.config.API_BASE_URL).origin, new URL(deps.config.APP_BASE_URL).origin]);
  if (!allowed.has(origin)) throw new AppError('forbidden', 'Unzulässige Herkunft der Anfrage.');
}

export async function registerPublicFormRoutes(app: FastifyInstance, deps: CoreDeps) {
  const bundle = await formClientBundle();
  const pageBundle = await pageClientBundle();
  const scriptSrc = `/p/_assets/${bundle.fileName}`;

  // Browser-Skripte für Formulare und Landingpages (Inhalts-Hash im Namen → unveränderlich cachebar)
  app.get<{ Params: { file: string } }>('/p/_assets/:file', async (req, reply) => {
    const b = [bundle, pageBundle].find((x) => x.fileName === req.params.file);
    if (!b) return reply.code(404).type('text/plain; charset=utf-8').send('Nicht gefunden');
    reply.header('Content-Type', 'text/javascript; charset=utf-8');
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(b.code);
  });

  app.get<{ Params: { formId: string }; Querystring: Record<string, string> }>('/p/f/:formId', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const n = nonce();
    const csp = formCsp(n, { preview: false });
    const parsed = formParams.safeParse(req.params);
    const view = parsed.success ? await publicFormView(deps, parsed.data.formId) : null;
    if (!view) return sendHtml(reply, renderMessagePage({ title: 'Formular nicht verfügbar', message: 'Dieses Formular ist nicht (mehr) online. Bitte wende dich direkt an das Unternehmen.', nonce: n }), csp, { embeddable: true, status: 404 });
    const q = z.object({ okun_test: z.string().max(200).optional(), embed: z.enum(['1']).optional() }).safeParse(req.query);
    const testToken = q.success && q.data.okun_test && deps.crypto.verifySignature(`form-test:${view.formId}`, q.data.okun_test) ? q.data.okun_test : null;
    const embed = q.success && q.data.embed === '1';
    const html = renderFormDocument({
      mode: 'live',
      formId: view.formId,
      definition: view.definition,
      company: view.company,
      renderToken: view.renderToken,
      submitUrl: `/p/f/${view.formId}/submit`,
      eventUrl: `/p/f/${view.formId}/event`,
      assetBase: `/p/f/${view.formId}/a/`,
      scriptSrc,
      nonce: n,
      testToken,
      embed,
      tracking: view.tracking,
    });
    // Eingebettet lädt das Formular keine Dienste (das übernimmt die Seite); eigenständig nach Einwilligung
    return sendHtml(reply, html, embed ? csp : trackingCsp(csp, view.tracking), { embeddable: true });
  });

  app.get<{ Params: { formId: string; assetId: string } }>('/p/f/:formId/a/:assetId', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = z.object({ formId: z.string().uuid(), assetId: z.string().uuid() }).safeParse(req.params);
    const asset = p.success ? await publicFormAsset(deps, p.data.formId, p.data.assetId) : null;
    if (!asset) return reply.code(404).type('text/plain; charset=utf-8').send('Nicht gefunden');
    reply.header('Content-Type', asset.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.send(asset.buffer);
  });

  app.post<{ Params: { formId: string } }>('/p/f/:formId/submit', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: 64 * 1024 }, async (req) => {
    assertOrigin(req, deps);
    const { formId } = formParams.parse(req.params);
    const input = submissionSchema.parse(req.body);
    const ua = req.headers['user-agent'];
    return submitPublicForm(deps, formId, input, { ip: req.ip ?? null, userAgent: typeof ua === 'string' ? ua.slice(0, 500) : null });
  });

  app.post<{ Params: { formId: string } }>('/p/f/:formId/event', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } }, bodyLimit: 4 * 1024 }, async (req, reply) => {
    assertOrigin(req, deps);
    const p = formParams.safeParse(req.params);
    const body = formEventSchema.safeParse(req.body);
    if (p.success && body.success) await recordFormEvent(deps, p.data.formId, body.data);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------ Builder-Vorschau (F26): Entwurf inkl. Punkte, nur für Berechtigte
  app.get<{ Params: { formId: string } }>('/api/forms/:formId/preview-frame', async (req, reply) => {
    const auth = requireTenant(req);
    if (!roleHas(auth.role, 'campaign:read')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const { formId } = formParams.parse(req.params);
    const data = await withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, async (tx) => {
      const [f] = await tx.select({ id: forms.id, draft: forms.draft }).from(forms).where(and(eq(forms.id, formId), eq(forms.channel, 'web')));
      const [c] = await tx.select({ name: companyProfiles.legalName }).from(companyProfiles).limit(1);
      return f ? { form: f, company: c?.name ?? '' } : null;
    });
    if (!data) throw new AppError('not_found', 'Formular wurde nicht gefunden.');
    const n = nonce();
    const html = renderFormDocument({ mode: 'preview', formId, definition: data.form.draft, company: data.company, assetBase: '/api/assets/', scriptSrc, nonce: n });
    return sendHtml(reply, html, formCsp(n, { preview: true }), { embeddable: false });
  });
}
