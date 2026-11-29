/**
 * Zugängliches Liniendiagramm (D18, C22, P36): eine y-Achse, 2px-Linien, Fläche für die erste Reihe,
 * Fadenkreuz + Tooltip, Tastaturnavigation (←/→, Pos1/Ende, Enter), Lücken für fehlende Daten
 * (null ≠ 0), Legende ab zwei Reihen, Tabellenansicht. Farben über CSS-Variablen (validierte Palette).
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatDateDe, formatDayShort } from '@okun/shared';

export interface ChartSeries {
  key: string;
  label: string;
  /** CSS-Farbvariable, z. B. 'var(--series-1)' */
  color: string;
  values: (number | null)[];
  area?: boolean;
}

interface Props {
  dates: string[];
  series: ChartSeries[];
  height?: number;
  formatValue?: (v: number) => string;
  ariaLabel: string;
  onSelectDate?: (date: string) => void;
  selectHint?: string;
  /** C23: Legende als Schalter – Reihen ein-/ausblenden (mindestens eine bleibt sichtbar). */
  toggleable?: boolean;
}

function niceMax(v: number): number {
  if (v <= 0) return 4;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return n * exp;
}

export function LineChart({ dates, series: allSeries, height = 260, formatValue = (v) => String(Math.round(v)), ariaLabel, onSelectDate, selectHint, toggleable = false }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const series = useMemo(() => allSeries.filter((s) => !hidden.has(s.key)), [allSeries, hidden]);
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else if (allSeries.length - next.size > 1) next.add(key);
      return next;
    });
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const gradId = useId().replace(/:/g, '');

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setWidth(Math.max(280, Math.floor(entries[0]!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pad = { top: 16, right: 16, bottom: 28, left: 44 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = useMemo(() => niceMax(Math.max(0, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null)))), [series]);
  const n = dates.length;
  const x = (i: number) => pad.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => pad.top + innerH - (v / max) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const xTickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 90))));
  const hasAny = series.some((s) => s.values.some((v) => v !== null));

  /** Pfadsegmente; null unterbricht die Linie (keine künstliche Kurve). */
  const segments = (values: (number | null)[]) => {
    const segs: { i: number; v: number }[][] = [];
    let cur: { i: number; v: number }[] = [];
    values.forEach((v, i) => {
      if (v === null) {
        if (cur.length) segs.push(cur);
        cur = [];
      } else cur.push({ i, v });
    });
    if (cur.length) segs.push(cur);
    return segs;
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!n) return;
    if (e.key === 'ArrowRight') setActive((a) => Math.min(n - 1, (a ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? n) - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(n - 1);
    else if ((e.key === 'Enter' || e.key === ' ') && active !== null && onSelectDate) onSelectDate(dates[active]!);
    else return;
    e.preventDefault();
  };

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - pad.left) / innerW) * (n - 1));
    setActive(Math.max(0, Math.min(n - 1, i)));
  };

  const activeDate = active !== null ? dates[active] : null;
  const tooltipLeft = active !== null ? Math.min(Math.max(x(active), 90), width - 90) : 0;

  return (
    <div className="chart" ref={wrapRef}>
      {allSeries.length >= 2 ? (
        <ul className="chart__legend" aria-label="Legende">
          {allSeries.map((s) =>
            toggleable ? (
              <li key={s.key}>
                <button type="button" className="chart__legend-toggle" aria-pressed={!hidden.has(s.key)} onClick={() => toggle(s.key)} title={hidden.has(s.key) ? `${s.label} einblenden` : `${s.label} ausblenden`}>
                  <span className="chart__swatch" style={{ background: hidden.has(s.key) ? 'transparent' : s.color, borderColor: s.color }} aria-hidden />
                  {s.label}
                </button>
              </li>
            ) : (
              <li key={s.key}>
                <span className="chart__swatch" style={{ background: s.color }} aria-hidden />
                {s.label}
              </li>
            ),
          )}
        </ul>
      ) : null}
      {!hasAny ? (
        <div className="chart__empty" style={{ height }}>
          Für diesen Zeitraum liegen noch keine Daten vor.
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <svg
            width="100%"
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${ariaLabel}. Mit Pfeiltasten Tage durchgehen${onSelectDate ? ', Enter öffnet die Daten des Tages' : ''}.`}
            tabIndex={0}
            onKeyDown={onKey}
            onMouseMove={onMove}
            onMouseLeave={() => setActive(null)}
            onClick={() => activeDate && onSelectDate?.(activeDate)}
            style={{ cursor: onSelectDate ? 'pointer' : 'default', display: 'block' }}
            className="chart__svg"
          >
            <defs>
              <linearGradient id={`g${gradId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={series[0]?.color} stopOpacity="0.38" />
                <stop offset="100%" stopColor={series[0]?.color} stopOpacity="0" />
              </linearGradient>
            </defs>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} className="chart__grid" />
                <text x={pad.left - 8} y={y(t)} className="chart__tick" textAnchor="end" dominantBaseline="middle">
                  {formatValue(t)}
                </text>
              </g>
            ))}
            {dates.map((d, i) =>
              i % xTickEvery === 0 || i === n - 1 ? (
                <text key={d} x={x(i)} y={height - 8} className="chart__tick" textAnchor="middle">
                  {formatDayShort(d)}
                </text>
              ) : null,
            )}
            {series.map((s, si) =>
              segments(s.values).map((seg, k) => {
                const line = seg.map((p, j) => `${j === 0 ? 'M' : 'L'}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
                const area = `${line} L${x(seg[seg.length - 1]!.i).toFixed(1)},${y(0)} L${x(seg[0]!.i).toFixed(1)},${y(0)} Z`;
                return (
                  <g key={`${s.key}-${k}`}>
                    {si === 0 && s.area !== false ? <path d={area} fill={`url(#g${gradId})`} /> : null}
                    <path d={line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={si === 0 ? 'chart__line chart__line--glow' : 'chart__line'} />
                    {seg.length === 1 ? <circle cx={x(seg[0]!.i)} cy={y(seg[0]!.v)} r={4} fill={s.color} /> : null}
                  </g>
                );
              }),
            )}
            {active !== null ? (
              <g>
                <line x1={x(active)} x2={x(active)} y1={pad.top} y2={pad.top + innerH} className="chart__crosshair" />
                {series.map((s) =>
                  s.values[active] !== null && s.values[active] !== undefined ? (
                    <circle key={s.key} cx={x(active)} cy={y(s.values[active] as number)} r={5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
                  ) : null,
                )}
              </g>
            ) : null}
          </svg>
          {activeDate ? (
            <div className="chart__tooltip" style={{ left: tooltipLeft }} role="status" aria-live="polite">
              <strong>{formatDateDe(activeDate)}</strong>
              {series.map((s) => (
                <span key={s.key} className="chart__tooltip-row">
                  <span className="chart__swatch" style={{ background: s.color }} aria-hidden />
                  {s.label}: <b className="num">{s.values[active!] === null ? 'keine Daten' : formatValue(s.values[active!] as number)}</b>
                </span>
              ))}
              {onSelectDate ? <span className="muted small">{selectHint ?? 'Klicken oder Enter für Details'}</span> : null}
            </div>
          ) : null}
        </div>
      )}
      <button type="button" className="chart__table-toggle" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
        {showTable ? 'Tabelle ausblenden' : 'Als Tabelle anzeigen'}
      </button>
      {showTable ? (
        <div className="table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}>
          <table className="table">
            <caption className="sr-only">{ariaLabel}</caption>
            <thead>
              <tr>
                <th scope="col">Datum</th>
                {series.map((s) => (
                  <th key={s.key} scope="col">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dates.map((d, i) => (
                <tr key={d}>
                  <th scope="row" style={{ fontWeight: 400 }}>
                    {formatDateDe(d)}
                  </th>
                  {series.map((s) => (
                    <td key={s.key} className="num">
                      {s.values[i] === null ? '–' : formatValue(s.values[i] as number)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/** Mini-Verlauf für KPI-Kacheln – nur echte Daten, sonst nichts (keine dekorative Fake-Kurve). */
export function Sparkline({ values, color = 'var(--series-1)' }: { values: (number | null)[]; color?: string }) {
  const pts = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null);
  if (pts.length < 2 || pts.every((p) => p.v === 0)) return null;
  const w = 200;
  const h = 30;
  const max = Math.max(...pts.map((p) => p.v), 1);
  const n = values.length - 1 || 1;
  const d = pts.map((p, j) => `${j === 0 ? 'M' : 'L'}${((p.i / n) * w).toFixed(1)},${(h - 3 - (p.v / max) * (h - 8)).toFixed(1)}`).join(' ');
  return (
    <svg className="kpi__spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ filter: `drop-shadow(0 0 4px ${color})` }} />
    </svg>
  );
}
