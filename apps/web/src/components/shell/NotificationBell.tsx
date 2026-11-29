/**
 * D05 Benachrichtigungsglocke: schwebendes Panel mit Filtern Alle/Ungelesen/Freigaben, Zähler,
 * einzeln/alle als gelesen markieren, Klick führt zum Vorgang, Fehler mit Wiederholen.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, CalendarCheck, CheckCheck, PlugZap, Rocket, ShieldAlert, Sparkles, Users, Wallet } from 'lucide-react';
import { formatRelative } from '@okun/shared';
import { apiGet, runAction } from '../../app/api';
import { ErrorState, Segmented, Skeleton, usePopover } from '../ui';

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  linkPath: string | null;
  isApproval: boolean;
  createdAt: string;
  read: boolean;
}

const ICONS: Record<string, typeof Bell> = {
  lead_new: Users,
  appointment_booked: CalendarCheck,
  approval_required: ShieldAlert,
  ai_activity: Sparkles,
  ad_rejected: ShieldAlert,
  budget_alert: Wallet,
  integration_error: PlugZap,
  publish_status: Rocket,
};

export function NotificationBell({ onNavigate }: { onNavigate: (path: string) => void }) {
  const pop = usePopover();
  const [filter, setFilter] = useState<'all' | 'unread' | 'approvals'>('all');
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['notifications', filter],
    queryFn: () => apiGet<{ items: NotificationItem[]; unreadCount: number }>('/api/notifications', { filter }),
    refetchInterval: 60_000,
  });
  const unread = q.data?.unreadCount ?? 0;

  const markRead = async (ids: string[] | 'all') => {
    await runAction('notification.markRead', ids === 'all' ? { all: true } : { ids });
    await qc.invalidateQueries({ queryKey: ['notifications'] });
  };

  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="icon-btn" aria-label={`Benachrichtigungen${unread ? `, ${unread} ungelesen` : ''}`} aria-expanded={pop.open} aria-haspopup="dialog" onClick={pop.toggle}>
        <Bell size={22} aria-hidden />
        {unread > 0 ? <span className="icon-btn__dot" aria-hidden /> : null}
      </button>
      {pop.open ? (
        <div className="popover" role="dialog" aria-label="Benachrichtigungen">
          <div className="row row--between" style={{ padding: '6px 8px 10px' }}>
            <strong>Benachrichtigungen {unread ? <span className="badge badge--orange">{unread}</span> : null}</strong>
            <button type="button" className="btn btn--ghost btn--sm" disabled={!unread} onClick={() => void markRead('all')}>
              <CheckCheck size={16} aria-hidden /> Alle gelesen
            </button>
          </div>
          <div style={{ padding: '0 8px 8px' }}>
            <Segmented
              label="Filter"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'Alle' },
                { value: 'unread', label: 'Ungelesen' },
                { value: 'approvals', label: 'Freigaben' },
              ]}
            />
          </div>
          {q.isLoading ? (
            <div className="stack" style={{ padding: 8 }}>
              <Skeleton height={48} />
              <Skeleton height={48} />
            </div>
          ) : q.isError ? (
            <ErrorState message="Benachrichtigungen konnten nicht geladen werden." onRetry={() => void q.refetch()} />
          ) : q.data && q.data.items.length === 0 ? (
            <div className="state">
              <BellOff size={26} aria-hidden />
              <p>{filter === 'unread' ? 'Keine ungelesenen Benachrichtigungen.' : filter === 'approvals' ? 'Keine offenen Freigaben.' : 'Noch keine Benachrichtigungen.'}</p>
            </div>
          ) : (
            <ul className="list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {q.data?.items.map((n) => {
                const Icon = ICONS[n.type] ?? Bell;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="menu__item"
                      style={{ alignItems: 'flex-start', minHeight: 56 }}
                      onClick={() => {
                        if (!n.read) void markRead([n.id]);
                        pop.setOpen(false);
                        if (n.linkPath) onNavigate(n.linkPath);
                      }}
                    >
                      <Icon size={18} aria-hidden style={{ marginTop: 2, color: n.read ? undefined : 'var(--brand)' }} />
                      <span style={{ flex: 1 }}>
                        <span style={{ display: 'block', fontWeight: n.read ? 400 : 600 }}>
                          {!n.read ? <span className="sr-only">Ungelesen: </span> : null}
                          {n.title}
                        </span>
                        {n.body ? <span className="muted small" style={{ display: 'block' }}>{n.body}</span> : null}
                        <span className="muted small">{formatRelative(n.createdAt)}</span>
                      </span>
                      {!n.read ? <span className="dot" style={{ color: 'var(--brand)', marginTop: 6 }} aria-hidden /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="menu__section" style={{ padding: '8px 8px 2px' }}>
            <a href="/settings/notifications" className="small" onClick={(e) => { e.preventDefault(); pop.setOpen(false); onNavigate('/settings/notifications'); }}>
              E-Mail-Einstellungen für Benachrichtigungen
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}
