/**
 * Routing und Zugangssteuerung. Kundenbereich: genau drei Hauptbereiche (Übersicht, Kampagnen, Leads);
 * Einstellungen, Integrationen, Abrechnung und Unternehmensprofil über das Profilmenü.
 */
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, ScrollRestoration, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider, useSession } from './session';
import { AppShell, BareShell } from '../components/shell/AppShell';
import { EnvironmentBanner } from '../components/EnvironmentBanner';
import { Skeleton, ToastProvider } from '../components/ui';
import {
  CheckEmailPage,
  ForgotPasswordPage,
  LegalPage,
  LoginPage,
  MfaVerifyPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
  VerifyPendingPage,
  TenantInactivePage,
} from '../pages/auth/AuthPages';
import { WorkspacePage } from '../pages/onboarding/WorkspacePage';

const OverviewPage = lazy(() => import('../pages/overview/OverviewPage'));
const AiWorkspacePage = lazy(() => import('../pages/ai/AiWorkspacePage'));
const AiEntryPage = lazy(() => import('../pages/ai/AiWorkspacePage').then((m) => ({ default: m.AiEntryPage })));
const CampaignsPage = lazy(() => import('../pages/campaigns/CampaignsPage'));
const CampaignCreatePage = lazy(() => import('../pages/campaigns/CampaignCreatePage'));
const CampaignSetupPage = lazy(() => import('../pages/campaigns/CampaignSetupPage'));
const FormBuilderPage = lazy(() => import('../pages/campaigns/forms/FormBuilderPage'));
const PageBuilderPage = lazy(() => import('../pages/campaigns/pages/PageBuilderPage'));
const adminApp = () => import('../pages/admin/AdminApp');
const adminPages = () => import('../pages/admin/AdminPages');
const RequireStaff = lazy(() => adminApp().then((m) => ({ default: m.RequireStaff })));
const AdminLoginPage = lazy(() => adminApp().then((m) => ({ default: m.AdminLoginPage })));
const AdminOverviewPage = lazy(() => adminPages().then((m) => ({ default: m.AdminOverviewPage })));
const AdminTenantsPage = lazy(() => adminPages().then((m) => ({ default: m.AdminTenantsPage })));
const AdminTenantDetailPage = lazy(() => adminPages().then((m) => ({ default: m.AdminTenantDetailPage })));
const AdminBillingPage = lazy(() => adminPages().then((m) => ({ default: m.AdminBillingPage })));
const AdminAiPage = lazy(() => adminPages().then((m) => ({ default: m.AdminAiPage })));
const AdminSystemPage = lazy(() => adminPages().then((m) => ({ default: m.AdminSystemPage })));
const adminReleases = () => import('../pages/admin/AdminReleases');
const AdminFlagsPage = lazy(() => adminReleases().then((m) => ({ default: m.AdminFlagsPage })));
const AdminChangelogPage = lazy(() => adminReleases().then((m) => ({ default: m.AdminChangelogPage })));
const AdminAssistantPage = lazy(() => import('../pages/admin/AdminAssistant').then((m) => ({ default: m.AdminAssistantPage })));
const AdminOutboxPage = lazy(() => import('../pages/admin/AdminAssistant').then((m) => ({ default: m.AdminOutboxPage })));
const AdminAccountPage = lazy(() => import('../pages/admin/AdminAccount').then((m) => ({ default: m.AdminAccountPage })));
const AdminAccessPage = lazy(() => import('../pages/admin/AdminAccess').then((m) => ({ default: m.AdminAccessPage })));
const AdminSupportPage = lazy(() => adminPages().then((m) => ({ default: m.AdminSupportPage })));
const AdminAuditPage = lazy(() => adminPages().then((m) => ({ default: m.AdminAuditPage })));
const adminSupport = () => import('../pages/admin/AdminSupportPages');
const AdminReportsPage = lazy(() => adminSupport().then((m) => ({ default: m.AdminReportsPage })));
const AdminSupportSessionPage = lazy(() => adminSupport().then((m) => ({ default: m.AdminSupportSessionPage })));
const CampaignWorkspacePage = lazy(() => import('../pages/campaigns/CampaignWorkspacePage'));
const LeadsPage = lazy(() => import('../pages/leads/LeadsPage'));
const SetterPage = lazy(() => import('../pages/leads/setter/SetterPage'));
const OnboardingPage = lazy(() => import('../pages/onboarding/OnboardingPage'));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage'));
const CompanyProfilePage = lazy(() => import('../pages/company/CompanyProfilePage'));
const IntegrationsCenterPage = lazy(() => import('../pages/integrations/IntegrationsCenterPage'));
const BillingConfirmPage = lazy(() => import('../pages/settings/BillingConfirmPage'));
const AccessGatePage = lazy(() => import('../pages/onboarding/AccessGatePage'));
const PublicHomePage = lazy(() => import('../pages/PublicHomePage'));
const InviteAcceptPage = lazy(() => import('../pages/auth/InviteAcceptPage'));
const DevMailPage = lazy(() => import('../pages/DevMailPage'));
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 15_000 },
  },
});

