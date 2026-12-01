/**
 * Einstellungen (D06 Profilmenü): kein Hauptbereich und keine Sidebar – horizontale Unternavigation.
 */
import { lazy, Suspense, type LazyExoticComponent, type ReactElement } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { Settings } from 'lucide-react';
import { Skeleton } from '../../components/ui';

const AccountSettings = lazy(() => import('./AccountSettings'));
const TeamSettings = lazy(() => import('./TeamSettings'));
const BillingSettings = lazy(() => import('./BillingSettings'));
const NotificationSettings = lazy(() => import('./NotificationSettings'));
const HelpPage = lazy(() => import('./HelpPage'));
const PrivacySettings = lazy(() => import('./PrivacySettings'));
const TrackingSettings = lazy(() => import('./TrackingSettings'));

/** Bereiche mit eigener Seite (Unternehmensprofil, Integrationscenter) verlinken direkt dorthin. */
const SECTIONS: { key: string; label: string; el?: LazyExoticComponent<() => ReactElement | null>; to?: string }[] = [
  { key: 'account', label: 'Mein Profil', el: AccountSettings },
  { key: 'company', label: 'Unternehmensprofil & Wissen', to: '/settings/company' },
  { key: 'brand', label: 'Markenidentität', to: '/settings/company/brand' },
  { key: 'integrations', label: 'Integrationscenter', to: '/settings/integrations' },
  { key: 'api', label: 'API & Webhooks', to: '/settings/integrations/api' },
  { key: 'tracking', label: 'Tracking & Einwilligung', el: TrackingSettings },
  { key: 'team', label: 'Team & Berechtigungen', el: TeamSettings },
  { key: 'billing', label: 'Abrechnung & Preismodell', el: BillingSettings },
  { key: 'privacy', label: 'Datenschutz & Aufbewahrung', el: PrivacySettings },
  { key: 'notifications', label: 'Benachrichtigungen', el: NotificationSettings },
  { key: 'help', label: 'Hilfe & Support', el: HelpPage },
];

export default function SettingsPage() {
  const { section } = useParams();
  const current = SECTIONS.find((s) => s.key === section);
  if (!current) return <Navigate to="/settings/account" replace />;
  if (current.to) return <Navigate to={current.to} replace />;
  const El = current.el!;
  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Settings size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>{current.label}</h1>
            <p>Einstellungen deines Kontos und Unternehmens</p>
          </div>
        </div>
      </div>
      <nav className="subnav" aria-label="Einstellungsbereiche">
        {SECTIONS.map((s) => (
          <Link key={s.key} to={s.to ?? `/settings/${s.key}`} className="subnav__item" aria-current={s.key === current.key ? 'page' : undefined}>
            {s.label}
          </Link>
        ))}
      </nav>
      <Suspense fallback={<Skeleton height={320} />}>
        <El />
      </Suspense>
    </div>
  );
}
