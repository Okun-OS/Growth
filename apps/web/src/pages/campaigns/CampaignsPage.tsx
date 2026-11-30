/**
 * Kampagnenübersicht (K01–K15). Karten repräsentieren reale Kampagnenobjekte; Kennzahlen aus echten
 * Daten, fehlende Werte nie als Null; Plus-Kachel jederzeit erreichbar.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { rememberListUrl } from '../../app/nav-memory';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  CalendarCheck,
  ChevronRight,
  Coins,
  Copy,
  FileText,
  Handshake,
  Layers,
  Megaphone,
  MoreHorizontal,
  Pause,
  Pencil,
  Plus,
  RotateCcw,
  Rocket,
  Search,
  Sparkles,
  Target,
  Trash2,
  Users,
} from 'lucide-react';
import { CAMPAIGN_STATUS_LABEL, formatCurrencyCents, formatNumber, listDays, PLATFORM_STATUS_LABEL, type ResolvedPeriod } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation, usePeriod } from '../../app/hooks';
import { Badge, SandboxBadge, Button, Card, ChangePill, EmptyState, ErrorState, Field, Input, Modal, Skeleton, usePopover } from '../../components/ui';
import { Sparkline } from '../../components/charts/LineChart';
import { PeriodSelect } from '../../components/PeriodSelect';
import { startConversation } from '../ai/startConversation';

interface Metric {
  current: number | null;
  previous: number | null;
  change: number | null;
}

interface CampaignRow {
  id: string;
  name: string;
  shortDescription: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  overall: { attention: boolean; partial: boolean; pending?: boolean; sandbox?: boolean };
  platforms: ('meta' | 'google')[];
  platformStatuses: { platform: string; status: string }[];
  leads: number | null;
  spendCents: number | null;
  cplCents: number | null;
  appointments: number | null;
  dailyBudgetCents: number | null;
  wizardState: Record<string, string>;
  openRecommendations: number;
  spark: { date: string; value: number }[];
  goalType?: string;
}

interface CampaignsResponse {
  period: ResolvedPeriod;
  statusCounts: Record<'all' | 'active' | 'draft' | 'paused' | 'archived' | 'attention', number>;
  campaigns: CampaignRow[];
  kpis: { activeCampaigns: number; leads: Metric; appointments: Metric; spend: { current: number | null; available: boolean } };
}

const STATUS_TONE = { active: 'success', draft: 'neutral', paused: 'warning', archived: 'neutral' } as const;
const PLATFORM_LABEL = { meta: 'Meta Ads', google: 'Google Ads' } as const;

export default function CampaignsPage() {
  const navigate = useNavigate();
  const period = usePeriod('30d');
  const [params, setParams] = useSearchParams();
  useEffect(() => rememberListUrl(`/campaigns${params.toString() ? `?${params.toString()}` : ''}`), [params]);
  const status = (params.get('status') as 'all' | 'active' | 'draft' | 'paused' | 'archived') || 'all';
  const sort = (params.get('sort') as 'newest' | 'name' | 'leads' | 'cpl' | 'performance') || 'newest';
  const [search, setSearch] = useState(params.get('q') ?? '');
  const set = (k: string, v: string | null) =>
    setParams((prev) => {
      const n = new URLSearchParams(prev);
      if (v) n.set(k, v);
      else n.delete(k);
      return n;
    }, { replace: true });

  const q = useQuery({
    queryKey: ['campaigns', { ...period.query, status, sort, q: params.get('q') ?? '' }],
    queryFn: () => apiGet<CampaignsResponse>('/api/campaigns', { ...period.query, status, sort, q: params.get('q') ?? '' }),
  });
  const d = q.data;
  const days = useMemo(() => (d ? listDays(d.period.current) : []), [d]);

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Layers size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>Kampagnen</h1>
            <p>Deine Marketingkampagnen. Alle Projekte, eine zentrale Übersicht.</p>
          </div>
        </div>
        <button
          type="button"
          data-tour="campaign-ai"
          className="card card--accent row"
          style={{ cursor: 'pointer', padding: '14px 20px', gap: 16, textAlign: 'left', color: 'inherit', font: 'inherit' }}
          onClick={async () => navigate(`/ai/${await startConversation({ contextType: 'global', message: '' })}`)}
        >
          <Sparkles size={26} color="var(--brand)" aria-hidden />
          <strong style={{ fontSize: 20, color: 'var(--brand)' }}>Growth AI</strong>
          <span className="small" style={{ maxWidth: 260 }}>
            Kampagnen analysieren, optimieren oder neue erstellen
          </span>
          <ChevronRight size={20} aria-hidden />
        </button>
      </div>

      <div className="grid grid--4" style={{ marginBottom: 20 }}>
        {!d ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} height={104} />)
        ) : (
          <>
            <button type="button" className="card card--glow kpi" onClick={() => set('status', 'active')}>
              <Megaphone className="kpi__icon" size={32} aria-hidden color="var(--brand)" />
              <span className="kpi__label">Aktive Kampagnen</span>
              <span className="kpi__value num">{d.kpis.activeCampaigns}</span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?from=${d.period.current.from}&to=${d.period.current.to}`)}>
              <Users className="kpi__icon" size={32} aria-hidden color="var(--brand)" />
              <span className="kpi__label">Generierte Leads</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.kpis.leads.current)}</span>
                <ChangePill value={d.kpis.leads.change} />
              </span>
            </button>
            <button type="button" className="card card--glow kpi" onClick={() => navigate(`/leads?appointments=qualified_booked&from=${d.period.current.from}&to=${d.period.current.to}`)}>
              <CalendarCheck className="kpi__icon" size={32} aria-hidden color="var(--brand)" />
              <span className="kpi__label">Qualifizierte Termine</span>
              <span className="kpi__value-row">
                <span className="kpi__value num">{formatNumber(d.kpis.appointments.current)}</span>
                <ChangePill value={d.kpis.appointments.change} />
              </span>
            </button>
            <div className="card card--glow kpi">
              <Coins className="kpi__icon" size={32} aria-hidden color="var(--brand)" />
              <span className="kpi__label">Werbeausgaben</span>
              {d.kpis.spend.available ? <span className="kpi__value num">{formatCurrencyCents(d.kpis.spend.current, 'EUR', 0)}</span> : <span className="kpi__value kpi__value--na">Keine Daten</span>}
              <span className="kpi__meta">Nur Werbebudget der Plattformen – ohne Softwaregebühren</span>
            </div>
          </>
        )}
      </div>

      <div className="row row--between" style={{ marginBottom: 16 }}>
        <div className="segmented" role="group" aria-label="Statusfilter">
          {(
            [
              ['all', 'Alle'],
              ['active', 'Aktiv'],
              ['draft', 'Entwürfe'],
              ['paused', 'Pausiert'],
              ['archived', 'Archiviert'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" className="segmented__item" aria-pressed={status === k} onClick={() => set('status', k === 'all' ? null : k)}>
              {label} {d ? `(${d.statusCounts[k]})` : ''}
            </button>
          ))}
        </div>
        <div className="row">
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              set('q', search.trim() || null);
            }}
            className="row"
          >
            <label className="sr-only" htmlFor="campaign-search">
              Kampagnen suchen
            </label>
            <div style={{ position: 'relative' }}>
              <Search size={18} aria-hidden style={{ position: 'absolute', left: 12, top: 13, color: 'var(--muted)' }} />
              <input id="campaign-search" className="input" style={{ paddingLeft: 38, width: 260, borderRadius: 12 }} placeholder="Kampagnen suchen …" value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => set('q', search.trim() || null)} />
            </div>
          </form>
          <label className="sr-only" htmlFor="campaign-sort">
            Sortieren
          </label>
          <select id="campaign-sort" className="select" style={{ width: 'auto', borderRadius: 12 }} value={sort} onChange={(e) => set('sort', e.target.value === 'newest' ? null : e.target.value)}>
            <option value="newest">Sortieren: Neueste zuerst</option>
            <option value="name">Name</option>
            <option value="leads">Leads</option>
            <option value="cpl">Kosten pro Lead</option>
            <option value="performance">Performance (Leads je €)</option>
          </select>
          <PeriodSelect value={period} />
        </div>
      </div>

      {d && params.get('q') ? <p className="muted small" style={{ marginBottom: 10 }}>{d.campaigns.length} Treffer für „{params.get('q')}“</p> : null}
      {q.isError ? <ErrorState message="Kampagnen konnten nicht geladen werden." onRetry={() => void q.refetch()} /> : null}

      <div className="grid grid--3">
        {!d ? [0, 1, 2].map((i) => <Skeleton key={i} height={210} />) : d.campaigns.map((c) => <CampaignCard key={c.id} c={c} days={days} />)}
        {d ? (
          <Link to="/campaigns/new" data-tour="new-campaign" className="card card--dashed campaign-card" style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center', textDecoration: 'none', color: 'inherit' }}>
            <span className="icon-tile" style={{ borderRadius: 99, width: 60, height: 60 }}>
              <Plus size={30} aria-hidden />
            </span>
            <strong style={{ fontSize: 22, color: 'var(--text-strong)' }}>Neue Kampagne starten</strong>
            <span className="muted">In wenigen Minuten zur nächsten Wachstumskampagne.</span>
          </Link>
        ) : null}
      </div>
      {d && d.campaigns.length === 0 && params.get('q') ? <EmptyState icon={<Search size={28} />} title="Keine Kampagne gefunden" text="Passe Suche oder Filter an." /> : null}
    </div>
  );
}

function goalIcon(c: CampaignRow) {
  if (c.status === 'draft') return Rocket;
  if (c.status === 'paused') return Pause;
  return Target;
}

function CampaignCard({ c, days }: { c: CampaignRow; days: string[] }) {
  const navigate = useNavigate();
  const Icon = goalIcon(c);
  const sparkValues = days.map((day) => c.spark.find((s) => s.date === day)?.value ?? 0);
  const steps = Object.values(c.wizardState);
  const missing = steps.filter((s) => s !== 'complete').length;
  return (
    <article className="card card--interactive campaign-card" style={{ position: 'relative' }}>
      <div className="campaign-card__head">
        <span className="icon-tile icon-tile--sm">
          <Icon size={24} aria-hidden />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Link to={c.status === 'draft' ? `/campaigns/${c.id}/setup` : `/campaigns/${c.id}`} className="campaign-card__title">
            {c.name}
          </Link>
          <div className="platform-chips" style={{ marginTop: 4 }}>
            {c.platforms.length ? c.platforms.map((p) => PLATFORM_LABEL[p]).join(' & ') : <span className="muted">Noch keine Plattform</span>}
          </div>
        </div>
        <span className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Badge tone={c.overall.attention ? 'error' : c.overall.pending ? 'warning' : STATUS_TONE[c.status]} dot>
            {c.overall.attention ? 'Handlungsbedarf' : c.overall.pending ? 'In Prüfung' : c.overall.partial ? 'Teilaktiv' : CAMPAIGN_STATUS_LABEL[c.status]}
          </Badge>
          {c.overall.sandbox ? <SandboxBadge label="Testmodus" title="Über eine Testverbindung veröffentlicht – keine echte Auslieferung" /> : null}
        </span>
        <CardMenu c={c} />
      </div>

      {c.status === 'draft' ? (
        <div className="card" style={{ background: 'var(--surface-2)', padding: 16 }}>
          <div className="row">
            <FileText size={22} color="var(--brand)" aria-hidden />
            <div style={{ flex: 1 }}>
              <strong>Bereit zur Bearbeitung</strong>
              <p className="muted small">{missing ? `${missing} Schritte offen – Angaben ergänzen.` : 'Alle Schritte vollständig – Prüfung und Freigabe stehen aus.'}</p>
            </div>
            <Button size="sm" onClick={() => navigate(`/campaigns/${c.id}/setup`)}>
              Weiter bearbeiten
            </Button>
          </div>
        </div>
      ) : (
        <div className="campaign-card__metrics">
          <div>
            <span className="metric__label">Leads</span>
            <span className="metric__value">{c.leads === null ? '–' : formatNumber(c.leads)}</span>
          </div>
          <div>
            <span className="metric__label">CPL</span>
            <span className="metric__value">{c.cplCents === null ? '–' : formatCurrencyCents(c.cplCents)}</span>
          </div>
          <div>
            <span className="metric__label">Termine</span>
            <span className="metric__value">{c.appointments === null ? '–' : formatNumber(c.appointments)}</span>
          </div>
          <div>
            <span className="metric__label">Budget / Tag</span>
            <span className="metric__value">{c.dailyBudgetCents === null ? '–' : formatCurrencyCents(c.dailyBudgetCents, 'EUR', 0)}</span>
          </div>
          <div style={{ position: 'relative', height: 38 }} aria-hidden>
            <Sparkline values={sparkValues} />
          </div>
        </div>
      )}

      <div className="row row--between" style={{ marginTop: 'auto' }}>
        <span className="small">
          {c.overall.attention ? (
            <span style={{ color: 'var(--warning)' }}>
              <AlertTriangle size={16} aria-hidden style={{ verticalAlign: 'text-bottom' }} /> {c.platformStatuses.filter((p) => ['error', 'rejected'].includes(p.status)).map((p) => `${p.platform === 'meta' ? 'Meta' : 'Google'}: ${PLATFORM_STATUS_LABEL[p.status as keyof typeof PLATFORM_STATUS_LABEL]}`).join(', ')}
            </span>
          ) : c.openRecommendations ? (
            <span style={{ color: 'var(--brand-light)' }}>
              <Sparkles size={16} aria-hidden style={{ verticalAlign: 'text-bottom' }} /> {c.openRecommendations} Optimierung{c.openRecommendations > 1 ? 'en' : ''} empfohlen
            </span>
          ) : (
            <span className="muted">{c.status === 'draft' ? 'Noch nicht veröffentlicht' : c.status === 'paused' ? 'Aktuell pausiert' : 'Keine offenen Empfehlungen'}</span>
          )}
        </span>
        <span className="small" aria-hidden>
          Kampagne öffnen <ChevronRight size={16} style={{ verticalAlign: 'text-bottom' }} />
        </span>
      </div>
    </article>
  );
}

function CardMenu({ c }: { c: CampaignRow }) {
  const pop = usePopover();
  const navigate = useNavigate();
  const [rename, setRename] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [name, setName] = useState(c.name);
  const inv = { invalidate: [['campaigns'], ['dashboard']] };
  const update = useActionMutation('campaign.updateDraft', inv);
  const duplicate = useActionMutation<{ campaignId: string }, { campaignId: string }>('campaign.duplicate', { ...inv, onSuccess: (r) => navigate(`/campaigns/${r.data.campaignId}/setup`) });
  const archive = useActionMutation('campaign.archive', inv);
  const restore = useActionMutation('campaign.restore', inv);
  const del = useActionMutation('campaign.deleteDraft', inv);

  return (
    <div ref={pop.ref} style={{ position: 'relative', zIndex: 2 }}>
      <button type="button" className="icon-btn" aria-label={`Aktionen für ${c.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={(e) => { e.stopPropagation(); pop.toggle(); }}>
        <MoreHorizontal size={20} />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" style={{ width: 240 }}>
          <button type="button" role="menuitem" className="menu__item" onClick={() => navigate(c.status === 'draft' ? `/campaigns/${c.id}/setup` : `/campaigns/${c.id}`)}>
            <ChevronRight size={16} /> Öffnen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); setRename(true); }}>
            <Pencil size={16} /> Umbenennen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); duplicate.mutate({ campaignId: c.id }); }}>
            <Copy size={16} /> Duplizieren
          </button>
          {c.status === 'archived' ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); restore.mutate({ campaignId: c.id }); }}>
              <RotateCcw size={16} /> Wiederherstellen
            </button>
          ) : c.status !== 'active' ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); archive.mutate({ campaignId: c.id }); }}>
              <Archive size={16} /> Archivieren
            </button>
          ) : (
            <span className="menu__item muted small" aria-disabled="true">
              <Archive size={16} /> Archivieren erst nach Pausieren
            </span>
          )}
          {c.status === 'draft' ? (
            <button type="button" role="menuitem" className="menu__item" style={{ color: '#f87171' }} onClick={() => { pop.setOpen(false); setConfirmDelete(true); }}>
              <Trash2 size={16} /> Entwurf löschen
            </button>
          ) : null}
          {c.status === 'active' || c.status === 'paused' ? (
            <button type="button" role="menuitem" className="menu__item" onClick={() => navigate(`/campaigns/${c.id}/ads`)}>
              <Handshake size={16} /> Pausieren/Fortsetzen im Anzeigenmanager
            </button>
          ) : null}
        </div>
      ) : null}
      <Modal
        open={rename}
        onClose={() => setRename(false)}
        title="Kampagne umbenennen"
        footer={
          <>
            <Button onClick={() => setRename(false)}>Abbrechen</Button>
            <Button variant="primary" loading={update.isPending} disabled={name.trim().length < 2} onClick={() => update.mutate({ campaignId: c.id, name: name.trim() }, { onSuccess: () => setRename(false) })}>
              Speichern
            </Button>
          </>
        }
      >
        <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}</Field>
      </Modal>
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Entwurf endgültig löschen?"
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Abbrechen</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate({ campaignId: c.id, confirm: true }, { onSuccess: () => setConfirmDelete(false) })}>
              Endgültig löschen
            </Button>
          </>
        }
      >
        <p>„{c.name}“ wird mit Strategie und Einstellungen gelöscht. Das ist nur bei nie veröffentlichten Entwürfen ohne Leads möglich und kann nicht rückgängig gemacht werden.</p>
      </Modal>
    </div>
  );
}
