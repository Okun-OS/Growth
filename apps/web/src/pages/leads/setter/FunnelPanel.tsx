/**
 * Gesprächs-Funnel des Setters (WA34): erreichte Phasen, Verweildauer (Median) und Abbrüche nach beobachtbarem
 * Grund. „Keine Antwort“ beschreibt nur den Zustand – keine gesicherte Ursache.
 */
import { formatNumber, formatPercent } from '@okun/shared';
import { Badge, EmptyState, Panel } from '../../../components/ui';
import type { FunnelDropReason, SetterFunnel } from './types';

const DROP_LABEL: Record<FunnelDropReason, string> = { opt_out: 'Opt-out', handover: 'Übergabe', no_reply: 'keine Antwort', closed: 'geschlossen' };

function minutesLabel(m: number | null): string {
  if (m === null) return '–';
  if (m < 1) return '< 1 Min.';
  if (m < 60) return `${Math.round(m)} Min.`;
  if (m < 48 * 60) return `${(m / 60).toFixed(1).replace('.', ',')} Std.`;
  return `${Math.round(m / 1440)} Tage`;
}

export function FunnelPanel({ funnel, open, onClose, periodLabel }: { funnel: SetterFunnel; open: boolean; onClose: () => void; periodLabel: string }) {
  const max = Math.max(1, funnel.total);
  const o = funnel.outcomes;
  return (
    <Panel open={open} onClose={onClose} wide title="Gesprächs-Funnel" subtitle={`${periodLabel} · ${formatNumber(funnel.total)} Gespräche`}>
      {!funnel.total ? (
        <EmptyState title="Noch keine Gespräche im Zeitraum" text="Der Funnel zeigt, wie weit Gespräche kommen und wo sie enden – sobald der Setter Leads anschreibt." />
      ) : (
        <div className="stack" style={{ gap: 18 }}>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }} aria-label="Ergebnis der Gespräche">
            <Badge tone="success">{formatNumber(o.booked)} mit Termin</Badge>
            <Badge tone="info">{formatNumber(o.active)} laufend</Badge>
            <Badge tone="warning">{formatNumber(o.handover)} übergeben</Badge>
            <Badge tone="neutral">{formatNumber(o.no_reply)} ohne Antwort</Badge>
            <Badge tone="error">{formatNumber(o.opt_out)} Opt-out</Badge>
            {o.closed ? <Badge tone="neutral">{formatNumber(o.closed)} geschlossen</Badge> : null}
          </div>
          <div className="fb-bars fb-bars--wide">
            {funnel.phases.map((p) => (
              <div key={p.key} className="fb-bar" title={`${p.label}: ${p.reached} von ${funnel.total} Gesprächen erreicht`}>
                <span className="fb-bar__label">{p.label}</span>
                <span className="fb-bar__track" aria-hidden>
                  <span className="fb-bar__fill" style={{ width: `${(p.reached / max) * 100}%` }} />
                </span>
                <span className="fb-bar__value num">{formatNumber(p.reached)}</span>
              </div>
            ))}
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Phasen mit Dauer und Abbrüchen</caption>
              <thead>
                <tr>
                  <th scope="col">Phase</th>
                  <th scope="col">Erreicht</th>
                  <th scope="col">Dauer (Median)</th>
                  <th scope="col">Geendet in dieser Phase</th>
                  <th scope="col">Laufend</th>
                </tr>
              </thead>
              <tbody>
                {funnel.phases.map((p) => {
                  const drops = (Object.keys(DROP_LABEL) as FunnelDropReason[]).filter((k) => p.dropped[k]);
                  return (
                    <tr key={p.key}>
                      <th scope="row">{p.label}</th>
                      <td className="num">
                        {formatNumber(p.reached)} <span className="muted small">({formatPercent((p.reached / max) * 100)})</span>
                      </td>
                      <td className="num">
                        {minutesLabel(p.medianMinutes)}
                        {p.transitions ? <span className="muted small"> · n = {p.transitions}</span> : null}
                      </td>
                      <td className="small">{drops.length ? drops.map((k) => `${p.dropped[k]} ${DROP_LABEL[k]}`).join(' · ') : '–'}</td>
                      <td className="num">{formatNumber(p.current)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <ul className="muted small privacy-facts" style={{ marginTop: 16 }}>
        <li>{funnel.definitions.cohort}.</li>
        <li>Erreicht: {funnel.definitions.reached}.</li>
        <li>Dauer: {funnel.definitions.duration}.</li>
        <li>Geendet: {funnel.definitions.dropped}. Ohne Antwort: {funnel.definitions.noReply}.</li>
      </ul>
    </Panel>
  );
}
