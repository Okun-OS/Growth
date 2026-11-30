/**
 * Superadmin (SA01–SA40): interner Bereich, getrennt vom Kundenbereich (eigene Anmeldung, Pflicht-MFA).
 * Eine Seitenleiste ist ausschließlich hier vorgesehen; die Kundennavigation bleibt unverändert.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Bot, Building2, FileClock, Flag, KeyRound, LayoutDashboard, LifeBuoy, Lock, LogOut, Mail, Megaphone, Receipt, ServerCog, ShieldCheck, Sparkles, BarChart3, UserRound } from 'lucide-react';
import type { StaffRole } from '@okun/shared';
import { ApiError, apiGet, apiPost, errorMessage } from '../../app/api';
import { Button, Field, Input, Notice, Skeleton } from '../../components/ui';
import { BrandLogo } from '../../components/shell/AppShell';

export interface StaffView {
  displayName: string;
  email: string;
  roles: StaffRole[];
  mfaConfigured: boolean;
  mfaVerified: boolean;
  /** Betriebsstufe und ob der E-Mail-Postausgang (Testumgebung ohne Versand) verfügbar ist */
  environment?: { stage: string; outbox: boolean };
}

export const ROLE_LABEL: Record<StaffRole, string> = { management: 'Geschäftsführung', finance: 'Finance', support: 'Support', tech: 'Technik', audit: 'Audit' };

const StaffCtx = createContext<StaffView | null>(null);
export const useStaff = () => useContext(StaffCtx)!;
export const hasRole = (s: StaffView, ...roles: StaffRole[]) => s.roles.some((r) => roles.includes(r));

