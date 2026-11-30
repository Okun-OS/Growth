/**
 * Übersicht / Growth Cockpit (D02, D07–D20). Alle Zahlen aus echten Daten; fehlende Daten werden
 * als solche gekennzeichnet, nie als erfundene Null.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Brain, CalendarCheck, Coins, Handshake, ImagePlus, ListChecks, Megaphone, ShieldCheck, Sparkles, Users, Zap, BarChart3, ArrowRight, Info } from 'lucide-react';
import { formatCurrencyCents, formatNumber, type ResolvedPeriod } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation, usePeriod } from '../../app/hooks';
import type { OnboardingData } from '../onboarding/OnboardingPage';
import { Button, Card, ChangePill, ErrorState, Modal, Panel, ProgressBar, Skeleton, Badge } from '../../components/ui';
import { LineChart, Sparkline } from '../../components/charts/LineChart';
import { GrowthAiInput } from '../../components/GrowthAiInput';
import { PeriodSelect } from '../../components/PeriodSelect';
import { startConversation } from '../ai/startConversation';

interface Metric {
  current: number | null;
  previous: number | null;
  change: number | null;
}

interface DashboardData {
  greeting: { key: string; title: string; accent: string; text: string };
  period: ResolvedPeriod;
  kpis: {
    leads: Metric;
    appointments: Metric & { cancelled: number; unqualified: number };
    cpl: Metric & { spendCents: number | null; attributableLeads: number; spendAvailable: boolean; partial: boolean };
    customers: Metric & { available: boolean };
    lastSyncedAt: string | null;
  };
  series: { date: string; value: number | null }[];
  campaigns: { total: number; active: number; drafts: number; paused: number };
  recommendations: {
    id: string;
    title: string;
    summary: string;
    expectedImpact: string;
    campaignId: string | null;
    risks: string[];
    costImpactCents: number | null;
    rationale: { period: { from: string; to: string }; dataBasis: string[]; hypotheses: string[]; assumptions: string[]; uncertainty: string; alternatives: string[]; dataFreshness: string };
  }[];
}

export default function OverviewPage() {
  const navigate = useNavigate();
  const period = usePeriod('30d');
  const q = useQuery({ queryKey: ['dashboard', period.query], queryFn: () => apiGet<DashboardData>('/api/dashboard', period.query), refetchInterval: 120_000 });
  const [creativePicker, setCreativePicker] = useState(false);
  const [recOpen, setRecOpen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const d = q.data;
  const range = d?.period.current;

  const leadsLink = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ from: range?.from ?? '', to: range?.to ?? '', ...extra });
    return `/leads?${p.toString()}`;
  };

  const askAi = async (text: string, focus?: string, attachments: { assetId: string; name: string; mimeType: string }[] = [], transcribed = false) => {
    setSending(true);
    try {
      const id = await startConversation({ contextType: 'global', message: text, focus, attachments, transcribed });
      navigate(`/ai/${id}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="page">
      <section aria-labelledby="greeting" style={{ padding: '8px 0 28px' }}>
        <p className="eyebrow">Dein Growth Cockpit</p>
        {d ? (
          <>
            <h1 id="greeting" className="hero-title">
              {d.greeting.title} <span className="accent">{d.greeting.accent}</span>
            </h1>
            <p style={{ fontSize: 19, opacity: 0.9 }}>{d.greeting.text}</p>
          </>
        ) : (
          <>
            <h1 id="greeting" className="sr-only">Übersicht</h1>
            <Skeleton height={56} width="min(640px, 100%)" style={{ margin: '14px 0 10px' }} />
            <Skeleton height={22} width="min(520px, 90%)" />
          </>
        )}
      </section>

      <div style={{ margin: '4px 0 22px' }}>
        <GrowthAiInput tourId="growth-ai" draftKey="overview" busy={sending} onSend={(text, att, tr) => void askAi(text, undefined, att, tr)} />
      </div>

      <OnboardingCard />
      <GuidanceCard />

      <nav className="quick-actions" aria-label="Schnellaktionen" style={{ marginBottom: 32 }} data-tour="quick-actions">
        <button type="button" className="quick-action" onClick={() => navigate('/campaigns/new')}>
          <Megaphone size={20} aria-hidden /> Neue Kampagne starten
        </button>
        <button type="button" className="quick-action" onClick={() => setCreativePicker(true)}>
          <ImagePlus size={20} aria-hidden /> Creatives erstellen
        </button>
        <button type="button" className="quick-action" onClick={() => void askAi('Analysiere bitte die Performance meiner Kampagnen und zeige mir priorisierte Verbesserungen mit Begründung.', 'performance')}>
          <Zap size={20} aria-hidden /> Performance verbessern
        </button>
        <button type="button" className="quick-action" onClick={() => void askAi('Wie kann ich mehr qualifizierte Termine aus meinen Leads gewinnen? Prüfe Kontaktquote, Qualifizierung, Follow-ups und Engpässe.', 'appointments')}>
          <CalendarCheck size={20} aria-hidden /> Mehr Termine generieren
        </button>
      </nav>

      {q.isError ? <ErrorState message="Die Übersicht konnte nicht geladen werden." onRetry={() => void q.refetch()} /> : null}

      <div className="row row--between" style={{ marginBottom: 12 }}>
        <h2 style={{ fontSize: 20 }}>Dein Wachstum</h2>
        <PeriodSelect value={period} />
      </div>

      <div className="grid grid--4" style={{ marginBottom: 16 }} data-tour="kpis">
        {!d ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} height={118} />)
        ) : (
          <>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsLink())} aria-label={`Generierte Leads: ${formatNumber(d.kpis.leads.current)}. Öffnet die Leadliste für den Zeitraum.`}>
              <Users className="kpi__icon" size={34} aria-hidden />
              <span className="kpi__label">Generierte Leads</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.kpis.leads.current)}</span>
                <ChangePill value={d.kpis.leads.change} />
              </span>
              <Sparkline values={d.series.map((s) => s.value)} />
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsLink({ appointments: 'qualified_booked' }))}>
              <CalendarCheck className="kpi__icon" size={34} aria-hidden />
              <span className="kpi__label">Qualifizierte Termine</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.kpis.appointments.current)}</span>
                <ChangePill value={d.kpis.appointments.change} />
              </span>
              {d.kpis.appointments.cancelled ? <span className="kpi__meta">{d.kpis.appointments.cancelled} storniert (nicht gezählt)</span> : null}
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/campaigns?period=${period.preset}${period.query.from ? `&from=${period.query.from}&to=${period.query.to}` : ''}&sort=cpl`)}>
              <Coins className="kpi__icon" size={34} aria-hidden />
              <span className="kpi__label">Kosten pro Lead</span>
              <span className="kpi__value-row">
                {d.kpis.cpl.current === null ? <span className="kpi__value num">–</span> : <span className="kpi__value num">{formatCurrencyCents(d.kpis.cpl.current)}</span>}
                <ChangePill value={d.kpis.cpl.change} invert />
              </span>
              <span className="kpi__meta">
                {!d.kpis.cpl.spendAvailable ? 'Keine Ausgabedaten von Werbeplattformen' : d.kpis.cpl.attributableLeads === 0 ? 'Ohne zugeordnete Leads kein CPL' : d.kpis.cpl.partial ? 'Teilweise synchronisierte Daten' : 'Werbeausgaben ÷ zugeordnete Leads'}
              </span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsLink({ customers: 'true' }))}>
              <Handshake className="kpi__icon" size={34} aria-hidden />
              <span className="kpi__label">Neukunden</span>
              <span className="kpi__value-row">
                {d.kpis.customers.available ? <span className="kpi__value num">{formatNumber(d.kpis.customers.current)}</span> : <span className="kpi__value kpi__value--na">Nicht verfügbar</span>}
                <ChangePill value={d.kpis.customers.change} />
              </span>
              {!d.kpis.customers.available ? <span className="kpi__meta">CRM verbinden oder Abschlüsse bestätigen</span> : null}
            </button>
          </>
        )}
      </div>

      <div className="grid grid--dashboard">
        <Card glow>
          <div className="card__header">
            <div>
              <h2 className="card__title">
                <BarChart3 size={22} aria-hidden /> Lead-Entwicklung
              </h2>
              <p className="card__subtitle">Neue Leads je Tag im gewählten Zeitraum (ohne Dubletten und Testleads).</p>
            </div>
          </div>
          {d ? (
            <LineChart
              ariaLabel="Lead-Entwicklung: neue Leads je Tag"
              dates={d.series.map((s) => s.date)}
              series={[{ key: 'leads', label: 'Neue Leads', color: 'var(--series-1)', values: d.series.map((s) => s.value) }]}
              onSelectDate={(date) => navigate(`/leads?from=${date}&to=${date}`)}
              selectHint="Klicken öffnet die Leads des Tages"
            />
          ) : (
            <Skeleton height={260} />
          )}
          {d?.kpis.lastSyncedAt ? <p className="muted small">Letzte Synchronisierung der Werbedaten: {new Date(d.kpis.lastSyncedAt).toLocaleString('de-DE')}</p> : null}
        </Card>

        <Card accent id="empfehlungen">
          <div className="card__header">
            <h2 className="card__title" style={{ color: 'var(--brand)' }}>
              <Sparkles size={22} aria-hidden /> Growth AI Empfehlung
            </h2>
            <Button size="sm" icon={<Brain size={16} />} onClick={() => void askAi('Erstelle bitte eine transparente KI-Analyse meiner Kampagnen: Zeitraum, Datengrundlage, Ursachenhypothesen, Annahmen und Unsicherheit.', 'analysis')}>
              KI-Analyse
            </Button>
          </div>
          {!d ? (
            <Skeleton height={160} />
          ) : d.recommendations[0] ? (
            <div className="stack">
              <h3 style={{ fontSize: 26 }}>{d.recommendations[0].title}</h3>
              <p>{d.recommendations[0].summary}</p>
              <p className="muted small">Erwartete Wirkung: {d.recommendations[0].expectedImpact}</p>
              <div>
                <Button variant="primary" onClick={() => setRecOpen(d.recommendations[0]!.id)}>
                  Vorschlag ansehen <ArrowRight size={18} aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <div className="stack">
              <h3 style={{ fontSize: 22 }}>Noch kein belastbarer Vorschlag</h3>
              <p className="muted">
                {d.campaigns.active === 0
                  ? 'Es läuft noch keine veröffentlichte Kampagne. Empfehlungen entstehen erst aus echten Leistungsdaten – ohne ausreichende Datengrundlage gibt es keinen erfundenen Vorschlag.'
                  : 'Für die laufenden Kampagnen liegen noch nicht genug Daten für eine belastbare Empfehlung vor (Mindestdatenmenge und Lernphase werden berücksichtigt).'}
              </p>
              <div>
                <Button variant="outline" onClick={() => navigate(d.campaigns.total ? '/campaigns' : '/campaigns/new')}>
                  {d.campaigns.total ? 'Zu den Kampagnen' : 'Erste Kampagne starten'}
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>

      <CreativePicker open={creativePicker} onClose={() => setCreativePicker(false)} />
      {d ? <RecommendationPanel rec={d.recommendations.find((r) => r.id === recOpen) ?? null} onClose={() => setRecOpen(null)} /> : null}
    </div>
  );
}

/** O16/O37: Einrichtungsstand mit nächstem sinnvollen Schritt, solange das Onboarding nicht abgeschlossen ist. */
function OnboardingCard() {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['onboarding'], queryFn: () => apiGet<OnboardingData>('/api/onboarding') });
  const dismiss = useActionMutation<{ action: 'dismiss' }>('onboarding.finish', { invalidate: [['onboarding']], successToast: false });
  const d = q.data;
  if (!d || d.completedAt || d.dismissedAt) return null;
  return (
    <Card style={{ marginBottom: 22 }}>
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div style={{ flex: '1 1 320px' }}>
          <h2 className="card__title">Einrichtung: {d.percent} % der Pflichtschritte erledigt</h2>
          <div style={{ margin: '8px 0' }}>
            <ProgressBar value={d.percent} label="Einrichtungsfortschritt" />
          </div>
          {d.next ? <p className="small">Nächster Schritt: {d.next.label}</p> : null}
        </div>
        <div className="row">
          <Button size="sm" variant="ghost" loading={dismiss.isPending} onClick={() => dismiss.mutate({ action: 'dismiss' })}>
            Ausblenden
          </Button>
          <Button size="sm" variant="primary" onClick={() => navigate('/onboarding')}>
            Einrichtung fortsetzen
          </Button>
        </div>
      </div>
    </Card>
  );
}

