/**
 * Integrationscenter (Referenz 11, I01–I40): Kopfzeile mit echten Kennzahlen, Bereiche Integrationen,
 * Daten-Synchronisation, API & Webhooks, Zugriffsrechte, Einstellungen. Bibliothek nach Kategorien mit echten
 * Zuständen (verbunden, verfügbar, gestört, nicht verfügbar), Details je System, Aktivitätsprotokoll.
 * Testverbindungen sind überall gekennzeichnet; Live-Verbindungen nur über offizielle Autorisierung.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Code2,
  Database,
  KeyRound,
  Link2,
  Megaphone,
  MessageCircle,
  PlugZap,
  PlusCircle,
  RefreshCw,
  Rocket,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Table2,
  Users,
  Zap,
} from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, errorMessage, runAction } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, Modal, Notice, Panel, ProgressBar, SandboxBadge, Select, Skeleton, useToast } from '../../components/ui';
import { startConversation } from '../ai/startConversation';
import { FieldMappingModal } from './FieldMappingModal';
import { AccessSection, ageText, HealthBadge, INVALIDATE, RUN_STATUS, SettingsSection, statsText, SyncSection } from './IntegrationSections';
import type { CenterOverview, Connection, IntegrationCategory, IntegrationState, LibraryEntry, LogRow } from './types';

const ApiSettings = lazy(() => import('../settings/ApiSettings'));

const TABS = [
  { key: '', label: 'Integrationen', icon: Link2 },
  { key: 'sync', label: 'Daten-Synchronisation', icon: RefreshCw },
  { key: 'api', label: 'API & Webhooks', icon: Code2 },
  { key: 'access', label: 'Zugriffsrechte', icon: Users },
  { key: 'settings', label: 'Einstellungen', icon: Settings2 },
] as const;

const CATEGORY: Record<IntegrationCategory, { label: string; icon: typeof Megaphone }> = {
  ads: { label: 'Werbeplattformen', icon: Megaphone },
  communication: { label: 'Kommunikation', icon: MessageCircle },
  crm: { label: 'CRM & Vertrieb', icon: Database },
  calendar: { label: 'Kalender & Termine', icon: CalendarDays },
  tracking: { label: 'Tracking & Analyse', icon: BarChart3 },
  automation: { label: 'Automatisierung & Daten', icon: Zap },
};
const STATE: Record<IntegrationState, { label: string; tone: 'success' | 'error' | 'neutral' | 'info' }> = {
  connected: { label: 'Verbunden', tone: 'success' },
  disturbed: { label: 'Gestört', tone: 'error' },
  available: { label: 'Verfügbar', tone: 'info' },
  unavailable: { label: 'Nicht verfügbar', tone: 'neutral' },
};
const ACTION_LABEL: Record<string, string> = { connect: 'Verbunden', disconnect: 'Getrennt', test: 'Test', sync: 'Synchronisierung', 'crm.syncLead': 'CRM-Übertragung', mapping: 'Feldzuordnung', usage: 'Nutzung', auth: 'Autorisierung', connect_start: 'Anmeldung gestartet', select_resource: 'Auswahl', deauthorize: 'Beim Anbieter entfernt', data_deletion: 'Datenlöschung' };

function providerIcon(e: LibraryEntry) {
  if (e.provider === 'custom_api') return Code2;
  return CATEGORY[e.category].icon;
}

export function useCanManageIntegrations() {
  const { role } = useSession();
  return role === 'owner' || role === 'admin';
}

export default function IntegrationsCenterPage() {
  const { tab = '' } = useParams();
  const canManage = useCanManageIntegrations();
  const q = useQuery({
    queryKey: ['integration-center'],
    queryFn: () => apiGet<CenterOverview>('/api/integrations/center'),
    // Laufende Synchronisierungen zeitnah nachladen, sonst alle 30 s
    refetchInterval: (query) => (query.state.data?.library.some((l) => l.connections.some((c) => c.health.lastRun?.status === 'running')) ? 2500 : 30_000),
  });
  const logs = useQuery({ queryKey: ['integration-logs'], queryFn: () => apiGet<LogRow[]>('/api/integrations/logs') });
  const [logOpen, setLogOpen] = useState(false);
  if (!TABS.some((t) => t.key === tab)) return <Navigate to="/settings/integrations" replace />;
  const d = q.data;
  return (
    <div className="page cp ic">
      <nav className="breadcrumb small" aria-label="Brotkrumen">
        <Link to="/settings/account">
          <ArrowLeft size={14} aria-hidden /> Einstellungen
        </Link>
        <ChevronRight size={14} aria-hidden />
        <span aria-current="page">Integrationscenter</span>
      </nav>
      <div className="page-header cp-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Link2 size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>Integrationscenter</h1>
            <p>Verbinde alle Systeme zentral – über offizielle Autorisierung, verschlüsselt gespeichert.</p>
          </div>
        </div>
        <section className="card cp-kpis" aria-label="Kennzahlen des Integrationscenters">
          {!d ? (
            <Skeleton height={48} />
          ) : (
            <>
              <div className="cp-kpi" title="Aktive Verbindungen (inkl. Testverbindungen)">
                <CheckCircle2 size={26} aria-hidden className="cp-kpi__icon cp-kpi__icon--ok" />
                <span className="cp-kpi__value num">{d.kpis.connected}</span>
                <span className="cp-kpi__label">Verbundene Systeme</span>
              </div>
              <div className="cp-kpi" title="Verbundene oder in dieser Umgebung verfügbare Integrationen">
                <PlugZap size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value num">{d.kpis.available}</span>
                <span className="cp-kpi__label">Verfügbare Integrationen</span>
              </div>
              <div className="cp-kpi" title="Anteil der Verbindungen ohne Fehler, abgelaufene Rechte oder veraltete Daten">
                <RefreshCw size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value num">{d.kpis.syncHealthPercent === null ? '–' : `${d.kpis.syncHealthPercent} %`}</span>
                <span className="cp-kpi__label">Sync-Status</span>
              </div>
              <div className="cp-kpi" title="Zugangsdaten werden AES-256-GCM-verschlüsselt gespeichert und nie angezeigt">
                <ShieldCheck size={26} aria-hidden className="cp-kpi__icon" />
                <span className="cp-kpi__value ic-kpi-text">Verschlüsselt</span>
                <span className="cp-kpi__label">Zugangsdaten</span>
              </div>
              <Button variant="primary" pill className="cp-kpis__btn" icon={<Activity size={16} />} onClick={() => setLogOpen(true)}>
                Verbindungsprotokoll <ChevronRight size={16} aria-hidden />
              </Button>
            </>
          )}
        </section>
      </div>
      <nav className="cp-tabs" aria-label="Bereiche des Integrationscenters">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <Link key={t.key} to={`/settings/integrations${t.key ? `/${t.key}` : ''}`} className="cp-tab" aria-current={tab === t.key ? 'page' : undefined}>
              <Icon size={20} aria-hidden /> {t.label}
            </Link>
          );
        })}
      </nav>
      {!d ? (
        <Skeleton height={480} />
      ) : tab === '' ? (
        <Overview d={d} logs={logs.data ?? []} canManage={canManage} onOpenLog={() => setLogOpen(true)} />
      ) : tab === 'sync' ? (
        <SyncSection d={d} canManage={canManage} />
      ) : tab === 'api' ? (
        canManage ? (
          <Suspense fallback={<Skeleton height={320} />}>
            <ApiSettings />
          </Suspense>
        ) : (
          <Notice tone="info">API-Schlüssel und Webhooks verwalten Inhaber:innen und Admins.</Notice>
        )
      ) : tab === 'access' ? (
        <AccessSection d={d} canManage={canManage} />
      ) : (
        <SettingsSection key={d.settings.updatedAt ?? 'default'} d={d} canManage={canManage} />
      )}
      <Modal open={logOpen} onClose={() => setLogOpen(false)} wide title="Verbindungsprotokoll">
        <LogTable rows={logs.data ?? []} library={d?.library ?? []} />
      </Modal>
    </div>
  );
}

function LogTable({ rows, library }: { rows: LogRow[]; library: LibraryEntry[] }) {
  if (!rows.length) return <p className="muted">Noch keine Einträge.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Zeitpunkt</th>
            <th scope="col">Quelle</th>
            <th scope="col">Aktion</th>
            <th scope="col">Details</th>
            <th scope="col">Auslöser</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 100).map((l) => (
            <tr key={l.id}>
              <td className="small">{formatDateTimeDe(l.createdAt)}</td>
              <td className="small">{library.find((x) => x.provider === l.provider)?.name ?? l.provider}</td>
              <td>
                <Badge tone={l.status === 'success' ? 'success' : l.status === 'failure' ? 'error' : 'neutral'}>{ACTION_LABEL[l.action] ?? l.action}</Badge>
              </td>
              <td className="small">{l.message}</td>
              <td className="muted small">{l.actorType === 'ai' ? 'Growth AI' : l.actorType === 'system' ? 'System' : 'Nutzer'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Filter = 'all' | 'connected' | 'available';

function Overview({ d, logs, canManage, onOpenLog }: { d: CenterOverview; logs: LogRow[]; canManage: boolean; onOpenLog: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const sync = useActionMutation<{ connectionId: string | null }>('integration.syncNow', { invalidate: INVALIDATE });
  const selectedProvider = params.get('provider') ?? d.library.find((l) => l.state === 'connected' && l.core)?.provider ?? d.library.find((l) => l.state === 'connected')?.provider ?? d.library[0]?.provider;
  const selected = d.library.find((l) => l.provider === selectedProvider) ?? null;
  const list = useMemo(
    () =>
      d.library.filter(
        (e) =>
          (filter === 'all' || (filter === 'connected' ? e.state === 'connected' || e.state === 'disturbed' : e.state === 'available')) &&
          (!search || `${e.name} ${e.description} ${CATEGORY[e.category].label}`.toLowerCase().includes(search.toLowerCase())),
      ),
    [d, filter, search],
  );
  const counts = { all: d.library.length, connected: d.library.filter((e) => e.state === 'connected' || e.state === 'disturbed').length, available: d.library.filter((e) => e.state === 'available').length };
  const ask = async (message: string) => {
    setBusy('ai');
    try {
      const id = await startConversation({ contextType: 'integrations', focus: 'integrations', message });
      navigate(`/ai/${id}`);
    } finally {
      setBusy(null);
    }
  };
  const testAll = async () => {
    setBusy('test');
    let ok = 0;
    let problems = 0;
    for (const c of d.library.flatMap((l) => l.connections).filter((c) => c.status === 'connected' || c.status === 'expired' || c.status === 'error')) {
      try {
        const r = await runAction<{ ok: boolean }>('integration.test', { connectionId: c.id });
        if (r.data.ok) ok++;
        else problems++;
      } catch (err) {
        problems++;
        toast.push({ tone: 'error', title: 'Test fehlgeschlagen', text: errorMessage(err) });
      }
    }
    setBusy(null);
    toast.push({ tone: problems ? 'error' : 'success', title: `${ok} Verbindung(en) in Ordnung${problems ? `, ${problems} mit Problemen` : ''}` });
    for (const k of INVALIDATE) await qc.invalidateQueries({ queryKey: k });
  };
  const [mobileDetail, setMobileDetail] = useState(false);
  const select = (provider: string) => {
    const n = new URLSearchParams(params);
    n.set('provider', provider);
    setParams(n, { replace: true });
    if (window.matchMedia('(max-width: 960px)').matches) setMobileDetail(true);
  };
  const categories = Object.keys(CATEGORY) as IntegrationCategory[];
  return (
    <>
      <ConnectResult library={d.library} />
      <div className="cp-grid ic-grid">
        <div className="stack cp-col" style={{ gap: 16 }}>
          <Card glow>
            <h2 className="cp-card-title">
              <Sparkles size={22} aria-hidden className="cp-accent" /> Growth AI – Setup-Assistent
            </h2>
            <p className="small" style={{ margin: '0 0 12px' }}>
              Ich zeige dir, welche Systeme für deine Ziele nötig sind, und führe dich durch die offizielle Autorisierung. Zustimmungen beim Anbieter erteilst du selbst – nach Passwörtern frage ich nie.
            </p>
            <Button variant="primary" block icon={<Sparkles size={16} />} loading={busy === 'ai'} onClick={() => void ask('Hilf mir, die nötigen Integrationen einzurichten, und prüfe, ob etwas fehlt oder gestört ist.')}>
              Integrationen einrichten
            </Button>
          </Card>
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title">Einrichtungsfortschritt</h2>
              <strong className="num">{d.setup.percent} %</strong>
            </div>
            <ProgressBar value={d.setup.percent} label="Einrichtungsfortschritt (Pflichtschritte)" tone={d.setup.percent === 100 ? 'success' : undefined} />
            <ul className="cp-checklist">
              {d.setup.steps.map((s) => (
                <li key={s.key}>
                  {s.done ? <Check size={14} aria-hidden className="cp-check" /> : <CircleDashed size={14} aria-hidden className="cp-check cp-check--open" />}
                  <span>{s.label}</span>
                  <span className="muted small">{s.required ? 'Pflicht' : s.unavailable ? 'noch nicht verfügbar' : 'optional'}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <h2 className="cp-card-title">
              <Zap size={20} aria-hidden className="cp-accent" /> Schnellaktionen
            </h2>
            <div className="cp-quick">
              <button type="button" className="cp-quick__item" onClick={() => setFilter('available')}>
                <PlusCircle size={18} aria-hidden /> Neues System verbinden <ArrowRight size={16} aria-hidden />
              </button>
              <button type="button" className="cp-quick__item" disabled={!canManage || busy === 'test'} onClick={() => void testAll()}>
                <Activity size={18} aria-hidden /> {busy === 'test' ? 'Verbindungen werden getestet …' : 'Verbindungen testen'} <ArrowRight size={16} aria-hidden />
              </button>
              <button type="button" className="cp-quick__item" disabled={!canManage || sync.isPending} onClick={() => sync.mutate({ connectionId: null }, { onSuccess: () => navigate('/settings/integrations/sync') })}>
                <RefreshCw size={18} aria-hidden /> Synchronisation jetzt starten <ArrowRight size={16} aria-hidden />
              </button>
              <button type="button" className="cp-quick__item" onClick={() => setGuide(true)}>
                <BookOpen size={18} aria-hidden /> Integrationsanleitung <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          </Card>
        </div>

        <div className="stack cp-col" style={{ gap: 12 }}>
          <Card className="ic-library">
            <div className="ic-library__head">
              <h2 className="cp-card-title" style={{ margin: 0 }}>
                <Table2 size={20} aria-hidden className="cp-accent" /> Verfügbare Integrationen
              </h2>
              <div className="ic-filters" role="group" aria-label="Integrationen filtern">
                {(['all', 'connected', 'available'] as Filter[]).map((f) => (
                  <button key={f} type="button" className="ic-chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f === 'all' ? 'Alle' : f === 'connected' ? 'Verbunden' : 'Verfügbar'} ({counts[f]})
                  </button>
                ))}
                <span className="cp-search ic-search">
                  <Search size={16} aria-hidden />
                  <input type="search" aria-label="Integration suchen" placeholder="Integration suchen …" value={search} onChange={(e) => setSearch(e.target.value)} />
                </span>
              </div>
            </div>
            {d.sandboxConnectionsEnabled ? (
              <p className="muted small" style={{ margin: '8px 0 0' }}>
                <SandboxBadge label="Testmodus" /> Testverbindungen prüfen Abläufe ohne echte Konten – keine Veröffentlichung, keine Nachrichten, keine Kosten.
              </p>
            ) : null}
            <div className="ic-cats">
              {categories.map((cat) => {
                const items = list.filter((e) => e.category === cat);
                if (!items.length) return null;
                const CatIcon = CATEGORY[cat].icon;
                return (
                  <section key={cat} className="ic-cat" aria-label={CATEGORY[cat].label}>
                    <h3 className="ic-cat__title">
                      <CatIcon size={18} aria-hidden className="cp-accent" /> {CATEGORY[cat].label} ({items.length})
                    </h3>
                    <div className="ic-cards">
                      {items.map((e) => {
                        const Icon = providerIcon(e);
                        return (
                          <button key={e.provider} type="button" className="ic-card" data-state={e.state} aria-pressed={selected?.provider === e.provider} onClick={() => select(e.provider)}>
                            <Icon size={26} aria-hidden className="ic-card__icon" />
                            <span className="ic-card__text">
                              <strong>{e.name}</strong>
                              <span className="small muted">{e.description}</span>
                            </span>
                            <span className="ic-card__badges">
                              <Badge tone={STATE[e.state].tone}>
                                {e.state === 'connected' ? <Check size={12} aria-hidden /> : null} {STATE[e.state].label}
                              </Badge>
                              {e.connections.some((c) => c.mode === 'sandbox') ? <SandboxBadge label="Test" /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
              {!list.length ? <p className="muted">Keine Integration gefunden.</p> : null}
            </div>
          </Card>
        </div>

        <div className="stack cp-col" style={{ gap: 16 }}>
          {selected ? <DetailCard entry={selected} canManage={canManage} mobileOpen={mobileDetail} onMobileOpenChange={setMobileDetail} /> : null}
          <Card>
            <div className="row row--between">
              <h2 className="cp-card-title" style={{ margin: 0 }}>
                <Activity size={20} aria-hidden className="cp-accent" /> Aktivitätsprotokoll
              </h2>
              <button type="button" className="link-btn small" onClick={onOpenLog}>
                Alle anzeigen <ChevronRight size={14} aria-hidden />
              </button>
            </div>
            {!logs.length ? (
              <p className="muted small">Noch keine Aktivitäten.</p>
            ) : (
              <ul className="ic-activity">
                {logs.slice(0, 6).map((l) => (
                  <li key={l.id}>
                    {l.status === 'failure' ? <AlertTriangle size={16} aria-hidden className="text-error" /> : <CheckCircle2 size={16} aria-hidden className="ic-ok" />}
                    <span className="small">
                      {d.library.find((x) => x.provider === l.provider)?.name ?? l.provider} – {l.message}
                    </span>
                    <span className="muted small">{ageText(l.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <section className="card cp-strip" aria-label="Eigenschaften des Integrationscenters">
        <span className="cp-strip__item">
          <ShieldCheck size={22} aria-hidden /> Zugangsdaten verschlüsselt
        </span>
        <span className="cp-strip__item">
          <RefreshCw size={22} aria-hidden /> Automatische Daten-Synchronisation
        </span>
        <span className="cp-strip__item">
          <Database size={22} aria-hidden /> Gemeinsame Datenbasis für alle KI-Funktionen
        </span>
        <span className="cp-strip__item">
          <Rocket size={22} aria-hidden /> Einrichtung ohne Entwickler
        </span>
        <span className="cp-strip__item">
          <KeyRound size={22} aria-hidden /> Erweiterbar über API & Webhooks
        </span>
        <Button variant="primary" pill icon={<Sparkles size={16} />} loading={busy === 'ai'} onClick={() => void ask('Prüfe meine Integrationen auf fehlende Verbindungen, Datenlücken und Fehler und schlage konkrete Verbesserungen vor.')}>
          Mit Growth AI Integration optimieren <ArrowRight size={16} aria-hidden />
        </Button>
      </section>
      <Modal open={guide} onClose={() => setGuide(false)} title="Integrationsanleitung">
        <ol className="ic-guide">
          <li>
            <strong>Werbekonten verbinden (Pflicht):</strong> Meta und/oder Google über die offizielle Anmeldung autorisieren, Werbekonto, Seite bzw. Kundenkonto auswählen. Ohne Live-Zugang kannst du alles mit einer
            Testverbindung prüfen.
          </li>
          <li>
            <strong>WhatsApp Business (optional):</strong> Cloud API per Embedded Signup verbinden – Voraussetzung für den KI-Setter (nur mit Opt-in und genehmigten Vorlagen).
          </li>
          <li>
            <strong>CRM (optional):</strong> verbinden, Feldzuordnung und Statusmapping festlegen (Daten-Synchronisation › Feldzuordnung), dann synchronisieren.
          </li>
          <li>
            <strong>Kalender (optional):</strong> für Terminbuchungen des Setters – gebucht wird nur in tatsächlich freien Zeiten.
          </li>
          <li>
            <strong>Make, Zapier oder eigene Systeme:</strong> unter „API & Webhooks“ einen Webhook mit den gewünschten Ereignissen anlegen bzw. einen API-Schlüssel mit passenden Rechten erstellen.
          </li>
        </ol>
        <p className="muted small">Trennen stoppt keine bereits laufenden Anzeigen beim Anbieter – sie werden weiter angezeigt und müssen ggf. dort pausiert werden.</p>
      </Modal>
    </>
  );
}

function DetailCard({ entry, canManage, mobileOpen, onMobileOpenChange }: { entry: LibraryEntry; canManage: boolean; mobileOpen: boolean; onMobileOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const inv = { invalidate: INVALIDATE };
  const connect = useActionMutation<{ provider: string }>('integration.connectSandbox', inv);
  // Weiterleitung zur offiziellen Anmeldung beim Anbieter; die Rückleitung schließt die Verbindung ab
  const live = useActionMutation<{ provider: string }, { url: string }>('integration.startLiveConnect', { ...inv, successToast: false, onSuccess: (r) => window.location.assign(r.data.url) });
  const test = useActionMutation<{ connectionId: string }>('integration.test', inv);
  const sync = useActionMutation<{ connectionId: string | null }>('integration.syncNow', inv);
  const disconnect = useActionMutation<{ connectionId: string; confirm: true }>('integration.disconnect', inv);
  const [confirmDisconnect, setConfirmDisconnect] = useState<Connection | null>(null);
  const [mapping, setMapping] = useState<string | null>(null);
  const Icon = providerIcon(entry);
  const body = (
    <div className="stack" style={{ gap: 12 }}>
      <div className="ic-detail__head">
        <Icon size={34} aria-hidden className="ic-card__icon" />
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h2 className="cp-card-title" style={{ margin: 0 }}>
              {entry.name}
            </h2>
            <Badge tone={STATE[entry.state].tone}>{STATE[entry.state].label}</Badge>
          </div>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            {entry.description}
          </p>
        </div>
      </div>
      {entry.connections.map((c) => (
        <div key={c.id} className="ic-conn">
          <dl className="cp-facts">
            <dt>Verbundenes Konto</dt>
            <dd>
              {c.accountLabel || '–'} {c.mode === 'sandbox' ? <SandboxBadge label="Testmodus" /> : <Badge tone="info">Live</Badge>}
            </dd>
            <dt>Verbunden seit</dt>
            <dd>{c.connectedAt ? formatDateTimeDe(c.connectedAt) : '–'}</dd>
            <dt>Letzte Synchronisation</dt>
            <dd>
              {c.lastSuccessAt ? formatDateTimeDe(c.lastSuccessAt) : 'noch keine'} <span className="muted small">({ageText(c.lastSuccessAt)})</span>
            </dd>
            <dt>Zustand</dt>
            <dd>
              <HealthBadge level={c.health.level} />
            </dd>
            {entry.syncScope.length ? (
              <>
                <dt>Synchronisierte Daten</dt>
                <dd>
                  <ul className="ic-scope">
                    {entry.syncScope.map((s) => (
                      <li key={s}>
                        <CheckCircle2 size={14} aria-hidden className="ic-ok" /> {s}
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            {c.health.lastRun ? (
              <>
                <dt>Letzter Lauf</dt>
                <dd className="small">
                  <Badge tone={RUN_STATUS[c.health.lastRun.status]![1]}>{RUN_STATUS[c.health.lastRun.status]![0]}</Badge> {statsText(c.health.lastRun.stats)}
                </dd>
              </>
            ) : null}
          </dl>
          {c.health.issues.filter((i) => i.level !== 'info').map((i) => (
            <Notice key={i.code} tone={i.level === 'error' ? 'error' : 'warning'} title={i.message}>
              {i.solution}
              {c.health.affects.length ? <span style={{ display: 'block' }}>Betroffen: {c.health.affects.join(', ')}.</span> : null}
            </Notice>
          ))}
          {c.resources.length && (entry.category === 'ads' || entry.category === 'calendar') ? <ResourcePicker connection={c} canManage={canManage} /> : null}
          {c.health.campaigns.length ? (
            <p className="small muted" style={{ margin: 0 }}>
              Kampagnen über diese Verbindung: {c.health.campaigns.map((x) => x.name).join(', ')}
            </p>
          ) : null}
          {canManage ? (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {c.status === 'connected' && ['ads', 'crm', 'communication', 'calendar'].includes(entry.category) ? (
                <Button size="sm" icon={<RefreshCw size={14} />} loading={sync.isPending} onClick={() => sync.mutate({ connectionId: c.id })}>
                  Synchronisation starten
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" icon={<Activity size={14} />} loading={test.isPending} onClick={() => test.mutate({ connectionId: c.id })}>
                Testen
              </Button>
              {c.mode === 'live' && entry.liveAvailable ? (
                <Button size="sm" variant="ghost" icon={<PlugZap size={14} />} loading={live.isPending} onClick={() => live.mutate({ provider: entry.provider })}>
                  Erneut anmelden
                </Button>
              ) : null}
              {entry.category === 'crm' ? (
                <Button size="sm" variant="ghost" icon={<Table2 size={14} />} onClick={() => setMapping(c.id)}>
                  Feldzuordnung
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" icon={<Settings2 size={14} />} onClick={() => navigate('/settings/integrations/access')}>
                Rechte
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(c)}>
                Trennen
              </Button>
            </div>
          ) : null}
        </div>
      ))}
      {canManage && entry.connectVia === 'webhooks' ? (
        <div className="stack" style={{ gap: 8 }}>
          <p className="small" style={{ margin: 0 }}>
            {entry.name} wird über signierte Webhooks und die REST-API angebunden – ohne Zugangsdaten bei OKUN Growth.
          </p>
          <Button variant="primary" icon={<KeyRound size={16} />} onClick={() => navigate('/settings/integrations/api')}>
            Über API & Webhooks verbinden
          </Button>
        </div>
      ) : canManage && !entry.connections.some((c) => c.status === 'connected') ? (
        <div className="stack" style={{ gap: 8 }}>
          <Button variant="primary" icon={<PlugZap size={16} />} disabled={!entry.liveAvailable} loading={live.isPending} onClick={() => live.mutate({ provider: entry.provider })}>
            Mit {entry.name} verbinden
          </Button>
          {!entry.liveAvailable ? <p className="muted small">Live-Anbindung noch nicht freigeschaltet. Benötigt: {entry.requirement}.</p> : null}
          {live.isError ? <Notice tone="error">{errorMessage(live.error)}</Notice> : null}
          {entry.sandboxAvailable && !entry.connections.some((c) => c.mode === 'sandbox') ? (
            <Button loading={connect.isPending} onClick={() => connect.mutate({ provider: entry.provider })}>
              Testverbindung herstellen
            </Button>
          ) : null}
        </div>
      ) : !canManage ? (
        <p className="muted small">Verbindungen verwalten Inhaber:innen und Admins.</p>
      ) : null}
      <p className="muted small" style={{ margin: 0 }}>
        Zugangsdaten werden verschlüsselt gespeichert und nie angezeigt oder an Growth AI weitergegeben.
      </p>
    </div>
  );
  return (
    <>
      <Card className="ic-detail">{body}</Card>
      <button type="button" className="ic-detail__mobile btn btn--outline" onClick={() => onMobileOpenChange(true)}>
        Details zu {entry.name}
      </button>
      <Panel open={mobileOpen} onClose={() => onMobileOpenChange(false)} title={entry.name}>
        {body}
      </Panel>
      <Modal
        open={confirmDisconnect !== null}
        onClose={() => setConfirmDisconnect(null)}
        title="Verbindung trennen?"
        footer={
          <>
            <Button onClick={() => setConfirmDisconnect(null)}>Abbrechen</Button>
            <Button variant="danger" loading={disconnect.isPending} onClick={() => confirmDisconnect && disconnect.mutate({ connectionId: confirmDisconnect.id, confirm: true }, { onSuccess: () => setConfirmDisconnect(null) })}>
              Trennen
            </Button>
          </>
        }
      >
        <p>Über diese Verbindung sind danach keine neuen Aktionen mehr möglich. Bereits laufende Anzeigen beim Anbieter werden dadurch nicht automatisch gestoppt.</p>
        {confirmDisconnect?.health.campaigns.length ? (
          <Notice tone="warning" title="Betroffene Kampagnen">
            {confirmDisconnect.health.campaigns.map((c) => `${c.name} (${c.status})`).join(', ')}
          </Notice>
        ) : null}
      </Modal>
      {mapping ? <FieldMappingModal connectionId={mapping} title={entry.name} canEdit={canManage} onClose={() => setMapping(null)} /> : null}
    </>
  );
}

const RESOURCE_LABEL: Record<string, string> = { meta_ad_account: 'Werbekonto', meta_page: 'Facebook-Seite', instagram_account: 'Instagram-Konto', google_customer: 'Google-Ads-Konto', calendar: 'Kalender' };
/** Wofür die Auswahl gilt */
const RESOURCE_USE: Record<string, string> = { calendar: 'für Terminbuchungen des KI-Setters' };
const PAYMENT_LABEL: Record<string, [string, 'success' | 'error' | 'neutral']> = { ok: ['Zahlung ok', 'success'], failed: ['Zahlungsproblem', 'error'], missing: ['Keine Zahlungsmethode', 'error'], unknown: ['Zahlung unbekannt', 'neutral'] };

