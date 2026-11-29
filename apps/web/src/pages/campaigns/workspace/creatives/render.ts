/**
 * Creative-Darstellung: gemeinsame Geometrie für Vorschau (CSS) und Export (Canvas → PNG).
 * Ebenen sind relativ (0..1) gespeichert; das Original bleibt unverändert (S25, S30).
 */
export type CreativeFormat = '1:1' | '4:5' | '9:16' | '16:9' | '1.91:1';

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
  style?: { fontFamily?: string; fontSize?: number; fontWeight?: number; color?: string; background?: string; align?: 'left' | 'center' | 'right'; radius?: number };
  assetId?: string;
}

export const FORMAT_PX: Record<CreativeFormat, [number, number]> = {
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1.91:1': [1200, 628],
};

export const FORMAT_LABEL: Record<CreativeFormat, string> = { '1:1': 'Quadrat 1:1', '4:5': 'Hochformat 4:5', '9:16': 'Story/Reel 9:16', '16:9': 'Querformat 16:9', '1.91:1': 'Link 1,91:1' };

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Bild konnte nicht geladen werden: ${src}`));
    img.src = src;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

/** Rendert Basisbild und sichtbare Ebenen in ein PNG (Export für Anzeigen, S33). */
export async function renderCreativePng(opts: { baseUrl: string | null; layers: Layer[]; format: CreativeFormat }): Promise<Blob> {
  const [W, H] = FORMAT_PX[opts.format];
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas nicht verfügbar');
  ctx.fillStyle = '#16181b';
  ctx.fillRect(0, 0, W, H);
  if (opts.baseUrl) {
    const img = await loadImage(opts.baseUrl);
    const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  await document.fonts?.ready;
  for (const l of opts.layers) {
    if (l.hidden) continue;
    const x = l.x * W;
    const y = l.y * H;
    const w = l.w * W;
    const h = l.h * H;
    ctx.save();
    if (l.rotation) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate((l.rotation * Math.PI) / 180);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }
    if ((l.kind === 'logo' || l.kind === 'image') && l.assetId) {
      try {
        const img = await loadImage(`/api/assets/${l.assetId}`);
        const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
        ctx.drawImage(img, x, y + (h - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
      } catch {
        /* Logo fehlt → Ebene auslassen statt Export abbrechen */
      }
    } else if (l.text) {
      const st = l.style ?? {};
      const size = (st.fontSize ?? 0.05) * H;
      ctx.font = `${st.fontWeight ?? 700} ${size}px ${st.fontFamily ?? 'Inter'}, Inter, sans-serif`;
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
      const lineH = size * 1.15;
      const total = lines.length * lineH;
      const startY = l.kind === 'cta' ? y + (h - total) / 2 : y;
      const ax = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
      lines.forEach((line, i) => ctx.fillText(line, ax, startY + i * lineH, w));
    }
    ctx.restore();
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export fehlgeschlagen'))), 'image/png'));
}
