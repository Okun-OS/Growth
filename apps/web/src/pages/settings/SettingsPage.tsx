/**
 * Einstellungen (D06 Profilmenü): kein Hauptbereich und keine Sidebar – horizontale Unternavigation.
 */
import { lazy, Suspense } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { Settings } from 'lucide-react';
import { Skeleton } from '../../components/ui';

const AccountSettings = lazy(() => import('./AccountSettings'));
const CompanySettings = lazy(() => import('./CompanySettings'));
const BrandSettings = lazy(() => import('./BrandSettings'));
const IntegrationsSettings = lazy(() => import('./IntegrationsSettings'));
const ApiSettings = lazy(() => import('./ApiSettings'));
const TeamSettings = lazy(() => import('./TeamSettings'));
const BillingSettings = lazy(() => import('./BillingSettings'));
const NotificationSettings = lazy(() => import('./NotificationSettings'));
const HelpPage = lazy(() => import('./HelpPage'));

const SECTIONS = [
  { key: 'account', label: 'Mein Profil', el: AccountSettings },
  { key: 'company', label: 'Unternehmensprofil & Wissen', el: CompanySettings },
  { key: 'brand', label: 'Markenidentität', el: BrandSettings },
  { key: 'integrations', label: 'Integrationen', el: IntegrationsSettings },
  { key: 'api', label: 'API & Webhooks', el: ApiSettings },
  { key: 'team', label: 'Team & Berechtigungen', el: TeamSettings },
  { key: 'billing', label: 'Abrechnung & Preismodell', el: BillingSettings },
  { key: 'notifications', label: 'Benachrichtigungen', el: NotificationSettings },
  { key: 'help', label: 'Hilfe & Support', el: HelpPage },
] as const;

export default function SettingsPage() {
  const { section } = useParams();
  const current = SECTIONS.find((s) => s.key === section);
  if (!current) return <Navigate to="/settings/account" replace />;
  // Unternehmensprofil und Marke liegen im gemeinsamen Bereich „Unternehmensprofil & Wissensbasis“ (U01–U04)
  if (current.key === 'company') return <Navigate to="/settings/company" replace />;
  if (current.key === 'brand') return <Navigate to="/settings/company/brand" replace />;
  const El = current.el;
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
          <Link key={s.key} to={s.key === 'company' ? '/settings/company' : s.key === 'brand' ? '/settings/company/brand' : `/settings/${s.key}`} className="subnav__item" aria-current={s.key === current.key ? 'page' : undefined}>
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