interface GuidanceItem {
  key: string;
  kind: 'blocked' | 'decision' | 'missing' | 'opportunity';
  severity: 'high' | 'medium' | 'low';
  title: string;
  text: string;
  linkPath: string;
  linkLabel: string;
}

const GUIDANCE_ICON = { blocked: AlertTriangle, decision: ShieldCheck, missing: ListChecks, opportunity: Sparkles } as const;

/** O39: Was gerade blockiert ist, fehlt oder auf eine Entscheidung wartet – nur aus echten Zuständen, ohne Kosten. */
function GuidanceCard() {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['guidance'], queryFn: () => apiGet<GuidanceItem[]>('/api/guidance'), refetchInterval: 120_000 });
  const ob = useQuery({ queryKey: ['onboarding'], queryFn: () => apiGet<OnboardingData>('/api/onboarding') });
  const [all, setAll] = useState(false);
  const onboardingVisible = Boolean(ob.data && !ob.data.completedAt && !ob.data.dismissedAt);
  const items = (q.data ?? []).filter((i) => !(i.key === 'onboarding' && onboardingVisible));
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, 4);
  return (
    <Card style={{ marginBottom: 22 }} aria-labelledby="guidance-title">
      <h2 className="card__title" id="guidance-title">
        <ListChecks size={20} aria-hidden /> Was jetzt wichtig ist
      </h2>
      <ul className="guidance-list">
        {shown.map((i) => {
          const Icon = GUIDANCE_ICON[i.kind];
          return (
            <li key={i.key} className="guidance-item" data-severity={i.severity}>
              <Icon size={18} aria-hidden className="guidance-item__icon" />
              <div className="guidance-item__body">
                <strong>{i.title}</strong>
                <span className="muted small">{i.text}</span>
              </div>
              <Button size="sm" onClick={() => (i.linkPath.startsWith('/overview#') ? document.getElementById(i.linkPath.split('#')[1]!)?.scrollIntoView({ behavior: 'smooth' }) : navigate(i.linkPath))}>
                {i.linkLabel} <ArrowRight size={14} aria-hidden />
              </Button>
            </li>
          );
        })}
      </ul>
      {items.length > shown.length ? (
        <button type="button" className="link-btn small" onClick={() => setAll(true)}>
          Alle {items.length} Hinweise anzeigen
        </button>
      ) : null}
    </Card>
  );
}

