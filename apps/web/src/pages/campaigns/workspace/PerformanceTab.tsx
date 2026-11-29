/**
 * Performance (C16–C30): Stammdaten, Zielerreichung, vier KPIs, Diagramme, Creatives, Empfehlungen, Aufgaben.
 * C22 verlangt Mengen und Euro auf getrennten Achsen: umgesetzt als zwei untereinander liegende Diagramme mit
 * gemeinsamer Zeitachse (keine Doppelachse in einem Diagramm). CPL wird nie kumuliert.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, CalendarCheck, ChevronDown, ChevronRight, Coins, Handshake, ImagePlus, ListTodo, Pencil, Sparkles, Target, Users } from 'lucide-react';
import {
  AUTOMATION_MODE_LABEL,
  CAMPAIGN_GOAL_LABEL,
  formatCurrencyCents,
  formatDateDe,
  formatNumber,
} from '@okun/shared';
import { useActionMutation, type usePeriod } from '../../../app/hooks';
import { Badge, Button, Card, ChangePill, Input, Modal, Notice, ProgressBar, Segmented } from '../../../components/ui';
import { LineChart } from '../../../components/charts/LineChart';
import { PLATFORM_NAME, type WorkspaceData } from './types';

export function PerformanceTab({ d, period }: { d: WorkspaceData; period: ReturnType<typeof usePeriod> }) {
  const navigate = useNavigate();
  const c = d.campaign;
  const [costOpen, setCostOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [mode, setMode] = useState<'daily' | 'cumulative'>('daily');
  const periodQs = `period=${period.preset}${period.query.from ? `&from=${period.query.from}&to=${period.query.to}` : ''}`;
  const leadsTab = (extra = '') => `/campaigns/${c.id}/leads?${periodQs}${extra}`;
  const editTarget = c.status === 'draft' ? `/campaigns/${c.id}/setup` : `/campaigns/${c.id}/settings`;

  const countSeries = useMemo(() => {
    const cum = (vals: (number | null)[]) => {
      let acc = 0;
      return vals.map((v) => (v === null ? null : (acc += v)));
    };
    const L = d.series.map((s) => s.leads);
    const A = d.series.map((s) => s.appointments);
    return mode === 'cumulative' ? { leads: cum(L), appts: cum(A) } : { leads: L, appts: A };
  }, [d.series, mode]);

  const k = d.kpis;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="grid grid--ws-top">
        {/* C16 Stammdaten */}
        <Card>
          <div className="card__header">
            <h2 className="card__title">Kampagnenüberblick</h2>
            <Button size="sm" icon={<Pencil size={14} />} onClick={() => navigate(editTarget)}>
              Kampagne bearbeiten
            </Button>
          </div>
          <dl className="dl dl--2">
            <dt>Ziel</dt>
            <dd>{c.goalType ? CAMPAIGN_GOAL_LABEL[c.goalType] : 'Nicht festgelegt'}</dd>
            <dt>Angebot</dt>
            <dd>{d.offer?.name ?? 'Nicht festgelegt'}</dd>
            <dt>Zielgruppe</dt>
            <dd>{[...(c.audience?.decisionMakers ?? []), ...(c.audience?.industries ?? [])].slice(0, 4).join(', ') || 'Nicht festgelegt'}</dd>
            <dt>Laufzeit</dt>
            <dd>{c.startDate ? `${formatDateDe(c.startDate)}${c.endDate ? ` – ${formatDateDe(c.endDate)}` : ' · ohne Enddatum'}` : 'Nicht festgelegt'}</dd>
            <dt>Budget</dt>
            <dd>{c.budgetAmountCents ? `${formatCurrencyCents(c.budgetAmountCents)} ${c.budgetType === 'daily' ? 'pro Tag (geplant)' : 'gesamt (geplant)'}` : 'Nicht festgelegt'}</dd>
            <dt>Plattformen</dt>
            <dd>{c.platforms.map((p) => PLATFORM_NAME[p]).join(' & ') || '–'}</dd>
            <dt>Automatisierung</dt>
            <dd>{AUTOMATION_MODE_LABEL[c.automationMode]}</dd>
          </dl>
        </Card>

        {/* C17 Zielerreichung */}
        <Card glow>
          <div className="card__header">
            <h2 className="card__title">
              <Target size={20} aria-hidden /> Zielerreichung
            </h2>
          </div>
          {d.goalProgress ? (
            <button type="button" className="goal" onClick={() => setGoalOpen(true)} aria-label={`Zielerreichung ${Math.round((d.goalProgress.actual / d.goalProgress.target) * 100)} Prozent – Details`}>
              <span className="goal__value num">{Math.min(999, Math.round((d.goalProgress.actual / d.goalProgress.target) * 100))} %</span>
              <ProgressBar value={Math.min(100, (d.goalProgress.actual / d.goalProgress.target) * 100)} label="Zielerreichung" />
              <span className="muted small">
                {formatNumber(d.goalProgress.actual)} von {formatNumber(d.goalProgress.target)} {c.goalType === 'appointments' ? 'Terminen' : c.goalType === 'sales' ? 'Neukunden' : 'Leads'}
              </span>
            </button>
          ) : (
            <div className="stack">
              <p className="muted">{c.goalType === 'awareness' ? 'Bekanntheitsziele werden über Reichweite gemessen – Reichweitendaten liegen erst nach Plattformabgleich vor.' : 'Noch kein messbarer Zielwert definiert. Ohne Zielwert gibt es keine Prozentangabe.'}</p>
              {c.goalType !== 'awareness' ? (
                <div>
                  <Button size="sm" onClick={() => navigate(`/campaigns/${c.id}/settings#ziel`)}>
                    Ziel definieren
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </Card>
      </div>

      {/* C18–C21 */}
      <div className="grid grid--4">
        <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsTab())}>
          <Users className="kpi__icon" size={30} aria-hidden />
          <span className="kpi__label">Generierte Leads</span>
          <span className="kpi__value-row">
            <span className="kpi__value num">{formatNumber(k.leads.current)}</span>
            <ChangePill value={k.leads.change} />
          </span>
        </button>
        <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsTab('&appointments=qualified_booked'))}>
          <CalendarCheck className="kpi__icon" size={30} aria-hidden />
          <span className="kpi__label">Qualifizierte Termine</span>
          <span className="kpi__value-row">
            <span className="kpi__value num">{formatNumber(k.appointments.current)}</span>
            <ChangePill value={k.appointments.change} />
          </span>
          {k.appointments.cancelled ? <span className="kpi__meta">{k.appointments.cancelled} storniert (nicht gezählt)</span> : null}
        </button>
        <button type="button" className="card card--glow kpi" onClick={() => setCostOpen(true)}>
          <Coins className="kpi__icon" size={30} aria-hidden />
          <span className="kpi__label">Kosten pro Lead</span>
          <span className="kpi__value-row">
            <span className="kpi__value num">{k.cpl.current === null ? '–' : formatCurrencyCents(k.cpl.current)}</span>
            <ChangePill value={k.cpl.change} invert />
          </span>
          <span className="kpi__meta">{!k.cpl.spendAvailable ? 'Keine Ausgabedaten von Werbeplattformen' : k.cpl.attributableLeads === 0 ? 'Ohne zugeordnete Leads kein CPL' : k.cpl.partial ? 'Teilweise synchronisiert' : 'Werbeausgaben ÷ zugeordnete Leads'}</span>
        </button>
        <button type="button" className="card card--glow kpi" onClick={() => navigate(leadsTab('&customers=true'))}>
          <Handshake className="kpi__icon" size={30} aria-hidden />
          <span className="kpi__label">Neukunden</span>
          <span className="kpi__value-row">
            {k.customers.available ? <span className="kpi__value num">{formatNumber(k.customers.current)}</span> : <span className="kpi__value kpi__value--na">Nicht verfügbar</span>}
            <ChangePill value={k.customers.change} />
          </span>
          {!k.customers.available ? <span className="kpi__meta">CRM verbinden oder Abschlüsse bestätigen</span> : null}
        </button>
      </div>

      {/* C22/C23 */}
      <Card glow>
        <div className="card__header">
          <div>
            <h2 className="card__title">Performance-Entwicklung</h2>
            <p className="card__subtitle">
              {formatDateDe(d.period.current.from)} – {formatDateDe(d.period.current.to)} · Zeitzone {d.period.timezone}
            </p>
          </div>
          <Segmented
            label="Darstellung der Mengen"
            value={mode}
            onChange={(v) => setMode(v as 'daily' | 'cumulative')}
            options={[
              { value: 'daily', label: 'Tageswerte' },
              { value: 'cumulative', label: 'Kumuliert' },
            ]}
          />
        </div>
        <h3 className="chart-title">Leads und qualifizierte Termine (Anzahl)</h3>
        <LineChart
          ariaLabel="Leads und qualifizierte Termine je Tag"
          dates={d.series.map((s) => s.date)}
          series={[
            { key: 'leads', label: 'Leads', color: 'var(--series-1)', values: countSeries.leads },
            { key: 'appointments', label: 'Qualifizierte Termine', color: 'var(--series-2)', values: countSeries.appts, area: false },
          ]}
          toggleable
          height={230}
          onSelectDate={(date) => navigate(leadsTab(`&day=${date}`))}
          selectHint="Klicken öffnet die Leads des Tages"
        />
        <h3 className="chart-title" style={{ marginTop: 18 }}>
          Kosten pro Lead (Euro, je Tag – nicht kumuliert)
        </h3>
        <LineChart
          ariaLabel="Kosten pro Lead je Tag in Euro"
          dates={d.series.map((s) => s.date)}
          series={[{ key: 'cpl', label: 'Kosten pro Lead', color: 'var(--series-1)', values: d.series.map((s) => s.cplCents) }]}
          height={170}
          formatValue={(v) => formatCurrencyCents(v, 'EUR', 0)}
          onSelectDate={() => setCostOpen(true)}
          selectHint="Klicken öffnet die Kostenaufschlüsselung"
        />
        {!k.cpl.spendAvailable ? <p className="muted small">Ohne synchronisierte Werbeausgaben gibt es keine CPL-Werte – fehlende Tage werden als Lücke gezeigt, nicht als 0 €.</p> : null}
        {k.lastSyncedAt ? <p className="muted small">Letzte Synchronisierung der Werbedaten: {new Date(k.lastSyncedAt).toLocaleString('de-DE')}</p> : null}
      </Card>

      <div className="grid grid--3">
        <CreativesCard d={d} />
        <RecommendationsCard d={d} />
        <TasksCard d={d} />
      </div>

      <CostModal open={costOpen} onClose={() => setCostOpen(false)} d={d} />
      <Modal open={goalOpen} onClose={() => setGoalOpen(false)} title="Zielerreichung">
        {d.goalProgress ? (
          <dl className="dl">
            <dt>Zielwert</dt>
            <dd>{formatNumber(d.goalProgress.target)}</dd>
            <dt>Ist-Wert</dt>
            <dd>{formatNumber(d.goalProgress.actual)}</dd>
            <dt>Zielzeitraum</dt>
            <dd>
              {d.goalProgress.from ? formatDateDe(d.goalProgress.from) : '–'} – {d.goalProgress.to ? formatDateDe(d.goalProgress.to) : '–'}
            </dd>
            <dt>Zählweise</dt>
            <dd>{c.goalType === 'appointments' ? 'Qualifizierte, bestätigte Termine nach Buchungsdatum' : c.goalType === 'sales' ? 'CRM- oder manuell bestätigte Neukunden' : 'Eindeutige Leads ohne Dubletten und Testleads'}</dd>
          </dl>
        ) : null}
      </Modal>
    </div>
  );
}