/** Lädt die Mitarbeitersitzung; ohne Anmeldung bzw. ohne zweiten Faktor → Anmeldeseite. */
export function RequireStaff() {
  const q = useQuery({ queryKey: ['admin-me'], queryFn: () => apiGet<{ staff: StaffView; environment?: StaffView['environment'] }>('/api/admin/auth/me'), retry: false });
  const location = useLocation();
  if (q.isLoading) return <div className="admin-splash"><Skeleton height={60} /></div>;
  const staff = q.data?.staff ? { ...q.data.staff, environment: q.data.environment } : undefined;
  if (!staff || !staff.mfaVerified) return <Navigate to={`/admin/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return (
    <StaffCtx.Provider value={staff}>
      <AdminShell>
        <Outlet />
      </AdminShell>
    </StaffCtx.Provider>
  );
}

const SECTIONS: { title: string; items: { to: string; label: string; icon: ReactNode; roles?: StaffRole[]; when?: (s: StaffView) => boolean }[] }[] = [
  { title: 'Kunden & Accounts', items: [{ to: '/admin/tenants', label: 'Kundenunternehmen', icon: <Building2 size={18} /> }, { to: '/admin/access', label: 'Freischaltungen', icon: <KeyRound size={18} /> }] },
  {
    title: 'Betrieb & Abrechnung',
    items: [
      { to: '/admin/billing', label: 'Lead-Abrechnungen', icon: <Receipt size={18} />, roles: ['management', 'finance', 'audit'] },
      { to: '/admin/ai', label: 'KI-Kosten & Limits', icon: <Bot size={18} />, roles: ['management', 'finance', 'tech', 'audit'] },
      { to: '/admin/reports', label: 'Berichte & Exporte', icon: <BarChart3 size={18} /> },
      { to: '/admin/assistant', label: 'Interner Assistent', icon: <Sparkles size={18} /> },
    ],
  },
  {
    title: 'System & Integrationen',
    items: [
      { to: '/admin/system', label: 'Plattform-Status & Jobs', icon: <ServerCog size={18} />, roles: ['management', 'tech', 'audit'] },
      { to: '/admin/flags', label: 'Feature-Management', icon: <Flag size={18} />, roles: ['management', 'tech', 'audit'] },
      { to: '/admin/changelog', label: 'Änderungsprotokoll', icon: <Megaphone size={18} /> },
    ],
  },
  {
    title: 'Support & Revision',
    items: [
      { to: '/admin/support', label: 'Supportfälle', icon: <LifeBuoy size={18} />, roles: ['management', 'support', 'audit'] },
      { to: '/admin/audit', label: 'Audit-Log', icon: <FileClock size={18} />, roles: ['management', 'tech', 'audit'] },
      { to: '/admin/outbox', label: 'E-Mail-Postausgang (Test)', icon: <Mail size={18} />, roles: ['management', 'support', 'tech'], when: (s) => Boolean(s.environment?.outbox) },
    ],
  },
  { title: 'Konto', items: [{ to: '/admin/account', label: 'Mein Zugang', icon: <UserRound size={18} /> }] },
];

function AdminShell({ children }: { children: ReactNode }) {
  const staff = useStaff();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const logout = async () => {
    await apiPost('/api/admin/auth/logout').catch(() => undefined);
    qc.removeQueries({ queryKey: ['admin-me'] });
    navigate('/admin/login');
  };
  return (
    <div className="admin">
      <header className="admin-top">
        <Link to="/admin" className="brand" aria-label="Superadmin – Übersicht">
          <BrandLogo />
        </Link>
        <span className="admin-top__label">
          <strong>Superadmin</strong>
          <span>Interne Administration</span>
        </span>
        <span className="admin-top__spacer" />
        <span className="admin-badge">
          <Lock size={14} aria-hidden /> Interner Bereich – nur für OKUN
        </span>
        <Link to="/admin/account" className="admin-top__user" title="Mein Zugang – Passwort ändern">
          {staff.displayName} · {staff.roles.map((r) => ROLE_LABEL[r]).join(', ')}
        </Link>
        <button type="button" className="icon-btn" aria-label="Abmelden" onClick={() => void logout()}>
          <LogOut size={18} />
        </button>
      </header>
      <div className="admin-body">
        <nav className="admin-side" aria-label="Superadmin-Navigation">
          <NavLink to="/admin" end className="admin-side__item admin-side__item--home">
            <LayoutDashboard size={18} aria-hidden /> Superadmin – Übersicht
          </NavLink>
          {SECTIONS.map((sec) => {
            const items = sec.items.filter((i) => (!i.roles || hasRole(staff, ...i.roles)) && (!i.when || i.when(staff)));
            if (!items.length) return null;
            return (
              <div key={sec.title} className="admin-side__section">
                <span className="admin-side__title">{sec.title}</span>
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} className="admin-side__item">
                    {i.icon} {i.label}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <main className="admin-main" id="main">
          {children}
        </main>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Anmeldung mit Pflicht-MFA

export function AdminLoginPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const params = new URLSearchParams(useLocation().search);
  const next = params.get('next')?.startsWith('/admin') ? params.get('next')! : '/admin';
  const me = useQuery({ queryKey: ['admin-me'], queryFn: () => apiGet<{ staff: StaffView }>('/api/admin/auth/me'), retry: false });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const staff = me.data?.staff;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['admin-me'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (staff?.mfaVerified) return <Navigate to={next} replace />;
  return (
    <div className="auth admin-auth">
      <div className="auth__card">
        <div className="row" style={{ gap: 10, marginBottom: 6 }}>
          <ShieldCheck className="accent" aria-hidden />
          <h1 style={{ fontSize: 24 }}>Superadmin</h1>
        </div>
        <p className="muted small">Interner Bereich – nur für autorisierte OKUN-Mitarbeitende. Alle Zugriffe werden protokolliert.</p>
        {error ? <Notice tone="error">{error}</Notice> : null}
        {!staff ? (
          <form
            className="stack"
            style={{ gap: 12, marginTop: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => apiPost('/api/admin/auth/login', { email, password }));
            }}
          >
            <Field label="E-Mail-Adresse">{(p) => <Input {...p} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Field label="Passwort">{(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
            <Button type="submit" variant="primary" loading={busy} block>
              Anmelden
            </Button>
          </form>
        ) : !staff.mfaConfigured ? (
          <div className="stack" style={{ gap: 12, marginTop: 12 }}>
            <Notice tone="info" title="Zwei-Faktor-Anmeldung einrichten (Pflicht)">Trage den Schlüssel in deine Authenticator-App ein und bestätige mit dem angezeigten Code.</Notice>
            {!setup ? (
              <Button variant="primary" icon={<KeyRound size={16} />} loading={busy} onClick={() => void run(async () => setSetup(await apiPost<{ secret: string; uri: string }>('/api/admin/auth/mfa/start')))}>
                Schlüssel erzeugen
              </Button>
            ) : (
              <>
                <code className="secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                <CodeForm busy={busy} code={code} setCode={setCode} label="Bestätigen" onSubmit={() => void run(() => apiPost('/api/admin/auth/mfa/confirm', { code }))} />
              </>
            )}
          </div>
        ) : (
          <div className="stack" style={{ gap: 12, marginTop: 12 }}>
            <p>Angemeldet als {staff.displayName}. Bitte gib den Code aus deiner Authenticator-App ein.</p>
            <CodeForm busy={busy} code={code} setCode={setCode} label="Bestätigen" onSubmit={() => void run(() => apiPost('/api/admin/auth/mfa/verify', { code }))} />
          </div>
        )}
        <p className="muted small" style={{ marginTop: 16 }}>
          <Activity size={12} aria-hidden /> Kein Zugang? Mitarbeiterkonten werden ausschließlich intern angelegt.
        </p>
      </div>
    </div>
  );
}

function CodeForm({ code, setCode, busy, label, onSubmit }: { code: string; setCode: (v: string) => void; busy: boolean; label: string; onSubmit: () => void }) {
  return (
    <form
      className="row"
      style={{ gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <Input aria-label="6-stelliger Code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      <Button type="submit" variant="primary" loading={busy} disabled={code.length !== 6}>
        {label}
      </Button>
    </form>
  );
}

export function eur(cents: number) {
  return (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}
export function usd(v: number) {
  return v.toLocaleString('de-DE', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}
