/**
 * Öffentliche Landingpages (L03, L30–L34) unter /p/<mandant>/<seite> und geschützte Vorschau (L17).
 * Mandanten-Routing über die Systemrolle, Inhalte mandantengebunden; Nonce-CSP, keine Inline-Skripte.
 * Eingebettete Formulare erhalten Seitenversion und Zuordnungsparameter der Anfrage (oa, UTM, Klick-IDs).
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, pageEventSchema, pagePreviewData, publicPageAsset, publishedPage, recordPageEvent, type CoreDeps } from '@okun/core';
import { withTenant } from '@okun/db';
import { pageClientBundle, pageCsp, renderPageDocument, renderMessagePage, formCsp, trackingCsp } from '@okun/renderer';
import { roleHas } from '@okun/shared';
import { requireTenant } from '../server.js';

const slugRe = /^[a-z0-9][a-z0-9-]{0,59}$/;
const FORWARD = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'gclid', 'wbraid', 'gbraid', 'oa'];

export async function registerPublicPageRoutes(app: FastifyInstance, deps: CoreDeps) {
  const bundle = await pageClientBundle();
  const scriptSrc = `/p/_assets/${bundle.fileName}`;
  app.get<{ Params: { tenant: string; page: string }; Querystring: Record<string, string> }>('/p/:tenant/:page', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const nonce = randomBytes(16).toString('base64');
    const { tenant, page } = req.params;
    const row = slugRe.test(tenant) && slugRe.test(page) ? await publishedPage(deps, tenant, page) : null;
    if (!row) {
      reply.code(404).header('Content-Type', 'text/html; charset=utf-8').header('Content-Security-Policy', formCsp(nonce, { preview: true })).header('Cache-Control', 'no-store');
      return reply.send(renderMessagePage({ title: 'Seite nicht verfügbar', message: 'Diese Seite ist nicht (mehr) online.', nonce }));
    }
    const forwarded = new URLSearchParams();
    for (const k of FORWARD) {
      const v = typeof req.query[k] === 'string' ? req.query[k].slice(0, 300) : '';
      if (v) forwarded.set(k, v);
    }
    const base = `/p/${tenant}/${page}`;
    const html = renderPageDocument({
      doc: row.document,
      render: {
        mode: 'public',
        assetUrl: (id) => `${base}/a/${id}`,
        formEmbedUrl: (formId) => `/p/f/${formId}?embed=1&pg=${row.versionId}${forwarded.toString() ? `&${forwarded.toString()}` : ''}`,
        companyName: row.company,
      },
      nonce,
      scriptSrc,
      config: { pageId: row.pageId, versionId: row.versionId, eventUrl: `${base}/event`, tracking: row.tracking },
      canonicalUrl: `${deps.config.PAGES_BASE_URL.replace(/\/$/, '')}/${tenant}/${page}`,
      noindex: !row.document.meta.indexable,
    });
    reply.header('Content-Type', 'text/html; charset=utf-8');
    // Ziele von Meta-Pixel/Google-Tag nur, wenn das Unternehmen Tracking eingerichtet hat (Laden erst nach Einwilligung)
    reply.header('Content-Security-Policy', trackingCsp(pageCsp(nonce, { preview: false }), row.tracking));
    reply.header('Cache-Control', 'no-store');
    if (!row.document.meta.indexable) reply.header('X-Robots-Tag', 'noindex, nofollow');
    return reply.send(html);
  });

  app.get<{ Params: { tenant: string; page: string; assetId: string } }>('/p/:tenant/:page/a/:assetId', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = z.object({ tenant: z.string().regex(slugRe), page: z.string().regex(slugRe), assetId: z.string().uuid() }).safeParse(req.params);
    const asset = p.success ? await publicPageAsset(deps, p.data.tenant, p.data.page, p.data.assetId) : null;
    if (!asset) return reply.code(404).type('text/plain; charset=utf-8').send('Nicht gefunden');
    reply.header('Content-Type', asset.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.send(asset.buffer);
  });

  app.post<{ Params: { tenant: string; page: string } }>('/p/:tenant/:page/event', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } }, bodyLimit: 4 * 1024 }, async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== new URL(deps.config.PAGES_BASE_URL).origin && origin !== new URL(deps.config.APP_BASE_URL).origin && origin !== new URL(deps.config.API_BASE_URL).origin) {
      throw new AppError('forbidden', 'Unzulässige Herkunft der Anfrage.');
    }
    const p = z.object({ tenant: z.string().regex(slugRe), page: z.string().regex(slugRe) }).safeParse(req.params);
    const body = pageEventSchema.safeParse(req.body);
    if (p.success && body.success) await recordPageEvent(deps, p.data.tenant, p.data.page, body.data);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------ Geschützte Vorschau des Entwurfs (L17)
  app.get<{ Params: { id: string } }>('/api/pages/:id/preview', async (req, reply) => {
    const auth = requireTenant(req);
    if (!roleHas(auth.role, 'campaign:read')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const data = await withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => pagePreviewData(deps, tx, id));
    const nonce = randomBytes(16).toString('base64');
    const html = renderPageDocument({
      doc: data.page.draft,
      render: {
        mode: 'preview',
        assetUrl: (assetId) => `/api/assets/${assetId}`,
        formEmbedUrl: (formId) => (data.formTestTokens[formId] ? `/p/f/${formId}?embed=1&okun_test=${encodeURIComponent(data.formTestTokens[formId]!)}` : ''),
        formNames: data.formNames,
        companyName: data.company,
      },
      nonce,
      scriptSrc,
      config: null,
      noindex: true,
      banner: 'Vorschau des Entwurfs – nicht öffentlich. Formulareinreichungen sind Testleads und werden nie abgerechnet.',
    });
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Security-Policy', pageCsp(nonce, { preview: true }));
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    return reply.send(html);
  });
}