function Splash() {
  return (
    <div className="shell">
      <div className="page" style={{ paddingTop: 120 }}>
        <Skeleton height={40} width={320} />
        <div className="grid grid--4" style={{ marginTop: 32 }}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={118} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Kundenbereich nur mit gültiger Sitzung, bestätigter E-Mail und aktivem Unternehmen. */
function RequireApp() {
  const { loading, session } = useSession();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (session.mfaEnabled && !session.mfaVerified) return <Navigate to="/auth/mfa" replace />;
  if (!session.emailVerified) return <Navigate to="/verify-pending" replace />;
  if (!session.activeTenantId) return <Navigate to="/onboarding/workspace" replace />;
  const active = session.memberships.find((m) => m.tenantId === session.activeTenantId);
  if (active && active.tenantStatus !== 'active') return <TenantInactivePage />;
  // Zugang noch nicht freigeschaltet (Demo bzw. Tarif ausstehend): nur die Rückkehr von der Tarifbuchung
  if (active?.tenantAccess === 'pending') {
    if (location.pathname !== '/billing/confirm') return <Navigate to="/access" replace />;
    return (
      <BareShell>
        <Suspense fallback={<div className="page"><Skeleton height={300} /></div>}>
          <Outlet />
        </Suspense>
      </BareShell>
    );
  }
  return (
    <AppShell>
      <Suspense fallback={<div className="page"><Skeleton height={300} /></div>}>
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

function RequireSession({ children }: { children: ReactNode }) {
  const { loading, session } = useSession();
  if (loading) return <Splash />;
  if (!session) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function Root() {
  const { loading, session } = useSession();
  if (loading) return <Splash />;
  // Nicht angemeldet: Startseite (Platzhalter bis zur Website von OKUN) mit Anmeldung und Registrierung
  if (!session) {
    return (
      <Suspense fallback={<Splash />}>
        <PublicHomePage />
      </Suspense>
    );
  }
  return <Navigate to="/overview" replace />;
}

function Providers() {
  return (
    <SessionProvider>
      <ToastProvider>
        <ScrollRestoration />
        <EnvironmentBanner />
        <Suspense fallback={<Splash />}>
          <Outlet />
        </Suspense>
      </ToastProvider>
    </SessionProvider>
  );
}

const router = createBrowserRouter([
  {
    element: <Providers />,
    children: [
      { path: '/', element: <Root /> },
      { path: '/login', element: <LoginPage /> },
      { path: '/register', element: <RegisterPage /> },
      { path: '/check-email', element: <CheckEmailPage /> },
      { path: '/auth/verify', element: <VerifyEmailPage /> },
      { path: '/auth/confirm', element: <VerifyEmailPage /> },
      { path: '/auth/reset', element: <ResetPasswordPage /> },
      { path: '/auth/mfa', element: <MfaVerifyPage /> },
      { path: '/forgot-password', element: <ForgotPasswordPage /> },
      { path: '/verify-pending', element: <RequireSession><VerifyPendingPage /></RequireSession> },
      { path: '/onboarding/workspace', element: <RequireSession><WorkspacePage /></RequireSession> },
      { path: '/access', element: <RequireSession><Suspense fallback={<Splash />}><AccessGatePage /></Suspense></RequireSession> },
      { path: '/dev/mail', element: <DevMailPage /> },
      { path: '/auth/invite', element: <InviteAcceptPage /> },
      { path: '/legal/:doc', element: <LegalPage /> },
      { path: '/admin/login', element: <AdminLoginPage /> },
      {
        path: '/admin',
        element: <RequireStaff />,
        children: [
          { index: true, element: <AdminOverviewPage /> },
          { path: 'tenants', element: <AdminTenantsPage /> },
          { path: 'tenants/:id', element: <AdminTenantDetailPage /> },
          { path: 'access', element: <AdminAccessPage /> },
          { path: 'billing', element: <AdminBillingPage /> },
          { path: 'ai', element: <AdminAiPage /> },
          { path: 'system', element: <AdminSystemPage /> },
          { path: 'flags', element: <AdminFlagsPage /> },
          { path: 'changelog', element: <AdminChangelogPage /> },
          { path: 'assistant', element: <AdminAssistantPage /> },
          { path: 'outbox', element: <AdminOutboxPage /> },
          { path: 'account', element: <AdminAccountPage /> },
          { path: 'support', element: <AdminSupportPage /> },
          { path: 'audit', element: <AdminAuditPage /> },
          { path: 'reports', element: <AdminReportsPage /> },
          { path: 'support/sessions/:id', element: <AdminSupportSessionPage /> },
        ],
      },
      {
        element: <RequireApp />,
        children: [
          { path: '/overview', element: <OverviewPage /> },
          { path: '/ai', element: <AiEntryPage /> },
          { path: '/ai/:id', element: <AiWorkspacePage /> },
          { path: '/campaigns', element: <CampaignsPage /> },
          { path: '/campaigns/new', element: <CampaignCreatePage /> },
          { path: '/campaigns/:id/setup', element: <CampaignSetupPage /> },
          { path: '/campaigns/:id/forms/:formId/:tab?', element: <FormBuilderPage /> },
          { path: '/campaigns/:id/pages/:pageId/:tab?', element: <PageBuilderPage /> },
          { path: '/campaigns/:id/:tab?', element: <CampaignWorkspacePage /> },
          { path: '/leads/setter/:tab?', element: <SetterPage /> },
          { path: '/leads/:section?', element: <LeadsPage /> },
          { path: '/onboarding', element: <OnboardingPage /> },
          { path: '/settings', element: <SettingsPage /> },
          { path: '/settings/company/:tab?', element: <CompanyProfilePage /> },
          { path: '/settings/integrations/:tab?', element: <IntegrationsCenterPage /> },
          { path: '/settings/:section/*', element: <SettingsPage /> },
          { path: '/billing/confirm', element: <BillingConfirmPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
