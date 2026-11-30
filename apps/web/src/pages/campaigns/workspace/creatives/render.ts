/**
 * Creative-Darstellung: gemeinsame Geometrie für Vorschau (CSS) und Export (Canvas → PNG).
 * Ebenen sind relativ (0..1) gespeichert; das Original-Motiv bleibt unverändert (S25, S30).
 * Motivanpassung: Ausschnitt per Fokuspunkt und Zoom sowie Helligkeit/Kontrast/Sättigung – im Export
 * pixelgenau wie die CSS-Filter der Vorschau (gleiche Reihenfolge und Formeln).
 */
export type CreativeFormat = '1:1' | '4:5' | '9:16' | '16:9' | '1.91:1';
export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'frame';
export type IconKind = 'check' | 'star' | 'arrow' | 'calendar' | 'pin' | 'heart' | 'phone' | 'bolt';

export interface LayerStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  color?: string;
  background?: string;
  align?: 'left' | 'center' | 'right';
  radius?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
  lineHeight?: number;
  letterSpacing?: number;
}

export interface Layer {
  id: string;
  kind: 'text' | 'logo' | 'price' | 'cta' | 'shape' | 'image' | 'icon';
  role?: 'headline' | 'subline' | 'body' | 'cta' | 'price' | 'badge';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  locked: boolean;
  hidden: boolean;
  text?: string;
  shape?: ShapeKind;
  icon?: IconKind;
  style?: LayerStyle;
  assetId?: string;
}

export interface BaseAdjust {
  zoom: number;
  focusX: number;
  focusY: number;
  brightness: number;
  contrast: number;
  saturation: number;
}

export const DEFAULT_ADJUST: BaseAdjust = { zoom: 1, focusX: 0.5, focusY: 0.5, brightness: 1, contrast: 1, saturation: 1 };

export const FORMAT_PX: Record<CreativeFormat, [number, number]> = {
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1.91:1': [1200, 628],
};

export const FORMAT_LABEL: Record<CreativeFormat, string> = { '1:1': 'Quadrat 1:1', '4:5': 'Hochformat 4:5', '9:16': 'Story/Reel 9:16', '16:9': 'Querformat 16:9', '1.91:1': 'Link 1,91:1' };

/** Bereiche, die Plattform-Bedienelemente verdecken (relativ zur Höhe) – für Overlay und Prüfung. */
export const SAFE_AREA: Record<CreativeFormat, { top: number; bottom: number; side: number }> = {
  '9:16': { top: 0.14, bottom: 0.2, side: 0.05 },
  '4:5': { top: 0, bottom: 0, side: 0.04 },
  '1:1': { top: 0, bottom: 0, side: 0.04 },
  '16:9': { top: 0, bottom: 0, side: 0.04 },
  '1.91:1': { top: 0, bottom: 0, side: 0.04 },
};

export const SHAPE_LABEL: Record<ShapeKind, string> = { rect: 'Rechteck', ellipse: 'Kreis/Ellipse', line: 'Linie', frame: 'Rahmen' };
export const ICON_LABEL: Record<IconKind, string> = { check: 'Haken', star: 'Stern', arrow: 'Pfeil', calendar: 'Kalender', pin: 'Standort', heart: 'Herz', phone: 'Telefon', bolt: 'Blitz' };

/** Icon-Pfade (24×24, Kontur) – angelehnt an Feather Icons (MIT-Lizenz). */
export const ICON_PATHS: Record<IconKind, string> = {
  check: 'M20 6 9 17l-5-5',
  star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
  arrow: 'M5 12h14M12 5l7 7-7 7',
  calendar: 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM16 2v4M8 2v4M3 10h18',
  pin: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  heart: 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z',
  phone:
    'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z',
};

/** Standardkontur in Anteilen der Höhe. */
export const DEFAULT_STROKE = 0.006;

export function adjustFilter(a: BaseAdjust | null | undefined): string | undefined {
  if (!a || (a.brightness === 1 && a.contrast === 1 && a.saturation === 1)) return undefined;
  return `brightness(${a.brightness}) contrast(${a.contrast}) saturate(${a.saturation})`;
}

