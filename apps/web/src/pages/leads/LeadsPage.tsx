/**
 * Lead Center (LC01–LC25): kampagnenübergreifende Leadverwaltung. Ohne externes CRM voll nutzbar.
 * Kennzahlen aus echten Daten (Ereignis-/Kohortenwerte gekennzeichnet), lokale Navigation ohne Sidebar.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, CalendarCheck, ChevronRight, Coins, Handshake, Link2, MessageCircle, Plus, Settings2, Sparkles, Upload, UserCheck, Users, Zap } from 'lucide-react';
import { formatCurrencyCents, formatNumber, formatPercent, type ResolvedPeriod } from '@okun/shared';
import { apiGet } from '../../app/api';
import { usePeriod } from '../../app/hooks';
import { Button, Card, ChangePill, Notice, Skeleton } from '../../components/ui';
import { PeriodSelect } from '../../components/PeriodSelect';
import { GrowthAiInput } from '../../components/GrowthAiInput';
import { LeadList } from '../../components/leads/LeadList';
import { startConversation } from '../ai/startConversation';
import { ManualLeadModal, ImportLeadsModal } from './LeadCreateModals';
import { AppointmentsSection, AutomationSection, CrmSection, QualificationSection, SettingsSection } from './LeadCenterSections';

interface Metric {
  current: number | null;
  previous: number | null;
  change: number | null;
}
interface Summary {
  period: ResolvedPeriod;
  kpis: { leads: Metric; appointments: Metric & { cancelled: number }; cpl: Metric & { spendCents: number | null; spendAvailable: boolean }; customers: Metric & { available: boolean } };
  inquiries: number;
  uniqueContacts: number;
  qualified: number;
  appointments: { booked: number; cancelled: number; rescheduled: number };
  revenue: { cents: number | null; currency: string; deals: number; otherCurrencies: (string | null)[] };
}

const LOCAL_NAV = [
  { key: 'pipeline', label: 'Leads & Pipeline', icon: <BarChart3 size={18} aria-hidden /> },
  { key: 'qualification', label: 'Qualifizierung', icon: <UserCheck size={18} aria-hidden /> },
  { key: 'setter', label: 'WhatsApp-Setter (KI)', icon: <MessageCircle size={18} aria-hidden />, to: '/leads/setter' },
  { key: 'appointments', label: 'Termine & Kalender', icon: <CalendarCheck size={18} aria-hidden /> },
  { key: 'crm', label: 'CRM & Integrationen', icon: <Link2 size={18} aria-hidden /> },
  { key: 'automation', label: 'Automatisierung', icon: <Zap size={18} aria-hidden /> },
  { key: 'settings', label: 'Einstellungen', icon: <Settings2 size={18} aria-hidden /> },
] as const;
const SECTIONS = ['performance', 'qualification', 'appointments', 'crm', 'automation', 'settings'] as const;
type Section = (typeof SECTIONS)[number] | 'pipeline';

export default function LeadsPage() {
  const { section } = useParams();
  const navigate = useNavigate();
  const period = usePeriod();
  const active: Section = (SECTIONS as readonly string[]).includes(section ?? '') ? (section as Section) : 'pipeline';
  const q = useQuery({ queryKey: ['leads-summary', period.query], queryFn: () => apiGet<Summary>('/api/leads/summary', period.query) });
  const campaignsQ = useQuery({ queryKey: ['campaign-options'], queryFn: () => apiGet<{ id: string; name: string; status: string }[]>('/api/campaigns/options') });
  const [manual, setManual] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sending, setSending] = useState(false);
  const d = q.data;
  const range = d ? `from=${d.period.current.from}&to=${d.period.current.to}` : '';

  const askAi = async (text: string, focus?: string, attachments: { assetId: string; name: string; mimeType: string }[] = [], transcribed = false) => {
    setSending(true);
    try {
      const id = await startConversation({ contextType: 'lead_center', message: text, focus, attachments, transcribed });
      navigate(`/ai/${id}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Users size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>Lead Center</h1>
            <p>Alle Anfragen aus Meta, Google, OKUN-Formularen, manuellen Einträgen und Importen – an einem Ort.</p>
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }} data-tour="lead-actions">
          <PeriodSelect value={period} />
          <Link to="/leads/performance" className="btn btn--outline" aria-current={active === 'performance' ? 'page' : undefined}>
            <BarChart3 size={16} aria-hidden /> Performance <ChevronRight size={14} aria-hidden />
          </Link>
          <Button icon={<Upload size={16} />} onClick={() => setImporting(true)}>
            Importieren
          </Button>
          <Button variant="primary" icon={<Plus size={16} />} onClick={() => setManual(true)}>
            Lead anlegen
          </Button>
        </div>
      </div>

      {/* LC01–LC05 */}
      <div className="grid grid--5" style={{ marginBottom: 16 }}>
        {!d ? (
          [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height={112} />)
        ) : (
          <>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?${range}`)}>
              <Users className="kpi__icon" size={28} aria-hidden />
              <span className="kpi__label">Leads gesamt</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.inquiries)}</span>
                <ChangePill value={d.kpis.leads.change} />
              </span>
              <span className="kpi__meta">{formatNumber(d.uniqueContacts)} eindeutige Kontakte</span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?${range}&qualification=qualified`)}>
              <UserCheck className="kpi__icon" size={28} aria-hidden />
              <span className="kpi__label">Qualifizierte Leads</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.qualified)}</span>
              </span>
              <span className="kpi__meta">Kohorte: Eingang im Zeitraum</span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?${range}&appointments=booked`)}>
              <CalendarCheck className="kpi__icon" size={28} aria-hidden />
              <span className="kpi__label">Gebuchte Termine</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.appointments.booked)}</span>
              </span>
              <span className="kpi__meta">
                {d.appointments.cancelled} storniert · {d.appointments.rescheduled} umgebucht
              </span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?${range}&customers=true`)}>
              <Handshake className="kpi__icon" size={28} aria-hidden />
              <span className="kpi__label">Neukunden</span>
              <span className="kpi__value-row">
                {d.kpis.customers.available ? <span className="kpi__value num">{formatNumber(d.kpis.customers.current)}</span> : <span className="kpi__value kpi__value--na">Nicht verfügbar</span>}
              </span>
              <span className="kpi__meta">{d.kpis.customers.available ? 'Bestätigte Abschlüsse' : 'CRM verbinden oder Abschlüsse bestätigen'}</span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?${range}&customers=true`)}>
              <Coins className="kpi__icon" size={28} aria-hidden />
              <span className="kpi__label">Umsatz</span>
              <span className="kpi__value-row">{d.revenue.cents === null ? <span className="kpi__value kpi__value--na">Nicht verfügbar</span> : <span className="kpi__value num">{formatCurrencyCents(d.revenue.cents, 'EUR', 0)}</span>}</span>
              <span className="kpi__meta">{d.revenue.cents === null ? 'Kein erfasster Umsatz' : `${d.revenue.deals} Abschlüsse mit Umsatz (CRM/manuell)`}</span>
            </button>
          </>
        )}
      </div>

      <nav className="subnav" aria-label="Bereiche des Lead Centers" data-tour="lead-sections">
        {LOCAL_NAV.map((n) => (
          <Link key={n.key} to={'to' in n ? n.to : `/leads${n.key === 'pipeline' ? '' : `/${n.key}`}`} className="subnav__item" aria-current={active === n.key ? 'page' : undefined}>
            {n.icon} {n.label}
          </Link>
        ))}
      </nav>

      {/* LC14/LC15 */}
      <Card accent style={{ marginBottom: 16 }}>
        <div className="row row--between" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
          <h2 className="card__title" style={{ color: 'var(--brand)' }}>
            <Sparkles size={20} aria-hidden /> Growth AI Lead Assistant
          </h2>
          <Button size="sm" icon={<BarChart3 size={16} />} onClick={() => void askAi('Starte bitte eine Lead-Analyse: Kontakt-, Qualifizierungs-, Termin- und Abschlussquoten sowie Quellen im gewählten Zeitraum, mit priorisierten Maßnahmen und Datenbasis.', 'appointments')}>
            Lead-Analyse starten
          </Button>
        </div>
        <GrowthAiInput draftKey="lead-center" compact busy={sending} placeholder="Frag nach Leads, Quellen oder nächsten Schritten …" onSend={(text, att, tr) => void askAi(text, undefined, att, tr)} />
      </Card>

      {active === 'pipeline' ? <LeadList campaigns={(campaignsQ.data ?? []).filter((c) => c.status !== 'archived')} /> : null}
      {active === 'performance' ? <LeadPerformance d={d} /> : null}
      {active === 'qualification' ? <QualificationSection /> : null}
      {active === 'appointments' ? <AppointmentsSection /> : null}
      {active === 'crm' ? <CrmSection /> : null}
      {active === 'automation' ? <AutomationSection /> : null}
      {active === 'settings' ? <SettingsSection /> : null}

      <ManualLeadModal open={manual} onClose={() => setManual(false)} campaigns={campaignsQ.data ?? []} />
      <ImportLeadsModal open={importing} onClose={() => setImporting(false)} campaigns={campaignsQ.data ?? []} />
    </div>
  );
}

/** LC06: Conversion-Raten und Kosten je Stufe – nur aus echten Daten; fehlende Daten nicht als Null. */
function LeadPerformance({ d }: { d: Summary | undefined }) {
  if (!d) return <Skeleton height={240} />;
  const rate = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : (a / b) * 100);
  const spend = d.kpis.cpl.spendAvailable ? d.kpis.cpl.spendCents : null;
  const per = (n: number | null) => (spend === null || !n ? null : Math.round(spend / n));
  const customers = d.kpis.customers.available ? d.kpis.customers.current : null;
  const rows = [
    { label: 'Leads (Anfragen)', value: d.inquiries, rate: null as number | null, cost: per(d.inquiries) },
    { label: 'Qualifizierte Leads', value: d.qualified, rate: rate(d.qualified, d.inquiries), cost: per(d.qualified) },
    { label: 'Gebuchte Termine', value: d.appointments.booked, rate: rate(d.appointments.booked, d.qualified), cost: per(d.appointments.booked) },
    { label: 'Neukunden', value: customers, rate: rate(customers, d.appointments.booked), cost: per(customers) },
  ];
  return (
    <Card>
      <h2 className="card__title">Lead- und Vertriebsanalyse</h2>
      <p className="muted small">
        Zeitraum {d.period.current.from} – {d.period.current.to}. Quoten beziehen sich auf die jeweils vorherige Stufe im selben Zeitraum (Ereigniswerte, keine Kohortenverfolgung). Kosten = Werbeausgaben ÷ Anzahl, ohne Softwaregebühr.
      </p>
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Stufe</th>
              <th scope="col" className="num">Anzahl</th>
              <th scope="col" className="num">Quote zur Vorstufe</th>
              <th scope="col" className="num">Kosten je Einheit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th scope="row" style={{ fontWeight: 500 }}>
                  {r.label}
                </th>
                <td className="num">{r.value === null ? 'nicht verfügbar' : formatNumber(r.value)}</td>
                <td className="num">{r.rate === null ? '–' : formatPercent(r.rate)}</td>
                <td className="num">{r.cost === null ? '–' : formatCurrencyCents(r.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {spend === null ? (
        <div style={{ marginTop: 12 }}>
          <Notice tone="info">Ohne synchronisierte Werbeausgaben werden keine Kosten je Stufe berechnet.</Notice>
        </div>
      ) : null}
    </Card>
  );
}