function CostModal({ open, onClose, d }: { open: boolean; onClose: () => void; d: WorkspaceData }) {
  const b = d.costBreakdown;
  return (
    <Modal open={open} onClose={onClose} title="Kostenaufschlüsselung" wide>
      <p className="muted small" style={{ marginBottom: 12 }}>
        CPL = Werbeausgaben ÷ zugeordnete Leads, aus Summen berechnet. Die OKUN-Softwaregebühr ist nicht enthalten. Zeitraum {formatDateDe(d.period.current.from)} – {formatDateDe(d.period.current.to)}.
      </p>
      {b.rows.length === 0 ? (
        <Notice tone="info">Für diesen Zeitraum liegen keine Ausgaben oder zugeordneten Leads vor.</Notice>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Plattform</th>
                <th scope="col" className="num">Werbeausgaben</th>
                <th scope="col" className="num">Zugeordnete Leads</th>
                <th scope="col" className="num">CPL</th>
                <th scope="col">Datenstand</th>
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r) => (
                <tr key={r.platform}>
                  <th scope="row">{PLATFORM_NAME[r.platform] ?? r.platform}</th>
                  <td className="num">{r.spendCents === null ? 'keine Daten' : formatCurrencyCents(r.spendCents)}</td>
                  <td className="num">{formatNumber(r.leads)}</td>
                  <td className="num">{r.cplCents === null ? '–' : formatCurrencyCents(r.cplCents)}</td>
                  <td className="small">{r.partial ? 'teilweise synchronisiert' : r.lastSyncedAt ? new Date(r.lastSyncedAt).toLocaleString('de-DE') : '–'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Gesamt</th>
                <td className="num">{b.total.spendCents === null ? 'keine Daten' : formatCurrencyCents(b.total.spendCents)}</td>
                <td className="num">{formatNumber(b.total.leads)}</td>
                <td className="num">{b.total.cplCents === null ? '–' : formatCurrencyCents(b.total.cplCents)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Modal>
  );
}

/** C24–C26 */
function CreativesCard({ d }: { d: WorkspaceData }) {
  const id = d.campaign.id;
  return (
    <Card>
      <div className="card__header">
        <h2 className="card__title">Aktive Creatives</h2>
        <Link to={`/campaigns/${id}/creatives?filter=active`} className="small">
          Alle anzeigen <ChevronRight size={14} aria-hidden />
        </Link>
      </div>
      {d.activeCreatives.length ? (
        <div className="creative-thumbs">
          {d.activeCreatives.map((cr) => (
            <Link key={cr.id} to={`/campaigns/${id}/creatives?creative=${cr.id}`} className="creative-thumb" aria-label={`Creative ${cr.name} im Studio öffnen`}>
              {cr.previewAssetId ? <img src={`/api/assets/${cr.previewAssetId}`} alt="" loading="lazy" /> : <span className="creative-thumb__empty">Keine Vorschau</span>}
              <span className="creative-thumb__name">{cr.name}</span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="muted">Noch keine freigegebenen oder aktiven Creatives.</p>
      )}
      <div style={{ marginTop: 12 }}>
        <Link className="btn btn--outline btn--sm" to={`/campaigns/${id}/creatives?new=1`}>
          <ImagePlus size={16} aria-hidden /> Neues Creative erstellen
        </Link>
      </div>
      <p className="muted small" style={{ marginTop: 8 }}>
        Neue Creatives werden nicht automatisch veröffentlicht.
      </p>
    </Card>
  );
}

/** C27/C28 */
function RecommendationsCard({ d }: { d: WorkspaceData }) {
  const [open, setOpen] = useState<string | null>(null);
  const navigate = useNavigate();
  return (
    <Card accent>
      <div className="card__header">
        <h2 className="card__title" style={{ color: 'var(--brand)' }}>
          <Sparkles size={20} aria-hidden /> KI-Empfehlungen
        </h2>
      </div>
      {d.recommendations.length === 0 ? (
        <p className="muted">
          {d.campaign.status === 'draft'
            ? 'Empfehlungen entstehen erst aus echten Leistungsdaten nach dem Start.'
            : 'Für diese Kampagne liegt noch kein belastbarer Vorschlag vor – Mindestdatenmenge und Lernphase werden berücksichtigt. Es werden keine Prognosen erfunden.'}
        </p>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          {d.recommendations.map((r) => (
            <div key={r.id} className="rec">
              <strong>{r.title}</strong>
              <p className="small">{r.summary}</p>
              <button type="button" className="rec__toggle" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                Details & Begründung <ChevronDown size={14} aria-hidden style={{ transform: open === r.id ? 'rotate(180deg)' : undefined }} />
              </button>
              {open === r.id ? (
                <div className="small stack" style={{ gap: 6 }}>
                  <span>
                    Datenstand: {r.rationale.dataFreshness} · Zeitraum {r.rationale.period.from} – {r.rationale.period.to}
                  </span>
                  <span>Hypothesen: {r.rationale.hypotheses.join('; ') || '–'}</span>
                  <span>Annahmen: {r.rationale.assumptions.join('; ') || '–'}</span>
                  <span>Alternativen: {r.rationale.alternatives.join('; ') || '–'}</span>
                  <span>Unsicherheit: {r.rationale.uncertainty}</span>
                </div>
              ) : null}
              <div>
                <Button size="sm" variant="primary" onClick={() => navigate(`/campaigns/${d.campaign.id}/automation?rec=${r.id}`)}>
                  Empfehlung umsetzen <ArrowRight size={14} aria-hidden />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** C29/C30: manuelle Aufgaben abhaken; Systemaufgaben nur über die tatsächliche Entscheidung. */
function TasksCard({ d }: { d: WorkspaceData }) {
  const inv = { invalidate: [['campaign', d.campaign.id]] };
  const toggle = useActionMutation<{ taskId: string; done: boolean }>('campaignTask.toggle', { ...inv, successToast: false });
  const create = useActionMutation<{ campaignId: string; title: string }>('campaignTask.create', inv);
  const [title, setTitle] = useState('');
  const open = d.tasks.filter((t) => t.status === 'open').length;
  return (
    <Card>
      <div className="card__header">
        <h2 className="card__title">
          <ListTodo size={20} aria-hidden /> Aufgaben
        </h2>
        <Badge tone={open ? 'orange' : 'neutral'}>{open} offen</Badge>
      </div>
      {d.tasks.length === 0 ? <p className="muted">Keine Aufgaben.</p> : null}
      <ul className="tasks">
        {d.tasks.map((t) => {
          const systemBound = t.kind === 'system' && t.systemRef;
          return (
            <li key={t.id} className="task" data-done={t.status === 'done'}>
              {systemBound ? (
                <span className="task__sys" title="Wird durch die zugehörige Entscheidung abgeschlossen">
                  <Badge tone="warning">System</Badge>
                </span>
              ) : (
                <input type="checkbox" aria-label={`${t.title} ${t.status === 'done' ? 'wieder öffnen' : 'als erledigt markieren'}`} checked={t.status === 'done'} disabled={toggle.isPending} onChange={(e) => toggle.mutate({ taskId: t.id, done: e.target.checked })} />
              )}
              <span className="task__title">{t.title}</span>
              {t.linkPath ? (
                <Link to={t.linkPath} className="icon-btn" aria-label={`${t.title} öffnen`}>
                  <ChevronRight size={16} />
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      <form
        className="row"
        style={{ marginTop: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim().length >= 2) create.mutate({ campaignId: d.campaign.id, title: title.trim() }, { onSuccess: () => setTitle('') });
        }}
      >
        <label className="sr-only" htmlFor="new-task">
          Neue Aufgabe
        </label>
        <Input id="new-task" placeholder="Neue Aufgabe …" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <Button type="submit" size="sm" loading={create.isPending} disabled={title.trim().length < 2}>
          Hinzufügen
        </Button>
      </form>
      <p className="muted small" style={{ marginTop: 8 }}>
        Eine Checkbox ist keine Ausgabenfreigabe.
      </p>
    </Card>
  );
}
