/**
 * Vollständiges HTML-Dokument einer veröffentlichten Landingpage (bzw. geschützten Vorschau) mit CSP-Nonce.
 */
import type { PageDocument } from '@okun/shared/pages';
import type { PublicTrackingConfig } from '@okun/shared/tracking';
import { embedJson, escapeHtml } from './form-document.js';
import { renderPageBody, renderPageCss, type PageRenderOptions } from './page-render.js';
import { CONSENT_CSS } from './tracking.js';

export interface PageDocumentInput {
  doc: PageDocument;
  render: PageRenderOptions;
  nonce: string;
  scriptSrc: string | null;
  config: { pageId: string; versionId: string; eventUrl: string; testToken?: string | null; tracking?: PublicTrackingConfig | null } | null;
  canonicalUrl?: string | null;
  noindex: boolean;
  banner?: string | null;
}

export function pageCsp(nonce: string, opts: { preview: boolean }) {
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    opts.preview ? "frame-ancestors 'self'" : "frame-ancestors 'self'",
  ].join('; ');
}

export function renderPageDocument(i: PageDocumentInput) {
  const { doc } = i;
  const title = doc.meta.title.trim() || 'Seite';
  return `<!doctype html>
<html lang="${escapeHtml(doc.meta.language || 'de')}" data-theme="${doc.theme.background === 'dark' ? 'dark' : 'light'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${doc.meta.description ? `<meta name="description" content="${escapeHtml(doc.meta.description.slice(0, 300))}">` : ''}
<meta name="robots" content="${i.noindex ? 'noindex, nofollow' : 'index, follow'}">
<meta name="referrer" content="strict-origin-when-cross-origin">
${i.canonicalUrl ? `<link rel="canonical" href="${escapeHtml(i.canonicalUrl)}">` : ''}
<meta property="og:title" content="${escapeHtml(title)}">
${doc.meta.description ? `<meta property="og:description" content="${escapeHtml(doc.meta.description.slice(0, 300))}">` : ''}
<style nonce="${escapeHtml(i.nonce)}">${renderPageCss(doc, i.render.mode)}${i.banner ? '.okun-banner{position:sticky;top:0;z-index:50;padding:8px 16px;background:#FFF4E5;color:#7A3E00;font:600 14px/1.4 var(--font);text-align:center;border-bottom:1px solid #F5C58A}' : ''}${i.config?.tracking ? CONSENT_CSS : ''}</style>
</head>
<body>
${i.banner ? `<div class="okun-banner" role="note">${escapeHtml(i.banner)}</div>` : ''}
${renderPageBody(doc, i.render)}
${i.config ? `<script type="application/json" id="okun-page-config">${embedJson(i.config)}</script>` : ''}
${i.scriptSrc ? `<script src="${escapeHtml(i.scriptSrc)}" defer></script>` : ''}
</body>
</html>`;
}
