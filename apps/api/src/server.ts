/**
 * HTTP-API von OKUN Growth.
 * Sicherheit: httpOnly-Sitzungscookie (SameSite=Lax), CSRF-Schutz über Pflicht-Header + Origin-Prüfung
 * für zustandsändernde Requests, Rate Limits, Helmet-Header, strukturierte Fehler ohne interne Details.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { ZodError } from 'zod';
import { AppError, isAppError, resolveSession, type CoreDeps, type SessionInfo } from '@okun/core';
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
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function buildServer(deps: CoreDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.isTest
      ? false
      : {
          level: deps.config.LOG_LEVEL,
          redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-hub-signature-256"]', 'req.headers["stripe-signature"]', '*.password', '*.token'], censor: '[entfernt]' },
        },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: false, // CSP setzt die Web-App bzw. der Seiten-Renderer selbst
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 5 } });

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

  app.get('/api/health', async () => ({ ok: true, version: '0.1.0', adapters: deps.config.adapterModes }));

  await registerAuthRoutes(app, deps);
  await registerActionRoutes(app, deps);
  await registerAppRoutes(app, deps);
  await registerAdminRoutes(app, deps);
  await registerPublicApiRoutes(app, deps);
  if (!deps.config.isProduction) await registerDevRoutes(app, deps);

  return app;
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

export function requireTenant(req: FastifyRequest): TenantAuth {
  const auth = requireSession(req);
  if (!auth.session.emailVerified) throw new AppError('precondition_failed', 'Bitte bestätige zuerst deine E-Mail-Adresse.', { reason: 'email_unverified' });
  if (!auth.tenantId || !auth.role) throw new AppError('precondition_failed', 'Bitte lege zuerst dein Unternehmen an.', { reason: 'no_tenant' });
  const membership = auth.session.memberships.find((m) => m.tenantId === auth.tenantId);
  if (membership && membership.tenantStatus !== 'active') throw new AppError('forbidden', 'Dieses Unternehmenskonto ist derzeit gesperrt. Bitte wende dich an den OKUN-Support.', { reason: 'tenant_suspended' });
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
