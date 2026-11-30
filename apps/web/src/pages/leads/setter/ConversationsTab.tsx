/**
 * Gespräche (WA01, WA27–WA30): Setup und Status links, Posteingang mit Suche/Filter, Chat mit Lead-Details,
 * rechts Konfiguration, Wissen, Gesprächsablauf und Kennzahlen. Alle Werte aus echten Daten.
 */
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Bot, Building2, CalendarCheck, Check, CheckCircle2, ChevronLeft, ChevronRight, Circle, ClipboardCheck, Filter, Flame, Globe, Link2, MessageCircle, Repeat, Search, Sparkles, Star, Target, UserRound } from 'lucide-react';
import { formatNumber, formatPercent, formatRelative, roleHas } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, EmptyState, Select, Skeleton, Toggle } from '../../../components/ui';
import { startConversation } from '../../ai/startConversation';
import { ChatPanel } from './ChatPanel';
import { WeakPointsCard } from './WeakPointsCard';
import { SOURCE_LABEL, type ConversationRow, type SetterOverview } from './types';

const PHASE_ICON: Record<string, React.ReactNode> = {
  greeting: <MessageCircle size={18} aria-hidden />,
  needs: <Target size={18} aria-hidden />,
  qualification: <ClipboardCheck size={18} aria-hidden />,
  objections: <Star size={18} aria-hidden />,
  appointment: <CalendarCheck size={18} aria-hidden />,
  closing: <CheckCircle2 size={18} aria-hidden />,
};

export function initials(first?: string | null, last?: string | null) {
  const s = `${(first ?? '').trim().charAt(0)}${(last ?? '').trim().charAt(0)}`.toUpperCase();
  return s || '?';
}

