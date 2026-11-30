/**
 * KI-WhatsApp-Setter (WA01–WA40) – eingebettet im Lead Center (Leads › KI-WhatsApp-Setter).
 * Lokale Bereichsnavigation ohne Sidebar: Gespräche, Simulation & Training, Abläufe & Automatisierung,
 * Wissen & Inhalte, Einstellungen. Kennzahlen mit definiertem Zeitraum und Nenner – keine erfundenen Werte.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CalendarCheck, ChevronRight, Filter, Flame, FlaskConical, MessagesSquare, Settings2, TrendingUp, UserCheck, Workflow, Zap } from 'lucide-react';
import { formatDateDe, formatNumber, formatPercent } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { usePeriod } from '../../../app/hooks';
import { Badge, Notice, SandboxBadge, Skeleton } from '../../../components/ui';
import { PeriodSelect } from '../../../components/PeriodSelect';
import { ConversationsTab } from './ConversationsTab';
import { SimulationTab } from './SimulationTab';
import { AutomationTab } from './AutomationTab';
import { KnowledgeTab } from './KnowledgeTab';
import { SettingsTab } from './SettingsTab';
import { FunnelPanel } from './FunnelPanel';
import type { SetterOverview } from './types';

const TABS = [
  {
    key: 'conversations',
    label: 'Gespräche',
    icon: <MessagesSquare size={20} aria-hidden />,
  },
  {
    key: 'simulation',
    label: 'Simulation & Training',
    icon: <FlaskConical size={20} aria-hidden />,
  },
  {
    key: 'automation',
    label: 'Abläufe & Automatisierung',
    icon: <Workflow size={20} aria-hidden />,
  },
  {
    key: 'knowledge',
    label: 'Wissen & Inhalte',
    icon: <BookOpen size={20} aria-hidden />,
  },
  {
    key: 'settings',
    label: 'Einstellungen',
    icon: <Settings2 size={20} aria-hidden />,
  },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export function WhatsAppIcon({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden fill="none">
      <path
        d="M16 3.5C9.1 3.5 3.5 9 3.5 15.8c0 2.4.7 4.7 2 6.6L4 28.5l6.3-1.6c1.8 1 3.8 1.5 5.7 1.5 6.9 0 12.5-5.5 12.5-12.3C28.5 9 22.9 3.5 16 3.5Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M11.6 10.4c.3-.6.6-.6.9-.6h.7c.2 0 .5 0 .7.6l1 2.3c.1.3 0 .6-.2.8l-.7.8c-.2.2-.2.4-.1.6.4.8 1 1.6 1.7 2.2.7.6 1.5 1.1 2.4 1.5.2.1.5 0 .6-.1l.9-1c.2-.3.5-.3.8-.2l2.3 1.1c.3.1.5.3.5.6 0 .5-.2 1.4-.8 1.9-.6.6-1.8 1-2.8.8-1.6-.3-3.5-1.2-5.1-2.6-1.6-1.4-2.7-3.2-3.1-4.7-.4-1.3 0-2.4.5-3Z"
        fill="currentColor"
      />
    </svg>
  );
}

function secondsLabel(s: number | null) {
  if (s === null) return '–';
  if (s < 90) return `${Math.round(s)} Sek.`;
  if (s < 5400) return `${formatNumber(s / 60, 1)} Min.`;
  return `${formatNumber(s / 3600, 1)} Std.`;
}

export default function SetterPage() {
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const period = usePeriod();
  const tab: TabKey = (TABS.find((t) => t.key === tabParam)?.key ?? 'conversations') as TabKey;
  const q = useQuery({
    queryKey: ['setter-overview', period.query],
    queryFn: () => apiGet<SetterOverview>('/api/setter/overview', period.query),
    refetchInterval: 20_000,
  });
  const d = q.data;
  const [configId, setConfigId] = useState<string | null>(null);
  const activeConfigId = configId ?? d?.defaultConfigId ?? null;
  const k = d?.kpis;
  const [funnelOpen, setFunnelOpen] = useState(false);

  return (
    <div className="page setter">
      <nav className="breadcrumb small" aria-label="Brotkrumen">
        <Link to="/leads">Leads</Link>
        <ChevronRight size={14} aria-hidden />
        <span aria-current="page">KI-WhatsApp-Setter</span>
      </nav>
      <div className="page-header setter-header">
        <div className="page-header__main">
          <span className="icon-tile setter-icon-tile">
            <WhatsAppIcon />
          </span>
          <div className="page-header__title">
            <h1>KI-WhatsApp-Setter</h1>
            <p>
              Meldet sich in Sekunden bei neuen Leads (Speed-to-Lead), qualifiziert vor, behandelt Einwände, bucht Termine im Kalender deines Vertriebs, fasst nach, erinnert und
              reterminiert No-Shows – nur mit Einwilligung, genehmigten Vorlagen und als KI-Assistent gekennzeichnet.
            </p>
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          {d?.whatsapp?.mode === 'sandbox' ? <SandboxBadge label="Testverbindung" title="WhatsApp-Testverbindung: keine echte Zustellung" /> : null}
          <PeriodSelect value={period} />
        </div>
      </div>

      {/* WA33: Kennzahlen mit Definition und Nenner */}
      <section className="card setter-kpis" aria-label="Setter-Kennzahlen">
        {!k ? (
          <Skeleton height={64} />
        ) : (
          <>
            <div className="setter-kpi" title={k.definitions.cohort}>
              <MessagesSquare size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{formatNumber(k.conversations)}</span>
              <span className="setter-kpi__label">Bearbeitete Leads</span>
            </div>
            <div className="setter-kpi" title={k.definitions.speedToLead}>
              <Zap size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{secondsLabel(k.speedToLeadSeconds)}</span>
              <span className="setter-kpi__label">Speed-to-Lead (Median)</span>
            </div>
            <div className="setter-kpi" title={k.definitions.hotLeads}>
              <Flame size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{formatNumber(k.hotLeads)}</span>
              <span className="setter-kpi__label">Hot Leads ohne Termin</span>
            </div>
            <div className="setter-kpi" title="Vom Setter gebuchte und vom Kalender bestätigte Termine (Kohorte)">
              <CalendarCheck size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{formatNumber(k.booked)}</span>
              <span className="setter-kpi__label">Termine gebucht</span>
            </div>
            <div className="setter-kpi" title={k.definitions.settingRate}>
              <TrendingUp size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{k.settingRate.value === null ? '–' : formatPercent(k.settingRate.value * 100)}</span>
              <span className="setter-kpi__label">
                Setting-Rate{' '}
                <span className="muted">
                  ({k.settingRate.num}/{k.settingRate.den})
                </span>
              </span>
            </div>
            <div className="setter-kpi" title={k.definitions.showRate}>
              <UserCheck size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value num">{k.showRate.value === null ? '–' : formatPercent(k.showRate.value * 100)}</span>
              <span className="setter-kpi__label">
                Show-Rate{' '}
                <span className="muted">
                  ({k.showRate.num}/{k.showRate.den})
                </span>
              </span>
            </div>
            <button type="button" className="setter-kpi setter-kpi--action" onClick={() => setFunnelOpen(true)}>
              <Filter size={26} aria-hidden className="setter-kpi__icon" />
              <span className="setter-kpi__value">Funnel</span>
              <span className="setter-kpi__label">Phasen, Dauer & Abbrüche</span>
            </button>
          </>
        )}
      </section>

      {d && !d.whatsapp ? (
        <Notice tone="warning" title="Noch keine WhatsApp-Verbindung">
          Verbinde im <Link to="/settings/integrations">Integrationscenter</Link> eine WhatsApp-Business-Rufnummer (offizielle Cloud API). Bis dahin kannst du den Setter einrichten und in der
          Simulation testen – es werden keine Nachrichten gesendet.
        </Notice>
      ) : null}
      {d && d.whatsapp && d.globalStatus !== 'active' ? (
        <Notice tone="info" title="Setter ist nicht aktiv">
          Es werden keine automatischen Nachrichten gesendet. Richte den Setter unter „Abläufe & Automatisierung“ ein, teste ihn in der Simulation und aktiviere ihn unter „Einstellungen“.{' '}
          <button type="button" className="link-btn" onClick={() => navigate('/leads/setter/settings')}>
            Zu den Einstellungen
          </button>
        </Notice>
      ) : null}

      <nav className="subnav setter-subnav" aria-label="Bereiche des WhatsApp-Setters">
        {TABS.map((t) => (
          <Link key={t.key} to={`/leads/setter${t.key === 'conversations' ? '' : `/${t.key}`}`} className="subnav__item" aria-current={tab === t.key ? 'page' : undefined}>
            {t.icon} {t.label}
          </Link>
        ))}
      </nav>

      {!d ? (
        <Skeleton height={480} />
      ) : tab === 'conversations' ? (
        <ConversationsTab overview={d} />
      ) : tab === 'simulation' ? (
        <SimulationTab overview={d} configId={activeConfigId} onConfigChange={setConfigId} />
      ) : tab === 'automation' ? (
        <AutomationTab overview={d} configId={activeConfigId} onConfigChange={setConfigId} />
      ) : tab === 'knowledge' ? (
        <KnowledgeTab overview={d} configId={activeConfigId} onConfigChange={setConfigId} />
      ) : (
        <SettingsTab overview={d} configId={activeConfigId} onConfigChange={setConfigId} />
      )}
      {d ? <FunnelPanel funnel={d.funnel} open={funnelOpen} onClose={() => setFunnelOpen(false)} periodLabel={`${formatDateDe(d.period.current.from)} – ${formatDateDe(d.period.current.to)}`} /> : null}
      {d?.whatsapp?.mode === 'sandbox' ? (
        <p className="muted small" style={{ marginTop: 12 }}>
          <Badge tone="warning">Testmodus</Badge> Die WhatsApp-Verbindung ist eine Testverbindung: Nachrichten werden nicht zugestellt, Vorlagenprüfungen werden simuliert.
        </p>
      ) : null}
    </div>
  );
}
