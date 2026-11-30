/**
 * Kopfbereich D01–D06: Logo, genau drei Hauptbereiche (Übersicht, Kampagnen, Leads), Glocke, Profil.
 * Keine Sidebar. Die Hauptnavigation bleibt in allen Arbeitsbereichen sichtbar.
 */
import { type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Home, Layers, Users } from 'lucide-react';
import { NotificationBell } from './NotificationBell';
import { ProfileMenu } from './ProfileMenu';
import { TourProvider } from '../tour/ProductTour';
import { confirmLeaveIfDirty } from '../../app/unsaved';

const NAV = [
  { to: '/overview', label: 'Übersicht', icon: Home },
  { to: '/campaigns', label: 'Kampagnen', icon: Layers },
  { to: '/leads', label: 'Leads', icon: Users },
] as const;

export function BrandLogo() {
  return (
    <>
      {/* Beide Original-Logos; das passende wird per Theme-CSS eingeblendet */}
      <img className="logo-dark" src="/brand/OKUN_Growth_Logo_Dark.svg" alt="OKUN Growth" width={148} height={38} />
      <img className="logo-light" src="/brand/OKUN_Growth_Logo_Light.svg" alt="OKUN Growth" width={148} height={38} />
      <span className="brand__divider" aria-hidden />
      <span className="brand__claim" aria-hidden>
        The AI Growth
        <br />
        Operating System.
      </span>
    </>
  );
}

export function AppShell({ children }: { children?: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();

  const onNav = (e: React.MouseEvent, to: string) => {
    // D02: Erneuter Klick auf den aktiven Bereich scrollt nach oben, ohne doppelte Aktionen
    if (location.pathname === to) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!confirmLeaveIfDirty()) e.preventDefault();
  };

  return (
    <TourProvider>
    <div className="shell">
      <a className="skip-link" href="#main">
        Zum Inhalt springen
      </a>
      <header className="topbar">
        <Link
          to="/overview"
          className="brand"
          aria-label="OKUN Growth – zur Übersicht"
          onClick={(e) => {
            if (!confirmLeaveIfDirty()) e.preventDefault();
            else if (location.pathname === '/overview') {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }
          }}
        >
          <BrandLogo />
        </Link>
        <nav className="mainnav" aria-label="Hauptnavigation" data-tour="nav">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className="mainnav__item" onClick={(e) => onNav(e, to)}>
              <Icon size={20} aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar__actions">
          <span className="tour-anchor" data-tour="notifications">
            <NotificationBell onNavigate={(path) => navigate(path)} />
          </span>
          <span className="tour-anchor" data-tour="profile-menu">
            <ProfileMenu />
          </span>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {children ?? <Outlet />}
      </main>
    </div>
    </TourProvider>
  );
}

/** Minimaler Kopf für Auth-/Onboarding-Seiten ohne Hauptnavigation. */
export function BareShell({ children }: { children: ReactNode }) {
  return (
    <div className="shell">
      <header className="topbar" style={{ gridTemplateColumns: '1fr auto' }}>
        <Link to="/" className="brand" aria-label="OKUN Growth">
          <BrandLogo />
        </Link>
      </header>
      <main id="main">{children}</main>
    </div>
  );
}
