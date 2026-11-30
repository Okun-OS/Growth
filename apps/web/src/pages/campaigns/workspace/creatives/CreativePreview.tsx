/**
 * Vorschau eines Creatives: Motiv (mit Ausschnitt/Bildwerten) plus Ebenen, relativ positioniert
 * (Container-Einheiten). Gleiche Geometrie wie der PNG-Export in render.ts.
 */
import type { CSSProperties } from 'react';
import { adjustFilter, DEFAULT_STROKE, ICON_PATHS, type BaseAdjust, type CreativeFormat, type Layer } from './render';

export const FORMAT_RATIO: Record<CreativeFormat, string> = { '1:1': '1 / 1', '4:5': '4 / 5', '9:16': '9 / 16', '16:9': '16 / 9', '1.91:1': '1.91 / 1' };

export function baseImageStyle(adjust: BaseAdjust | null | undefined): CSSProperties {
  if (!adjust) return {};
  const origin = `${adjust.focusX * 100}% ${adjust.focusY * 100}%`;
  return { objectPosition: origin, transformOrigin: origin, transform: adjust.zoom !== 1 ? `scale(${adjust.zoom})` : undefined, filter: adjustFilter(adjust) };
}

function ShapeView({ l }: { l: Layer }) {
  const st = l.style ?? {};
  const shape = l.shape ?? 'rect';
  const sw = `${(st.strokeWidth ?? DEFAULT_STROKE) * 100}cqh`;
  if (shape === 'line') {
    return <span style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: sw, transform: 'translateY(-50%)', background: st.stroke ?? st.fill ?? '#ffffff', borderRadius: 999 }} />;
  }
  const stroke = shape === 'frame' ? (st.stroke ?? '#ffffff') : st.stroke;
  return (
    <span
      style={{
        position: 'absolute',
        inset: 0,
        boxSizing: 'border-box',
        background: shape === 'frame' ? 'transparent' : (st.fill ?? 'transparent'),
        border: stroke ? `${sw} solid ${stroke}` : undefined,
        borderRadius: shape === 'ellipse' ? '50%' : st.radius ? `${st.radius * 100}cqh` : undefined,
      }}
    />
  );
}

function IconView({ l }: { l: Layer }) {
  const st = l.style ?? {};
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden style={{ display: 'block' }}>
      <path d={ICON_PATHS[l.icon ?? 'check']} fill={st.fill ?? 'none'} stroke={st.color ?? '#ffffff'} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CreativePreview({
  baseAssetId,
  baseUrl,
  renderAssetId,
  layers,
  format,
  adjust,
  selectedLayer,
  onSelectLayer,
  preferRender = false,
}: {
  baseAssetId: string | null;
  /** Vorschau eines noch nicht gespeicherten Motivs (z. B. frisch hochgeladen) */
  baseUrl?: string | null;
  renderAssetId?: string | null;
  layers: Layer[];
  format: CreativeFormat;
  adjust?: BaseAdjust | null;
  selectedLayer?: string | null;
  onSelectLayer?: (id: string) => void;
  preferRender?: boolean;
}) {
  const ratio = FORMAT_RATIO[format];
  if (preferRender && renderAssetId) {
    return (
      <div className="creative-preview" style={{ aspectRatio: ratio }}>
        <img src={`/api/assets/${renderAssetId}`} alt="" className="creative-preview__base" />
      </div>
    );
  }
  const src = baseUrl ?? (baseAssetId ? `/api/assets/${baseAssetId}` : null);
  return (
    <div className="creative-preview" style={{ aspectRatio: ratio }}>
      {src ? <img src={src} alt="" className="creative-preview__base" style={baseImageStyle(adjust)} /> : <div className="creative-preview__empty">Kein Motiv</div>}
      {layers
        .filter((l) => !l.hidden)
        .map((l) => {
          const st = l.style ?? {};
          const common: CSSProperties = { left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%`, height: `${l.h * 100}%`, transform: l.rotation ? `rotate(${l.rotation}deg)` : undefined, opacity: st.opacity ?? undefined };
          const selected = selectedLayer === l.id;
          // Nur im Editor sind Ebenen bedienbar; in Karten/Vorschauen reine Darstellung (keine verschachtelten Buttons)
          const Tag = onSelectLayer ? 'button' : 'div';
          const interactive = onSelectLayer ? { type: 'button' as const, onClick: () => onSelectLayer(l.id), 'aria-label': `Ebene auswählen: ${l.kind}` } : { 'aria-hidden': true };
          if ((l.kind === 'logo' || l.kind === 'image') && l.assetId) {
            return (
              <Tag key={l.id} className="creative-layer" data-selected={selected} style={common} {...interactive}>
                <img src={`/api/assets/${l.assetId}`} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', objectPosition: l.kind === 'logo' ? 'left center' : 'center' }} />
              </Tag>
            );
          }
          if (l.kind === 'shape') {
            return (
              <Tag key={l.id} className="creative-layer creative-layer--shape" data-selected={selected} style={common} {...interactive}>
                <ShapeView l={l} />
              </Tag>
            );
          }
          if (l.kind === 'icon') {
            return (
              <Tag key={l.id} className="creative-layer creative-layer--shape" data-selected={selected} style={common} {...interactive}>
                <IconView l={l} />
              </Tag>
            );
          }
          if (!l.text) return null;
          return (
            <Tag
              key={l.id}
              className="creative-layer creative-layer--text"
              data-selected={selected}
              {...interactive}
              style={{
                ...common,
                fontFamily: `${st.fontFamily ?? 'Inter'}, Inter, sans-serif`,
                fontSize: `${(st.fontSize ?? 0.05) * 100}cqh`,
                fontWeight: st.fontWeight ?? 700,
                lineHeight: st.lineHeight ?? 1.15,
                letterSpacing: st.letterSpacing ? `${st.letterSpacing}em` : undefined,
                color: st.color ?? '#fff',
                background: l.kind === 'cta' || st.background ? (st.background ?? '#ff7900') : 'transparent',
                borderRadius: l.kind === 'cta' || st.background ? `${(st.radius ?? 0.02) * 100}cqh` : undefined,
                textAlign: st.align ?? (l.kind === 'cta' ? 'center' : 'left'),
                justifyContent: (st.align ?? (l.kind === 'cta' ? 'center' : 'left')) === 'center' ? 'center' : st.align === 'right' ? 'flex-end' : 'flex-start',
                alignItems: l.kind === 'cta' ? 'center' : 'flex-start',
                whiteSpace: 'pre-wrap',
              }}
            >
              {l.text}
            </Tag>
          );
        })}
    </div>
  );
}
