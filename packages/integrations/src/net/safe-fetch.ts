/**
 * Abgesicherter HTTP-Abruf für ausgehende Anfragen an kundengesteuerte Adressen (Webhooks, Website-Import).
 *  - Schutz vor Zugriffen auf interne Netze (SSRF): Die Prüfung der Zieladresse erfolgt beim Verbindungsaufbau
 *    über eine eigene DNS-Auflösung – damit wirkt sie auch gegen DNS-Rebinding und für jede Weiterleitung.
 *  - Begrenzte Antwortgröße (auch nach Dekomprimierung), Gesamt-Zeitlimit, begrenzte Weiterleitungen.
 *  - Keine Zugangsdaten in Adressen, nur http/https, eingeschränkte Ports.
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';

export type SafeFetchErrorCode = 'invalid_url' | 'blocked_target' | 'timeout' | 'too_large' | 'too_many_redirects' | 'network' | 'protocol';

export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
];

function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]!;
  const v4 = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    if (isIP(v4[2]!) !== 4) return null;
    const n = ipv4ToInt(v4[2]!);
    s = `${v4[1]}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const dbl = s.split('::');
  if (dbl.length > 2) return null;
  const head = dbl[0] ? dbl[0].split(':') : [];
  const tail = dbl.length === 2 && dbl[1] ? dbl[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (dbl.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...new Array<string>(dbl.length === 2 ? fill : 0).fill('0'), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((x) => Number.isInteger(x)) ? groups : null;
}

/** Private, lokale, reservierte und Sonderadressen (IPv4/IPv6 inkl. eingebetteter IPv4-Adressen). */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (ipv4ToInt(base) >>> (32 - bits)));
  }
  if (kind !== 6) return true;
  const g = v6Groups(ip);
  if (!g) return true;
  const embedded = (hi: number, lo: number) => isPrivateAddress(`${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`);
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embedded(g[6]!, g[7]!); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::a.b.c.d (veraltet)
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64 – kann interne IPv4 erreichen
  if (g[0] === 0x2002) return embedded(g[1]!, g[2]!); // 6to4
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // Dokumentation
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // Link-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // Multicast
  return false;
}

function safeLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err, '', 4);
      const list = addresses as dns.LookupAddress[];
      if (!list.length) return callback(Object.assign(new Error(`DNS: ${hostname} nicht gefunden`), { code: 'ENOTFOUND' }), '', 4);
      if (!allowPrivate && list.some((a) => isPrivateAddress(a.address))) {
        return callback(new SafeFetchError('blocked_target', 'Interne oder private Netzwerkadressen sind nicht erlaubt.') as NodeJS.ErrnoException, '', 4);
      }
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      return callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);

export interface TargetCheck {
  allowPrivate?: boolean;
  requireHttps?: boolean;
}

