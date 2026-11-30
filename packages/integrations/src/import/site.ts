/**
 * Website-Abruf für den Wissensimport (U10): nur öffentliche, per robots.txt erlaubte Seiten derselben Website,
 * begrenzte Seitenzahl, höfliche Abstände, kein Ausführen von Inhalten. Jede Anfrage über safeRequest (SSRF-Schutz).
 */
import { checkTargetUrl, decodeBody, safeRequest, SafeFetchError, type SafeRequestOptions, type SafeResponse } from '../net/safe-fetch.js';
import { extractHtml, type ExtractedPage } from './html.js';
import { isAllowedByRobots, parseRobots, robotsCrawlDelay, type RobotsPolicy } from './robots.js';

export const IMPORT_USER_AGENT = 'Mozilla/5.0 (compatible; OKUNGrowthBot/1.0; Wissensimport auf Veranlassung des Website-Inhabers)';
export const IMPORT_PRODUCT_TOKEN = 'okungrowthbot';

export interface CrawlOptions {
  maxPages: number;
  allowPrivate: boolean;
  /** Gesamtbudget für den Abruf in Millisekunden (Standard 90 s) */
  budgetMs?: number;
  /** Mindestabstand zwischen Seitenabrufen (Standard 400 ms) */
  delayMs?: number;
  request?: (url: string | URL, opts: SafeRequestOptions) => Promise<SafeResponse>;
  sleep?: (ms: number) => Promise<void>;
}

export interface CrawledPage {
  url: string;
  status: 'imported' | 'skipped' | 'blocked' | 'failed';
  reason?: string;
  page?: ExtractedPage;
}

export interface CrawlResult {
  startUrl: string;
  robots: 'found' | 'none';
  pages: CrawledPage[];
}

const SKIP_EXT = /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|rar|7z|gz|mp4|webm|mov|mp3|wav|ogg|docx?|xlsx?|pptx?|css|js|mjs|json|xml|rss|atom|ics|vcf|woff2?|ttf|eot)$/i;
const SKIP_PATH = /(\/wp-(admin|login|json)|\/(login|logout|anmelden|abmelden|registrieren|register|account|konto|mein-konto|warenkorb|cart|checkout|kasse|suche|search|feed|tag|author|autor)(\/|$)|\/page\/\d+|\/(xmlrpc|cgi-bin))/i;
const PRIORITY = /(leistung|angebot|produkt|service|preis|paket|tarif|ueber-uns|uber-uns|about|unternehmen|team|faq|haeufige|fragen|ablauf|prozess|so-funktioniert|referenz|kunden|kontakt|impressum|branche|loesung|losung)/i;

function siteKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/** Startadresse normalisieren (https ergänzen, Fragment entfernen). */
export function normalizeStartUrl(input: string): string {
  const raw = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  const u = new URL(withScheme);
  u.hash = '';
  return u.href;
}

export async function fetchRobots(origin: string, opts: CrawlOptions): Promise<RobotsPolicy> {
  const request = opts.request ?? safeRequest;
  try {
    const res = await request(`${origin}/robots.txt`, { allowPrivate: opts.allowPrivate, timeoutMs: 10_000, maxBytes: 512 * 1024, truncate: true, maxRedirects: 5, headers: { 'user-agent': IMPORT_USER_AGENT, accept: 'text/plain' } });
    if (res.status >= 200 && res.status < 300) return { kind: 'rules', groups: parseRobots(decodeBody(res.body, res.headers['content-type'] as string | undefined)) };
    if (res.status >= 400 && res.status < 500) return { kind: 'allow_all' };
    return { kind: 'disallow_all', reason: `robots.txt nicht abrufbar (HTTP ${res.status}) – aus Vorsicht kein Import` };
  } catch (err) {
    if (err instanceof SafeFetchError && (err.code === 'blocked_target' || err.code === 'invalid_url')) throw err;
    return { kind: 'disallow_all', reason: 'robots.txt nicht erreichbar – aus Vorsicht kein Import' };
  }
}

