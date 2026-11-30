/**
 * Interaktive Arbeitsfläche des Creative-Editors (S26, S29, S30): Ebenen auswählen, verschieben und skalieren,
 * optionales Raster, Fanglinien zur Mitte und zu den Rändern, sichere Bereiche je Format. Gesperrte Ebenen sind
 * auswählbar, aber nicht verschiebbar. Tastatur: siehe CreativeEditor (Pfeiltasten, Entf, Strg+Z …).
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Lock } from 'lucide-react';
import { CreativePreview } from './CreativePreview';
import { SAFE_AREA, type BaseAdjust, type CreativeFormat, type Layer } from './render';

const SNAP = 0.012;
const GRID = 0.025;
const round = (v: number) => Math.round(v * 10_000) / 10_000;
const KEEP_RATIO: Layer['kind'][] = ['icon', 'logo', 'image'];

interface DragState {
  id: string;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  orig: Layer;
  moved: boolean;
}

export function EditorStage({
  layers,
  format,
  baseAssetId,
  baseUrl,
  adjust,
  selected,
  showGrid,
  showSafe,
  onSelect,
  onLiveChange,
  onBeginChange,
}: {
  layers: Layer[];
  format: CreativeFormat;
  baseAssetId: string | null;
  baseUrl?: string | null;
  adjust: BaseAdjust | null;
  selected: string | null;
  showGrid: boolean;
  showSafe: boolean;
  onSelect: (id: string | null) => void;
  /** Änderung während des Ziehens (ohne neuen Verlaufseintrag) */
  onLiveChange: (id: string, patch: Partial<Layer>) => void;
  /** Vor der ersten Änderung eines Zieh-Vorgangs – legt einen Rückgängig-Punkt an */
  onBeginChange: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [guides, setGuides] = useState({ v: false, h: false });
  const sel = layers.find((l) => l.id === selected) ?? null;
  const safe = SAFE_AREA[format];

  const rel = (e: ReactPointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const hit = (p: { x: number; y: number }) => [...layers].reverse().find((l) => !l.hidden && p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h) ?? null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const p = rel(e);
    const onHandle = Boolean((e.target as HTMLElement).closest('[data-handle]'));
    const target = onHandle && sel ? sel : hit(p);
    if (!target) {
      onSelect(null);
      return;
    }
    onSelect(target.id);
    if (target.locked) return;
    ref.current!.setPointerCapture(e.pointerId);
    setDrag({ id: target.id, mode: onHandle ? 'resize' : 'move', startX: p.x, startY: p.y, orig: target, moved: false });
    e.preventDefault();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const p = rel(e);
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dx) < 0.002 && Math.abs(dy) < 0.002) return;
      onBeginChange();
      setDrag({ ...drag, moved: true });
    }
    const o = drag.orig;
    if (drag.mode === 'move') {
      let x = o.x + dx;
      let y = o.y + dy;
      if (showGrid) {
        x = Math.round(x / GRID) * GRID;
        y = Math.round(y / GRID) * GRID;
      }
      let v = false;
      let h = false;
      if (Math.abs(x + o.w / 2 - 0.5) < SNAP) {
        x = 0.5 - o.w / 2;
        v = true;
      } else if (Math.abs(x) < SNAP) x = 0;
      else if (Math.abs(x + o.w - 1) < SNAP) x = 1 - o.w;
      if (Math.abs(y + o.h / 2 - 0.5) < SNAP) {
        y = 0.5 - o.h / 2;
        h = true;
      } else if (Math.abs(y) < SNAP) y = 0;
      else if (Math.abs(y + o.h - 1) < SNAP) y = 1 - o.h;
      setGuides({ v, h });
      onLiveChange(drag.id, { x: round(x), y: round(y) });
    } else {
      let w = Math.max(0.02, o.w + dx);
      let hh = Math.max(0.01, o.h + dy);
      if (showGrid) {
        w = Math.max(GRID, Math.round((o.x + w) / GRID) * GRID - o.x);
        hh = Math.max(GRID / 2, Math.round((o.y + hh) / GRID) * GRID - o.y);
      }
      if (KEEP_RATIO.includes(o.kind) || e.shiftKey) hh = w * (o.h / Math.max(o.w, 0.001));
      onLiveChange(drag.id, { w: round(w), h: round(hh) });
    }
  };

  const end = () => {
    setDrag(null);
    setGuides({ v: false, h: false });
  };

  return (
    <div
      ref={ref}
      className={`editor-stage ${drag ? 'is-dragging' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      role="application"
      aria-label="Arbeitsfläche: Ebenen anklicken und ziehen; Ecke unten rechts zum Skalieren. Pfeiltasten verschieben die ausgewählte Ebene."
      tabIndex={0}
    >
      <CreativePreview baseAssetId={baseAssetId} baseUrl={baseUrl} layers={layers} format={format} adjust={adjust} />
      {showGrid ? <div className="editor-stage__grid" aria-hidden /> : null}
      {showSafe ? (
        <div className="editor-stage__safe" aria-hidden>
          {safe.top ? <span className="editor-stage__safe-band" style={{ top: 0, height: `${safe.top * 100}%` }}>Bedienelemente</span> : null}
          {safe.bottom ? <span className="editor-stage__safe-band" style={{ bottom: 0, height: `${safe.bottom * 100}%` }}>Bedienelemente</span> : null}
          <span className="editor-stage__safe-frame" style={{ inset: `${safe.top * 100}% ${safe.side * 100}% ${safe.bottom * 100}% ${safe.side * 100}%` }} />
        </div>
      ) : null}
      {guides.v ? <span className="editor-stage__guide editor-stage__guide--v" aria-hidden /> : null}
      {guides.h ? <span className="editor-stage__guide editor-stage__guide--h" aria-hidden /> : null}
      {sel && !sel.hidden ? (
        <div
          className="editor-stage__selection"
          data-locked={sel.locked}
          style={{ left: `${sel.x * 100}%`, top: `${sel.y * 100}%`, width: `${sel.w * 100}%`, height: `${sel.h * 100}%`, transform: sel.rotation ? `rotate(${sel.rotation}deg)` : undefined }}
          aria-hidden
        >
          {sel.locked ? (
            <span className="editor-stage__lock">
              <Lock size={12} />
            </span>
          ) : (
            <span className="editor-stage__handle" data-handle />
          )}
        </div>
      ) : null}
    </div>
  );
}
