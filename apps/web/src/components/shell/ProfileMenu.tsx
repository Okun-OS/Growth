/**
 * D06 Benutzerprofil: Mein Profil, Unternehmensprofil, Markenidentität, Integrationen, Team &
 * Berechtigungen, Abrechnung & Preismodell, Benachrichtigungseinstellungen, Hilfe & Support,
 * Erscheinungsbild, Abmelden; Unternehmenswechsel bei mehreren Mandanten. Kein Hauptbereich.
 */
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, Building2, ChevronDown, Compass, CreditCard, LifeBuoy, LogOut, Monitor, Moon, Palette, PlugZap, Repeat, ShieldCheck, Sun, UserRound, UsersRound } from 'lucide-react';
import { ROLE_LABEL } from '@okun/shared';
import { apiPost } from '../../app/api';
import { initials, useSession } from '../../app/session';
import { usePopover } from '../ui';
import { confirmLeaveIfDirty } from '../../app/unsaved';
import { useTour } from '../tour/ProductTour';

const ITEMS = [
  { to: '/settings/account', label: 'Mein Profil', icon: UserRound },
  { to: '/settings/company', label: 'Unternehmensprofil & Wissen', icon: Building2 },
  { to: '/settings/company/brand', label: 'Markenidentität', icon: Palette },
  { to: '/settings/integrations', label: 'Integrationen', icon: PlugZap },
  { to: '/settings/team', label: 'Team & Berechtigungen', icon: UsersRound },
  { to: '/settings/billing', label: 'Abrechnung & Preismodell', icon: CreditCard },
  { to: '/settings/privacy', label: 'Datenschutz & Aufbewahrung', icon: ShieldCheck },
  { to: '/settings/notifications', label: 'Benachrichtigungseinstellungen', icon: Bell },
  { to: '/settings/help', label: 'Hilfe & Support', icon: LifeBuoy },
] as const;

export function ProfileMenu() {
  const pop = usePopover();
  const tour = useTour();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { session, role, tenantName, setTheme, refresh } = useSession();
  if (!session) return null;

  const go = (to: string) => {
    if (!confirmLeaveIfDirty()) return;
    pop.setOpen(false);
    navigate(to);
  };

  const switchTenant = async (tenantId: string) => {
    if (!confirmLeaveIfDirty()) return;
    await apiPost('/api/workspaces/switch', { tenantId });
    await refresh();
    qc.clear();
    pop.setOpen(false);
    navigate('/overview');
  };

  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="avatar-btn" aria-label="Profilmenü öffnen" aria-expanded={pop.open} aria-haspopup="menu" onClick={pop.toggle}>
        <span className="avatar" aria-hidden>
          {initials(session.displayName, session.email)}
        </span>
        <ChevronDown size={18} aria-hidden />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" aria-label="Profilmenü" style={{ width: 320 }}>
          <div style={{ padding: '10px 12px' }}>
            <strong style={{ display: 'block' }}>{session.displayName || session.email}</strong>
            <span className="muted small">{session.email}</span>
            {tenantName ? (
              <span className="small" style={{ display: 'block', marginTop: 4 }}>
                {tenantName}
                {role ? ` · ${ROLE_LABEL[role]}` : ''}
              </span>
            ) : null}
          </div>
          <div className="menu__section">
            {ITEMS.map(({ to, label, icon: Icon }) => (
              <button key={to} type="button" role="menuitem" className="menu__item" onClick={() => go(to)}>
                <Icon size={18} aria-hidden />
                {label}
              </button>
            ))}
          </div>
          {session.memberships.length > 1 ? (
            <div className="menu__section">
              <span className="muted small" style={{ padding: '4px 12px', display: 'block' }}>
                Unternehmen wechseln
              </span>
              {session.memberships
                .filter((m) => m.tenantId !== session.activeTenantId)
                .map((m) => (
                  <button key={m.tenantId} type="button" role="menuitem" className="menu__item" onClick={() => void switchTenant(m.tenantId)}>
                    <Repeat size={18} aria-hidden />
                    {m.tenantName}
                  </button>
                ))}
            </div>
          ) : null}
          <div className="menu__section">
            <span className="muted small" style={{ padding: '4px 12px', display: 'block' }}>
              Erscheinungsbild
            </span>
            <div className="row" style={{ padding: '4px 8px', gap: 6 }}>
              {(
                [
                  { v: 'dark', label: 'Dunkel', icon: Moon },
                  { v: 'light', label: 'Hell', icon: Sun },
                  { v: 'system', label: 'System', icon: Monitor },
                ] as const
              ).map(({ v, label, icon: Icon }) => (
                <button key={v} type="button" className="btn btn--sm" aria-pressed={session.themePreference === v} style={session.themePreference === v ? { borderColor: 'var(--brand)' } : undefined} onClick={() => void setTheme(v)}>
                  <Icon size={16} aria-hidden /> {label}
                </button>
              ))}
            </div>
          </div>
          <div className="menu__section">
            {tour ? (
              <button
                type="button"
                role="menuitem"
                className="menu__item"
                onClick={() => {
                  if (!confirmLeaveIfDirty()) return;
                  pop.setOpen(false);
                  tour.start();
                }}
              >
                <Compass size={18} aria-hidden />
                Produkttour starten
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              onClick={async () => {
                if (!confirmLeaveIfDirty()) return;
                await apiPost('/api/auth/logout');
                qc.clear();
                window.location.assign('/login');
              }}
            >
              <LogOut size={18} aria-hidden />
              Abmelden
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
