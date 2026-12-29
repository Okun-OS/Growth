/**
 * HTTP-API von OKUN Growth.
 * Sicherheit: httpOnly-Sitzungscookie (SameSite=Lax), CSRF-Schutz über Pflicht-Header + Origin-Prüfung
 * Auslieferung: ein Image für API, Web-App und Worker (siehe docs/DEPLOY_RAILWAY.md).
 * für zustandsändernde Requests, Rate Limits, Helmet-Header, strukturierte Fehler ohne interne Details.
 */
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import { AppError, isAppError, LEGAL_VERSIONS, resolveSession, type CoreDeps, type SessionInfo } from '@okun/core';
import type { TenantRole } from '@okun/shared';
import { registerAuthRoutes } from './routes/auth.js';
import { registerActionRoutes } from './routes/actions.js';
import { registerDevRoutes } from './routes/dev.js';
import { registerAppRoutes } from './routes/index.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerPublicApiRoutes } from './routes/public-api.js';

export const SESSION_COOKIE = 'okun_session';

export interface AuthState {
  session: SessionInfo;
  tenantId: string | null;
  role: TenantRole | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthState | null;
    rawBody?: string;
    /** Client-IP für Ratenbegrenzung und Anmeldeprotokoll (siehe clientIpOf) */
    clientIp: string;
  }
}

/**
 * Client-IP: bevorzugt ein Header, den ausschließlich der Hoster setzt (Railway: X-Real-IP), sonst req.ip – das
 * Fastify aus X-Forwarded-For über die konfigurierte Zahl vertrauenswürdiger Proxy-Stufen ableitet (nicht der
 * vom Client frei wählbare erste Eintrag).
 */
