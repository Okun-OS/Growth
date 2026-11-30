/**
 * Conversion-Weg nach Gerät, Quelle und Version (A05–A07, L36, F32): eindeutige Sitzungen aus eigenem, cookielosem Tracking.
 * Segmente mit wenigen Sitzungen werden als geringe Datenbasis markiert – keine Hochrechnung, keine Schätzung.
 */
import { History, Smartphone, Waypoints } from 'lucide-react';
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
  byDevice: FunnelSegment[];
  bySource: FunnelSegment[];
  byVersion: FunnelSegment[];
}

const pct = (r: number | null) => (r === null ? '–' : `${(r * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`);

function SegmentTable({ title, icon, rows, engagedLabel }: { title: string; icon: React.ReactNode; rows: FunnelSegment[]; engagedLabel: string }) {
  return (
    <section className="card">
      <h2 className="card__title">
        {icon} {title}
      </h2>
      {!rows.length ? (
        <EmptyState title="Noch keine Sitzungen" text="Sobald Besucher kommen, erscheint hier die Aufteilung." />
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

export function FunnelSegments({ data, periodDays }: { data: FunnelSegmentsData; periodDays: number }) {
  return (
    <>
      <SegmentTable title={`Nach Gerät (letzte ${periodDays} Tage)`} icon={<Smartphone size={20} className="accent" aria-hidden />} rows={data.byDevice} engagedLabel={data.engagedLabel} />
      <SegmentTable title={`Nach Quelle (letzte ${periodDays} Tage)`} icon={<Waypoints size={20} className="accent" aria-hidden />} rows={data.bySource} engagedLabel={data.engagedLabel} />
      <SegmentTable title={`Nach Version (letzte ${periodDays} Tage)`} icon={<History size={20} className="accent" aria-hidden />} rows={data.byVersion} engagedLabel={data.engagedLabel} />
      <p className="muted small" style={{ gridColumn: '1 / -1', margin: 0 }}>
        Quote = Absendungen je Sitzung. Quelle aus Klick-IDs der Werbeplattformen bzw. UTM-Parametern; ohne Kennzeichnung „direkt“. Unter {data.smallSample} Sitzungen ist eine Quote nicht belastbar.
      </p>
    </>
  );
}