/** Prüft Adresse (Schema, Zugangsdaten, Port, IP-Literale) ohne Netzwerkzugriff. */
export function checkTargetUrl(raw: string | URL, opts: TargetCheck = {}): URL {
  let u: URL;
  try {
    u = typeof raw === 'string' ? new URL(raw) : new URL(raw.href);
  } catch {
    throw new SafeFetchError('invalid_url', 'Die Adresse ist ungültig.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SafeFetchError('invalid_url', 'Nur http- und https-Adressen sind erlaubt.');
  if (opts.requireHttps && u.protocol !== 'https:' && !opts.allowPrivate) throw new SafeFetchError('invalid_url', 'Nur HTTPS-Adressen sind erlaubt.');
  if (u.username || u.password) throw new SafeFetchError('invalid_url', 'Zugangsdaten in der Adresse sind nicht erlaubt.');
  if (!opts.allowPrivate && !ALLOWED_PORTS.has(u.port)) throw new SafeFetchError('blocked_target', 'Nur die Standardports 80, 443, 8080 und 8443 sind erlaubt.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new SafeFetchError('invalid_url', 'Die Adresse enthält keinen Host.');
  if (isIP(host) && !opts.allowPrivate && isPrivateAddress(host)) throw new SafeFetchError('blocked_target', 'Interne oder private Netzwerkadressen sind nicht erlaubt.');
  if (!isIP(host) && !opts.allowPrivate && (/\.(local|localhost|internal|lan|home|corp)$/i.test(host) || host.toLowerCase() === 'localhost' || !host.includes('.'))) {
    throw new SafeFetchError('blocked_target', 'Interne Hostnamen sind nicht erlaubt.');
  }
  return u;
}

export interface SafeRequestOptions extends TargetCheck {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Gesamt-Zeitlimit inkl. Weiterleitungen (Standard 15 s) */
  timeoutMs?: number;
  /** Maximale (dekomprimierte) Antwortgröße (Standard 2 MiB) */
  maxBytes?: number;
  /** Bei Überschreitung abschneiden statt Fehler */
  truncate?: boolean;
  /** 0 = Weiterleitungen nicht folgen (3xx wird zurückgegeben) */
  maxRedirects?: number;
}

export interface SafeResponse {
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  truncated: boolean;
  redirects: string[];
}

function decoderFor(encoding: string | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  const e = (encoding ?? '').trim().toLowerCase();
  if (!e || e === 'identity') return null;
  if (e === 'gzip' || e === 'x-gzip') return zlib.createGunzip();
  if (e === 'deflate') return zlib.createInflate();
  if (e === 'br') return zlib.createBrotliDecompress();
  throw new SafeFetchError('protocol', `Nicht unterstützte Inhaltskodierung: ${e}`);
}

function once(url: URL, opts: SafeRequestOptions, signal: AbortSignal): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean }> {
  const mod = url.protocol === 'https:' ? https : http;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { 'accept-encoding': 'gzip, deflate, br', ...(opts.headers ?? {}) },
        lookup: safeLookup(Boolean(opts.allowPrivate)),
        signal,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && (opts.maxRedirects ?? 5) > 0) {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0), truncated: false });
        }
        let stream: Readable = res;
        try {
          const dec = decoderFor(res.headers['content-encoding'] as string | undefined);
          if (dec) stream = res.pipe(dec);
        } catch (err) {
          res.destroy();
          return reject(err);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks), truncated });
        };
        stream.on('data', (c: Buffer) => {
          if (settled) return;
          size += c.length;
          if (size > maxBytes) {
            if (!opts.truncate) {
              settled = true;
              res.destroy();
              stream.destroy();
              return reject(new SafeFetchError('too_large', `Die Antwort ist zu groß (mehr als ${Math.round(maxBytes / 1024)} KiB).`));
            }
            chunks.push(c.subarray(0, c.length - (size - maxBytes)));
            truncated = true;
            res.destroy();
            stream.destroy();
            return finish();
          }
          chunks.push(c);
        });
        stream.on('end', finish);
        stream.on('error', (err) => {
          if (settled) return;
          settled = true;
          reject(err instanceof SafeFetchError ? err : new SafeFetchError('protocol', `Antwort konnte nicht gelesen werden: ${err.message}`));
        });
      },
    );
    req.on('error', (err: Error & { code?: string }) => {
      if (err instanceof SafeFetchError) return reject(err);
      if (err.name === 'AbortError' || signal.aborted) return reject(new SafeFetchError('timeout', 'Zeitüberschreitung beim Abruf.'));
      reject(new SafeFetchError('network', err.code === 'ENOTFOUND' ? 'Die Adresse ist nicht erreichbar (DNS).' : `Verbindung fehlgeschlagen (${err.code ?? err.message}).`));
    });
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

/** Führt eine abgesicherte Anfrage aus und folgt Weiterleitungen (jede Station wird erneut geprüft). */
export async function safeRequest(target: string | URL, opts: SafeRequestOptions = {}): Promise<SafeResponse> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
  const redirects: string[] = [];
  try {
    let url = checkTargetUrl(target, opts);
    let method = opts.method ?? 'GET';
    let body = opts.body;
    for (let hop = 0; ; hop++) {
      const res = await once(url, { ...opts, method, body }, ctrl.signal);
      const loc = res.headers.location;
      if (res.status >= 300 && res.status < 400 && loc && (opts.maxRedirects ?? 5) > 0) {
        if (hop >= (opts.maxRedirects ?? 5)) throw new SafeFetchError('too_many_redirects', 'Zu viele Weiterleitungen.');
        const next = checkTargetUrl(new URL(loc, url), opts);
        redirects.push(next.href);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
        }
        url = next;
        continue;
      }
      return { url: url.href, status: res.status, headers: res.headers, body: res.body, truncated: res.truncated, redirects };
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Zeichensatz aus Content-Type bzw. HTML-Meta ermitteln und dekodieren (Standard UTF-8). */
export function decodeBody(body: Buffer, contentType: string | undefined): string {
  let label = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  if (!label) {
    const head = body.subarray(0, 4096).toString('latin1');
    label = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(label ?? 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}