export async function crawlSite(startInput: string, opts: CrawlOptions): Promise<CrawlResult & { policy: RobotsPolicy }> {
  const request = opts.request ?? safeRequest;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = checkTargetUrl(normalizeStartUrl(startInput), { allowPrivate: opts.allowPrivate });
  const site = siteKey(start.hostname);
  const deadline = Date.now() + (opts.budgetMs ?? 90_000);
  const policy = await fetchRobots(start.origin, opts);
  const delay = Math.max(opts.delayMs ?? 400, Math.min(5, robotsCrawlDelay(policy, IMPORT_PRODUCT_TOKEN) ?? 0) * 1000);
  const pages: CrawledPage[] = [];
  const seen = new Set<string>();
  const queue: { url: string; score: number }[] = [{ url: start.href, score: 100 }];
  if (policy.kind === 'disallow_all') return { startUrl: start.href, robots: 'none', policy, pages: [{ url: start.href, status: 'blocked', reason: policy.reason }] };

  while (queue.length && pages.filter((p) => p.status === 'imported').length < opts.maxPages && pages.length < opts.maxPages * 3) {
    if (Date.now() > deadline) break;
    queue.sort((a, b) => b.score - a.score);
    const { url } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const u = new URL(url);
    if (!isAllowedByRobots(policy, IMPORT_PRODUCT_TOKEN, `${u.pathname}${u.search}`)) {
      pages.push({ url, status: 'blocked', reason: 'Durch robots.txt ausgeschlossen' });
      continue;
    }
    if (pages.length) await sleep(delay);
    let res: SafeResponse;
    try {
      res = await request(url, { allowPrivate: opts.allowPrivate, timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024, truncate: true, maxRedirects: 5, headers: { 'user-agent': IMPORT_USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', 'accept-language': 'de,en;q=0.5' } });
    } catch (err) {
      pages.push({ url, status: 'failed', reason: err instanceof Error ? err.message : 'Abruf fehlgeschlagen' });
      if (err instanceof SafeFetchError && err.code === 'blocked_target' && url === start.href) throw err;
      continue;
    }
    const finalUrl = new URL(res.url);
    if (siteKey(finalUrl.hostname) !== site) {
      pages.push({ url, status: 'skipped', reason: 'Weiterleitung auf eine andere Website' });
      continue;
    }
    if (res.url !== url) {
      if (seen.has(res.url)) continue;
      seen.add(res.url);
    }
    if (res.status === 401 || res.status === 403) {
      pages.push({ url, status: 'skipped', reason: 'Nicht öffentlich (Zugriff verweigert)' });
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      pages.push({ url, status: 'failed', reason: `HTTP ${res.status}` });
      continue;
    }
    const type = String(res.headers['content-type'] ?? '').toLowerCase();
    if (type && !type.includes('text/html') && !type.includes('application/xhtml')) {
      pages.push({ url, status: 'skipped', reason: 'Kein HTML-Dokument' });
      continue;
    }
    const robotsHeader = String(res.headers['x-robots-tag'] ?? '').toLowerCase();
    const page = extractHtml(decodeBody(res.body, type), res.url);
    const directives = `${robotsHeader} ${page.robots}`;
    if (/\b(noindex|noai|none)\b/.test(directives)) {
      pages.push({ url: res.url, status: 'skipped', reason: 'Seite schließt automatische Verarbeitung aus (robots-Meta)' });
      continue;
    }
    pages.push({ url: res.url, status: 'imported', page });
    if (!/\bnofollow\b/.test(directives)) {
      for (const link of page.links) {
        let l: URL;
        try {
          l = new URL(link);
        } catch {
          continue;
        }
        if (siteKey(l.hostname) !== site || l.protocol !== start.protocol) continue;
        if (SKIP_EXT.test(l.pathname) || SKIP_PATH.test(`${l.pathname}${l.search}`)) continue;
        for (const k of [...l.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|ref$|sessionid|sid$)/i.test(k)) l.searchParams.delete(k);
        const href = l.href;
        if (seen.has(href) || queue.some((q) => q.url === href)) continue;
        const depth = l.pathname.split('/').filter(Boolean).length;
        queue.push({ url: href, score: (PRIORITY.test(l.pathname) ? 50 : 0) - depth * 5 });
      }
    }
  }
  return { startUrl: start.href, robots: policy.kind === 'rules' ? 'found' : 'none', policy, pages };
}