export function clientIpOf(req: FastifyRequest, header: string | undefined): string {
  if (header) {
    const raw = req.headers[header];
    const v = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (v && isIP(v)) return v;
  }
  return req.ip;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** URL für Protokolle: Pfad ohne Query (Codes, Tokens, Signaturen bleiben aus den Logs) */
export function logSafeUrl(url: string): string {
  const i = url.indexOf('?');
  return i === -1 ? url : `${url.slice(0, i)}?[entfernt]`;
}

export async function buildServer(deps: CoreDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.isTest
      ? false
      : {
          level: deps.config.LOG_LEVEL,
          redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-hub-signature-256"]', 'req.headers["stripe-signature"]', 'req.headers["svix-signature"]', '*.password', '*.token'], censor: '[entfernt]' },
          // Ohne Query-Parameter protokollieren: dort stehen OAuth-Codes, signierte Links und Bestätigungstokens
          serializers: { req: (req: FastifyRequest) => ({ method: req.method, url: logSafeUrl(req.url), host: req.host, remoteAddress: req.ip }) },
        },
    // Nur die konfigurierte Zahl Proxy-Stufen vertrauen (0 = keine; Standard 1 = der Hoster-Proxy davor)
    trustProxy: (_address: string, hop: number) => hop < deps.config.TRUST_PROXY_HOPS,
    bodyLimit: 2 * 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
  });

  const ipHeader = deps.config.clientIpHeader;
  app.decorateRequest('clientIp', {
    getter(this: FastifyRequest) {
      return clientIpOf(this, ipHeader);
    },
  });
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: false, // CSP setzt die Web-App bzw. der Seiten-Renderer selbst
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute', keyGenerator: (req) => req.clientIp });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 5 } });

  // Formularkodierte Server-zu-Server-Aufrufe (Meta: Deautorisierung und Datenlöschung per signed_request)
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    (req as FastifyRequest).rawBody = raw;
    done(null, Object.fromEntries(new URLSearchParams(raw)));
  });

  // Rohkörper für Webhook-Signaturprüfung behalten
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    (req as FastifyRequest).rawBody = raw;
    if (!raw) return done(null, {});
    try {
      done(null, JSON.parse(raw));
    } catch {
      const err = new Error('Ungültiges JSON') as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    // CSRF-Schutz für API-Aufrufe der Web-App
    const url = req.url;
    const isApi = url.startsWith('/api/');
    // Server-zu-Server: Webhooks (Signatur), öffentliche Formulare (Token) und API v1 (Bearer-Schlüssel, keine Cookies)
    const exempt = url.startsWith('/api/webhooks/') || url.startsWith('/api/public/') || url.startsWith('/api/v1/');
    if (isApi && !exempt && !SAFE_METHODS.has(req.method)) {
      if (req.headers['x-okun-request'] !== '1') {
        return reply.code(403).send({ error: { code: 'forbidden', message: 'Anfrage ohne gültigen Sicherheits-Header.' } });
      }
      const origin = req.headers.origin;
      if (origin && origin !== new URL(deps.config.APP_BASE_URL).origin && origin !== new URL(deps.config.API_BASE_URL).origin) {
        return reply.code(403).send({ error: { code: 'forbidden', message: 'Unzulässige Herkunft der Anfrage.' } });
      }
    }
    const token = url.startsWith('/api/v1/') ? undefined : req.cookies[SESSION_COOKIE];
    if (token) {
      const session = await resolveSession(deps, token);
      if (session) {
        const tenantId = session.activeTenantId;
        const membership = session.memberships.find((m) => m.tenantId === tenantId);
        req.auth = { session, tenantId: tenantId ?? null, role: membership?.role ?? null };
      }
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (isAppError(err)) {
      return reply.code(err.httpStatus).send({ error: { code: err.code, message: err.message, details: err.details ?? null } });
    }
    if (err instanceof ZodError) {
      return reply.code(422).send({ error: { code: 'validation', message: 'Die Eingaben sind ungültig.', details: err.issues } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: status === 429 ? 'rate_limited' : 'bad_request', message: status === 429 ? 'Zu viele Anfragen – bitte kurz warten.' : (err as Error).message } });
    }
    req.log.error({ err }, 'Unerwarteter Fehler');
    return reply.code(500).send({ error: { code: 'internal', message: 'Es ist ein unerwarteter Fehler aufgetreten. Bitte versuche es erneut.' } });
  });

  // Testumgebung: nicht in Suchmaschinen (auch öffentliche Seiten und Formulare)
  if (deps.config.stage === 'staging') {
    app.addHook('onSend', async (_req, reply) => {
      reply.header('X-Robots-Tag', 'noindex, nofollow');
    });
  }
  app.get('/robots.txt', async (_req, reply) =>
    reply.type('text/plain; charset=utf-8').send(deps.config.stage === 'production' ? 'User-agent: *\nDisallow: /api/\nDisallow: /admin\n' : 'User-agent: *\nDisallow: /\n'),
  );

  // Healthcheck (z. B. Railway): API läuft und Datenbank antwortet
  app.get('/api/health', async (_req, reply) => {
    try {
      await Promise.race([deps.db.system.execute(sql`select 1`), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
      // Öffentlich erreichbar (Healthcheck des Hosters): keine Angaben zu Adaptern oder Zugängen
      return { ok: true, version: '0.1.0', stage: deps.config.stage };
    } catch {
      return reply.code(503).send({ ok: false, stage: deps.config.stage, error: 'Datenbank nicht erreichbar' });
    }
  });
  // Öffentliche, unkritische Umgebungsinfo für die Web-App (Testumgebungs-Hinweis, E-Mail-Zustellung)
  app.get('/api/environment', async () => ({
    stage: deps.config.stage,
    emailDelivery: deps.config.EMAIL_TRANSPORT === 'resend' && deps.config.RESEND_API_KEY ? 'email' : 'outbox',
    // Bei der Registrierung protokollierte Fassungen (Texte liefert OKUN; bis dahin Entwurf)
    legalVersions: LEGAL_VERSIONS,
  }));

  await registerAuthRoutes(app, deps);
  await registerActionRoutes(app, deps);
  await registerAppRoutes(app, deps);
  await registerAdminRoutes(app, deps);
  await registerPublicApiRoutes(app, deps);
  if (!deps.config.isProduction) await registerDevRoutes(app, deps);
  await registerWebApp(app, deps);

  return app;
}

/**
 * Content-Security-Policy der Web-App: nur eigene Skripte (kein Inline-Skript, kein eval), Verbindungen nur zur eigenen
 * API, Einbettung nur durch die eigene Domain. Inline-Styles bleiben erlaubt (Style-Attribute der Komponenten und die
 * Editor-Leinwand der Landingpages); Bilder zusätzlich per HTTPS (Vorschauen externer Quellen).
 */
export const WEB_APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob: data:",
  "frame-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

/**
 * Gehosteter Betrieb: Die API liefert die gebaute Web-App aus (eine Domain, Cookies und CSRF-Prüfung bleiben
 * same-origin). Gehashte Dateien unter /assets werden lange gecacht, index.html nie. Unbekannte Pfade außerhalb von
 * /api und /p erhalten die App (Client-Routing); API-Pfade bleiben echte 404-Antworten.
 */
async function registerWebApp(app: FastifyInstance, deps: CoreDeps) {
  const dir = deps.config.WEB_DIST_DIR;
  if (!dir || !existsSync(path.join(dir, 'index.html'))) return;
  const indexHtml = await readFile(path.join(dir, 'index.html'), 'utf8');
  const sendApp = (reply: FastifyReply) => reply.header('Cache-Control', 'no-cache').header('Content-Security-Policy', WEB_APP_CSP).type('text/html; charset=utf-8').send(indexHtml);
  // Einstieg ausdrücklich (das Static-Plugin würde die Wurzel als Verzeichnis ablehnen); index.html nie cachen
  app.get('/', async (_req, reply) => sendApp(reply));
  app.get('/index.html', async (_req, reply) => sendApp(reply));
  await app.register(fastifyStatic, {
    root: dir,
    prefix: '/',
    index: false,
    setHeaders(res, filePath) {
      res.header('Cache-Control', filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    },
  });
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0] ?? '/';
    const appRoute = (req.method === 'GET' || req.method === 'HEAD') && !url.startsWith('/api/') && !url.startsWith('/p/') && !/\.[a-z0-9]{2,5}$/i.test(url);
    if (appRoute) return sendApp(reply);
    return reply.code(404).send({ error: { code: 'not_found', message: 'Nicht gefunden.' } });
  });
}

