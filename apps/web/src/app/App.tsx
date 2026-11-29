/**
 * Routing und Zugangssteuerung. Kundenbereich: genau drei Hauptbereiche (Übersicht, Kampagnen, Leads);
 * Einstellungen, Integrationen, Abrechnung und Unternehmensprofil über das Profilmenü.
 */
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider, useSession } from './session';
import { AppShell } from '../components/shell/AppShell';
import { Skeleton, ToastProvider } from '../components/ui';
import {
  CheckEmailPage,
  ForgotPasswordPage,
  LoginPage,
  MfaVerifyPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
  VerifyPendingPage,
} from '../pages/auth/AuthPages';
import { WorkspacePage } from '../pages/onboarding/WorkspacePage';

const OverviewPage = lazy(() => import('../pages/overview/OverviewPage'));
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
  if (!session) return <Navigate to="/login" replace />;
  return <Navigate to="/overview" replace />;
}

function Providers() {
  return (
    <SessionProvider>
      <ToastProvider>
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
      { path: '/dev/mail', element: <DevMailPage /> },
      {
        element: <RequireApp />,
        children: [
          { path: '/overview', element: <OverviewPage /> },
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
