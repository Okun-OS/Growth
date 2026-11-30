/**
 * Textauszug aus HTML für den Website-Import (U10): Überschriften und Textblöcke in Dokumentreihenfolge,
 * Metadaten (Titel, Beschreibung, Sprache, robots) und Links. Skripte, Styles, Navigation, Formulare,
 * versteckte Elemente und Cookie-Hinweise werden ausgelassen. Es wird nichts ausgeführt.
 */
import { Parser } from 'htmlparser2';

export interface PageBlock {
  kind: 'heading' | 'text';
  level?: number;
  text: string;
}

export interface ExtractedPage {
  title: string;
  description: string;
  lang: string;
  canonical: string | null;
  robots: string;
  blocks: PageBlock[];
  links: string[];
  emails: string[];
  phones: string[];
}

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'embed', 'canvas', 'nav', 'form', 'button', 'select', 'option', 'textarea', 'head', 'dialog', 'video', 'audio', 'map']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'tr', 'td', 'th', 'blockquote', 'figure', 'figcaption', 'address', 'pre', 'details', 'summary', 'body', 'br', 'hr']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'base', 'col', 'embed', 'param', 'track']);
const NOISE_RE = /(^|[\s_-])(cookie|consent|gdpr|dsgvo-banner|newsletter-popup|modal|offcanvas|skip-link|screen-reader|sr-only|visually-hidden)([\s_-]|$)/i;
const MAX_TEXT = 200_000;

function collapse(s: string): string {
  return s.replace(/[\s ]+/g, ' ').trim();
}

export function extractHtml(html: string, baseUrl: string): ExtractedPage {
  const page: ExtractedPage = { title: '', description: '', lang: '', canonical: null, robots: '', blocks: [], links: [], emails: [], phones: [] };
  const links = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  const stack: { name: string; skip: boolean; heading: number | null }[] = [];
  let buf = '';
  let total = 0;
  let inTitle = false;
  let titleBuf = '';

  const skipping = () => stack.some((s) => s.skip);
  const headingLevel = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]!.heading) return stack[i]!.heading;
    return null;
  };
  const flush = (level: number | null = null) => {
    const text = collapse(buf);
    buf = '';
    if (text.length < 2 || total > MAX_TEXT) return;
    total += text.length;
    if (level) page.blocks.push({ kind: 'heading', level, text: text.slice(0, 300) });
    else page.blocks.push({ kind: 'text', text });
  };

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        const tag = name.toLowerCase();
        if (tag === 'html' && attrs.lang) page.lang = attrs.lang.slice(0, 20);
        if (tag === 'title') {
          inTitle = true;
          titleBuf = '';
        }
        if (tag === 'meta') {
          const n = (attrs.name ?? attrs.property ?? '').toLowerCase();
          const content = collapse(attrs.content ?? '');
          if ((n === 'description' || n === 'og:description') && content && !page.description) page.description = content.slice(0, 600);
          if (n === 'robots' || n === 'okungrowthbot') page.robots = `${page.robots} ${content.toLowerCase()}`.trim();
          return;
        }
        if (tag === 'link' && (attrs.rel ?? '').toLowerCase().split(/\s+/).includes('canonical') && attrs.href) {
          try {
            page.canonical = new URL(attrs.href, baseUrl).href;
          } catch {
            /* ungültig – ignorieren */
          }
          return;
        }
        // Links auch aus der Navigation sammeln (Seitenfindung); deren Text wird trotzdem nicht übernommen
        if (tag === 'a' && attrs.href) {
          const href = attrs.href.trim();
          if (/^mailto:/i.test(href)) {
            const mail = decodeURIComponent(href.slice(7).split('?')[0] ?? '').trim();
            if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) emails.add(mail.toLowerCase());
          } else if (/^tel:/i.test(href)) {
            const tel = href.slice(4).replace(/[^\d+]/g, '');
            if (tel.length >= 6) phones.add(tel);
          } else {
            try {
              const u = new URL(href, baseUrl);
              if (u.protocol === 'http:' || u.protocol === 'https:') {
                u.hash = '';
                links.add(u.href);
              }
            } catch {
              /* ungültig – ignorieren */
            }
          }
        }
        if (VOID.has(tag)) {
          if (tag === 'br' || tag === 'hr') {
            if (!skipping()) buf += tag === 'br' ? ' ' : '';
            if (tag === 'hr') flush(headingLevel());
          }
          if (tag === 'img' && !skipping() && attrs.alt && headingLevel()) buf += ` ${attrs.alt} `;
          return;
        }
        const hidden = 'hidden' in attrs || attrs['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style ?? '') || NOISE_RE.test(`${attrs.id ?? ''} ${attrs.class ?? ''}`) || (attrs.role ?? '') === 'navigation' || (attrs.role ?? '') === 'dialog';
        const h = /^h([1-6])$/.exec(tag);
        if (h || BLOCK.has(tag)) flush(headingLevel());
        stack.push({ name: tag, skip: SKIP.has(tag) || hidden, heading: h ? Number(h[1]) : null });
      },
      ontext(text) {
        if (inTitle) {
          titleBuf += text;
          return;
        }
        if (!skipping()) buf += text;
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (tag === 'title') {
          inTitle = false;
          page.title = collapse(titleBuf).slice(0, 300);
          return;
        }
        if (VOID.has(tag)) return;
        const idx = stack.map((s) => s.name).lastIndexOf(tag);
        if (idx < 0) return;
        const h = /^h([1-6])$/.exec(tag);
        if (h || BLOCK.has(tag)) flush(h ? Number(h[1]) : headingLevel());
        stack.length = idx;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html.length > 3_000_000 ? html.slice(0, 3_000_000) : html);
  parser.end();
  flush(headingLevel());
  page.links = [...links].slice(0, 500);
  page.emails = [...emails].slice(0, 10);
  page.phones = [...phones].slice(0, 10);
  return page;
}
