/**
 * Superadmin-Bereiche: Übersicht (SA01/07/08/26/34), Kunden (SA09–SA14), Abrechnung (SA17–SA20),
 * KI & Kosten (SA22/SA24), System (SA25–SA28/SA40), Feature-Management (SA29), Support (SA15), Audit (SA38).
 * Alle Werte stammen aus der Datenbank – leere Bereiche werden als leer angezeigt, nie mit Beispielwerten.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Bot, Building2, CheckCircle2, FileClock, Flag, LifeBuoy, OctagonX, Play, Receipt, RotateCcw, Search, ServerCog, ShieldAlert, ShieldCheck, Users, XCircle } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, apiPost, errorMessage } from '../../app/api';
import { Badge, Button, EmptyState, ErrorState, Field, Input, Modal, Notice, Select, Skeleton, Textarea, useToast } from '../../components/ui';
import { eur, hasRole, usd, useStaff } from './AdminApp';
import { CreateCustomerButton, SupportSessionsPanel, TenantSupportCard } from './AdminSupportPages';
import { ClosureQueueNotice, TenantClosureCard } from './AdminClosure';
import { TenantOnboardingCard } from './AdminOnboarding';
import { EmergencyPauseButton, EmergencyStopsCard } from './AdminEmergency';

export function useAdmin<T>(key: unknown[], path: string, params?: Record<string, string | number | undefined>, opts: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: ['admin', ...key], queryFn: () => apiGet<T>(path, params), enabled: opts.enabled ?? true });
}

export function useAdminPost<TBody>(path: string | ((b: TBody) => string), invalidate: unknown[][], success: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: TBody) => apiPost(typeof path === 'function' ? path(body) : path, body),
    onSuccess: async () => {
      for (const k of invalidate) await qc.invalidateQueries({ queryKey: ['admin', ...k] });
      toast.push({ tone: 'success', title: success });
    },
    onError: (err) => toast.push({ tone: 'error', title: 'Nicht ausgeführt', text: errorMessage(err) }),
  });
}

export function PageHead({ icon, title, subtitle, actions }: { icon: React.ReactNode; title: string; subtitle: string; actions?: React.ReactNode }) {
  return (
    <header className="admin-head">
      <span className="icon-tile" aria-hidden>
        {icon}
      </span>
      <div>
        <h1>{title}</h1>
        <p className="muted">{subtitle}</p>
      </div>
      {actions ? <div className="admin-head__actions">{actions}</div> : null}
    </header>
  );
}

const Loading = () => <Skeleton height={240} />;

// ---------------------------------------------------------------- Übersicht

interface Overview {
  generatedAt: string;
  revenueByMonth: { month: string; subscriptionCents: number; performanceCents: number; creditsCents: number }[];
  tenants: { total: number; active: number; suspended: number; cancelled: number; new30: number };
  users: { active30: number; total: number };
  campaigns: { live: number; sandbox: number };
  leadsMtd: number;
  revenueMtd: { subscriptionNet: number; performanceNet: number; creditsNet: number; paidNet: number; performanceBillableUninvoiced: { count: number; cents: number } };
  customersByTariff: { subscription: number; performance: number };
  aiCostsMtd: { usd: number; unknownCostEvents: number; byTask: { task: string; usd: number }[] };
  platform: PlatformStatus;
  onboardingFunnel: { periodDays: number; definition: string; steps: { key: string; label: string; n: number }[] };
  alerts: { key: string; label: string; count: number; severity: 'warning' | 'error'; link: string }[];
  activity: { id: number; action: string; actorType: string; createdAt: string; tenantName: string | null; targetType: string | null }[];
}

interface PlatformStatus {
  database: { ok: boolean; ms: number };
  jobs: { queued: number; running: number; dead: number; failed24h: number; oldestQueuedAt: string | null; globalStop: boolean };
  webhooks: { lastReceivedAt: string | null; failed24h: number };
  adapters: Record<string, string>;
}

const STATUS_DE: Record<string, string> = { active: 'aktiv', ended: 'beendet', pending: 'ausstehend', connected: 'verbunden', error: 'Fehler', expired: 'abgelaufen', disconnected: 'getrennt', billable: 'abrechenbar', excluded: 'ausgeschlossen', in_review: 'in Prüfung', credited: 'gutgeschrieben', draft: 'Entwurf', paused: 'pausiert', archived: 'archiviert', completed: 'abgeschlossen', open: 'offen', paid: 'bezahlt', in_progress: 'in Bearbeitung', waiting: 'wartet', resolved: 'gelöst', closed: 'geschlossen' };
const de = (s: string) => STATUS_DE[s] ?? s;

function actionLabel(a: string) {
  if (ACTION_LABEL[a]) return ACTION_LABEL[a];
  const [obj, verb] = a.split('.');
  const OBJ: Record<string, string> = { page: 'Landingpage', form: 'Formular', campaign: 'Kampagne', ad: 'Anzeige', creative: 'Creative', lead: 'Lead', integration: 'Integration', team: 'Team', billing: 'Abrechnung', staff: 'Mitarbeiterkonto', publish: 'Veröffentlichung', onboarding: 'Onboarding', company: 'Unternehmensprofil', brand: 'Markenprofil' };
  const VERB: Record<string, string> = { create: 'angelegt', createDraft: 'Entwurf angelegt', publish: 'veröffentlicht', publishWeb: 'veröffentlicht', generate: 'per KI erstellt', archive: 'archiviert', duplicate: 'dupliziert', created: 'angelegt', mfa_confirmed: 'MFA eingerichtet', approve: 'freigegeben', unpublish: 'offline genommen', unpublishWeb: 'offline genommen', connectSandbox: 'Testverbindung hergestellt' };
  return OBJ[obj ?? ''] ? `${OBJ[obj!]} ${VERB[verb ?? ''] ?? verb}` : a;
}

const ACTION_LABEL: Record<string, string> = {
  'tenant.create': 'Neues Unternehmen angelegt',
  'campaign.publish': 'Kampagne veröffentlicht',
  'billing.tariff_confirmed': 'Tarif bestätigt',
  'billing.dispute_accepted': 'Reklamation anerkannt',
  'billing.dispute_rejected': 'Reklamation abgelehnt',
  'tenant.suspended': 'Kunde gesperrt',
  'tenant.reactivated': 'Kunde reaktiviert',
  'tenant.closed': 'Konto geschlossen',
  'tenant.closure_declined': 'Schließungsantrag nicht ausgeführt',
  'tenant.closure_reverted': 'Geschlossenes Konto wieder aktiviert',
  'tenant.purged': 'Kontodaten endgültig gelöscht',
  'privacy.export.ready': 'Komplettexport erstellt',
  'privacy.export.downloaded': 'Komplettexport heruntergeladen',
  'job.retried': 'Job wiederholt',
  'system.global_stop': 'Globaler Stopp aktiviert',
  'system.global_resume': 'Globaler Stopp aufgehoben',
  'system.emergency_pause': 'Notfall: externe Kampagnen pausiert',
};

export function AdminOverviewPage() {
  const q = useAdmin<Overview>(['overview'], '/api/admin/overview');
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data;
  // Gutschriften sind als positive Beträge gespeichert und mindern den Umsatz
  const revenueTotal = d.revenueMtd.subscriptionNet + d.revenueMtd.performanceNet - d.revenueMtd.creditsNet;
  const maxRev = Math.max(1, ...d.revenueByMonth.map((m) => m.subscriptionCents + m.performanceCents));
  const anyRevenue = d.revenueByMonth.some((m) => m.subscriptionCents + m.performanceCents > 0);
  const funnelTop = Math.max(1, d.onboardingFunnel.steps[0]?.n ?? 1);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<ShieldCheck size={28} />} title="OKUN Growth – Superadmin" subtitle={`Zentrale Administration der Plattform · Datenstand ${formatDateTimeDe(d.generatedAt)}`} />
      <div className="admin-kpis">
        <Kpi icon={<Building2 size={22} />} value={d.tenants.total} label="Kundenunternehmen" hint={`${d.tenants.active} aktiv · ${d.tenants.suspended} gesperrt · +${d.tenants.new30} in 30 Tagen`} />
        <Kpi icon={<Users size={22} />} value={d.users.active30} label="Aktive Nutzer (30 Tage)" hint={`${d.users.total} Konten insgesamt`} />
        <Kpi icon={<Play size={22} />} value={d.campaigns.live} label="Live-Kampagnen" hint={`${d.campaigns.sandbox} weitere im Testmodus`} />
        <Kpi icon={<CheckCircle2 size={22} />} value={d.leadsMtd} label="Leads (Monat, ohne Tests)" />
        <Kpi icon={<Receipt size={22} />} value={eur(revenueTotal)} label="Softwareumsatz netto (Monat)" hint={`fakturiert; davon bezahlt ${eur(d.revenueMtd.paidNet)}`} />
      </div>

      <div className="admin-grid">
        <section className="card">
          <h2 className="card__title">Umsatzentwicklung (netto, 12 Monate)</h2>
          {anyRevenue ? (
            <div className="admin-bars" role="table" aria-label="Umsatz je Monat">
              {d.revenueByMonth.map((m) => (
                <div key={m.month} className="admin-bars__col" role="row" title={`${m.month}: Subscription ${eur(m.subscriptionCents)}, Performance ${eur(m.performanceCents)}`}>
                  <span className="admin-bars__stack" aria-hidden>
                    <span className="admin-bars__seg admin-bars__seg--perf" style={{ height: `${(m.performanceCents / maxRev) * 100}%` }} />
                    <span className="admin-bars__seg admin-bars__seg--sub" style={{ height: `${(m.subscriptionCents / maxRev) * 100}%` }} />
                  </span>
                  <span role="cell" className="admin-bars__label">
                    {new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString('de-DE', { month: 'short' })}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="Noch keine Rechnungen" text="Umsätze erscheinen, sobald Rechnungen erstellt sind (Werbebudgets werden nie als Softwareumsatz gezählt)." />
          )}
          <p className="muted small">
            Performance-Leads im Monat (noch nicht fakturiert): {d.revenueMtd.performanceBillableUninvoiced.count} · {eur(d.revenueMtd.performanceBillableUninvoiced.cents)} – kein gesicherter Umsatz.
          </p>
        </section>

        <section className="card">
          <h2 className="card__title">Kunden nach Tarif</h2>
          <TariffBars sub={d.customersByTariff.subscription} perf={d.customersByTariff.performance} total={d.tenants.total} />
        </section>

        <section className="card">
          <h2 className="card__title">Plattform-Status</h2>
          <PlatformList p={d.platform} />
        </section>

        <section className="card">
          <h2 className="card__title">Offene Aufgaben & Hinweise</h2>
          {d.alerts.length ? (
            <ul className="admin-alerts">
              {d.alerts.map((a) => (
                <li key={a.key}>
                  <Link to={a.link} className={`admin-alert admin-alert--${a.severity}`}>
                    <AlertTriangle size={16} aria-hidden /> {a.count} {a.label}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Keine offenen Aufgaben.</p>
          )}
        </section>

        <section className="card">
          <h2 className="card__title">Onboarding-Funnel (letzte {d.onboardingFunnel.periodDays} Tage)</h2>
          <div className="fb-bars">
            {d.onboardingFunnel.steps.map((s) => (
              <div key={s.key} className="fb-bar">
                <span className="fb-bar__label">{s.label}</span>
                <span className="fb-bar__track" aria-hidden>
                  <span className="fb-bar__fill" style={{ width: `${(s.n / funnelTop) * 100}%` }} />
                </span>
                <span className="fb-bar__value num">{s.n}</span>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 8 }}>
            {d.onboardingFunnel.definition}
          </p>
        </section>

        <section className="card">
          <h2 className="card__title">KI-Kosten (Monat)</h2>
          <p className="admin-big num">{usd(d.aiCostsMtd.usd)}</p>
          {d.aiCostsMtd.unknownCostEvents ? <p className="small" style={{ color: 'var(--warning)' }}>{d.aiCostsMtd.unknownCostEvents} Aufrufe ohne bekannte Kosten (als unbekannt markiert)</p> : null}
          <ul className="list small">
            {d.aiCostsMtd.byTask.map((t) => (
              <li key={t.task} className="list__item row row--between">
                <span>{t.task}</span>
                <span className="num">{usd(t.usd)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card admin-grid__wide">
          <h2 className="card__title">Aktuelle Aktivitäten</h2>
          {d.activity.length ? (
            <ul className="list">
              {d.activity.map((a) => (
                <li key={a.id} className="list__item row row--between" style={{ gap: 10 }}>
                  <span>
                    {actionLabel(a.action)}
                    {a.tenantName ? <span className="muted"> – {a.tenantName}</span> : null}
                  </span>
                  <span className="muted small">{formatDateTimeDe(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Noch keine Aktivitäten.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function Kpi({ icon, value, label, hint }: { icon: React.ReactNode; value: number | string; label: string; hint?: string }) {
  return (
    <div className="card admin-kpi">
      <span className="admin-kpi__icon">{icon}</span>
      <span className="admin-kpi__value num">{typeof value === 'number' ? value.toLocaleString('de-DE') : value}</span>
      <span className="admin-kpi__label">{label}</span>
      {hint ? <span className="admin-kpi__hint muted small">{hint}</span> : null}
    </div>
  );
}

function TariffBars({ sub, perf, total }: { sub: number; perf: number; total: number }) {
  const none = Math.max(0, total - sub - perf);
  const rows = [
    { label: 'Growth Subscription', n: sub },
    { label: 'Growth Performance', n: perf },
    { label: 'Ohne aktiven Tarif', n: none },
  ];
  const top = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div className="fb-bars">
      {rows.map((r) => (
        <div key={r.label} className="fb-bar">
          <span className="fb-bar__label">{r.label}</span>
          <span className="fb-bar__track" aria-hidden>
            <span className="fb-bar__fill" style={{ width: `${(r.n / top) * 100}%` }} />
          </span>
          <span className="fb-bar__value num">
            {r.n} <span className="muted small">({total ? Math.round((r.n / total) * 100) : 0} %)</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function PlatformList({ p }: { p: PlatformStatus }) {
  const rows: { label: string; ok: boolean | null; detail: string }[] = [
    { label: 'Datenbank', ok: p.database.ok, detail: p.database.ok ? `erreichbar (${p.database.ms} ms)` : 'nicht erreichbar' },
    { label: 'Hintergrundjobs', ok: !p.jobs.globalStop && p.jobs.dead === 0, detail: p.jobs.globalStop ? 'GLOBALER STOPP AKTIV' : `${p.jobs.queued} wartend · ${p.jobs.running} laufend · ${p.jobs.dead} endgültig fehlgeschlagen` },
    { label: 'Webhooks', ok: p.webhooks.failed24h === 0, detail: `${p.webhooks.lastReceivedAt ? `zuletzt ${formatDateTimeDe(p.webhooks.lastReceivedAt)}` : 'noch keine empfangen'} · ${p.webhooks.failed24h} Fehler (24 h)` },
    ...Object.entries(p.adapters).map(([k, v]) => ({ label: k, ok: null, detail: v === 'live' ? 'Live-Zugang konfiguriert' : 'Testmodus (kein Live-Zugang)' })),
  ];
  return (
    <ul className="admin-status">
      {rows.map((r) => (
        <li key={r.label}>
          {r.ok === null ? <ServerCog size={16} className="muted" aria-hidden /> : r.ok ? <CheckCircle2 size={16} className="ok" aria-hidden /> : <XCircle size={16} className="bad" aria-hidden />}
          <span className="admin-status__label">{r.label}</span>
          <span className="muted small">{r.detail}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Kunden

interface TenantRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  tariff: string | null;
  members: number;
  campaigns: number;
  leads30: number;
}

export function AdminTenantsPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? '';
  const tariff = params.get('tariff') ?? '';
  const page = Number(params.get('page') ?? 1);
  const list = useAdmin<{ rows: TenantRow[]; total: number; page: number; pageSize: number }>(['tenants', params.toString()], '/api/admin/tenants', { q: params.get('q') ?? undefined, status: status || undefined, tariff: tariff || undefined, page });
  const set = (k: string, v: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (v) n.set(k, v);
      else n.delete(k);
      if (k !== 'page') n.delete('page');
      return n;
    });
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Building2 size={28} />} title="Kundenunternehmen" subtitle="Suchen, filtern, Details – Kundenkontext immer eindeutig sichtbar." actions={<CreateCustomerButton />} />
      <ClosureQueueNotice />
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          set('q', q.trim());
        }}
      >
        <div className="search">
          <Search size={16} aria-hidden />
          <input className="search__input" aria-label="Suche nach Name, Slug oder Kunden-ID" placeholder="Name, Slug oder Kunden-ID" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select aria-label="Status" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Alle Status</option>
          <option value="active">Aktiv</option>
          <option value="suspended">Gesperrt</option>
          <option value="cancelled">Gekündigt</option>
        </Select>
        <Select aria-label="Tarif" value={tariff} onChange={(e) => set('tariff', e.target.value)}>
          <option value="">Alle Tarife</option>
          <option value="subscription">Subscription</option>
          <option value="performance">Performance</option>
          <option value="none">Ohne Tarif</option>
        </Select>
        <Button type="submit">Suchen</Button>
      </form>
      {list.isLoading ? <Loading /> : null}
      {list.data ? (
        <div className="table-wrap card">
          <table className="table table--interactive">
            <thead>
              <tr>
                <th>Unternehmen</th>
                <th>Status</th>
                <th>Tarif</th>
                <th className="num">Nutzer</th>
                <th className="num">Kampagnen</th>
                <th className="num">Leads (30 T.)</th>
                <th>Angelegt</th>
              </tr>
            </thead>
            <tbody>
              {list.data.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/admin/tenants/${r.id}`}>
                      <strong>{r.name}</strong>
                    </Link>
                    <span className="muted small"> · {r.slug}</span>
                  </td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td>{r.tariff === 'subscription' ? 'Subscription' : r.tariff === 'performance' ? 'Performance' : <span className="muted">–</span>}</td>
                  <td className="num">{r.members}</td>
                  <td className="num">{r.campaigns}</td>
                  <td className="num">{r.leads30}</td>
                  <td className="small">{formatDateTimeDe(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.data.rows.length ? <EmptyState title="Keine Kunden gefunden" /> : null}
          <div className="row row--between" style={{ padding: 12 }}>
            <span className="muted small">{list.data.total} Treffer</span>
            <div className="row" style={{ gap: 6 }}>
              <Button size="sm" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>
                Zurück
              </Button>
              <Button size="sm" disabled={page * list.data.pageSize >= list.data.total} onClick={() => set('page', String(page + 1))}>
                Weiter
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { tone: 'success' | 'warning' | 'error' | 'neutral'; label: string }> = { active: { tone: 'success', label: 'Aktiv' }, suspended: { tone: 'error', label: 'Gesperrt' }, cancelled: { tone: 'neutral', label: 'Gekündigt' }, pending: { tone: 'warning', label: 'Ausstehend' } };
  const m = map[status] ?? { tone: 'neutral' as const, label: status };
  return (
    <Badge tone={m.tone} dot>
      {m.label}
    </Badge>
  );
}

interface TenantDetail {
  tenant: { id: string; name: string; slug: string; status: string; createdAt: string; timezone: string };
  profile: { legalName: string; industry: string; website: string } | null;
  members: { id: string; role: string; status: string; displayName: string | null; email: string; lastLoginAt: string | null }[];
  contracts: { id: string; tariff: string; status: string; priceCents: number; effectiveFrom: string; effectiveTo: string | null; paymentProvider: string }[];
  billingSettings: { requiredContactFields: string[][]; requireName: boolean; duplicateWindowDays: number | null; disputeWindowDays: number | null; rulesVersion: string } | null;
  billingMonth: { status: string; n: number; cents: number }[];
  invoices: { id: string; kind: string; status: string; netCents: number; periodStart: string; provider: string }[];
  campaigns: { status: string; n: number }[];
  leads30: { n: number; test: number };
  ai: { usdMtd: number; limitUsd: number; customLimit: boolean };
  connections: { id: string; provider: string; mode: string; status: string; lastError: { message: string; at: string } | null }[];
  tickets: { id: string; subject: string; status: string; priority: string; createdAt: string }[];
  audit: { id: number; action: string; actorType: string; createdAt: string }[];
  effectsOfSuspension: string[];
}

export function AdminTenantDetailPage() {
  const { id } = useParams();
  const staff = useStaff();
  const navigate = useNavigate();
  const q = useAdmin<TenantDetail>(['tenant', id], `/api/admin/tenants/${id}`);
  const [statusOpen, setStatusOpen] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [limit, setLimit] = useState('');
  const [subject, setSubject] = useState('');
  const setStatus = useAdminPost<{ status: string; reason: string }>(`/api/admin/tenants/${id}/status`, [['tenant', id], ['tenants']], 'Status geändert');
  const setAi = useAdminPost<{ limitUsd: number | null; reason: string }>(`/api/admin/tenants/${id}/ai-limit`, [['tenant', id]], 'KI-Kostenlimit gespeichert');
  const ticket = useAdminPost<{ tenantId: string; subject: string; priority: string }>('/api/admin/support/tickets', [['tenant', id], ['tickets']], 'Supportfall angelegt');
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} />;
  const d = q.data;
  const suspended = d.tenant.status === 'suspended';
  return (
    <div className="stack" style={{ gap: 16 }}>
      <button type="button" className="btn btn--ghost" style={{ alignSelf: 'flex-start' }} onClick={() => navigate('/admin/tenants')}>
        <ArrowLeft size={16} aria-hidden /> Alle Kunden
      </button>
      <PageHead
        icon={<Building2 size={28} />}
        title={d.tenant.name}
        subtitle={`Kunden-ID ${d.tenant.id} · /${d.tenant.slug} · seit ${formatDateTimeDe(d.tenant.createdAt)}`}
        actions={
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <StatusBadge status={d.tenant.status} />
            {hasRole(staff, 'management') && d.tenant.status !== 'cancelled' ? (
              <Button size="sm" variant={suspended ? 'primary' : 'danger'} icon={suspended ? <RotateCcw size={14} /> : <ShieldAlert size={14} />} onClick={() => setStatusOpen(true)}>
                {suspended ? 'Reaktivieren' : 'Sperren'}
              </Button>
            ) : null}
            {hasRole(staff, 'support', 'management') ? (
              <Button size="sm" icon={<LifeBuoy size={14} />} onClick={() => setTicketOpen(true)}>
                Supportfall
              </Button>
            ) : null}
            <EmergencyPauseButton scope="tenant" tenantId={d.tenant.id} tenantName={d.tenant.name} />
          </div>
        }
      />
      <TenantSupportCard tenantId={d.tenant.id} tickets={d.tickets.map((t) => ({ id: t.id, subject: t.subject }))} />
      <TenantClosureCard tenantId={d.tenant.id} />
      <TenantOnboardingCard tenantId={d.tenant.id} active={d.tenant.status === 'active'} />
      <div className="admin-grid">
        <section className="card">
          <h2 className="card__title">Vertrag & Tarif</h2>
          {d.contracts.length ? (
            <ul className="list small">
              {d.contracts.map((c) => (
                <li key={c.id} className="list__item">
                  <strong>{c.tariff === 'subscription' ? 'Growth Subscription' : 'Growth Performance'}</strong> · {de(c.status)} · {eur(c.priceCents)} {c.tariff === 'performance' ? 'je gültigem Lead' : 'monatlich'} · ab {formatDateTimeDe(c.effectiveFrom)}
                  {c.effectiveTo ? ` bis ${formatDateTimeDe(c.effectiveTo)}` : ''} · {c.paymentProvider === 'sandbox' ? 'Testmodus' : c.paymentProvider}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Kein Tarif gebucht.</p>
          )}
          <p className="muted small">Tarifwechsel nur mit Zustimmung des Kunden und Wirksamkeitsdatum – nie beide Tarife im selben Zeitraum.</p>
        </section>
        <section className="card">
          <h2 className="card__title">Abrechnung (aktueller Monat)</h2>
          {d.billingMonth.length ? (
            <ul className="list small">
              {d.billingMonth.map((b) => (
                <li key={b.status} className="list__item row row--between">
                  <span>{de(b.status)}</span>
                  <span className="num">
                    {b.n} · {eur(b.cents)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Keine Abrechnungsdatensätze in diesem Monat.</p>
          )}
          {d.billingSettings ? (
            <p className="small muted">
              Regeln {d.billingSettings.rulesVersion}: Pflichtkontakt {d.billingSettings.requiredContactFields.map((g) => g.join(' + ')).join(' oder ')}
              {d.billingSettings.requireName ? ', Name erforderlich' : ''}; Dubletten-Fenster {d.billingSettings.duplicateWindowDays ?? 'unbegrenzt'}; Reklamationsfrist {d.billingSettings.disputeWindowDays ?? 'keine'}.
            </p>
          ) : null}
          <Link className="link-btn small" to={`/admin/billing?tenantId=${d.tenant.id}`}>
            Abrechnungsregister dieses Kunden
          </Link>
        </section>
        <section className="card">
          <h2 className="card__title">Nutzung & KI-Kosten</h2>
          <p className="small">
            Kampagnen: {d.campaigns.map((c) => `${c.n} ${de(c.status)}`).join(' · ') || 'keine'}
            <br />
            Leads (30 Tage): {d.leads30.n} (davon {d.leads30.test} Tests)
            <br />
            KI-Kosten im Monat: {usd(d.ai.usdMtd)} von {usd(d.ai.limitUsd)} {d.ai.customLimit ? '(individuelles Limit)' : '(Standardlimit)'}
          </p>
          {hasRole(staff, 'management', 'finance') ? (
            <Button size="sm" icon={<Bot size={14} />} onClick={() => setLimitOpen(true)}>
              KI-Kostenlimit ändern
            </Button>
          ) : null}
        </section>
        <section className="card">
          <h2 className="card__title">Integrationen</h2>
          {d.connections.length ? (
            <ul className="list small">
              {d.connections.map((c) => (
                <li key={c.id} className="list__item">
                  <strong>{c.provider}</strong> · {c.mode === 'sandbox' ? 'Testmodus' : 'Live'} · {de(c.status)}
                  {c.lastError ? <span style={{ color: 'var(--warning)' }}> · {c.lastError.message}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Keine Verbindungen.</p>
          )}
        </section>
        <section className="card">
          <h2 className="card__title">Nutzer</h2>
          <ul className="list small">
            {d.members.map((m) => (
              <li key={m.id} className="list__item">
                {m.displayName || '–'} · {m.email} · {m.role}
                {m.status !== 'active' ? ` (${m.status})` : ''} · zuletzt {m.lastLoginAt ? formatDateTimeDe(m.lastLoginAt) : 'nie'}
              </li>
            ))}
          </ul>
        </section>
        <section className="card">
          <h2 className="card__title">Supportfälle & Protokoll</h2>
          {d.tickets.length ? (
            <ul className="list small">
              {d.tickets.map((t) => (
                <li key={t.id} className="list__item">
                  {t.subject} · {de(t.status)} · {t.priority}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Keine Supportfälle.</p>
          )}
          <ul className="list small">
            {d.audit.slice(0, 10).map((a) => (
              <li key={a.id} className="list__item row row--between">
                <span>{actionLabel(a.action)}</span>
                <span className="muted">{formatDateTimeDe(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <Modal
        open={statusOpen}
        onClose={() => setStatusOpen(false)}
        title={suspended ? 'Kunde reaktivieren' : 'Kunde sperren'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setStatusOpen(false)}>
              Abbrechen
            </Button>
            <Button variant={suspended ? 'primary' : 'danger'} loading={setStatus.isPending} disabled={reason.trim().length < 5} onClick={() => setStatus.mutate({ status: suspended ? 'active' : 'suspended', reason }, { onSuccess: () => setStatusOpen(false) })}>
              {suspended ? 'Reaktivieren' : 'Sperren'}
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          {!suspended ? (
            <Notice tone="warning" title="Auswirkungen">
              <ul className="list">
                {d.effectsOfSuspension.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          <Field label="Begründung (wird protokolliert)">{(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
      </Modal>
      <Modal
        open={limitOpen}
        onClose={() => setLimitOpen(false)}
        title="KI-Kostenlimit"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAi.mutate({ limitUsd: null, reason: reason || 'Zurück auf Standardlimit' }, { onSuccess: () => setLimitOpen(false) })}>
              Standard verwenden
            </Button>
            <Button variant="primary" loading={setAi.isPending} disabled={!limit || reason.trim().length < 5} onClick={() => setAi.mutate({ limitUsd: Number(limit.replace(',', '.')), reason }, { onSuccess: () => setLimitOpen(false) })}>
              Speichern
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <p className="muted small">Gilt für neue KI-Aufträge des Kunden im laufenden Monat. Bereits gebuchte Kosten werden nicht zurückgeholt.</p>
          <Field label="Monatslimit in USD">{(p) => <Input {...p} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />}</Field>
          <Field label="Begründung (wird protokolliert)">{(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
      </Modal>
      <Modal
        open={ticketOpen}
        onClose={() => setTicketOpen(false)}
        title="Supportfall anlegen"
        footer={
          <Button variant="primary" loading={ticket.isPending} disabled={subject.trim().length < 3} onClick={() => ticket.mutate({ tenantId: d.tenant.id, subject, priority: 'normal' }, { onSuccess: () => setTicketOpen(false) })}>
            Anlegen
          </Button>
        }
      >
        <Field label="Betreff">{(p) => <Input {...p} value={subject} onChange={(e) => setSubject(e.target.value)} />}</Field>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- Abrechnung

interface RecordRow {
  id: string;
  tenantId: string;
  tenantName: string;
  leadId: string;
  platform: string;
  source: string;
  enteredAt: string;
  tariff: string;
  status: string;
  exclusionReason: string | null;
  priceCents: number;
  rulesVersion: string;
}

interface DisputeRow {
  d: { id: string; reason: string; description: string; status: string; createdAt: string; decisionReason: string | null; decidedAt: string | null; evidence: { kind: string; value: string }[] };
  tenantName: string;
  record: { status: string; priceCents: number; validation: { check: string; result: string; detail: string }[] };
  lead: { id: string; submittedAt: string; source: string; platform: string; duplicateOfLeadId: string | null };
  contact: { name: string; email: string | null; phone: string | null } | null;
  otherLeadsOfContact: { id: string; submittedAt: string; isTest: boolean }[];
}

const DISPUTE_REASON: Record<string, string> = { duplicate: 'Dublette', incomplete_contact: 'Unvollständige Pflichtkontakte', invalid_data: 'Nachweislich falsche Daten', spam: 'Spam', bot: 'Bot', test: 'Testeintrag' };

export function AdminBillingPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'disputes' ? 'disputes' : 'records';
  const staff = useStaff();
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Receipt size={28} />} title="Lead-Abrechnungen" subtitle="Register jeder Eintragung mit Herkunft, Tarif und Prüfstatus; Reklamationen entscheiden." />
      <div className="segmented" role="tablist" aria-label="Bereich">
        <button type="button" role="tab" className="segmented__item" aria-selected={tab === 'records'} onClick={() => setParams({ tab: 'records' })}>
          Abrechnungsregister
        </button>
        <button type="button" role="tab" className="segmented__item" aria-selected={tab === 'disputes'} onClick={() => setParams({ tab: 'disputes' })}>
          Reklamationen
        </button>
      </div>
      {tab === 'records' ? <RecordsView tenantId={params.get('tenantId') ?? undefined} /> : <DisputesView canDecide={hasRole(staff, 'finance', 'management')} />}
    </div>
  );
}

function RecordsView({ tenantId }: { tenantId?: string }) {
  const [status, setStatus] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const q = useAdmin<{ rows: RecordRow[]; total: number; billable: number; billableCents: number }>(['records', tenantId, status, period], '/api/admin/billing/records', { tenantId, status: status || undefined, period: period || undefined });
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="toolbar">
        <Input aria-label="Monat" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ maxWidth: 180 }} />
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Alle Status</option>
          <option value="billable">Abrechenbar</option>
          <option value="in_review">In Prüfung</option>
          <option value="excluded">Ausgeschlossen</option>
          <option value="credited">Gutgeschrieben</option>
        </Select>
        {q.data ? (
          <span className="muted small">
            {q.data.total} Datensätze · {q.data.billable} abrechenbar · {eur(q.data.billableCents)}
          </span>
        ) : null}
      </div>
      {q.isLoading ? <Loading /> : null}
      {q.data ? (
        q.data.rows.length ? (
          <div className="table-wrap card">
            <table className="table">
              <thead>
                <tr>
                  <th>Eingang</th>
                  <th>Kunde</th>
                  <th>Herkunft</th>
                  <th>Tarif</th>
                  <th>Status</th>
                  <th className="num">Betrag</th>
                </tr>
              </thead>
              <tbody>
                {q.data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="small">{formatDateTimeDe(r.enteredAt)}</td>
                    <td>
                      <Link to={`/admin/tenants/${r.tenantId}`}>{r.tenantName}</Link>
                    </td>
                    <td className="small">
                      {r.platform} · {r.source}
                    </td>
                    <td className="small">{r.tariff}</td>
                    <td>
                      <Badge tone={r.status === 'billable' ? 'success' : r.status === 'in_review' ? 'warning' : 'neutral'}>{de(r.status)}</Badge>
                      {r.exclusionReason ? <span className="muted small"> · {r.exclusionReason}</span> : null}
                    </td>
                    <td className="num">{eur(r.priceCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="Keine Datensätze" text="Für diesen Filter gibt es keine Abrechnungsdatensätze." />
        )
      ) : null}
      <p className="muted small">Erreichbarkeit, Bedarf, Budget, Qualifizierung und Termin sind keine Abrechnungsvoraussetzung (S. 99–101).</p>
    </div>
  );
}

function DisputesView({ canDecide }: { canDecide: boolean }) {
  const [state, setState] = useState<'open' | 'decided'>('open');
  const q = useAdmin<DisputeRow[]>(['disputes', state], '/api/admin/billing/disputes', { status: state });
  const [deciding, setDeciding] = useState<{ row: DisputeRow; decision: 'accepted' | 'rejected' } | null>(null);
  const [reason, setReason] = useState('');
  const decide = useAdminPost<{ id: string; decision: string; reason: string }>((b) => `/api/admin/billing/disputes/${b.id}/decide`, [['disputes'], ['records'], ['overview']], 'Entscheidung gespeichert');
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="segmented segmented--sm" role="group" aria-label="Status">
        <button type="button" className="segmented__item" aria-pressed={state === 'open'} onClick={() => setState('open')}>
          Offen
        </button>
        <button type="button" className="segmented__item" aria-pressed={state === 'decided'} onClick={() => setState('decided')}>
          Entschieden
        </button>
      </div>
      {q.isLoading ? <Loading /> : null}
      {q.data && !q.data.length ? <EmptyState title={state === 'open' ? 'Keine offenen Reklamationen' : 'Noch keine Entscheidungen'} /> : null}
      {q.data?.map((r) => (
        <article key={r.d.id} className="card stack" style={{ gap: 8 }}>
          <div className="row row--between" style={{ gap: 10, flexWrap: 'wrap' }}>
            <strong>
              {DISPUTE_REASON[r.d.reason] ?? r.d.reason} · {r.tenantName}
            </strong>
            <Badge tone={r.d.status === 'accepted' ? 'success' : r.d.status === 'rejected' ? 'neutral' : 'warning'}>{r.d.status}</Badge>
          </div>
          <p className="small">{r.d.description}</p>
          <p className="small muted">
            Lead vom {formatDateTimeDe(r.lead.submittedAt)} · {r.lead.platform}/{r.lead.source} · Datensatz {r.record.status} ({eur(r.record.priceCents)})
            {r.lead.duplicateOfLeadId ? ' · als Dublette erkannt' : ''}
          </p>
          {r.contact ? (
            <p className="small">
              Kontakt: {r.contact.name || '–'} · {r.contact.email ?? '–'} · {r.contact.phone ?? '–'}
            </p>
          ) : null}
          {r.otherLeadsOfContact.length ? <p className="small muted">Weitere Eintragungen desselben Kontakts: {r.otherLeadsOfContact.map((o) => formatDateTimeDe(o.submittedAt) + (o.isTest ? ' (Test)' : '')).join(', ')}</p> : null}
          <details className="small">
            <summary>Prüfprotokoll der Abrechnung</summary>
            <ul className="list">
              {r.record.validation.map((v, i) => (
                <li key={i}>
                  {v.check}: {v.result} – {v.detail}
                </li>
              ))}
            </ul>
          </details>
          {r.d.decisionReason ? <p className="small">Begründung: {r.d.decisionReason}</p> : null}
          {canDecide && state === 'open' ? (
            <div className="row" style={{ gap: 8 }}>
              <Button size="sm" variant="primary" onClick={() => setDeciding({ row: r, decision: 'accepted' })}>
                Anerkennen
              </Button>
              <Button size="sm" onClick={() => setDeciding({ row: r, decision: 'rejected' })}>
                Ablehnen
              </Button>
            </div>
          ) : null}
        </article>
      ))}
      <Modal
        open={Boolean(deciding)}
        onClose={() => setDeciding(null)}
        title={deciding?.decision === 'accepted' ? 'Reklamation anerkennen' : 'Reklamation ablehnen'}
        footer={
          <Button variant="primary" loading={decide.isPending} disabled={reason.trim().length < 10} onClick={() => deciding && decide.mutate({ id: deciding.row.d.id, decision: deciding.decision, reason }, { onSuccess: () => { setDeciding(null); setReason(''); } })}>
            Entscheidung speichern
          </Button>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <p className="muted small">{deciding?.decision === 'accepted' ? 'Der Datensatz wird ausgeschlossen bzw. gutgeschrieben – als neue Buchung; die ursprüngliche Buchung bleibt erhalten. Der Kunde wird benachrichtigt.' : 'Der Datensatz bleibt unverändert. Der Kunde wird mit Begründung benachrichtigt.'}</p>
          <Field label="Begründung (mind. 10 Zeichen, für Kunde und Revision)">{(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- KI & Kosten

export function AdminAiPage() {
  const q = useAdmin<{ month: string; defaultLimitUsd: number; byTenant: { tenantId: string; tenantName: string; usd: number; events: number; unknownCostEvents: number; limitUsd: number }[]; byModel: { task: string; provider: string; modelId: string; usd: number; events: number }[] }>(['ai'], '/api/admin/ai');
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorState message={errorMessage(q.error)} />;
  const d = q.data;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Bot size={28} />} title="KI-Kosten & Limits" subtitle={`Monat ${d.month} · Standardlimit ${usd(d.defaultLimitUsd)} je Kunde · Kosten nach tatsächlichem Anbieterverbrauch`} />
      <div className="admin-grid">
        <section className="card admin-grid__wide">
          <h2 className="card__title">Nach Kunde</h2>
          {d.byTenant.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Kunde</th>
                    <th className="num">Aufrufe</th>
                    <th className="num">Kosten</th>
                    <th className="num">Limit</th>
                    <th>Auslastung</th>
                  </tr>
                </thead>
                <tbody>
                  {d.byTenant.map((t) => (
                    <tr key={t.tenantId}>
                      <td>
                        <Link to={`/admin/tenants/${t.tenantId}`}>{t.tenantName}</Link>
                      </td>
                      <td className="num">{t.events}</td>
                      <td className="num">
                        {usd(t.usd)}
                        {t.unknownCostEvents ? <span className="muted small"> (+{t.unknownCostEvents} unbekannt)</span> : null}
                      </td>
                      <td className="num">{usd(t.limitUsd)}</td>
                      <td>
                        <span className="fb-bar__track" style={{ display: 'block', minWidth: 120 }}>
                          <span className="fb-bar__fill" style={{ width: `${Math.min(100, (t.usd / Math.max(0.01, t.limitUsd)) * 100)}%` }} />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Noch keine KI-Nutzung in diesem Monat" />
          )}
        </section>
        <section className="card admin-grid__wide">
          <h2 className="card__title">Nach Aufgabe und Modell</h2>
          {d.byModel.length ? (
            <ul className="list small">
              {d.byModel.map((m) => (
                <li key={`${m.task}-${m.modelId}`} className="list__item row row--between">
                  <span>
                    {m.task} · {m.provider} · {m.modelId}
                  </span>
                  <span className="num">
                    {m.events} · {usd(m.usd)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Keine Daten.</p>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- System

interface JobRow {
  id: number;
  queue: string;
  tenantName: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  runAt: string;
  finishedAt: string | null;
}

export function AdminSystemPage() {
  const staff = useStaff();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'status';
  const status = useAdmin<PlatformStatus>(['system-status'], '/api/admin/system/status');
  const [jobState, setJobState] = useState<'dead' | 'failed' | 'queued'>('dead');
  const jobsQ = useAdmin<JobRow[]>(['jobs', jobState], '/api/admin/system/jobs', { status: jobState });
  const integ = useAdmin<{ summary: { provider: string; mode: string; status: string; n: number }[]; problems: { id: string; tenantId: string; tenantName: string; provider: string; mode: string; status: string; lastError: { message: string } | null }[]; webhooks: { provider: string; status: string; n: number }[] }>(['integrations'], '/api/admin/system/integrations');
  const retry = useAdminPost<{ id: number }>((b) => `/api/admin/system/jobs/${b.id}/retry`, [['jobs'], ['system-status']], 'Job neu eingeplant');
  const stop = useAdminPost<{ stopped: boolean; reason: string }>('/api/admin/system/global-stop', [['system-status'], ['overview']], 'Gespeichert');
  const [stopOpen, setStopOpen] = useState(false);
  const [reason, setReason] = useState('');
  const canOperate = hasRole(staff, 'tech', 'management');
  const stopped = status.data?.jobs.globalStop ?? false;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead
        icon={<ServerCog size={28} />}
        title="Plattform-Status & Jobs"
        subtitle="Echte Prüfungen von Datenbank, Warteschlange, Webhooks und Integrationen."
        actions={
          canOperate ? (
            <Button variant={stopped ? 'primary' : 'danger'} icon={<OctagonX size={16} />} onClick={() => setStopOpen(true)}>
              {stopped ? 'Globalen Stopp aufheben' : 'Globaler Stopp'}
            </Button>
          ) : null
        }
      />
      {stopped ? <Notice tone="error" title="Globaler Stopp aktiv">Es werden keine automatisierten Hintergrundjobs ausgeführt (außer Notfall-Pausierungen). Externe Kampagnen laufen bei den Plattformen weiter und werden unten separat gesteuert.</Notice> : null}
      <EmergencyStopsCard />
      <div className="segmented" role="tablist" aria-label="Bereich">
        {(
          [
            ['status', 'Status'],
            ['jobs', 'Jobs'],
            ['integrations', 'Integrationen & Webhooks'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" className="segmented__item" aria-selected={tab === k} onClick={() => setParams({ tab: k })}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'status' ? <section className="card">{status.data ? <PlatformList p={status.data} /> : <Loading />}</section> : null}
      {tab === 'jobs' ? (
        <section className="card stack" style={{ gap: 10 }}>
          <div className="segmented segmented--sm" role="group" aria-label="Jobstatus">
            {(['dead', 'failed', 'queued'] as const).map((s) => (
              <button key={s} type="button" className="segmented__item" aria-pressed={jobState === s} onClick={() => setJobState(s)}>
                {s === 'dead' ? 'Endgültig fehlgeschlagen' : s === 'failed' ? 'Abgebrochen' : 'Wartend'}
              </button>
            ))}
          </div>
          {jobsQ.data?.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Kunde</th>
                    <th>Versuche</th>
                    <th>Fehler</th>
                    <th aria-label="Aktion" />
                  </tr>
                </thead>
                <tbody>
                  {jobsQ.data.map((j) => (
                    <tr key={j.id}>
                      <td className="small">
                        #{j.id} · {j.queue}
                      </td>
                      <td className="small">{j.tenantName ?? '–'}</td>
                      <td className="small">
                        {j.attempts}/{j.maxAttempts}
                      </td>
                      <td className="small">{j.lastError?.slice(0, 160) ?? '–'}</td>
                      <td>{canOperate && j.status !== 'queued' ? <Button size="sm" icon={<RotateCcw size={14} />} onClick={() => retry.mutate({ id: j.id })}>Wiederholen</Button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Keine Jobs in diesem Status" />
          )}
          <p className="muted small">Wiederholungen sind idempotent: keine doppelte Anzeige, Nachricht oder Rechnung.</p>
        </section>
      ) : null}
      {tab === 'integrations' ? (
        <section className="card stack" style={{ gap: 10 }}>
          <h2 className="card__title">Verbindungen</h2>
          <ul className="list small">
            {integ.data?.summary.map((s) => (
              <li key={`${s.provider}-${s.mode}-${s.status}`} className="list__item">
                {s.provider} · {s.mode === 'sandbox' ? 'Testmodus' : 'Live'} · {s.status}: {s.n}
              </li>
            ))}
          </ul>
          <h2 className="card__title">Probleme</h2>
          {integ.data?.problems.length ? (
            <ul className="list small">
              {integ.data.problems.map((p) => (
                <li key={p.id} className="list__item">
                  <Link to={`/admin/tenants/${p.tenantId}`}>{p.tenantName}</Link> · {p.provider} · {p.status} {p.lastError ? `– ${p.lastError.message}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Keine fehlerhaften Verbindungen.</p>
          )}
          <h2 className="card__title">Webhooks (7 Tage)</h2>
          {integ.data?.webhooks.length ? (
            <ul className="list small">
              {integ.data.webhooks.map((w) => (
                <li key={`${w.provider}-${w.status}`} className="list__item">
                  {w.provider} · {w.status}: {w.n}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Keine Webhooks empfangen.</p>
          )}
        </section>
      ) : null}
      <Modal
        open={stopOpen}
        onClose={() => setStopOpen(false)}
        title={stopped ? 'Globalen Stopp aufheben' : 'Globalen Stopp aktivieren'}
        footer={
          <Button variant={stopped ? 'primary' : 'danger'} loading={stop.isPending} disabled={reason.trim().length < 5} onClick={() => stop.mutate({ stopped: !stopped, reason }, { onSuccess: () => { setStopOpen(false); setReason(''); } })}>
            {stopped ? 'Aufheben' : 'Stopp aktivieren'}
          </Button>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <Notice tone="warning">Der Stopp betrifft alle eigenen automatisierten Jobs (Veröffentlichung, Synchronisierung, E-Mails, Setter). Laufende Anzeigen bei Meta/Google werden dadurch nicht angehalten.</Notice>
          <Field label="Begründung (wird protokolliert)">{(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        </div>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- Feature-Management

export function AdminFlagsPage() {
  const staff = useStaff();
  const q = useAdmin<{ key: string; description: string; defaultEnabled: boolean; updatedAt: string; assignments: { tenantName: string; enabled: boolean }[] }[]>(['flags'], '/api/admin/flags');
  const save = useAdminPost<{ key: string; description?: string; defaultEnabled: boolean; reason: string }>('/api/admin/flags', [['flags']], 'Feature Flag gespeichert');
  const [key, setKey] = useState('');
  const [desc, setDesc] = useState('');
  const can = hasRole(staff, 'tech', 'management');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Flag size={28} />} title="Feature-Management" subtitle="Funktionen für interne Tests oder ausgewählte Kunden aktivieren – mit Historie im Audit-Log." />
      <section className="card">
        {q.data?.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Schlüssel</th>
                  <th>Beschreibung</th>
                  <th>Standard</th>
                  <th>Kunden-Zuweisungen</th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((f) => (
                  <tr key={f.key}>
                    <td className="small">
                      <code>{f.key}</code>
                    </td>
                    <td className="small">{f.description}</td>
                    <td>
                      {f.key === 'global_job_stop' ? (
                        <Badge tone={f.defaultEnabled ? 'error' : 'neutral'}>{f.defaultEnabled ? 'aktiv' : 'aus'}</Badge>
                      ) : (
                        <Button size="sm" disabled={!can} onClick={() => save.mutate({ key: f.key, defaultEnabled: !f.defaultEnabled, reason: `Standard ${f.defaultEnabled ? 'aus' : 'ein'} (Superadmin)` })}>
                          {f.defaultEnabled ? 'Ein' : 'Aus'}
                        </Button>
                      )}
                    </td>
                    <td className="small">{f.assignments.map((a) => `${a.tenantName}: ${a.enabled ? 'ein' : 'aus'}`).join(', ') || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="Noch keine Feature Flags" />
        )}
      </section>
      {can ? (
        <form
          className="card grid grid--3"
          style={{ alignItems: 'end' }}
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ key, description: desc, defaultEnabled: false, reason: 'Neues Flag angelegt' }, { onSuccess: () => { setKey(''); setDesc(''); } });
          }}
        >
          <Field label="Neuer Schlüssel (klein, mit _)">{(p) => <Input {...p} pattern="[a-z][a-z0-9_]{2,60}" value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
          <Field label="Beschreibung">{(p) => <Input {...p} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
          <Button type="submit" variant="primary" disabled={!key}>
            Anlegen (Standard aus)
          </Button>
        </form>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Support

export function AdminSupportPage() {
  const staff = useStaff();
  const [state, setState] = useState<'open' | 'all'>('open');
  const q = useAdmin<{ id: string; subject: string; status: string; priority: string; tenantName: string; assignee: string | null; updatedAt: string; events: { id: string; kind: string; body: string; createdAt: string }[] }[]>(['tickets', state], '/api/admin/support/tickets', { status: state });
  const upd = useAdminPost<{ id: string; status?: string; note?: string }>((b) => `/api/admin/support/tickets/${b.id}`, [['tickets']], 'Supportfall aktualisiert');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const can = hasRole(staff, 'support', 'management');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<LifeBuoy size={28} />} title="Supportfälle" subtitle="Tickets mit Zuständigkeit, Priorität und Verlauf. Zugriff auf Kundendaten nur soweit erforderlich." />
      <SupportSessionsPanel />
      <div className="segmented segmented--sm" role="group" aria-label="Filter">
        <button type="button" className="segmented__item" aria-pressed={state === 'open'} onClick={() => setState('open')}>
          Offen
        </button>
        <button type="button" className="segmented__item" aria-pressed={state === 'all'} onClick={() => setState('all')}>
          Alle
        </button>
      </div>
      {q.data && !q.data.length ? <EmptyState title="Keine Supportfälle" text="Supportfälle legst du in der Kundendetailansicht an." /> : null}
      {q.data?.map((t) => (
        <article key={t.id} className="card stack" style={{ gap: 8 }}>
          <div className="row row--between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>
              {t.subject} · {t.tenantName}
            </strong>
            <span className="row" style={{ gap: 6 }}>
              <Badge tone={t.priority === 'urgent' || t.priority === 'high' ? 'error' : 'neutral'}>{t.priority}</Badge>
              <Badge tone="info">{de(t.status)}</Badge>
            </span>
          </div>
          <span className="muted small">
            Zuständig: {t.assignee ?? '–'} · aktualisiert {formatDateTimeDe(t.updatedAt)}
          </span>
          <ul className="list small">
            {t.events.map((e) => (
              <li key={e.id} className="list__item">
                {formatDateTimeDe(e.createdAt)} · {e.kind}: {e.body}
              </li>
            ))}
          </ul>
          {can ? (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Input aria-label="Interne Notiz" placeholder="Interne Notiz" value={notes[t.id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [t.id]: e.target.value }))} style={{ flex: 1, minWidth: 200 }} />
              <Button size="sm" disabled={!notes[t.id]} onClick={() => upd.mutate({ id: t.id, note: notes[t.id] }, { onSuccess: () => setNotes((n) => ({ ...n, [t.id]: '' })) })}>
                Notiz speichern
              </Button>
              <Select aria-label="Status ändern" value={t.status} onChange={(e) => upd.mutate({ id: t.id, status: e.target.value })}>
                {['open', 'in_progress', 'waiting', 'resolved', 'closed'].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Audit

export function AdminAuditPage() {
  const [action, setAction] = useState('');
  const q = useAdmin<{ id: number; tenantName: string | null; actorType: string; action: string; targetType: string | null; targetId: string | null; changes: Record<string, unknown>; createdAt: string; hash: string }[]>(['audit', action], '/api/admin/audit', { action: action || undefined });
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<FileClock size={28} />} title="Audit-Log" subtitle="Manipulationsgeschützte Ereigniskette (Hash-Verkettung) mit Akteur, Zeitpunkt, Ziel und Änderung." />
      <div className="toolbar">
        <Input aria-label="Aktion filtern (Präfix)" placeholder="Aktion, z. B. billing." value={action} onChange={(e) => setAction(e.target.value)} style={{ maxWidth: 280 }} />
      </div>
      {q.data ? (
        <div className="table-wrap card">
          <table className="table">
            <thead>
              <tr>
                <th>Zeit</th>
                <th>Akteur</th>
                <th>Aktion</th>
                <th>Ziel</th>
                <th>Unternehmen</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((a) => (
                <tr key={a.id} title={`Hash ${a.hash.slice(0, 16)}…`}>
                  <td className="small">{formatDateTimeDe(a.createdAt)}</td>
                  <td className="small">{a.actorType}</td>
                  <td className="small">
                    <code>{a.action}</code>
                  </td>
                  <td className="small">{a.targetType ?? '–'}</td>
                  <td className="small">{a.tenantName ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Loading />
      )}
    </div>
  );
}