/** D10: Kampagnenauswahl – bei genau einer Kampagne direkt ins Studio, ohne Kampagne zur Erstellung. Kein Bild wird durch den Klick generiert. */
function CreativePicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['campaign-options'], queryFn: () => apiGet<{ id: string; name: string; status: string }[]>('/api/campaigns/options'), enabled: open });
  const list = (q.data ?? []).filter((c) => c.status !== 'archived');
  if (open && q.data && list.length === 1) {
    onClose();
    navigate(`/campaigns/${list[0]!.id}/creatives`);
  }
  return (
    <Modal open={open && !(q.data && list.length === 1)} onClose={onClose} title="Für welche Kampagne?">
      {q.isLoading ? <Skeleton height={120} /> : null}
      {q.data && list.length === 0 ? (
        <div className="stack">
          <p>Creatives gehören immer zu einer Kampagne. Lege zuerst eine Kampagne an.</p>
          <Button variant="primary" onClick={() => { onClose(); navigate('/campaigns/new'); }}>
            Neue Kampagne anlegen
          </Button>
        </div>
      ) : null}
      <div className="stack" style={{ gap: 8 }}>
        {list.map((c) => (
          <button key={c.id} type="button" className="choice" onClick={() => { onClose(); navigate(`/campaigns/${c.id}/creatives`); }}>
            <span style={{ flex: 1 }}>
              <span className="choice__title">{c.name}</span>
            </span>
            <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{c.status === 'active' ? 'Aktiv' : c.status === 'draft' ? 'Entwurf' : 'Pausiert'}</Badge>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function RecommendationPanel({ rec, onClose }: { rec: DashboardData['recommendations'][number] | null; onClose: () => void }) {
  const navigate = useNavigate();
  if (!rec) return null;
  return (
    <Panel open onClose={onClose} title={rec.title} subtitle="Vorschlag der Growth Optimization Engine – keine Prognosegarantie">
      <div className="stack">
        <p>{rec.summary}</p>
        <Card>
          <h3 style={{ fontSize: 16 }}>Datengrundlage</h3>
          <p className="muted small">
            Zeitraum {rec.rationale.period.from} bis {rec.rationale.period.to} · {rec.rationale.dataFreshness}
          </p>
          <ul>{rec.rationale.dataBasis.map((x) => <li key={x}>{x}</li>)}</ul>
        </Card>
        <Card>
          <h3 style={{ fontSize: 16 }}>Ursachenhypothesen & Annahmen</h3>
          <ul>{[...rec.rationale.hypotheses, ...rec.rationale.assumptions].map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="muted small">Unsicherheit: {rec.rationale.uncertainty}</p>
        </Card>
        <Card>
          <h3 style={{ fontSize: 16 }}>Nutzen, Kosten, Risiken</h3>
          <p>Erwartete Wirkung: {rec.expectedImpact}</p>
          <p>Kosten: {rec.costImpactCents === null ? 'keine zusätzlichen Werbeausgaben' : formatCurrencyCents(rec.costImpactCents)}</p>
          <ul>{rec.risks.map((x) => <li key={x}>{x}</li>)}</ul>
          {rec.rationale.alternatives.length ? (
            <>
              <h4>Alternativen</h4>
              <ul>{rec.rationale.alternatives.map((x) => <li key={x}>{x}</li>)}</ul>
            </>
          ) : null}
        </Card>
        <div className="notice notice--info">
          <Info size={18} aria-hidden />
          <span>Freigeben, Anpassen, Später oder Ablehnen erfolgen im betroffenen Kampagnen-Workspace gemäß deinem Automatisierungsmodus. Ein Klick hier löst keine Werbeausgabe aus.</span>
        </div>
        {rec.campaignId ? (
          <Button variant="primary" onClick={() => navigate(`/campaigns/${rec.campaignId}/automation?rec=${rec.id}`)}>
            Im Kampagnen-Workspace entscheiden
          </Button>
        ) : null}
      </div>
    </Panel>
  );
}