// ---------------------------------------------------------------- Guards

export function requireSession(req: FastifyRequest): AuthState {
  if (!req.auth) throw new AppError('unauthenticated', 'Bitte melde dich an.');
  if (req.auth.session.mfaEnabled && !req.auth.session.mfaVerified) {
    throw new AppError('unauthenticated', 'Bitte bestätige die Anmeldung mit deinem zweiten Faktor.', { reason: 'mfa_required' });
  }
  return req.auth;
}

export interface TenantAuth {
  session: SessionInfo;
  tenantId: string;
  role: TenantRole;
  userId: string;
}

/**
 * Angemeldete Person mit aktivem, freigeschaltetem Unternehmen. Ohne Freischaltung (Demo bzw. Tarif ausstehend) nur,
 * wenn der Aufruf ausdrücklich zugelassen ist (`allowPending`: Tarifbuchung, Demo-Anfrage, Zugangsstatus).
 */
export function requireTenant(req: FastifyRequest, opts: { allowPending?: boolean } = {}): TenantAuth {
  const auth = requireSession(req);
  if (!auth.session.emailVerified) throw new AppError('precondition_failed', 'Bitte bestätige zuerst deine E-Mail-Adresse.', { reason: 'email_unverified' });
  if (!auth.tenantId || !auth.role) throw new AppError('precondition_failed', 'Bitte lege zuerst dein Unternehmen an.', { reason: 'no_tenant' });
  const membership = auth.session.memberships.find((m) => m.tenantId === auth.tenantId);
  if (membership && membership.tenantStatus !== 'active') throw new AppError('forbidden', 'Dieses Unternehmenskonto ist derzeit gesperrt. Bitte wende dich an den OKUN-Support.', { reason: 'tenant_suspended' });
  if (membership?.tenantAccess === 'pending' && !opts.allowPending) {
    throw new AppError('precondition_failed', 'Dein Zugang ist noch nicht freigeschaltet. Buche eine Demo oder schließe einen Tarif ab.', { reason: 'access_pending' });
  }
  return { session: auth.session, tenantId: auth.tenantId, role: auth.role, userId: auth.session.userId };
}

export function setSessionCookie(reply: FastifyReply, deps: CoreDeps, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: deps.config.isProduction,
    path: '/',
    maxAge: deps.config.SESSION_TTL_HOURS * 3600,
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
