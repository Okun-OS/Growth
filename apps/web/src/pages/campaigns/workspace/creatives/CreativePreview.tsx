/** Vorschau eines Creatives: Basisbild plus Ebenen, relativ positioniert (Container-Einheiten). */
import type { CreativeFormat, Layer } from './render';

export function CreativePreview({ baseAssetId, renderAssetId, layers, format, selectedLayer, onSelectLayer, preferRender = false }: { baseAssetId: string | null; renderAssetId?: string | null; layers: Layer[]; format: CreativeFormat; selectedLayer?: string | null; onSelectLayer?: (id: string) => void; preferRender?: boolean }) {
  const ratio = format === '1:1' ? '1 / 1' : format === '4:5' ? '4 / 5' : format === '9:16' ? '9 / 16' : format === '16:9' ? '16 / 9' : '1.91 / 1';
  if (preferRender && renderAssetId) {
    return (
      <div className="creative-preview" style={{ aspectRatio: ratio }}>
        <img src={`/api/assets/${renderAssetId}`} alt="" className="creative-preview__base" />
      </div>
    );
  }
  return (
    <div className="creative-preview" style={{ aspectRatio: ratio }}>
      {baseAssetId ? <img src={`/api/assets/${baseAssetId}`} alt="" className="creative-preview__base" /> : <div className="creative-preview__empty">Kein Motiv</div>}
      {layers
        .filter((l) => !l.hidden)
        .map((l) => {
          const st = l.style ?? {};
          const common: React.CSSProperties = { left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%`, height: `${l.h * 100}%`, transform: l.rotation ? `rotate(${l.rotation}deg)` : undefined };
          const selected = selectedLayer === l.id;
          // Nur im Editor sind Ebenen bedienbar; in Karten/Vorschauen reine Darstellung (keine verschachtelten Buttons)
          const Tag = onSelectLayer ? 'button' : 'div';
          const interactive = onSelectLayer ? { type: 'button' as const, onClick: () => onSelectLayer(l.id) } : { 'aria-hidden': true };
          if ((l.kind === 'logo' || l.kind === 'image') && l.assetId) {
            return (
              <Tag key={l.id} className="creative-layer" data-selected={selected} style={common} {...interactive} {...(onSelectLayer ? { 'aria-label': 'Logo-Ebene auswählen' } : {})}>
                <img src={`/api/assets/${l.assetId}`} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', objectPosition: 'left center' }} />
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
              {...(onSelectLayer ? { 'aria-label': `Ebene ${l.role ?? l.kind} auswählen` } : {})}
              style={{
                ...common,
                fontFamily: `${st.fontFamily ?? 'Inter'}, Inter, sans-serif`,
                fontSize: `${(st.fontSize ?? 0.05) * 100}cqh`,
                fontWeight: st.fontWeight ?? 700,
                color: st.color ?? '#fff',
                background: l.kind === 'cta' || st.background ? (st.background ?? '#ff7900') : 'transparent',
                borderRadius: st.radius ? `${st.radius * 100}cqh` : undefined,
                textAlign: st.align ?? (l.kind === 'cta' ? 'center' : 'left'),
                justifyContent: (st.align ?? (l.kind === 'cta' ? 'center' : 'left')) === 'center' ? 'center' : st.align === 'right' ? 'flex-end' : 'flex-start',
                alignItems: l.kind === 'cta' ? 'center' : 'flex-start',
              }}
            >
              {l.text}
            </Tag>
          );
        })}
    </div>
  );
}
