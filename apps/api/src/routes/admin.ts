/**
 * Superadmin-API (SA01–SA40) unter /api/admin. Eigenes Sitzungscookie (nur für /api/admin, SameSite=Strict),
 * MFA verpflichtend, Rollenprüfung je Funktion im Core, CSRF-Header/Herkunftsprüfung wie die Kunden-API.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  adminAiCosts,
  adminAudit,
  adminBillingRecords,
  adminDecideDispute,
  adminDisputes,
  adminFlags,
  adminIntegrations,
  adminJobs,
  adminOverview,
  adminSetBillingRules,
  adminTenantDetail,
  adminTenants,
  adminTickets,
  aiLimitInput,
  auditFilter,
  createTicket,
  disputeDecisionInput,
  flagInput,
  platformStatus,
  recordFilter,
  resolveStaffSession,
  retryJob,
  requireStaffRole,
  setAiLimit,
  setFeatureFlag,
  setFlagAssignment,
  internalStatusReport,
  adminOutbox,
  outboxAvailable,
  flagAssignmentInput,
  listReleases,
  saveRelease,
  releaseInput,
  publishRelease,
  rollbackRelease,
  rollbackInput,
  setGlobalStop,
  setTenantStatus,
  adminAccessQueue,
  adminGrantAccess,
  adminUpdateDemoRequest,
  demoRequestUpdateInput,
  grantAccessInput,
  staffConfirmMfa,
  staffLogin,
  staffLogout,
  staffStartMfa,
  staffVerifyMfa,
  staffChangePassword,
  tenantFilter,
  tenantStatusInput,
  ticketInput,
  ticketUpdateInput,
  updateTicket,
  STAFF_READ_ROLES,
  adminExport,
  businessDevelopment,
  createCustomer,
  decideSupportWrite,
  endSupportSession,
  listSupportSessions,
  onboardingFunnelReport,
  ownerInviteStatus,
  reportCatalog,
  resendOwnerInvite,
  startSupportSession,
  supportAction,
  supportView,
  adminClosureQueue,
  adminTenantClosure,
  declineTenantClosure,
  executeTenantClosure,
  revertTenantClosure,
  adminTenantOnboarding,
  onboardingDropOffReport,
  sendOnboardingHint,
  emergencyPauseExternal,
  listEmergencyStops,
  type CoreDeps,
  type StaffSession,
} from '@okun/core';

export const STAFF_COOKIE = 'okun_staff';

declare module 'fastify' {
  interface FastifyRequest {
    staff: StaffSession | null;
  }
}

function setStaffCookie(reply: FastifyReply, deps: CoreDeps, token: string) {
  reply.setCookie(STAFF_COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: deps.config.isProduction, path: '/api/admin', maxAge: 8 * 3600 });
}

const publicView = (s: StaffSession) => ({ displayName: s.displayName, email: s.email, roles: s.roles, mfaConfigured: s.mfaConfigured, mfaVerified: s.mfaVerified });

export async function registerAdminRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.decorateRequest('staff', null);
  app.addHook('onRequest', async (req: FastifyRequest) => {
    if (!req.url.startsWith('/api/admin/')) return;
    req.staff = await resolveStaffSession(deps, req.cookies[STAFF_COOKIE]);
  });

  // ------------------------------------------------------------ Anmeldung (SA37)
  app.post('/api/admin/auth/login', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const body = z.object({ email: z.string().max(254), password: z.string().max(200) }).parse(req.body);
    const { token, session } = await staffLogin(deps, body);
    setStaffCookie(reply, deps, token);
    return { staff: publicView(session) };
  });
  app.post('/api/admin/auth/logout', async (req, reply) => {
    const token = req.cookies[STAFF_COOKIE];
    if (token) await staffLogout(deps, token);
    reply.clearCookie(STAFF_COOKIE, { path: '/api/admin' });
    return { ok: true };
  });
  app.get('/api/admin/auth/me', async (req) => {
    if (!req.staff) throw new AppError('unauthenticated', 'Bitte melde dich im Superadmin an.');
    return { staff: publicView(req.staff), environment: { stage: deps.config.stage, outbox: outboxAvailable(deps) } };
  });
  app.post('/api/admin/auth/password', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req) => {
    const body = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }).parse(req.body);
    return staffChangePassword(deps, req.staff, body);
  });
  // Testumgebung ohne E-Mail-Versand: Postausgang nur für Mitarbeitende (protokolliert)
  app.get('/api/admin/outbox', async (req) => adminOutbox(deps, req.staff));
  app.post('/api/admin/auth/mfa/start', async (req) => {
    if (!req.staff) throw new AppError('unauthenticated', 'Bitte melde dich an.');
    return staffStartMfa(deps, req.staff);
  });
  app.post('/api/admin/auth/mfa/confirm', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req) => {
    if (!req.staff) throw new AppError('unauthenticated', 'Bitte melde dich an.');
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    await staffConfirmMfa(deps, req.staff, code);
    return { ok: true };
  });
  app.post('/api/admin/auth/mfa/verify', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req) => {
    if (!req.staff) throw new AppError('unauthenticated', 'Bitte melde dich an.');
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    await staffVerifyMfa(deps, req.staff, code);
    return { ok: true };
  });

  // ------------------------------------------------------------ Übersicht & Kunden
  app.get('/api/admin/overview', async (req) => adminOverview(deps, req.staff));
  app.get('/api/admin/tenants', async (req) => adminTenants(deps, req.staff, tenantFilter.parse(req.query)));
  app.get<{ Params: { id: string } }>('/api/admin/tenants/:id', async (req) => adminTenantDetail(deps, req.staff, z.string().uuid().parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/status', async (req) => setTenantStatus(deps, req.staff, tenantStatusInput.parse({ ...(req.body as object), tenantId: req.params.id })));
  // Zugang neuer Kunden: offene Demo-Anfragen, Freischaltung nach Demo
  app.get('/api/admin/access', async (req) => ({ items: await adminAccessQueue(deps, req.staff) }));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/access', async (req) => adminGrantAccess(deps, req.staff, grantAccessInput.parse({ ...(req.body as object), tenantId: req.params.id })));
  app.post<{ Params: { id: string } }>('/api/admin/demo-requests/:id', async (req) => adminUpdateDemoRequest(deps, req.staff, demoRequestUpdateInput.parse({ ...(req.body as object), id: req.params.id })));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/billing-rules', async (req) => adminSetBillingRules(deps, req.staff, z.string().uuid().parse(req.params.id), req.body));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/ai-limit', async (req) => setAiLimit(deps, req.staff, aiLimitInput.parse({ ...(req.body as object), tenantId: req.params.id })));

  // ------------------------------------------------------------ Onboarding je Kunde (SA13) und Abbruchanalyse (O40)
  app.get<{ Params: { id: string } }>('/api/admin/tenants/:id/onboarding', async (req) => adminTenantOnboarding(deps, req.staff, z.uuid().parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/onboarding-hint', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => sendOnboardingHint(deps, req.staff, { ...(req.body as object), tenantId: req.params.id }));
  app.get('/api/admin/reports/onboarding-dropoffs', async (req) => onboardingDropOffReport(deps, req.staff, z.object({ days: z.coerce.number().int().default(30) }).parse(req.query).days));

  // ------------------------------------------------------------ Kontoschließung (SA39)
  app.get('/api/admin/closures', async (req) => adminClosureQueue(deps, req.staff));
  app.get<{ Params: { id: string } }>('/api/admin/tenants/:id/closure', async (req) => adminTenantClosure(deps, req.staff, z.uuid().parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/closure/execute', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => executeTenantClosure(deps, req.staff, { ...(req.body as object), tenantId: req.params.id }));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/closure/decline', async (req) => declineTenantClosure(deps, req.staff, { ...(req.body as object), tenantId: req.params.id }));
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/closure/revert', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => revertTenantClosure(deps, req.staff, { ...(req.body as object), tenantId: req.params.id }));

  // ------------------------------------------------------------ Abrechnung
  app.get('/api/admin/billing/records', async (req) => adminBillingRecords(deps, req.staff, recordFilter.parse(req.query)));
  app.get('/api/admin/billing/disputes', async (req) => adminDisputes(deps, req.staff, z.object({ status: z.enum(['open', 'decided']).default('open') }).parse(req.query).status));
  app.post<{ Params: { id: string } }>('/api/admin/billing/disputes/:id/decide', async (req) => adminDecideDispute(deps, req.staff, disputeDecisionInput.parse({ ...(req.body as object), disputeId: req.params.id })));

  // ------------------------------------------------------------ KI & Kosten, System, Flags, Support, Audit
  app.get('/api/admin/ai', async (req) => adminAiCosts(deps, req.staff));
  app.get('/api/admin/system/status', async (req) => {
    requireStaffRole(req.staff, STAFF_READ_ROLES);
    return platformStatus(deps);
  });
  app.get('/api/admin/system/jobs', async (req) => adminJobs(deps, req.staff, z.object({ status: z.enum(['failed', 'dead', 'queued']).default('dead') }).parse(req.query).status));
  app.post<{ Params: { id: string } }>('/api/admin/system/jobs/:id/retry', async (req) => retryJob(deps, req.staff, z.coerce.number().int().positive().parse(req.params.id)));
  app.post('/api/admin/system/global-stop', async (req) => setGlobalStop(deps, req.staff, z.object({ stopped: z.boolean(), reason: z.string().max(500) }).parse(req.body)));
  // Notfall: externe Kampagnen pausieren (SA40) – getrennt vom globalen Stopp
  app.post('/api/admin/system/emergency-pause', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => emergencyPauseExternal(deps, req.staff, req.body));
  app.get('/api/admin/system/emergency', async (req) => listEmergencyStops(deps, req.staff));
  app.get('/api/admin/system/integrations', async (req) => adminIntegrations(deps, req.staff));
  app.get('/api/admin/flags', async (req) => adminFlags(deps, req.staff));
  app.post('/api/admin/flags', async (req) => setFeatureFlag(deps, req.staff, flagInput.parse(req.body)));
  app.post('/api/admin/flags/assignments', async (req) => setFlagAssignment(deps, req.staff, flagAssignmentInput.parse(req.body)));
  // Interner Assistent (SA36): regelbasierter Lagebericht, nur lesend
  app.get('/api/admin/assistant/report', async (req) => internalStatusReport(deps, req.staff));
  // Änderungsprotokoll (SA32)
  app.get('/api/admin/releases', async (req) => listReleases(deps, req.staff));
  app.post('/api/admin/releases', async (req) => saveRelease(deps, req.staff, releaseInput.parse(req.body)));
  app.post<{ Params: { id: string } }>('/api/admin/releases/:id/publish', async (req) => publishRelease(deps, req.staff, z.uuid().parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/admin/releases/:id/rollback', async (req) => rollbackRelease(deps, req.staff, rollbackInput.parse({ ...(req.body as object), id: req.params.id })));
  app.get('/api/admin/support/tickets', async (req) => adminTickets(deps, req.staff, z.object({ status: z.enum(['open', 'all']).default('open') }).parse(req.query).status));
  app.post('/api/admin/support/tickets', async (req) => createTicket(deps, req.staff, ticketInput.parse(req.body)));
  app.post<{ Params: { id: string } }>('/api/admin/support/tickets/:id', async (req) => updateTicket(deps, req.staff, ticketUpdateInput.parse({ ...(req.body as object), ticketId: req.params.id })));
  app.get('/api/admin/audit', async (req) => adminAudit(deps, req.staff, auditFilter.parse(req.query)));

  // ------------------------------------------------------------ Kontrollierter Support-Zugriff (SA16)
  app.get('/api/admin/support/sessions', async (req) => listSupportSessions(deps, req.staff, z.object({ tenantId: z.uuid().optional(), scope: z.enum(['open', 'all']).default('all') }).parse(req.query)));
  app.post('/api/admin/support/sessions', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => startSupportSession(deps, req.staff, req.body));
  app.post<{ Params: { id: string } }>('/api/admin/support/sessions/:id/decide', async (req) => decideSupportWrite(deps, req.staff, { ...(req.body as object), sessionId: req.params.id }));
  app.post<{ Params: { id: string } }>('/api/admin/support/sessions/:id/end', async (req) => endSupportSession(deps, req.staff, z.uuid().parse(req.params.id)));
  app.get<{ Params: { id: string; section: string } }>('/api/admin/support/sessions/:id/view/:section', async (req) => supportView(deps, req.staff, z.uuid().parse(req.params.id), req.params.section));
  app.post<{ Params: { id: string } }>('/api/admin/support/sessions/:id/action', async (req) => supportAction(deps, req.staff, { ...(req.body as object), sessionId: req.params.id }));

  // ------------------------------------------------------------ Kunden anlegen (SA10)
  app.post('/api/admin/tenants', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => createCustomer(deps, req.staff, req.body));
  app.get<{ Params: { id: string } }>('/api/admin/tenants/:id/owner-invite', async (req) => {
    requireStaffRole(req.staff, STAFF_READ_ROLES);
    return ownerInviteStatus(deps, z.uuid().parse(req.params.id));
  });
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/resend-invite', async (req) => resendOwnerInvite(deps, req.staff, z.uuid().parse(req.params.id)));

  // ------------------------------------------------------------ Berichte und Exporte (SA06, SA33–SA35)
  app.get('/api/admin/reports/catalog', async (req) => reportCatalog(req.staff));
  app.get('/api/admin/reports/business', async (req) => businessDevelopment(deps, req.staff, z.object({ months: z.coerce.number().int().min(3).max(24).default(12) }).parse(req.query).months));
  app.get('/api/admin/reports/funnel', async (req) => onboardingFunnelReport(deps, req.staff, z.object({ days: z.coerce.number().int().default(30) }).parse(req.query).days));
  app.get('/api/admin/reports/export', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const out = await adminExport(deps, req.staff, req.query);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    reply.header('Cache-Control', 'no-store');
    reply.header('X-OKUN-Data-As-Of', out.asOf);
    return reply.send(out.csv);
  });
}
