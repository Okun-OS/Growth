/**
 * Conversion-Weg nach Gerät, Quelle, Anzeige und Version (A05–A07, L36, F32): eindeutige Sitzungen aus eigenem,
 * cookielosem Tracking. Segmente mit wenigen Sitzungen werden als geringe Datenbasis markiert – keine Hochrechnung,
 * keine Schätzung. Zeitraum frei wählbar; junge Sitzungen ohne Absendung zählen erst nach dem Beobachtungsfenster.
 */
import { useQuery } from '@tanstack/react-query';
import { History, Megaphone, Smartphone, Waypoints } from 'lucide-react';
import { formatDateDe } from '@okun/shared';
import { apiGet } from '../app/api';
import { usePeriod } from '../app/hooks';
import { PeriodSelect } from './PeriodSelect';
import { Badge, EmptyState } from './ui';

export interface FunnelSegment {
  key: string;
  label: string;
  sessions: number;
  engaged: number;
  converted: number;
  rate: number | null;
  small: boolean;
}

export interface FunnelSegmentsData {
  engagedLabel: string;
  smallSample: number;
  observationMinutes: number;
  openSessions: number;
  byDevice: FunnelSegment[];
  bySource: FunnelSegment[];
  byAd: FunnelSegment[];
  byVersion: FunnelSegment[];
}

const pct = (r: number | null) => (r === null ? '–' : `${(r * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`);

function SegmentTable({ title, icon, rows, engagedLabel, empty }: { title: string; icon: React.ReactNode; rows: FunnelSegment[]; engagedLabel: string; empty?: string }) {
  return (
    <section className="card">
      <h2 className="card__title">
        {icon} {title}
      </h2>
      {!rows.length ? (
        <EmptyState title="Noch keine Sitzungen" text={empty ?? 'Sobald Besucher kommen, erscheint hier die Aufteilung.'} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Segment</th>
                <th scope="col">Sitzungen</th>
                <th scope="col">{engagedLabel}</th>
                <th scope="col">Absendungen</th>
                <th scope="col">Quote</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">
                    {r.label}
                    {r.small ? (
                      <span style={{ display: 'block', marginTop: 2 }}>
                        <Badge tone="neutral">geringe Datenbasis</Badge>
                      </span>
                    ) : null}
                  </th>
                  <td className="num">{r.sessions.toLocaleString('de-DE')}</td>
                  <td className="num">{r.engaged.toLocaleString('de-DE')}</td>
                  <td className="num">{r.converted.toLocaleString('de-DE')}</td>
                  <td className="num">{pct(r.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type PeriodData = FunnelSegmentsData & { period: { from: string; to: string; days: number } };

/**
 * Mit `target` wählt die Ansicht ihren Zeitraum selbst (gleiche Zeitraumauswahl wie in der übrigen App, Tage in der
 * Zeitzone des Unternehmens); ohne `target` zeigt sie die übergebenen Daten der letzten `periodDays` Tage.
 */
export function FunnelSegments({ data, periodDays, target }: { data: FunnelSegmentsData; periodDays: number; target?: { formId: string } | { pageId: string } }) {
  const period = usePeriod('30d');
  const q = useQuery({
    queryKey: ['funnel-segments', target, period.query],
    queryFn: () => apiGet<PeriodData>('/api/funnel/segments', { ...target, ...period.query }),
    enabled: Boolean(target),
    placeholderData: (prev) => prev,
  });
  const shown: FunnelSegmentsData = (target && q.data) || data;
  const label = target && q.data ? `${formatDateDe(q.data.period.from)} – ${formatDateDe(q.data.period.to)}` : `letzte ${periodDays} Tage`;
  return (
    <>
      <div className="segments-head" style={{ gridColumn: '1 / -1' }}>
        <h2 className="card__title" style={{ margin: 0 }}>
          Aufteilung nach Segment <span className="muted small">({label})</span>
        </h2>
        {target ? <PeriodSelect value={period} /> : null}
      </div>
      <SegmentTable title="Nach Gerät" icon={<Smartphone size={20} className="accent" aria-hidden />} rows={shown.byDevice} engagedLabel={shown.engagedLabel} />
      <SegmentTable title="Nach Quelle" icon={<Waypoints size={20} className="accent" aria-hidden />} rows={shown.bySource} engagedLabel={shown.engagedLabel} />
      <SegmentTable
        title="Nach Anzeige"
        icon={<Megaphone size={20} className="accent" aria-hidden />}
        rows={shown.byAd ?? []}
        engagedLabel={shown.engagedLabel}
        empty="Erscheint, sobald Besucher über Anzeigen mit OKUN-Kennung kommen (Parameter wird beim Veröffentlichen angehängt)."
      />
      <SegmentTable title="Nach Version" icon={<History size={20} className="accent" aria-hidden />} rows={shown.byVersion} engagedLabel={shown.engagedLabel} />
      <ul className="muted small privacy-facts" style={{ gridColumn: '1 / -1', margin: 0 }}>
        <li>Quote = Absendungen je abgeschlossener Sitzung. Unter {shown.smallSample} Sitzungen ist eine Quote nicht belastbar.</li>
        <li>
          Beobachtungsfenster: Sitzungen der letzten {shown.observationMinutes} Minuten ohne Absendung zählen noch nicht als Abbruch
          {shown.openSessions ? ` (${shown.openSessions} noch offen)` : ''}; Absendungen bis {shown.observationMinutes} Minuten nach Zeitraumende zählen zur Sitzung.
        </li>
        <li>Quelle aus Klick-IDs der Werbeplattformen bzw. UTM-Parametern, sonst „direkt“. Anzeige nur, wenn die Kennung zu einer Anzeige dieser Kampagne gehört.</li>
        <li>Ohne Cookies werden Rückkehrer nicht wiedererkannt – ein erneuter Besuch zählt als neue Sitzung.</li>
      </ul>
    </>
  );
}
