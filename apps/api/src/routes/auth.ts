/**
 * Auth- und Workspace-Routen (O01–O08, D06).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  acceptInvitation,
  activeSessionCount,
  changePassword,
  confirmMfaSetup,
  disableMfa,
  revokeOtherSessions,
  updateDisplayName,
  createTenant,
  login,
  logout,
  registerUser,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  startMfaSetup,
  switchTenant,
  updateThemePreference,
  updateTourState,
  verifyEmail,
  verifyMfa,
  type CoreDeps,
} from '@okun/core';
import { clearSessionCookie, requireSession, setSessionCookie, SESSION_COOKIE } from '../server.js';

export async function registerAuthRoutes(app: FastifyInstance, deps: CoreDeps) {
  // Schutz gegen Durchprobieren: je IP und Minute (Produktion höchstens 10, siehe Konfiguration)
  const strictAuthLimit = { config: { rateLimit: { max: deps.config.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' } } };
  app.post('/api/auth/register', strictAuthLimit, async (req) => {
    const body = z
      .object({ email: z.string().max(254), password: z.string().max(200), displayName: z.string().max(120).default(''), acceptTerms: z.boolean(), acceptPrivacy: z.boolean() })
      .parse(req.body);
    return registerUser(deps, body);
  });

  app.post('/api/auth/verify', strictAuthLimit, async (req) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    return verifyEmail(deps, token);
  });

  app.post('/api/auth/resend-verification', strictAuthLimit, async (req) => {
    const { email } = z.object({ email: z.string().max(254) }).parse(req.body);
    await resendVerification(deps, email);
    return { status: 'check_email' };
  });

  app.post('/api/auth/login', strictAuthLimit, async (req, reply) => {
    const body = z.object({ email: z.string().max(254), password: z.string().max(200) }).parse(req.body);
    const { token, session } = await login(deps, { ...body, userAgent: req.headers['user-agent'], ip: req.clientIp });
    setSessionCookie(reply, deps, token);
    return { session: publicSession(session) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await logout(deps, token);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    if (!req.auth) return { session: null, authProvider: deps.auth.id };
    return { session: publicSession(req.auth.session), role: req.auth.role, authProvider: deps.auth.id };
  });

  app.post('/api/auth/password/forgot', strictAuthLimit, async (req) => {
    const { email } = z.object({ email: z.string().max(254) }).parse(req.body);
    await requestPasswordReset(deps, email);
    return { status: 'check_email' };
  });

  app.post('/api/auth/password/reset', strictAuthLimit, async (req, reply) => {
    const { token, password } = z.object({ token: z.string().min(10).max(500), password: z.string().max(200) }).parse(req.body);
    await resetPassword(deps, token, password);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/mfa/setup', async (req) => {
    const auth = requireSession(req);
    return startMfaSetup(deps, auth.session);
  });

  app.post('/api/auth/mfa/confirm', async (req) => {
    const auth = requireSession(req);
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    return confirmMfaSetup(deps, auth.session, code);
  });

  app.post('/api/auth/mfa/verify', strictAuthLimit, async (req) => {
    if (!req.auth) throw new AppError('unauthenticated', 'Bitte melde dich an.');
    const { code } = z.object({ code: z.string().min(6).max(20) }).parse(req.body);
    await verifyMfa(deps, req.auth.session, code);
    return { ok: true };
  });

  app.post('/api/workspaces', async (req) => {
    const auth = requireSession(req);
    const body = z.object({ name: z.string().min(2).max(120), timezone: z.string().max(64).optional() }).parse(req.body);
    // Selbst registrierte Unternehmen: Zugang erst nach Tarifbuchung oder Demo (Vorgabe OKUN)
    const access = deps.config.ACCESS_GATE === 'off' ? 'granted' : 'pending';
    const { tenantId } = await createTenant(deps, auth.session.userId, { ...body, access });
    await switchTenant(deps, { ...auth.session, memberships: [...auth.session.memberships, { tenantId, tenantName: body.name, role: 'owner', tenantStatus: 'active', tenantAccess: access }] }, tenantId);
    return { tenantId, access };
  });

  app.post('/api/workspaces/switch', async (req) => {
    const auth = requireSession(req);
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.body);
    await switchTenant(deps, auth.session, tenantId);
    return { ok: true };
  });

  app.post('/api/invitations/accept', async (req) => {
    const auth = requireSession(req);
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const result = await acceptInvitation(deps, auth.session.userId, auth.session.email, token);
    await switchTenant(deps, { ...auth.session, memberships: [...auth.session.memberships, { tenantId: result.tenantId, tenantName: '', role: 'viewer', tenantStatus: 'active', tenantAccess: 'granted' }] }, result.tenantId);
    return result;
  });

  // ------------------------------------------------------------ Mein Profil & Sicherheit (D06, O08)
  app.get('/api/me/security', async (req) => {
    const auth = requireSession(req);
    return { mfaEnabled: auth.session.mfaEnabled, activeSessions: await activeSessionCount(deps, auth.session.userId), authProvider: deps.auth.id };
  });

  app.post('/api/me/profile', async (req) => {
    const auth = requireSession(req);
    const { displayName } = z.object({ displayName: z.string().min(2).max(120) }).parse(req.body);
    await updateDisplayName(deps, auth.session.userId, displayName);
    return { ok: true };
  });

  app.post('/api/auth/password/change', strictAuthLimit, async (req) => {
    const auth = requireSession(req);
    const body = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }).parse(req.body);
    await changePassword(deps, auth.session, body.currentPassword, body.newPassword);
    return { ok: true };
  });

  app.post('/api/auth/mfa/disable', strictAuthLimit, async (req) => {
    const auth = requireSession(req);
    const { code } = z.object({ code: z.string().min(6).max(20) }).parse(req.body);
    await disableMfa(deps, auth.session, code);
    return { ok: true };
  });

  app.post('/api/auth/sessions/revoke-others', async (req) => {
    const auth = requireSession(req);
    return { revoked: await revokeOtherSessions(deps, auth.session) };
  });

  app.post('/api/me/theme', async (req) => {
    const auth = requireSession(req);
    const { theme } = z.object({ theme: z.enum(['system', 'dark', 'light']) }).parse(req.body);
    await updateThemePreference(deps, auth.session.userId, theme);
    return { ok: true };
  });

  // Produkttour: erledigt bzw. erneut ansehen
  app.post('/api/me/tour', async (req) => {
    const auth = requireSession(req);
    const { completed } = z.object({ completed: z.boolean() }).parse(req.body);
    await updateTourState(deps, auth.session.userId, completed);
    return { ok: true };
  });
}

function publicSession(s: import('@okun/core').SessionInfo) {
  return {
    userId: s.userId,
    email: s.email,
    displayName: s.displayName,
    emailVerified: s.emailVerified,
    themePreference: s.themePreference,
    tourCompletedAt: s.tourCompletedAt,
    mfaEnabled: s.mfaEnabled,
    mfaVerified: s.mfaVerified,
    activeTenantId: s.activeTenantId,
    memberships: s.memberships,
  };
}