export function layerName(l: Layer): string {
  if (l.kind === 'logo') return 'Logo';
  if (l.kind === 'cta') return 'Button';
  if (l.kind === 'shape') return SHAPE_LABEL[l.shape ?? 'rect'];
  if (l.kind === 'icon') return `Icon: ${ICON_LABEL[l.icon ?? 'check']}`;
  if (l.kind === 'image') return 'Bild';
  if (l.role === 'headline') return 'Überschrift';
  return l.text?.slice(0, 24) || 'Text';
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Bild konnte nicht geladen werden: ${src}`));
    img.src = src;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

/** Bildwerte pixelweise wie die CSS-Filter brightness → contrast → saturate. */
function applyAdjustPixels(ctx: CanvasRenderingContext2D, W: number, H: number, a: BaseAdjust) {
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const s = a.saturation;
  const m = [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s];
  const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  for (let i = 0; i < d.length; i += 4) {
    let r = clamp((d[i]! / 255) * a.brightness);
    let g = clamp((d[i + 1]! / 255) * a.brightness);
    let b = clamp((d[i + 2]! / 255) * a.brightness);
    r = clamp((r - 0.5) * a.contrast + 0.5);
    g = clamp((g - 0.5) * a.contrast + 0.5);
    b = clamp((b - 0.5) * a.contrast + 0.5);
    d[i] = clamp(m[0]! * r + m[1]! * g + m[2]! * b) * 255;
    d[i + 1] = clamp(m[3]! * r + m[4]! * g + m[5]! * b) * 255;
    d[i + 2] = clamp(m[6]! * r + m[7]! * g + m[8]! * b) * 255;
  }
  ctx.putImageData(img, 0, 0);
}

/** Zeichnet das Motiv (Cover, Fokuspunkt, Zoom, Bildwerte) – auch für die Kontrastschätzung genutzt. */
export function drawBase(ctx: CanvasRenderingContext2D, img: HTMLImageElement, W: number, H: number, adjust: BaseAdjust | null | undefined) {
  const a = adjust ?? DEFAULT_ADJUST;
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight) * a.zoom;
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, (W - dw) * a.focusX, (H - dh) * a.focusY, dw, dh);
  if (a.brightness !== 1 || a.contrast !== 1 || a.saturation !== 1) applyAdjustPixels(ctx, W, H, a);
}

export async function loadBaseImage(url: string): Promise<HTMLImageElement> {
  return loadImage(url);
}

function drawShape(ctx: CanvasRenderingContext2D, l: Layer, x: number, y: number, w: number, h: number, H: number) {
  const st = l.style ?? {};
  const shape = l.shape ?? 'rect';
  const sw = (st.strokeWidth ?? DEFAULT_STROKE) * H;
  ctx.lineCap = 'round';
  if (shape === 'line') {
    ctx.strokeStyle = st.stroke ?? st.fill ?? '#ffffff';
    ctx.lineWidth = sw;
    ctx.beginPath();
    ctx.moveTo(x, y + h / 2);
    ctx.lineTo(x + w, y + h / 2);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  if (shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else ctx.roundRect(x, y, w, h, Math.min((st.radius ?? 0) * H, w / 2, h / 2));
  if (shape !== 'frame' && st.fill) {
    ctx.fillStyle = st.fill;
    ctx.fill();
  }
  const stroke = shape === 'frame' ? (st.stroke ?? '#ffffff') : st.stroke;
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = sw;
    ctx.stroke();
  }
}

function drawIcon(ctx: CanvasRenderingContext2D, l: Layer, x: number, y: number, w: number, h: number) {
  const st = l.style ?? {};
  const size = Math.min(w, h);
  const s = size / 24;
  ctx.translate(x + (w - size) / 2, y + (h - size) / 2);
  ctx.scale(s, s);
  const path = new Path2D(ICON_PATHS[l.icon ?? 'check']);
  if (st.fill) {
    ctx.fillStyle = st.fill;
    ctx.fill(path);
  }
  ctx.strokeStyle = st.color ?? '#ffffff';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(path);
}

/** Rendert Motiv und sichtbare Ebenen in ein PNG (Export für Anzeigen, S33). */
export async function renderCreativePng(opts: { baseUrl: string | null; layers: Layer[]; format: CreativeFormat; adjust?: BaseAdjust | null }): Promise<Blob> {
  const [W, H] = FORMAT_PX[opts.format];
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas nicht verfügbar');
  ctx.fillStyle = '#16181b';
  ctx.fillRect(0, 0, W, H);
  if (opts.baseUrl) drawBase(ctx, await loadImage(opts.baseUrl), W, H, opts.adjust);
  await document.fonts?.ready;
  for (const l of opts.layers) {
    if (l.hidden) continue;
    const x = l.x * W;
    const y = l.y * H;
    const w = l.w * W;
    const h = l.h * H;
    const st = l.style ?? {};
    ctx.save();
    ctx.globalAlpha = st.opacity ?? 1;
    if (l.rotation) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate((l.rotation * Math.PI) / 180);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }
    if ((l.kind === 'logo' || l.kind === 'image') && l.assetId) {
      try {
        const img = await loadImage(`/api/assets/${l.assetId}`);
        const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
        // Logo links bündig (unverändert proportional), Bilder zentriert
        const ox = l.kind === 'logo' ? 0 : (w - img.naturalWidth * s) / 2;
        ctx.drawImage(img, x + ox, y + (h - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
      } catch {
        /* Datei fehlt → Ebene auslassen statt Export abbrechen */
      }
    } else if (l.kind === 'shape') {
      drawShape(ctx, l, x, y, w, h, H);
    } else if (l.kind === 'icon') {
      drawIcon(ctx, l, x, y, w, h);
    } else if (l.text) {
      const size = (st.fontSize ?? 0.05) * H;
      ctx.font = `${st.fontWeight ?? 700} ${size}px ${st.fontFamily ?? 'Inter'}, Inter, sans-serif`;
      if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${(st.letterSpacing ?? 0) * size}px`;
      if (l.kind === 'cta' || st.background) {
        const r = (st.radius ?? 0.02) * H;
        ctx.fillStyle = st.background ?? '#ff7900';
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fill();
      }
      ctx.fillStyle = st.color ?? '#ffffff';
      ctx.textBaseline = 'top';
      const align = st.align ?? (l.kind === 'cta' ? 'center' : 'left');
      ctx.textAlign = align;
      const lines = wrap(ctx, l.text, w - (l.kind === 'cta' ? size : 0));
      const lineH = size * (st.lineHeight ?? 1.15);
      const total = lines.length * lineH;
      const startY = l.kind === 'cta' ? y + (h - total) / 2 : y;
      const ax = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
      lines.forEach((line, i) => ctx.fillText(line, ax, startY + i * lineH, w));
    }
    ctx.restore();
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export fehlgeschlagen'))), 'image/png'));
}
