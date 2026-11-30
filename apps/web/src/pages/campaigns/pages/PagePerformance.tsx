/**
 * Seiten-Performance (L06, L07, L36): Aufrufe (eindeutige Sitzungen), CTA-Klicks, Leads, qualifizierte Leads,
 * Conversion-Rate, Aufteilung nach Gerät und Quelle. Nur gemessene Werte; Termine erst mit Kalender, Kosten auf
 * Kampagnenebene.
 */
import { Link } from 'react-router';
import { BarChart3 } from 'lucide-react';
import { Notice } from '../../../components/ui';
import { FunnelSegments } from '../../../components/FunnelSegments';
import type { PageDetail } from './model';

export function PagePerformance({ detail }: { detail: PageDetail }) {
  const s = detail.stats;
  const measured = detail.versions.some((v) => v.publishedAt);
  const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '–');
  if (!measured)
    return (
      <section className="card">
        <h2 className="card__title">
          <BarChart3 size={20} className="accent" aria-hidden /> Performance
        </h2>
        <Notice tone="info">Noch keine Daten – die Seite war noch nicht online.</Notice>
      </section>
    );
  const rows = [
    { label: 'Seitenaufrufe (Sitzungen)', value: s.views },
    { label: 'Klicks auf Buttons', value: s.ctaClicks },
    { label: 'Leads', value: s.leads },
    { label: 'Qualifizierte Leads', value: s.qualified },
  ];
  const top = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="grid grid--2" style={{ gap: 16, alignItems: 'start' }}>
      <section className="card">
        <h2 className="card__title">
          <BarChart3 size={20} className="accent" aria-hidden /> Trichter (letzte {s.periodDays} Tage)
        </h2>
        <div className="fb-bars" role="table" aria-label="Seiten-Trichter">
          {rows.map((r) => (
            <div key={r.label} className="fb-bar" role="row">
              <span role="rowheader" className="fb-bar__label">
                {r.label}
              </span>
              <span className="fb-bar__track" aria-hidden>
                <span className="fb-bar__fill" style={{ width: `${(r.value / top) * 100}%` }} />
              </span>
              <span role="cell" className="fb-bar__value num">
                {r.value.toLocaleString('de-DE')}
              </span>
            </div>
          ))}
        </div>
        <dl className="dl" style={{ marginTop: 14 }}>
          <dt>Conversion-Rate (Leads je Aufruf)</dt>
          <dd>{pct(s.leads, s.views)}</dd>
          <dt>Gebuchte Termine</dt>
          <dd>nicht verfügbar (kein Kalender verbunden)</dd>
        </dl>
      </section>
      <Notice tone="info" title="Datengrundlage">
        Gezählt werden Sitzungen auf der veröffentlichten Seite (ohne Cookies, Testsitzungen ausgeschlossen). Formularstarts und Abbrüche je Schritt siehst du in der Performance des eingebetteten Formulars. Kosten je Lead und je Termin stehen in der <Link to={`/campaigns/${detail.page.campaignId}`}>Kampagnen-Performance</Link>.
      </Notice>
      <FunnelSegments data={detail.segments} periodDays={s.periodDays} target={{ pageId: detail.page.id }} />
    </div>
  );
}