function SetupCard() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const id = await startConversation({
        contextType: 'setter',
        message: 'Hilf mir, meinen KI-WhatsApp-Setter einzurichten – passend zu meinem Angebot, meiner Zielgruppe und meinem Vertriebsprozess.',
        focus: 'setter',
      });
      navigate(`/ai/${id}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card card--glow setter-setup">
      <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
        <Sparkles className="accent" size={26} aria-hidden />
        <div>
          <h2 className="setter-card-title">Growth AI – Setter Setup</h2>
          <p className="muted small">
            Richte deinen Setter im Gespräch ein – passend zu Angebot, Zielgruppe und Vertriebsprozess. Growth AI speichert Entwürfe; Freigabe und Aktivierung bleiben bei dir.
          </p>
        </div>
      </div>
      <Button variant="primary" block loading={busy} icon={<Sparkles size={16} />} onClick={() => void open()}>
        KI-Setter konfigurieren
      </Button>
    </section>
  );
}

function StatusCard({ overview }: { overview: SetterOverview }) {
  const { role } = useSession();
  const canManage = Boolean(role && roleHas(role, 'setter:manage'));
  const inv = [['setter-overview'], ['setter-config']];
  const activate = useActionMutation('setter.activate', { invalidate: inv });
  const pause = useActionMutation('setter.pause', { invalidate: inv });
  const active = overview.globalStatus === 'active';
  const items: [string, boolean, React.ReactNode][] = [
    ['Automatische Lead-Bearbeitung', overview.checklist.automaticStart, <Bot key="a" size={16} aria-hidden />],
    ['Terminbuchung', overview.checklist.booking, <CalendarCheck key="b" size={16} aria-hidden />],
    ['Qualifizierung & Scoring', overview.checklist.qualification, <Check key="c" size={16} aria-hidden />],
    ['Follow-ups & Erinnerung', overview.checklist.followups, <Repeat key="d" size={16} aria-hidden />],
  ];
  return (
    <section className="card">
      <h2 className="setter-card-title">Setter-Status</h2>
      <div className={`setter-switch ${active ? 'is-on' : ''}`}>
        <span className="row" style={{ gap: 8 }}>
          <span className={`status-dot ${active ? 'status-dot--on' : ''}`} aria-hidden /> {active ? 'Aktiv' : overview.globalStatus === 'paused' ? 'Pausiert' : 'Nicht aktiv'}
        </span>
        <Toggle
          checked={active}
          disabled={!canManage || !overview.defaultConfigId || activate.isPending || pause.isPending}
          label={active ? 'Setter global pausieren' : 'Setter global aktivieren'}
          onChange={(v) => (v ? activate.mutate({ configId: overview.defaultConfigId }) : pause.mutate({ configId: overview.defaultConfigId }))}
        />
      </div>
      <ul className="setter-checklist">
        {items.map(([label, ok, icon]) => (
          <li key={label}>
            {icon}
            <span>{label}</span>
            {ok ? <Check size={16} className="setter-ok" aria-label="eingerichtet" /> : <Circle size={14} className="muted" aria-label="nicht eingerichtet" />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function SourcesCard({ overview }: { overview: SetterOverview }) {
  const icon = (s: string) =>
    s === 'meta' ? <Globe size={18} aria-hidden /> : s === 'google' ? <Search size={18} aria-hidden /> : s === 'okun' ? <Link2 size={18} aria-hidden /> : <MessageCircle size={18} aria-hidden />;
  return (
    <section className="card">
      <h2 className="setter-card-title">
        Gesprächsquellen <span className="muted small">(offene Gespräche)</span>
      </h2>
      {overview.sources.length ? (
        <ul className="setter-sources">
          {overview.sources.map((s) => (
            <li key={s.source}>
              {icon(s.source)}
              <span>{SOURCE_LABEL[s.source] ?? s.source}</span>
              <span className="setter-count num">{formatNumber(s.n)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Noch keine Gespräche.</p>
      )}
    </section>
  );
}

function ConfigSummaryCard({ overview }: { overview: SetterOverview }) {
  const base = overview.configs.find((c) => c.campaignId === null);
  const def = overview.publishedDefinition ?? base?.draft;
  if (!def) return null;
  const id = def.identity;
  return (
    <section className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="setter-card-title row" style={{ gap: 8 }}>
          <Sparkles size={18} className="accent" aria-hidden /> KI-Setter Konfiguration
        </h2>
        <Link to="/leads/setter/settings" className="btn btn--outline btn--sm">
          Bearbeiten
        </Link>
      </div>
      <div className="setter-identity">
        <span className="setter-avatar" aria-hidden>
          <Bot size={34} />
        </span>
        <dl>
          <dt>Name</dt>
          <dd>{id.name}</dd>
          <dt>Rolle</dt>
          <dd>{id.role}</dd>
          <dt>Tonalität</dt>
          <dd>
            {id.style} · {id.address === 'sie' ? 'Sie' : 'Du'}
          </dd>
        </dl>
      </div>
      {!overview.publishedDefinition ? <p className="muted small">Entwurf – noch keine Version freigegeben.</p> : null}
    </section>
  );
}

function KnowledgeCard({ overview }: { overview: SetterOverview }) {
  return (
    <section className="card">
      <h2 className="setter-card-title">
        Wissen & Kontext <span className="muted small">(für Antworten)</span>
      </h2>
      <div className="setter-knowledge">
        {overview.knowledge.map((k) => (
          <Link
            key={k.key}
            to="/leads/setter/knowledge"
            className="setter-kchip"
            title={k.ready ? `${k.confirmedEntries} bestätigte Einträge${k.activeOffers ? `, ${k.activeOffers} aktive Angebote` : ''}` : 'Noch kein bestätigter Inhalt'}
          >
            <span>{k.label}</span>
            {k.ready ? <Check size={16} className="setter-ok" aria-label="bestätigt" /> : <Circle size={14} className="muted" aria-label="fehlt" />}
          </Link>
        ))}
      </div>
    </section>
  );
}

function FlowCard({ overview }: { overview: SetterOverview }) {
  const base = overview.configs.find((c) => c.campaignId === null);
  const phases = (overview.publishedDefinition ?? base?.draft)?.phases.filter((p) => p.enabled) ?? [];
  return (
    <section className="card">
      <h2 className="setter-card-title">Gesprächsablauf</h2>
      <ol className="setter-flow">
        {phases.map((p, i) => (
          <li key={p.key}>
            <span className="setter-flow__step" title={p.goal}>
              <span className="setter-flow__icon">{PHASE_ICON[p.key] ?? <Circle size={16} aria-hidden />}</span>
              <span>{p.label}</span>
            </span>
            {i < phases.length - 1 ? <ArrowRight size={14} aria-hidden className="muted" /> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function PerformanceCard({ overview }: { overview: SetterOverview }) {
  const k = overview.kpis;
  const rate = k.settingRate.value;
  const pct = rate === null ? 0 : Math.min(1, rate);
  const r = 46;
  const c = 2 * Math.PI * r;
  return (
    <section className="card">
      <h2 className="setter-card-title">
        Setter-Performance <span className="muted small">({overview.period.days} Tage)</span>
      </h2>
      <div className="setter-perf">
        <figure className="setter-ring" aria-label={`Setting-Rate ${rate === null ? 'nicht berechenbar' : formatPercent(rate * 100)}`}>
          <svg viewBox="0 0 110 110" width="120" height="120" aria-hidden>
            <circle cx="55" cy="55" r={r} stroke="var(--surface-3)" strokeWidth="10" fill="none" />
            <circle cx="55" cy="55" r={r} stroke="var(--success)" strokeWidth="10" fill="none" strokeDasharray={`${c * pct} ${c}`} strokeLinecap="round" transform="rotate(-90 55 55)" />
          </svg>
          <figcaption>
            <strong className="num">{rate === null ? '–' : formatPercent(rate * 100)}</strong>
            <span className="muted small">Setting-Rate</span>
          </figcaption>
        </figure>
        <dl className="setter-perf__list">
          <dt>Bearbeitete Leads</dt>
          <dd className="num">{formatNumber(k.conversations)}</dd>
          <dt title={k.definitions.touchpoints}>Touchpoints</dt>
          <dd className="num">{formatNumber(k.touchpoints)}</dd>
          <dt>Antwortquote</dt>
          <dd className="num">{k.responseRate.value === null ? '–' : `${formatPercent(k.responseRate.value * 100)}`}</dd>
          <dt>Qualifizierte Leads</dt>
          <dd className="num">{formatNumber(k.qualified)}</dd>
          <dt title={k.definitions.hotLeads}>Hot Leads ohne Termin</dt>
          <dd className="num">{formatNumber(k.hotLeads)}</dd>
          <dt>Gebuchte Termine</dt>
          <dd className="num">{formatNumber(k.booked)}</dd>
          <dt title={k.definitions.appointmentRate}>Terminquote (qualifiziert → Termin)</dt>
          <dd className="num">{k.appointmentRate.value === null ? '–' : formatPercent(k.appointmentRate.value * 100)}</dd>
          <dt title={k.definitions.showRate}>Show-Rate</dt>
          <dd className="num">{k.showRate.value === null ? '–' : formatPercent(k.showRate.value * 100)}</dd>
          <dt>No-Shows</dt>
          <dd className="num">{formatNumber(k.noShows)}</dd>
          <dt>Zustellquote</dt>
          <dd className="num">{k.delivery.value === null ? '–' : formatPercent(k.delivery.value * 100)}</dd>
        </dl>
      </div>
      <p className="muted small">
        Setting-Rate = {k.definitions.settingRate}. Kohorte: {k.definitions.cohort}.
      </p>
    </section>
  );
}

function ConversationList({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [source, setSource] = useState('');
  const [unread, setUnread] = useState(false);
  const [human, setHuman] = useState(false);
  const [hot, setHot] = useState(false);
  const [page, setPage] = useState(1);
  const [showFilter, setShowFilter] = useState(false);
  const params = {
    q: q || undefined,
    state: state || undefined,
    source: source || undefined,
    unread: unread ? 'true' : undefined,
    human: human ? 'true' : undefined,
    hot: hot ? 'true' : undefined,
    page,
  };
  const list = useQuery({
    queryKey: ['setter-conversations', params],
    queryFn: () =>
      apiGet<{
        total: number;
        page: number;
        pageSize: number;
        rows: ConversationRow[];
      }>('/api/setter/conversations', params),
    refetchInterval: 8000,
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  return (
    <section className="card setter-list" aria-label="Konversationen">
      <div className="setter-list__head">
        <h2 className="setter-card-title">Konversationen {list.data ? <span className="muted">({formatNumber(list.data.total)})</span> : null}</h2>
        <span className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className={`chip setter-hot-chip ${hot ? 'is-active' : ''}`}
            aria-pressed={hot}
            title="Qualifiziert, aber noch kein Termin – priorisiert nachfassen"
            onClick={() => {
              setHot(!hot);
              setPage(1);
            }}
          >
            <Flame size={14} aria-hidden /> Hot Leads
          </button>
          <button type="button" className={`icon-btn ${showFilter ? 'is-active' : ''}`} aria-label="Filter anzeigen" aria-expanded={showFilter} onClick={() => setShowFilter(!showFilter)}>
            <Filter size={18} />
          </button>
        </span>
      </div>
      <label className="setter-search">
        <Search size={16} aria-hidden />
        <input
          type="search"
          placeholder="Name, Firma, Nummer, Nachricht …"
          aria-label="Konversationen durchsuchen"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </label>
      {showFilter ? (
        <div className="setter-filters">
          <Select
            aria-label="Status"
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Alle Status</option>
            <option value="active">KI aktiv</option>
            <option value="paused">Mensch übernimmt</option>
            <option value="stopped">Gestoppt (Opt-out)</option>
          </Select>
          <Select
            aria-label="Quelle"
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Alle Quellen</option>
            {Object.entries(SOURCE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <label className="row small" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={unread}
              onChange={(e) => {
                setUnread(e.target.checked);
                setPage(1);
              }}
            />{' '}
            Ungelesen
          </label>
          <label className="row small" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={human}
              onChange={(e) => {
                setHuman(e.target.checked);
                setPage(1);
              }}
            />{' '}
            Menschliche Bearbeitung
          </label>
        </div>
      ) : null}
      {!list.data ? (
        <div className="stack" style={{ gap: 8 }}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={64} />
          ))}
        </div>
      ) : !list.data.rows.length ? (
        <EmptyState
          icon={<MessageCircle size={28} />}
          title="Keine Gespräche"
          text={hot ? 'Aktuell keine Hot Leads – qualifizierte Leads ohne Termin erscheinen hier.' : q || state || source || unread || human ? 'Keine Treffer für diese Filter.' : 'Sobald der Setter Leads anschreibt oder Kontakte schreiben, erscheinen die Gespräche hier.'}
        />
      ) : (
        <ul className="setter-convs">
          {list.data.rows.map((r) => (
            <li key={r.id}>
              <button type="button" className={`setter-conv ${selected === r.id ? 'is-selected' : ''}`} onClick={() => onSelect(r.id)} aria-current={selected === r.id ? 'true' : undefined}>
                <span className="setter-conv__avatar" aria-hidden>
                  {initials(r.firstName, r.lastName)}
                  <span className={`setter-conv__state setter-conv__state--${r.aiState}`} />
                </span>
                <span className="setter-conv__main">
                  <span className="setter-conv__top">
                    <strong>{[r.firstName, r.lastName].filter(Boolean).join(' ') || 'Unbekannt'}</strong>
                    <span className="muted small">{r.lastMessageAt ? formatRelative(r.lastMessageAt) : ''}</span>
                  </span>
                  {r.company ? (
                    <span className="muted small row" style={{ gap: 4 }}>
                      <Building2 size={12} aria-hidden /> {r.company}
                    </span>
                  ) : null}
                  <span className="setter-conv__preview">{r.lastMessagePreview || '—'}</span>
                  <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {r.aiState === 'paused' ? <Badge tone="warning">Mensch</Badge> : r.aiState === 'stopped' ? <Badge tone="error">Opt-out</Badge> : null}
                    {r.hotSince ? (
                      <Badge tone="orange">
                        <Flame size={11} aria-hidden /> Hot Lead
                      </Badge>
                    ) : r.qualificationStatus === 'qualified' ? (
                      <Badge tone="success">Qualifiziert</Badge>
                    ) : null}
                    {r.unreadCount ? <Badge tone="orange">{r.unreadCount} neu</Badge> : null}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav className="setter-pager" aria-label="Seiten">
          <button type="button" className="icon-btn" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Vorherige Seite">
            <ChevronLeft size={16} />
          </button>
          <span className="small">
            Seite {page} von {pages}
          </span>
          <button type="button" className="icon-btn" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Nächste Seite">
            <ChevronRight size={16} />
          </button>
        </nav>
      ) : null}
    </section>
  );
}

const FEATURES: [string, string, string][] = [
  ['Automatische Erstansprache', 'nach Lead-Eingang', '/leads/setter/automation'],
  ['Individuelle Gesprächsabläufe', 'Phasen & Regeln', '/leads/setter/automation'],
  ['KI-gestützte Einwandbehandlung', 'freigegebene Antworten', '/leads/setter/knowledge'],
  ['Terminbuchung', 'nur echte freie Termine', '/leads/setter/settings'],
  ['CRM-Integration', 'HubSpot, Pipedrive, OKUN CRM', '/settings/integrations'],
  ['Simulation & Training', 'ohne echte Nachrichten', '/leads/setter/simulation'],
];

export function ConversationsTab({ overview }: { overview: SetterOverview }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('c');
  return (
    <>
      <div className="setter-grid">
        <aside className="setter-col setter-col--left" aria-label="Setup und Status">
          <SetupCard />
          <StatusCard overview={overview} />
          <SourcesCard overview={overview} />
        </aside>
        <ConversationList selected={selected} onSelect={(id) => setParams({ c: id })} />
        <section className={`card setter-chat ${selected ? '' : 'is-empty'}`} aria-label="Chat">
          {selected ? (
            <ChatPanel key={selected} id={selected} overview={overview} />
          ) : (
            <EmptyState icon={<UserRound size={28} />} title="Gespräch auswählen" text="Wähle ein Gespräch aus der Liste, um Verlauf, Lead-Details und Qualifizierung zu sehen." />
          )}
        </section>
        <aside className="setter-col setter-col--right" aria-label="Konfiguration und Kennzahlen">
          <ConfigSummaryCard overview={overview} />
          <KnowledgeCard overview={overview} />
          <FlowCard overview={overview} />
          <PerformanceCard overview={overview} />
        </aside>
      </div>
      <WeakPointsCard overview={overview} />
      <nav className="card setter-features" aria-label="Funktionen des Setters">
        {FEATURES.map(([title, sub, to]) => (
          <Link key={title} to={to} className="setter-feature">
            <strong>{title}</strong>
            <span className="muted small">{sub}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
