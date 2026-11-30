/**
 * Formular-Performance (F32): Aufrufe, Starts, Abschlüsse, Abbruch je Schritt, qualifizierte Leads.
 * Nur messbare Daten (eigenes Tracking, Testsitzungen ausgeschlossen). Kosten je Lead/Termin werden nicht
 * einzelnen Formularen zugerechnet – dafür gilt die Kampagnen-Performance (keine erfundenen Werte).
 */
import { Link } from 'react-router';
import { BarChart3 } from 'lucide-react';
import type { FormDefinition } from '@okun/shared';
import { Notice } from '../../../components/ui';
import { FunnelSegments } from '../../../components/FunnelSegments';
import type { FormDetail } from './model';
import { STEP_KIND_LABEL } from './model';

export function PerformanceView({ detail, def }: { detail: FormDetail; def: FormDefinition }) {
  const s = detail.stats;
  const measured = detail.form.latestVersionNo > 0;
  const funnel = [
    { label: 'Aufrufe', value: s.views },
    { label: 'Gestartet', value: s.starts },
    { label: 'Abgeschlossen', value: s.submits },
  ];
  const steps = def.steps
    .filter((st) => st.kind !== 'end')
    .map((st, i) => ({ label: `${i + 1}. ${st.kind === 'questions' ? st.title || STEP_KIND_LABEL.questions : STEP_KIND_LABEL[st.kind]}`, value: s.stepViews.find((v) => v.stepKey === st.id)?.sessions ?? 0 }));
  const top = Math.max(1, ...funnel.map((f) => f.value), ...steps.map((f) => f.value));
  const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '–');

  if (!measured) {
    return (
      <section className="card">
        <h2 className="card__title">
          <BarChart3 size={20} className="accent" aria-hidden /> Formular-Performance
        </h2>
        <Notice tone="info">Noch keine Daten – das Formular ist noch nicht veröffentlicht.</Notice>
      </section>
    );
  }
  return (
    <div className="grid grid--2" style={{ gap: 16, alignItems: 'start' }}>
      <section className="card">
        <h2 className="card__title">
          <BarChart3 size={20} className="accent" aria-hidden /> Trichter (letzte {s.periodDays} Tage)
        </h2>
        <div className="fb-bars" role="table" aria-label="Formular-Trichter">
          {funnel.map((f, i) => (
            <div key={f.label} className="fb-bar" role="row">
              <span role="rowheader" className="fb-bar__label">
                {f.label}
              </span>
              <span className="fb-bar__track" aria-hidden>
                <span className="fb-bar__fill" style={{ width: `${(f.value / top) * 100}%` }} />
              </span>
              <span role="cell" className="fb-bar__value num">
                {f.value.toLocaleString('de-DE')}
                {i > 0 ? <span className="muted small"> · {pct(f.value, funnel[0]!.value)}</span> : null}
              </span>
            </div>
          ))}
        </div>
        <dl className="dl" style={{ marginTop: 14 }}>
          <dt>Abschlussrate</dt>
          <dd>{pct(s.submits, s.views)}</dd>
          <dt>Leads (ohne Dubletten, ohne Tests)</dt>
          <dd>{s.leads.toLocaleString('de-DE')}</dd>
          <dt>Davon qualifiziert</dt>
          <dd>
            {s.qualified.toLocaleString('de-DE')} ({pct(s.qualified, s.leads)})
          </dd>
        </dl>
      </section>
      <section className="card">
        <h2 className="card__title">Abbruch je Schritt</h2>
        <p className="muted small">Sitzungen, die den jeweiligen Schritt gesehen haben. Der größte Rückgang zeigt, wo Interessenten aussteigen.</p>
        <div className="fb-bars" role="table" aria-label="Sitzungen je Schritt">
          {steps.map((f, i) => (
            <div key={f.label} className="fb-bar" role="row">
              <span role="rowheader" className="fb-bar__label">
                {f.label}
              </span>
              <span className="fb-bar__track" aria-hidden>
                <span className="fb-bar__fill" style={{ width: `${(f.value / top) * 100}%` }} />
              </span>
              <span role="cell" className="fb-bar__value num">
                {f.value.toLocaleString('de-DE')}
                {i > 0 && steps[i - 1]!.value > 0 ? <span className="muted small"> · −{pct(steps[i - 1]!.value - f.value, steps[i - 1]!.value)}</span> : null}
              </span>
            </div>
          ))}
        </div>
      </section>
      <Notice tone="info" title="Datengrundlage">
        Gezählt werden Sitzungen im veröffentlichten Formular (mit aktiviertem JavaScript); Testsitzungen und Testeinreichungen sind ausgeschlossen. Kosten je Lead und je qualifiziertem Termin findest du in der <Link to={`/campaigns/${detail.form.campaignId}`}>Kampagnen-Performance</Link> – Werbeausgaben werden nicht einzelnen Formularen zugerechnet.
      </Notice>
      <FunnelSegments data={detail.segments} periodDays={s.periodDays} target={{ formId: detail.form.id }} />
    </div>
  );
}
