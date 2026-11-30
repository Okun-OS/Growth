/**
 * Performance- und Automatisierungsbereich der Kampagne (A12): zentrale Empfehlungen mit Datengrundlage,
 * Status, nächste Aktion, Änderungsverlauf mit Rücknahme und Not-Aus. Keine erfundenen Werte.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, CheckCircle2, ChevronDown, Clock, History, OctagonX, RefreshCw, RotateCcw, Sparkles, XCircle } from 'lucide-react';
import { formatDateTimeDe, roleHas } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, Card, EmptyState, Notice, Skeleton } from '../../../components/ui';

interface Rec {
  id: string;
  category: string;
  signal: string;
  title: string;
  summary: string;
  rationale: {
    period: { from: string; to: string };
    dataBasis: string[];
    metrics: { name: string; current: number | null; previous: number | null; unit: string }[];
    hypotheses: string[];
    assumptions: string[];
    uncertainty: string;
    alternatives: string[];
    dataFreshness: string;
  };
  proposedAction: { actionName: string; input: Record<string, unknown>; currentState: Record<string, unknown>; proposedState: Record<string, unknown> } | null;
  expectedImpact: string;
  risks: string[];
  priority: number;
  status: 'open' | 'snoozed' | 'rejected' | 'approved' | 'executing' | 'executed' | 'failed' | 'superseded' | 'rolled_back';
  decisionNote: string | null;
  decidedAt: string | null;
  changeLogId: string | null;
  evaluation: { verdict: 'positive' | 'neutral' | 'negative' | 'insufficient_data'; evaluatedAt: string } | null;
  createdAt: string;
}

interface OptimizationData {
  lastRun: { status: 'ok' | 'insufficient_data' | 'stale_data' | 'error'; ranAt: string; autoActionsPaused: boolean; dataFreshness: { metricsSyncedAt?: string | null; notes?: string | null } } | null;
  recommendations: Rec[];
  changeLog: { id: string; actorType: string; actionName: string; summary: string; status: string; rollbackPossible: boolean; createdAt: string; recommendationId: string | null }[];
  policy: { emergencyStop: boolean } | null;
}

const STATUS_LABEL: Record<Rec['status'], [string, 'neutral' | 'info' | 'success' | 'warning' | 'error']> = {
  open: ['Offen', 'info'],
  snoozed: ['Zurückgestellt', 'neutral'],
  rejected: ['Abgelehnt', 'neutral'],
  approved: ['Freigegeben', 'info'],
  executing: ['Wird ausgeführt', 'info'],
  executed: ['Umgesetzt', 'success'],
  failed: ['Fehlgeschlagen', 'error'],
  superseded: ['Überholt', 'neutral'],
  rolled_back: ['Zurückgenommen', 'warning'],
};

const VERDICT: Record<string, string> = { positive: 'Wirkung positiv', neutral: 'Keine deutliche Wirkung', negative: 'Wirkung negativ – Rücknahme prüfen', insufficient_data: 'Wirkung noch nicht bewertbar (zu wenig Daten)' };
const RUN_LABEL: Record<string, string> = { ok: 'Daten ausreichend', insufficient_data: 'Zu wenig Daten', stale_data: 'Daten veraltet – Automatik ausgesetzt', error: 'Fehler' };
const ACTOR: Record<string, string> = { user: 'Nutzer', ai_copilot: 'Copilot', ai_autopilot: 'Autopilot', system: 'System' };

function fmtMetric(v: number | null, unit: string) {
  if (v === null) return '–';
  if (unit === 'Cent') return `${(v / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  if (unit === '%') return `${v.toLocaleString('de-DE')} %`;
  return v.toLocaleString('de-DE');
}

function RecCard({ r, campaignId, highlight, canDecide }: { r: Rec; campaignId: string; highlight: boolean; canDecide: boolean }) {
  const [open, setOpen] = useState(highlight);
  const inv = [['campaign-optimization', campaignId], ['campaign', campaignId], ['dashboard']];
  const approve = useActionMutation('recommendation.approve', { invalidate: inv });
  const dismiss = useActionMutation('recommendation.dismiss', { invalidate: inv });
  const snooze = useActionMutation('recommendation.snooze', { invalidate: inv });
  const done = useActionMutation('recommendation.markDone', { invalidate: inv });
  const rollback = useActionMutation('recommendation.rollback', { invalidate: inv });
  const [label, tone] = STATUS_LABEL[r.status];
  const busy = approve.isPending || dismiss.isPending || snooze.isPending || done.isPending || rollback.isPending;
  return (
    <article className={`opt-rec ${highlight ? 'is-highlight' : ''}`} id={`rec-${r.id}`}>
      <header className="opt-rec__head">
        {r.priority >= 90 ? <AlertTriangle size={18} className="opt-crit" aria-label="kritisch" /> : <Sparkles size={18} className="accent" aria-hidden />}
        <strong>{r.title}</strong>
        <Badge tone={tone}>{label}</Badge>
      </header>
      <p className="small">{r.summary}</p>
      {r.rationale.metrics.length ? (
        <div className="table-wrap">
          <table className="table opt-metrics">
            <thead>
              <tr>
                <th>Kennzahl</th>
                <th>Aktuell</th>
                <th>Vergleich</th>
              </tr>
            </thead>
            <tbody>
              {r.rationale.metrics.map((m) => (
                <tr key={m.name}>
                  <td>{m.name}</td>
                  <td className="num">{fmtMetric(m.current, m.unit)}</td>
                  <td className="num">{fmtMetric(m.previous, m.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <button type="button" className="rec__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Datengrundlage, Annahmen & Risiken <ChevronDown size={14} aria-hidden style={{ transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open ? (
        <div className="small stack opt-rec__details" style={{ gap: 6 }}>
          <span>
            Zeitraum {r.rationale.period.from} – {r.rationale.period.to} · Datenstand: {r.rationale.dataFreshness}
          </span>
          <span>Datengrundlage: {r.rationale.dataBasis.join('; ')}</span>
          <span>Mögliche Ursachen (Hypothesen): {r.rationale.hypotheses.join('; ') || '–'}</span>
          <span>Annahmen: {r.rationale.assumptions.join('; ') || '–'}</span>
          <span>Unsicherheit: {r.rationale.uncertainty}</span>
          <span>Erwartete Wirkung: {r.expectedImpact}</span>
          <span>Risiken: {r.risks.join('; ') || '–'}</span>
          <span>Alternativen: {r.rationale.alternatives.join('; ') || '–'}</span>
          {r.proposedAction ? (
            <span>
              Vorgeschlagene Änderung: {JSON.stringify(r.proposedAction.currentState)} → {JSON.stringify(r.proposedAction.proposedState)}
            </span>
          ) : (
            <span>Keine automatisch ausführbare Aktion – manuelle Umsetzung.</span>
          )}
        </div>
      ) : null}
      {r.evaluation ? <p className="small muted">{VERDICT[r.evaluation.verdict]} (geprüft {formatDateTimeDe(r.evaluation.evaluatedAt)})</p> : null}
      {r.decisionNote ? <p className="small muted">Hinweis: {r.decisionNote}</p> : null}
      {canDecide ? (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {['open', 'snoozed'].includes(r.status) ? (
            <>
              {r.proposedAction ? (
                <Button size="sm" variant="primary" icon={<CheckCircle2 size={14} />} loading={approve.isPending} disabled={busy} onClick={() => approve.mutate({ recommendationId: r.id })}>
                  Freigeben & ausführen
                </Button>
              ) : (
                <Button size="sm" variant="primary" icon={<CheckCircle2 size={14} />} loading={done.isPending} disabled={busy} onClick={() => done.mutate({ recommendationId: r.id })}>
                  Als umgesetzt markieren
                </Button>
              )}
              {r.status === 'open' ? (
                <Button size="sm" icon={<Clock size={14} />} disabled={busy} onClick={() => snooze.mutate({ recommendationId: r.id, days: 7 })}>
                  Später (7 Tage)
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" icon={<XCircle size={14} />} disabled={busy} onClick={() => dismiss.mutate({ recommendationId: r.id })}>
                Ablehnen
              </Button>
            </>
          ) : r.status === 'executed' && r.proposedAction ? (
            <Button size="sm" icon={<RotateCcw size={14} />} loading={rollback.isPending} onClick={() => rollback.mutate({ recommendationId: r.id })}>
              Änderung zurücknehmen
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function OptimizationPanel({ campaignId, mode }: { campaignId: string; mode: string }) {
  const { role } = useSession();
  const canDecide = Boolean(role && roleHas(role, 'campaign:write'));
  const canManage = Boolean(role && roleHas(role, 'automation:manage'));
  const [params] = useSearchParams();
  const highlight = params.get('rec');
  const q = useQuery({ queryKey: ['campaign-optimization', campaignId], queryFn: () => apiGet<OptimizationData>(`/api/campaigns/${campaignId}/optimization`), refetchInterval: 15_000 });
  const analyze = useActionMutation('automation.analyzeNow', { invalidate: [['campaign-optimization', campaignId]] });
  const stop = useActionMutation('automation.emergencyStop', { invalidate: [['campaign-optimization', campaignId], ['campaign', campaignId]] });
  const [showDone, setShowDone] = useState(false);
  useEffect(() => {
    if (highlight && q.data) document.getElementById(`rec-${highlight}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlight, q.data]);
  if (!q.data) return <Skeleton height={200} />;
  const d = q.data;
  const open = d.recommendations.filter((r) => ['open', 'approved', 'executing', 'snoozed'].includes(r.status));
  const decided = d.recommendations.filter((r) => !['open', 'approved', 'executing', 'snoozed'].includes(r.status));
  const stopped = Boolean(d.policy?.emergencyStop);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <h2 className="card__title row" style={{ gap: 8 }}>
            <Activity size={20} className="accent" aria-hidden /> Growth Optimization Engine
          </h2>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" icon={<RefreshCw size={14} />} loading={analyze.isPending} onClick={() => analyze.mutate({ campaignId })}>
              Jetzt analysieren
            </Button>
            {mode !== 'manual' && canManage ? (
              <Button size="sm" variant={stopped ? 'primary' : 'danger'} icon={<OctagonX size={14} />} loading={stop.isPending} onClick={() => stop.mutate({ campaignId, stopped: !stopped })}>
                {stopped ? 'Not-Aus aufheben' : 'Not-Aus'}
              </Button>
            ) : null}
          </div>
        </div>
        {d.lastRun ? (
          <p className="small" style={{ marginTop: 8 }}>
            Letzte Analyse {formatDateTimeDe(d.lastRun.ranAt)} · <strong>{RUN_LABEL[d.lastRun.status]}</strong>
            {d.lastRun.dataFreshness.metricsSyncedAt ? ` · Kennzahlen vom ${formatDateTimeDe(d.lastRun.dataFreshness.metricsSyncedAt)}` : ' · keine Plattformkennzahlen'}
            {d.lastRun.dataFreshness.notes ? <span className="muted"> · {d.lastRun.dataFreshness.notes}</span> : null}
          </p>
        ) : (
          <p className="muted small" style={{ marginTop: 8 }}>
            Noch keine Analyse. Die Engine prüft laufende Kampagnen stündlich; Empfehlungen entstehen nur aus echten Daten mit Mindestmenge und nach der Lernphase.
          </p>
        )}
        {stopped ? <Notice tone="warning">Not-Aus aktiv: Der Autopilot führt keine Änderungen aus. Empfehlungen werden weiter zur Freigabe vorgelegt.</Notice> : null}
        {d.lastRun?.autoActionsPaused && !stopped ? <Notice tone="warning">Automatische Änderungen sind ausgesetzt, bis Tracking und Datenaktualität geklärt sind.</Notice> : null}
      </Card>

      <Card>
        <h2 className="card__title">Empfehlungen</h2>
        {open.length ? (
          <div className="stack" style={{ gap: 12 }}>
            {open.map((r) => (
              <RecCard key={r.id} r={r} campaignId={campaignId} highlight={highlight === r.id} canDecide={canDecide} />
            ))}
          </div>
        ) : (
          <EmptyState icon={<Sparkles size={26} />} title="Keine offenen Empfehlungen" text="Es liegt aktuell kein belastbarer Vorschlag vor. Es werden keine Prognosen erfunden." />
        )}
        {decided.length ? (
          <>
            <button type="button" className="rec__toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)} style={{ marginTop: 12 }}>
              Entschiedene Empfehlungen ({decided.length}) <ChevronDown size={14} aria-hidden style={{ transform: showDone ? 'rotate(180deg)' : undefined }} />
            </button>
            {showDone ? (
              <div className="stack" style={{ gap: 12, marginTop: 8 }}>
                {decided.map((r) => (
                  <RecCard key={r.id} r={r} campaignId={campaignId} highlight={highlight === r.id} canDecide={canDecide} />
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </Card>

      <Card>
        <h2 className="card__title row" style={{ gap: 8 }}>
          <History size={18} aria-hidden /> Änderungsverlauf
        </h2>
        {d.changeLog.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Zeitpunkt</th>
                  <th>Durch</th>
                  <th>Änderung</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {d.changeLog.map((l) => (
                  <tr key={l.id}>
                    <td className="small">{formatDateTimeDe(l.createdAt)}</td>
                    <td>{ACTOR[l.actorType] ?? l.actorType}</td>
                    <td className="small">{l.summary}</td>
                    <td>
                      <Badge tone={l.status === 'failed' ? 'error' : l.status === 'rolled_back' ? 'warning' : 'success'}>{l.status === 'applied' ? 'übermittelt' : l.status === 'confirmed' ? 'bestätigt' : l.status === 'rolled_back' ? 'zurückgenommen' : 'fehlgeschlagen'}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted small">Noch keine Änderungen durch Empfehlungen oder Autopilot.</p>
        )}
      </Card>
    </div>
  );
}