/** Auswahl, welches Werbekonto, welche Seite bzw. welches Instagram-Konto neue Kampagnen nutzen (I02, I04) */
function ResourcePicker({ connection, canManage }: { connection: Connection; canManage: boolean }) {
  const choose = useActionMutation<{ resourceId: string }>('integration.selectResource', { invalidate: INVALIDATE });
  const types = [...new Set(connection.resources.map((r) => r.type))].filter((t) => RESOURCE_LABEL[t]);
  return (
    <div className="stack" style={{ gap: 8 }}>
      {types.map((type) => {
        const list = connection.resources.filter((r) => r.type === type);
        const current = list.find((r) => r.selected) ?? list[0]!;
        return (
          <div key={type} className="stack" style={{ gap: 4 }}>
            <label className="small" htmlFor={`res-${connection.id}-${type}`}>
              <strong>{RESOURCE_LABEL[type]}</strong> {list.length > 1 ? <span className="muted">· {RESOURCE_USE[type] ?? 'für neue Kampagnen'}</span> : null}
            </label>
            {list.length > 1 && canManage ? (
              <Select id={`res-${connection.id}-${type}`} value={current.id} disabled={choose.isPending} onChange={(e) => choose.mutate({ resourceId: e.target.value })}>
                {list.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.currency ? ` (${r.currency})` : ''}
                    {r.permissionsOk ? '' : ' – Rechte fehlen'}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="small">{current.name}{current.currency ? ` (${current.currency})` : ''}</span>
            )}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {type === 'meta_ad_account' || type === 'google_customer' ? <Badge tone={PAYMENT_LABEL[current.paymentStatus]?.[1] ?? 'neutral'}>{PAYMENT_LABEL[current.paymentStatus]?.[0] ?? current.paymentStatus}</Badge> : null}
              <Badge tone={current.permissionsOk ? 'success' : 'error'}>{current.permissionsOk ? 'Rechte ok' : 'Rechte fehlen'}</Badge>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const CONNECT_REASON: Record<string, string> = {
  state: 'Die Anmeldung ist abgelaufen oder ungültig. Bitte starte die Verbindung erneut.',
  session: 'Die Rückmeldung gehört nicht zu deiner aktuellen Sitzung bzw. deinem aktuellen Unternehmen. Bitte starte die Verbindung erneut.',
  code: 'Der Anbieter hat keinen Anmeldecode zurückgegeben.',
  not_configured: 'Die Live-Anbindung ist in dieser Umgebung nicht eingerichtet.',
  forbidden: 'Dir fehlt die Berechtigung, Integrationen zu verwalten.',
  token_invalid: 'Der Anmeldecode war ungültig oder abgelaufen. Bitte starte die Verbindung erneut.',
  permission: 'Bei der Anmeldung wurden nicht alle nötigen Berechtigungen erteilt.',
  no_waba: 'In der Anmeldung wurde kein WhatsApp-Business-Konto freigegeben. Bitte erneut verbinden und ein Konto auswählen.',
  waba_mismatch: 'Das gemeldete WhatsApp-Business-Konto passte nicht zur Anmeldung. Bitte erneut verbinden.',
  phone_mismatch: 'Die gemeldete Rufnummer passte nicht zum WhatsApp-Business-Konto. Bitte erneut verbinden.',
  graph_100: 'Der Anmeldecode war ungültig oder abgelaufen (gültig 5 Minuten). Bitte starte die Verbindung erneut.',
  refresh_token_missing: 'Google hat keinen dauerhaften Zugriff erteilt. Bitte erneut verbinden und den Zugriff bestätigen.',
  no_calendar: 'In diesem Konto gibt es keinen Kalender, in den Termine eingetragen werden dürfen.',
};

/** Ergebnis der Rückleitung vom Anbieter (?connect=ok|failed|cancelled) */
function ConnectResult({ library }: { library: LibraryEntry[] }) {
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState<{ result: string; reason: string | null; provider: string | null } | null>(null);
  useEffect(() => {
    const result = params.get('connect');
    if (!result) return;
    setShown({ result, reason: params.get('reason'), provider: params.get('provider') });
    const n = new URLSearchParams(params);
    n.delete('connect');
    n.delete('reason');
    setParams(n, { replace: true });
  }, [params, setParams]);
  if (!shown) return null;
  const name = library.find((l) => l.provider === shown.provider)?.name ?? 'Der Anbieter';
  const close = (
    <Button size="sm" variant="ghost" onClick={() => setShown(null)}>
      Schließen
    </Button>
  );
  if (shown.result === 'ok') {
    return (
      <Notice tone="info" title={`${name} ist verbunden`}>
        {shown.provider === 'whatsapp'
          ? 'WhatsApp-Business-Konto und Rufnummer wurden übernommen; der KI-Setter sendet ab jetzt über diese Nummer, sobald er aktiv ist. Reiche deine Vorlagen zur Prüfung bei Meta ein. Hinweise stehen im Aktivitätsprotokoll.'
          : shown.provider === 'google_calendar' || shown.provider === 'microsoft_calendar'
            ? 'Deine Kalender wurden übernommen. Prüfe in den Details, in welchen Kalender Termine eingetragen werden, und wähle ihn im KI-Setter unter Einstellungen → Terminbuchung aus.'
            : 'Werbekonten und Seiten wurden übernommen. Prüfe in den Details, welches Konto und welche Seite neue Kampagnen nutzen. Hinweise zur Verbindung stehen im Aktivitätsprotokoll.'}{' '}
        {close}
      </Notice>
    );
  }
  if (shown.result === 'cancelled') {
    return (
      <Notice tone="warning" title="Anmeldung abgebrochen">
        Die Anmeldung bei {name} wurde abgebrochen – es wurde nichts verbunden. {close}
      </Notice>
    );
  }
  return (
    <Notice tone="error" title={`Verbindung mit ${name} fehlgeschlagen`}>
      {(shown.reason && CONNECT_REASON[shown.reason]) ?? 'Der Anbieter hat die Verbindung abgelehnt oder war nicht erreichbar. Details stehen im Aktivitätsprotokoll.'} {close}
    </Notice>
  );
}
