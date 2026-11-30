/**
 * Live-Prüfung im Editor (S04, S27, S29): Kontrast von Texten (auf Farbflächen exakt, auf dem Motiv als
 * Schätzung über die mittlere Helligkeit des Bereichs), Logo-Mindestabstand, Ebenen außerhalb der Fläche
 * und sichere Bereiche je Format. Ergänzt die serverseitige Prüfung beim Speichern.
 */
import { drawBase, loadBaseImage, SAFE_AREA, type BaseAdjust, type CreativeFormat, type Layer } from './render';

export interface LiveCheck {
  key: string;
  status: 'pass' | 'warn';
  message: string;
  layerId?: string;
}

function hexLuminance(hex: string): number | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!;
  return rgbLuminance(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
}

function rgbLuminance(r: number, g: number, b: number): number {
  const f = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function ratio(l1: number, l2: number): number {
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** Kleine Helligkeitskarte des Motivs (für die Kontrastschätzung bei Text auf Bild). */
export interface LumaMap {
  w: number;
  h: number;
  data: Float32Array;
}

export async function lumaMap(url: string, format: CreativeFormat, adjust: BaseAdjust | null | undefined): Promise<LumaMap | null> {
  try {
    const img = await loadBaseImage(url);
    const [FW, FH] = format === '9:16' ? [54, 96] : format === '4:5' ? [72, 90] : format === '16:9' ? [96, 54] : format === '1.91:1' ? [96, 50] : [80, 80];
    const canvas = document.createElement('canvas');
    canvas.width = FW;
    canvas.height = FH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    drawBase(ctx, img, FW, FH, adjust);
    const px = ctx.getImageData(0, 0, FW, FH).data;
    const data = new Float32Array(FW * FH);
    for (let i = 0; i < FW * FH; i++) data[i] = rgbLuminance(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!);
    return { w: FW, h: FH, data };
  } catch {
    return null;
  }
}

function regionLuminance(map: LumaMap, l: Layer): number | null {
  const x0 = Math.max(0, Math.floor(l.x * map.w));
  const y0 = Math.max(0, Math.floor(l.y * map.h));
  const x1 = Math.min(map.w, Math.ceil((l.x + l.w) * map.w));
  const y1 = Math.min(map.h, Math.ceil((l.y + l.h) * map.h));
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    sum += map.data[y * map.w + x]!;
    n++;
  }
  return n ? sum / n : null;
}

/** Fläche unter einem Text: oberste sichtbare Farbfläche darunter (Form mit Füllung), sonst das Motiv. */
function surfaceUnder(layers: Layer[], l: Layer): string | null {
  const idx = layers.indexOf(l);
  for (let i = idx - 1; i >= 0; i--) {
    const s = layers[i]!;
    if (s.hidden || s.kind !== 'shape' || !s.style?.fill || (s.style.opacity ?? 1) < 0.9 || s.shape === 'line' || s.shape === 'frame') continue;
    const covers = s.x <= l.x + 0.001 && s.y <= l.y + 0.001 && s.x + s.w >= l.x + l.w - 0.001 && s.y + s.h >= l.y + l.h - 0.001;
    if (covers) return s.style.fill;
  }
  return null;
}

export function liveChecks(layers: Layer[], format: CreativeFormat, map: LumaMap | null): LiveCheck[] {
  const out: LiveCheck[] = [];
  const visible = layers.filter((l) => !l.hidden);
  for (const l of visible) {
    if (!l.text || l.kind === 'logo') continue;
    const st = l.style ?? {};
    const fg = hexLuminance(st.color ?? '#ffffff');
    if (fg === null) continue;
    const solid = l.kind === 'cta' || st.background ? (st.background ?? '#ff7900') : surfaceUnder(visible, l);
    const bg = solid ? hexLuminance(solid) : map ? regionLuminance(map, l) : null;
    if (bg === null) continue;
    const r = ratio(fg, bg);
    const large = (st.fontSize ?? 0.05) >= 0.035 || ((st.fontWeight ?? 700) >= 700 && (st.fontSize ?? 0.05) >= 0.028);
    const min = large ? 3 : 4.5;
    const name = l.role === 'headline' ? 'Überschrift' : l.kind === 'cta' ? 'Button' : `„${l.text.slice(0, 20)}“`;
    const how = solid ? 'auf Farbfläche' : 'auf dem Motiv (geschätzt)';
    out.push(r < min ? { key: `contrast:${l.id}`, status: 'warn', layerId: l.id, message: `${name}: Kontrast ${r.toFixed(1).replace('.', ',')} : 1 ${how} – mindestens ${min} : 1 empfohlen.` } : { key: `contrast:${l.id}`, status: 'pass', layerId: l.id, message: `${name}: Kontrast ${r.toFixed(1).replace('.', ',')} : 1 ${how}.` });
  }
  const logo = visible.find((l) => l.kind === 'logo');
  if (logo) {
    const tight = logo.x < 0.03 || logo.y < 0.03 || logo.x + logo.w > 0.97 || logo.y + logo.h > 0.97;
    out.push({ key: 'logo-margin', status: tight ? 'warn' : 'pass', layerId: logo.id, message: tight ? 'Logo liegt näher als 3 % am Rand – Mindestabstand prüfen.' : 'Logo mit ausreichendem Abstand zum Rand.' });
  }
  const outside = visible.filter((l) => l.x < -0.001 || l.y < -0.001 || l.x + l.w > 1.001 || l.y + l.h > 1.001);
  for (const l of outside) out.push({ key: `outside:${l.id}`, status: 'warn', layerId: l.id, message: 'Ebene ragt über den Rand und wird abgeschnitten.' });
  const sa = SAFE_AREA[format];
  if (sa.top || sa.bottom) {
    const unsafe = visible.filter((l) => (l.text || l.kind === 'logo' || l.kind === 'cta') && (l.y < sa.top || l.y + l.h > 1 - sa.bottom));
    out.push(unsafe.length ? { key: 'safe-area', status: 'warn', message: `${unsafe.length} Ebene(n) im oberen ${Math.round(sa.top * 100)} % bzw. unteren ${Math.round(sa.bottom * 100)} % – dort liegen Bedienelemente der Plattform.` } : { key: 'safe-area', status: 'pass', message: 'Texte, Logo und Button liegen im sicheren Bereich.' });
  }
  return out;
}
