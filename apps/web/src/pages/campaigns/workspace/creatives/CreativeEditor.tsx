/**
 * Temporärer Creative-Editor (S24–S33): Texte und Ebenen (Text, Button, Logo, Formen, Linien, Rahmen, Icons,
 * Bilder) auf einer Arbeitsfläche mit Ziehen/Skalieren, Raster, Fanglinien und sicheren Bereichen; Ebenen
 * sperren, ausblenden, sortieren, duplizieren, löschen; Undo/Redo; Typografie; Motiv mit Ausschnitt, Zoom und
 * Bildwerten (Original bleibt erhalten) oder ersetzen; Live-Prüfung (Kontrast, Logoabstand, Rand, sichere
 * Bereiche). Speichern rendert ein PNG für Anzeigen; Live-Anzeigen bleiben unverändert, bis eine neue Version
 * separat freigegeben und übertragen wurde.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Circle,
  Copy,
  Eye,
  EyeOff,
  Grid3x3,
  History,
  ImagePlus,
  Lock,
  Minus,
  Plus,
  Redo2,
  RectangleHorizontal,
  ScanLine,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Wand2,
} from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, apiUpload, errorMessage, newIdempotencyKey, runAction } from '../../../../app/api';
import { useActionMutation } from '../../../../app/hooks';
import { useUnsavedChanges } from '../../../../app/unsaved';
import { Badge, Button, Field, Input, Modal, Notice, Panel, Textarea, useToast } from '../../../../components/ui';
import { EditorStage } from './EditorStage';
import { liveChecks, lumaMap, type LumaMap } from './liveChecks';
import { DEFAULT_ADJUST, FORMAT_LABEL, ICON_LABEL, ICON_PATHS, layerName, renderCreativePng, SHAPE_LABEL, type BaseAdjust, type CreativeFormat, type IconKind, type Layer, type ShapeKind } from './render';
import { useEditorHistory } from './useEditorHistory';

/** Entstehung einer Version per KI (fertiges Werbemotiv oder Motiv mit Textebenen) */
export interface CreativeGeneration {
  kind: 'generate' | 'refine';
  mode: 'complete' | 'layers';
  instruction: string;
  imageText: { headline: string; subline: string; cta: string } | null;
  logoAssetId: string | null;
  referenceAssetIds: string[];
  sandbox: boolean;
}

export interface CreativeItem {
  id: string;
  campaignId: string;
  name: string;
  format: CreativeFormat;
  status: 'draft' | 'generating' | 'ready' | 'approved' | 'active' | 'archived' | 'failed';
  concept: string;
  conceptRationale: string;
  origin: 'ai' | 'upload' | 'manual';
  masterCreativeId: string | null;
  updatedAt: string;
  versionCount: number;
  usedInAds: { id: string; name: string; status: string }[];
  version: {
    id: string;
    versionNo: number;
    baseAssetId: string | null;
    baseAdjust?: BaseAdjust | null;
    renderAssetId: string | null;
    layers: Layer[];
    copy: { headline: string; primaryText: string; description: string; cta: string; hooks: string[]; keywords: string[] };
    checks: { key: string; status: 'pass' | 'warn' | 'fail' | 'not_checked'; message: string; details?: string[] }[];
    note: string;
    isAutosave: boolean;
    createdAt: string;
    generation?: CreativeGeneration | null;
  } | null;
}

type Copy = NonNullable<CreativeItem['version']>['copy'];
interface Doc {
  layers: Layer[];
  copy: Copy;
  adjust: BaseAdjust;
  baseAssetId: string | null;
}

const EMPTY_COPY: Copy = { headline: '', primaryText: '', description: '', cta: '', hooks: [], keywords: [] };
const WEIGHTS = [400, 500, 600, 700, 800];
const SHAPES: ShapeKind[] = ['rect', 'ellipse', 'line', 'frame'];
const ICONS = Object.keys(ICON_PATHS) as IconKind[];
const newId = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const sameAdjust = (a: BaseAdjust, b: BaseAdjust) => (Object.keys(DEFAULT_ADJUST) as (keyof BaseAdjust)[]).every((k) => Math.abs(a[k] - b[k]) < 1e-6);

/** Prüft, ob eine Schrift auf diesem Gerät tatsächlich verfügbar ist (sonst würde die Ersatzschrift gerendert). */
function fontAvailable(family: string): boolean {
  if (family === 'Inter') return true;
  const c = document.createElement('canvas').getContext('2d');
  if (!c) return false;
  const sample = 'MMMMMMMMMMlli1WWW';
  c.font = '40px monospace';
  const base = c.measureText(sample).width;
  c.font = `40px "${family}", monospace`;
  return c.measureText(sample).width !== base;
}

function isTyping(el: EventTarget | null) {
  const t = el as HTMLElement | null;
  return Boolean(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
}

function Range({ label, value, min, max, step = 1, onChange, unit = '' }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string }) {
  return (
    <Field label={`${label} ${Math.round(value * 10) / 10}${unit}`}>{(p) => <input {...p} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />}</Field>
  );
}

function Swatches({ label, value, palette, onChange, allowNone }: { label: string; value: string | undefined; palette: string[]; onChange: (v: string | undefined) => void; allowNone?: boolean }) {
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="small muted">{label}</span>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {allowNone ? (
          <button type="button" className="swatch swatch--none" aria-label={`${label}: keine`} aria-pressed={!value} onClick={() => onChange(undefined)} />
        ) : null}
        {palette.map((c) => (
          <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={`${label} ${c}`} aria-pressed={value?.toLowerCase() === c.toLowerCase()} onClick={() => onChange(c)} />
        ))}
        <input type="color" className="swatch swatch--custom" aria-label={`${label}: eigene Farbe`} value={/^#[0-9a-f]{6}$/i.test(value ?? '') ? value : '#ffffff'} onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  );
}

export function CreativeEditor({
  creative,
  campaignId,
  brand,
  onClose,
  onRefine,
}: {
  creative: CreativeItem;
  campaignId: string;
  brand: { colors: { hex: string; name: string }[]; fonts?: { family: string }[]; logoAssetIds: string[] } | null;
  onClose: () => void;
  /** Anpassung per KI-Anweisung öffnen (schließt den Editor) */
  onRefine?: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const v = creative.version;
  const saved: Doc = useMemo(() => ({ layers: v?.layers ?? [], copy: v?.copy ?? EMPTY_COPY, adjust: v?.baseAdjust ?? DEFAULT_ADJUST, baseAssetId: v?.baseAssetId ?? null }), [v]);
  const history = useEditorHistory<Doc>(saved);
  const doc = history.value;
  const { layers, copy, adjust } = doc;
  const [selected, setSelected] = useState<string | null>(layers[0]?.id ?? null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<null | 'image' | 'base'>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [section, setSection] = useState<'text' | 'layers' | 'image' | 'checks' | 'versions'>('layers');
  const [brandConfirm, setBrandConfirm] = useState(false);
  const [brandAck, setBrandAck] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [showSafe, setShowSafe] = useState(creative.format === '9:16');
  const [luma, setLuma] = useState<LumaMap | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const baseInput = useRef<HTMLInputElement>(null);

  const dirty = JSON.stringify(copy) !== JSON.stringify(saved.copy) || JSON.stringify(layers) !== JSON.stringify(saved.layers) || !sameAdjust(adjust, saved.adjust) || doc.baseAssetId !== saved.baseAssetId;
  useUnsavedChanges(`creative-${creative.id}`, dirty);
  const approve = useActionMutation('creative.approve', { invalidate: [['creatives', campaignId]] });
  const versions = useQuery({ queryKey: ['creative-versions', creative.id], queryFn: () => apiGet<NonNullable<CreativeItem['version']>[]>(`/api/creatives/${creative.id}/versions`), enabled: section === 'versions' });
  const sel = layers.find((l) => l.id === selected) ?? null;
  const palette = useMemo(() => ['#ffffff', '#080A0D', '#FF7900', ...(brand?.colors.map((c) => c.hex) ?? [])].filter((x, i, a) => a.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i), [brand]);
  const fonts = useMemo(() => ['Inter', ...(brand?.fonts ?? []).map((f) => f.family).filter((f) => f && f !== 'Inter')].map((family) => ({ family, available: fontAvailable(family) })), [brand]);

  const setLayers = (update: (ls: Layer[]) => Layer[], group?: string) => history.set((d) => ({ ...d, layers: update(d.layers) }), group);
  const patchLayer = (id: string, patch: Partial<Layer>, group?: string) =>
    setLayers((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch, style: patch.style ? { ...l.style, ...patch.style } : l.style } : l)), group ?? `layer:${id}:${Object.keys(patch).join(',')}${patch.style ? `:${Object.keys(patch.style).join(',')}` : ''}`);
  const setCopy = (next: Copy, group: string) =>
    history.set((d) => ({ ...d, copy: next, layers: d.layers.map((l) => (l.role === 'headline' ? { ...l, text: next.headline } : l.role === 'cta' ? { ...l, text: next.cta } : l)) }), group);
  const setAdjust = (patch: Partial<BaseAdjust>, group: string) => history.set((d) => ({ ...d, adjust: { ...d.adjust, ...patch } }), group);

  // Kontrastschätzung: Helligkeitskarte des Motivs neu berechnen, wenn Motiv oder Bildwerte sich ändern
  useEffect(() => {
    if (!doc.baseAssetId) {
      setLuma(null);
      return;
    }
    const t = setTimeout(() => void lumaMap(`/api/assets/${doc.baseAssetId}`, creative.format, adjust).then(setLuma), 250);
    return () => clearTimeout(t);
  }, [doc.baseAssetId, adjust, creative.format]);
  const live = useMemo(() => liveChecks(layers, creative.format, luma), [layers, creative.format, luma]);
  const liveWarnings = live.filter((c) => c.status === 'warn').length;

  const add = (layer: Omit<Layer, 'id' | 'rotation' | 'locked' | 'hidden'> & { id?: string }) => {
    const id = layer.id ?? newId(layer.kind);
    setLayers((ls) => [...ls, { rotation: 0, locked: false, hidden: false, ...layer, id }]);
    setSelected(id);
    setSection('layers');
  };
  const addText = () => add({ kind: 'text', role: 'subline', x: 0.07, y: 0.5, w: 0.86, h: 0.1, text: 'Neuer Text', style: { fontFamily: 'Inter', fontSize: 0.04, fontWeight: 600, color: '#ffffff', align: 'left', lineHeight: 1.15 } });
  const addShape = (shape: ShapeKind) =>
    add(
      shape === 'line'
        ? { kind: 'shape', shape, x: 0.1, y: 0.5, w: 0.5, h: 0.02, style: { stroke: '#FF7900', strokeWidth: 0.006 } }
        : shape === 'frame'
          ? { kind: 'shape', shape, x: 0.05, y: 0.05, w: 0.9, h: 0.9, style: { stroke: '#FF7900', strokeWidth: 0.008, radius: 0.02 } }
          : { kind: 'shape', shape, x: 0.3, y: 0.35, w: 0.4, h: shape === 'ellipse' ? 0.4 * (creative.format === '9:16' ? 0.5625 : creative.format === '4:5' ? 0.8 : creative.format === '1:1' ? 1 : 1.78) : 0.2, style: { fill: '#080A0D', opacity: 0.7, radius: shape === 'rect' ? 0.02 : undefined } },
    );
  const addIcon = (icon: IconKind) => add({ kind: 'icon', icon, x: 0.44, y: 0.44, w: 0.12, h: 0.12 * (creative.format === '9:16' ? 0.5625 : creative.format === '4:5' ? 0.8 : creative.format === '1:1' ? 1 : 1.78), style: { color: '#FF7900' } });
  const duplicate = (l: Layer) => add({ ...l, id: newId(l.kind), x: Math.min(0.95, l.x + 0.03), y: Math.min(0.95, l.y + 0.03), role: l.role === 'headline' || l.role === 'cta' ? 'subline' : l.role });
  const remove = (l: Layer) => {
    if (l.locked) return;
    setLayers((ls) => ls.filter((x) => x.id !== l.id));
    setSelected(null);
  };
  const move = (i: number, dir: 1 | -1) =>
    setLayers((ls) => {
      const j = i + dir;
      if (j < 0 || j >= ls.length) return ls;
      const n = [...ls];
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  const align = (l: Layer, where: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') =>
    patchLayer(l.id, where === 'left' ? { x: 0.05 } : where === 'hcenter' ? { x: 0.5 - l.w / 2 } : where === 'right' ? { x: 0.95 - l.w } : where === 'top' ? { y: 0.05 } : where === 'vcenter' ? { y: 0.5 - l.h / 2 } : { y: 0.95 - l.h }, `align:${l.id}`);

  const upload = async (file: File, purpose: 'product' | 'background') => {
    setUploading(purpose === 'product' ? 'image' : 'base');
    try {
      const form = new FormData();
      form.append('purpose', purpose);
      form.append('campaignId', campaignId);
      form.append('file', file, file.name);
      const res = await apiUpload<{ assetId: string; mimeType: string }>('/api/assets', form);
      if (!res.mimeType.startsWith('image/')) throw new Error('Bitte ein Bild (PNG, JPG, WebP) wählen.');
      if (purpose === 'product') add({ kind: 'image', x: 0.3, y: 0.3, w: 0.4, h: 0.3, assetId: res.assetId });
      else history.set((d) => ({ ...d, baseAssetId: res.assetId, adjust: DEFAULT_ADJUST }));
    } catch (err) {
      toast.push({ tone: 'error', title: 'Bild nicht übernommen', text: errorMessage(err) });
    } finally {
      setUploading(null);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      // S31/S33: Fassung für Anzeigen als PNG rendern (Original bleibt erhalten)
      const blob = await renderCreativePng({ baseUrl: doc.baseAssetId ? `/api/assets/${doc.baseAssetId}` : null, layers, format: creative.format, adjust });
      const form = new FormData();
      form.append('purpose', 'render');
      form.append('campaignId', campaignId);
      form.append('file', new File([blob], 'creative.png', { type: 'image/png' }));
      const up = await apiUpload<{ assetId: string }>('/api/assets', form);
      const r = await runAction(
        'creative.saveVersion',
        {
          creativeId: creative.id,
          expectedVersionId: v?.id,
          copy,
          layers,
          baseAdjust: sameAdjust(adjust, DEFAULT_ADJUST) ? null : adjust,
          ...(doc.baseAssetId && doc.baseAssetId !== saved.baseAssetId ? { baseAssetId: doc.baseAssetId } : {}),
          renderAssetId: up.assetId,
          note,
        },
        newIdempotencyKey(),
      );
      toast.push({ tone: 'success', title: r.summary });
      setNote('');
      await qc.invalidateQueries({ queryKey: ['creatives', campaignId] });
      await qc.invalidateQueries({ queryKey: ['creative-versions', creative.id] });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  // Tastatur (außerhalb von Eingabefeldern): Rückgängig, Wiederholen, Löschen, Duplizieren, Verschieben
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isTyping(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) history.redo();
      else history.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      history.redo();
    } else if (sel && mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicate(sel);
    } else if (sel && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      remove(sel);
    } else if (sel && !sel.locked && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 0.025 : 0.005;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0];
      patchLayer(sel.id, { x: Math.round((sel.x + d[0]!) * 1000) / 1000, y: Math.round((sel.y + d[1]!) * 1000) / 1000 }, `nudge:${sel.id}`);
    } else if (e.key === 'Escape' && selected) {
      setSelected(null);
    }
  };

  const close = () => (dirty ? setConfirmClose(true) : onClose());
  const blockers = v?.checks.filter((c) => c.status === 'fail') ?? [];
  // S27: Abweichungen vom Markenprofil vor der Freigabe bewusst bestätigen
  const brandDeviations = v?.checks.find((c) => c.key === 'brand_deviation' && c.status === 'warn')?.details ?? [];
  const isText = (l: Layer) => l.kind === 'text' || l.kind === 'cta' || l.kind === 'price';
  const SECTIONS = [
    ['layers', 'Ebenen'],
    ['text', 'Werbetext'],
    ['image', 'Motiv'],
    ['checks', liveWarnings ? `Prüfung (${liveWarnings})` : 'Prüfung'],
    ['versions', 'Versionen'],
  ] as const;

  return (
    <Panel open wide onClose={close} title={creative.name} subtitle={`${FORMAT_LABEL[creative.format]} · Version ${v?.versionNo ?? '–'} · ${creative.status === 'approved' ? 'freigegeben' : creative.status === 'active' ? 'in Verwendung' : 'Entwurf'}`}>
      <div className="creative-editor" onKeyDown={onKeyDown}>
        <div className="stack" style={{ gap: 10 }}>
          <div className="editor-toolbar" role="toolbar" aria-label="Werkzeuge">
            <button type="button" className="icon-btn" aria-label="Rückgängig (Strg+Z)" title="Rückgängig (Strg+Z)" disabled={!history.canUndo} onClick={history.undo}>
              <Undo2 size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Wiederholen (Strg+Umschalt+Z)" title="Wiederholen (Strg+Umschalt+Z)" disabled={!history.canRedo} onClick={history.redo}>
              <Redo2 size={18} />
            </button>
            <span className="editor-toolbar__sep" aria-hidden />
            <button type="button" className="icon-btn" aria-label="Textebene hinzufügen" title="Text" onClick={addText}>
              <Type size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Rechteck hinzufügen" title="Rechteck" onClick={() => addShape('rect')}>
              <Square size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Kreis hinzufügen" title="Kreis/Ellipse" onClick={() => addShape('ellipse')}>
              <Circle size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Linie hinzufügen" title="Linie" onClick={() => addShape('line')}>
              <Minus size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Rahmen hinzufügen" title="Rahmen" onClick={() => addShape('frame')}>
              <RectangleHorizontal size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Bild einfügen" title="Bild einfügen" disabled={uploading !== null} onClick={() => imageInput.current?.click()}>
              <ImagePlus size={18} />
            </button>
            <input ref={imageInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0], 'product').finally(() => (e.target.value = ''))} />
            <span className="editor-toolbar__sep" aria-hidden />
            <button type="button" className="icon-btn" aria-label="Raster und Einrasten" title="Raster und Einrasten" aria-pressed={showGrid} onClick={() => setShowGrid((s) => !s)}>
              <Grid3x3 size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Sichere Bereiche anzeigen" title="Sichere Bereiche" aria-pressed={showSafe} onClick={() => setShowSafe((s) => !s)}>
              <ScanLine size={18} />
            </button>
            {onRefine && v?.baseAssetId ? (
              <>
                <span className="editor-toolbar__sep" aria-hidden />
                <Button size="sm" icon={<Wand2 size={14} />} disabled={dirty} title={dirty ? 'Bitte zuerst speichern' : 'Bild per Anweisung ändern – ergibt eine neue Version'} onClick={onRefine}>
                  Mit KI anpassen
                </Button>
              </>
            ) : null}
          </div>
          {v?.generation?.mode === 'complete' ? (
            <p className="muted small" style={{ margin: 0 }}>
              Text und Logo sind Teil des KI-Bildes. Ändern kannst du sie mit „Mit KI anpassen“ – oder du legst zusätzliche Ebenen darüber.
            </p>
          ) : null}
          <EditorStage
            layers={layers}
            format={creative.format}
            baseAssetId={doc.baseAssetId}
            adjust={adjust}
            selected={selected}
            showGrid={showGrid}
            showSafe={showSafe}
            onSelect={(id) => {
              setSelected(id);
              if (id) setSection('layers');
            }}
            onBeginChange={history.checkpoint}
            onLiveChange={(id, patch) => history.replace((d) => ({ ...d, layers: d.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }))}
          />
          <p className="muted small" style={{ margin: 0 }}>
            Ziehen zum Verschieben, Ecke unten rechts zum Skalieren · Pfeiltasten (mit Umschalt: größere Schritte) · Entf löscht · Strg+D dupliziert · Strg+Z / Strg+Umschalt+Z
          </p>
          {creative.conceptRationale ? <p className="muted small">Ansatz: {creative.conceptRationale}</p> : null}
          {creative.usedInAds.length ? <p className="small">Verwendet in: {creative.usedInAds.map((a) => a.name).join(', ')} – laufende Anzeigen behalten ihre freigegebene Version.</p> : null}
        </div>
        <div className="stack" style={{ gap: 12 }}>
          <div className="segmented" role="group" aria-label="Editorbereich">
            {SECTIONS.map(([k, label]) => (
              <button key={k} type="button" className="segmented__item" aria-pressed={section === k} onClick={() => setSection(k)}>
                {label}
              </button>
            ))}
          </div>

          {section === 'text' ? (
            <div className="stack" style={{ gap: 10 }}>
              <Field label="Überschrift (auch Bildebene)">{(p) => <Input {...p} value={copy.headline} maxLength={200} onChange={(e) => setCopy({ ...copy, headline: e.target.value }, 'copy:headline')} />}</Field>
              <Field label="Primärtext der Anzeige">{(p) => <Textarea {...p} rows={3} value={copy.primaryText} maxLength={2200} onChange={(e) => setCopy({ ...copy, primaryText: e.target.value }, 'copy:primary')} />}</Field>
              <Field label="Beschreibung">{(p) => <Input {...p} value={copy.description} maxLength={300} onChange={(e) => setCopy({ ...copy, description: e.target.value }, 'copy:description')} />}</Field>
              <Field label="Handlungsaufforderung (Button)">{(p) => <Input {...p} value={copy.cta} maxLength={40} onChange={(e) => setCopy({ ...copy, cta: e.target.value }, 'copy:cta')} />}</Field>
            </div>
          ) : null}

          {section === 'layers' ? (
            <div className="stack" style={{ gap: 10 }}>
              <ul className="layer-list" aria-label="Ebenen (oben = vorne)">
                {layers
                  .map((l, i) => ({ l, i }))
                  .reverse()
                  .map(({ l, i }) => (
                    <li key={l.id} data-selected={selected === l.id}>
                      <button type="button" className="layer-list__name" onClick={() => setSelected(l.id)}>
                        {layerName(l)}
                      </button>
                      <button type="button" className="icon-btn" aria-label={l.locked ? `${layerName(l)} entsperren` : `${layerName(l)} sperren`} aria-pressed={l.locked} onClick={() => patchLayer(l.id, { locked: !l.locked })}>
                        {l.locked ? <Lock size={14} /> : <Unlock size={14} />}
                      </button>
                      <button type="button" className="icon-btn" aria-label={l.hidden ? `${layerName(l)} einblenden` : `${layerName(l)} ausblenden`} onClick={() => patchLayer(l.id, { hidden: !l.hidden })}>
                        {l.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                      <button type="button" className="icon-btn" aria-label={`${layerName(l)} nach vorne`} disabled={i === layers.length - 1} onClick={() => move(i, 1)}>
                        <ArrowUp size={14} />
                      </button>
                      <button type="button" className="icon-btn" aria-label={`${layerName(l)} nach hinten`} disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowDown size={14} />
                      </button>
                      <button type="button" className="icon-btn" aria-label={`${layerName(l)} duplizieren`} onClick={() => duplicate(l)}>
                        <Copy size={14} />
                      </button>
                      <button type="button" className="icon-btn" aria-label={`${layerName(l)} löschen`} disabled={l.locked} onClick={() => remove(l)}>
                        <Trash2 size={14} />
                      </button>
                    </li>
                  ))}
                {!layers.length ? <li className="muted small">Noch keine Ebenen – füge oben Text, Formen oder Bilder hinzu.</li> : null}
              </ul>
              <div className="stack" style={{ gap: 6 }}>
                <span className="small muted">Icons</span>
                <div className="icon-picker" role="group" aria-label="Icon hinzufügen">
                  {ICONS.map((ic) => (
                    <button key={ic} type="button" className="icon-picker__item" aria-label={`Icon ${ICON_LABEL[ic]} hinzufügen`} title={ICON_LABEL[ic]} onClick={() => addIcon(ic)}>
                      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                        <path d={ICON_PATHS[ic]} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                  ))}
                </div>
                {brand?.logoAssetIds[0] && !layers.some((l) => l.kind === 'logo') ? (
                  <div>
                    <Button size="sm" icon={<Plus size={14} />} onClick={() => add({ id: 'logo', kind: 'logo', x: 0.07, y: 0.06, w: 0.26, h: 0.08, assetId: brand.logoAssetIds[0] })}>
                      Logo aus Markenprofil
                    </Button>
                  </div>
                ) : null}
              </div>

              {sel ? (
                <div className="card editor-props" style={{ background: 'var(--surface-2)' }}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <strong>{layerName(sel)}</strong>
                    {sel.locked ? <Badge tone="neutral">gesperrt</Badge> : null}
                  </div>
                  <fieldset disabled={sel.locked} className="editor-props__fields">
                    {isText(sel) && sel.role !== 'headline' && sel.role !== 'cta' ? (
                      <Field label="Text">{(p) => <Textarea {...p} rows={2} value={sel.text ?? ''} maxLength={300} onChange={(e) => patchLayer(sel.id, { text: e.target.value }, `text:${sel.id}`)} />}</Field>
                    ) : null}
                    <div className="row" style={{ flexWrap: 'wrap', gap: 4 }} role="group" aria-label="Ausrichten">
                      <button type="button" className="icon-btn" aria-label="Links ausrichten" onClick={() => align(sel, 'left')}>
                        <AlignStartVertical size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Horizontal zentrieren" onClick={() => align(sel, 'hcenter')}>
                        <AlignCenterVertical size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Rechts ausrichten" onClick={() => align(sel, 'right')}>
                        <AlignEndVertical size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Oben ausrichten" onClick={() => align(sel, 'top')}>
                        <AlignStartHorizontal size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Vertikal zentrieren" onClick={() => align(sel, 'vcenter')}>
                        <AlignCenterHorizontal size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label="Unten ausrichten" onClick={() => align(sel, 'bottom')}>
                        <AlignEndHorizontal size={16} />
                      </button>
                    </div>
                    <div className="grid grid--2">
                      <Range label="Links (%)" value={Math.round(sel.x * 1000) / 10} min={-20} max={100} step={0.5} onChange={(n) => patchLayer(sel.id, { x: n / 100 })} />
                      <Range label="Oben (%)" value={Math.round(sel.y * 1000) / 10} min={-20} max={100} step={0.5} onChange={(n) => patchLayer(sel.id, { y: n / 100 })} />
                      <Range label="Breite (%)" value={Math.round(sel.w * 1000) / 10} min={2} max={120} step={0.5} onChange={(n) => patchLayer(sel.id, { w: n / 100 })} />
                      <Range label="Höhe (%)" value={Math.round(sel.h * 1000) / 10} min={1} max={120} step={0.5} onChange={(n) => patchLayer(sel.id, { h: n / 100 })} />
                      <Range label="Drehung (°)" value={sel.rotation} min={-180} max={180} step={1} onChange={(n) => patchLayer(sel.id, { rotation: n })} />
                      <Range label="Deckkraft (%)" value={Math.round((sel.style?.opacity ?? 1) * 100)} min={5} max={100} step={1} onChange={(n) => patchLayer(sel.id, { style: { opacity: n / 100 } })} />
                    </div>
                    {isText(sel) ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="grid grid--2">
                          <Field label="Schrift" hint={fonts.some((f) => !f.available) ? 'Nicht verfügbare Markenschriften würden durch Inter ersetzt.' : undefined}>
                            {(p) => (
                              <select {...p} className="select" value={sel.style?.fontFamily ?? 'Inter'} onChange={(e) => patchLayer(sel.id, { style: { fontFamily: e.target.value } })}>
                                {fonts.map((f) => (
                                  <option key={f.family} value={f.family} disabled={!f.available}>
                                    {f.family}
                                    {f.available ? '' : ' (auf diesem Gerät nicht verfügbar)'}
                                  </option>
                                ))}
                              </select>
                            )}
                          </Field>
                          <Field label="Stärke">
                            {(p) => (
                              <select {...p} className="select" value={sel.style?.fontWeight ?? 700} onChange={(e) => patchLayer(sel.id, { style: { fontWeight: Number(e.target.value) } })}>
                                {WEIGHTS.map((w) => (
                                  <option key={w} value={w}>
                                    {w}
                                  </option>
                                ))}
                              </select>
                            )}
                          </Field>
                          <Range label="Schriftgröße" value={Math.round((sel.style?.fontSize ?? 0.05) * 1000) / 10} min={1.5} max={12} step={0.1} onChange={(n) => patchLayer(sel.id, { style: { fontSize: n / 100 } })} />
                          <Range label="Zeilenabstand" value={sel.style?.lineHeight ?? 1.15} min={0.8} max={2} step={0.05} onChange={(n) => patchLayer(sel.id, { style: { lineHeight: n } })} />
                          <Range label="Laufweite (em)" value={sel.style?.letterSpacing ?? 0} min={-0.05} max={0.3} step={0.01} onChange={(n) => patchLayer(sel.id, { style: { letterSpacing: n } })} />
                        </div>
                        <div className="segmented" role="group" aria-label="Textausrichtung">
                          {(['left', 'center', 'right'] as const).map((a) => (
                            <button key={a} type="button" className="segmented__item" aria-pressed={(sel.style?.align ?? (sel.kind === 'cta' ? 'center' : 'left')) === a} onClick={() => patchLayer(sel.id, { style: { align: a } })}>
                              {a === 'left' ? 'Links' : a === 'center' ? 'Zentriert' : 'Rechts'}
                            </button>
                          ))}
                        </div>
                        <Swatches label="Textfarbe" value={sel.style?.color} palette={palette} onChange={(c) => patchLayer(sel.id, { style: { color: c ?? '#ffffff' } })} />
                        <Swatches label={sel.kind === 'cta' ? 'Buttonfarbe' : 'Hintergrundfläche'} value={sel.style?.background} palette={palette} allowNone={sel.kind !== 'cta'} onChange={(c) => patchLayer(sel.id, { style: { background: c } })} />
                      </div>
                    ) : null}
                    {sel.kind === 'shape' ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="segmented" role="group" aria-label="Form">
                          {SHAPES.map((s) => (
                            <button key={s} type="button" className="segmented__item" aria-pressed={(sel.shape ?? 'rect') === s} onClick={() => patchLayer(sel.id, { shape: s })}>
                              {SHAPE_LABEL[s]}
                            </button>
                          ))}
                        </div>
                        {sel.shape !== 'line' && sel.shape !== 'frame' ? <Swatches label="Füllung" value={sel.style?.fill} palette={palette} allowNone onChange={(c) => patchLayer(sel.id, { style: { fill: c } })} /> : null}
                        <Swatches label="Kontur" value={sel.style?.stroke} palette={palette} allowNone={sel.shape !== 'line' && sel.shape !== 'frame'} onChange={(c) => patchLayer(sel.id, { style: { stroke: c } })} />
                        <div className="grid grid--2">
                          <Range label="Konturstärke" value={Math.round((sel.style?.strokeWidth ?? 0.006) * 1000) / 10} min={0.1} max={5} step={0.1} onChange={(n) => patchLayer(sel.id, { style: { strokeWidth: n / 100 } })} />
                          {sel.shape === 'rect' || sel.shape === 'frame' ? <Range label="Eckenradius" value={Math.round((sel.style?.radius ?? 0) * 1000) / 10} min={0} max={30} step={0.5} onChange={(n) => patchLayer(sel.id, { style: { radius: n / 100 } })} /> : null}
                        </div>
                      </div>
                    ) : null}
                    {sel.kind === 'icon' ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="icon-picker" role="group" aria-label="Icon wählen">
                          {ICONS.map((ic) => (
                            <button key={ic} type="button" className="icon-picker__item" aria-label={ICON_LABEL[ic]} aria-pressed={sel.icon === ic} onClick={() => patchLayer(sel.id, { icon: ic })}>
                              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                                <path d={ICON_PATHS[ic]} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            </button>
                          ))}
                        </div>
                        <Swatches label="Farbe" value={sel.style?.color} palette={palette} onChange={(c) => patchLayer(sel.id, { style: { color: c ?? '#ffffff' } })} />
                        <Swatches label="Füllung" value={sel.style?.fill} palette={palette} allowNone onChange={(c) => patchLayer(sel.id, { style: { fill: c } })} />
                      </div>
                    ) : null}
                    {sel.kind === 'logo' ? <p className="muted small">Das Logo wird unverändert und proportional aus dem Markenprofil übernommen.</p> : null}
                  </fieldset>
                </div>
              ) : (
                <p className="muted small">Wähle eine Ebene auf der Arbeitsfläche oder in der Liste aus.</p>
              )}
            </div>
          ) : null}

          {section === 'image' ? (
            <div className="stack" style={{ gap: 10 }}>
              {doc.baseAssetId ? (
                <>
                  <div className="grid grid--2">
                    <Range label="Zoom (%)" value={Math.round(adjust.zoom * 100)} min={100} max={300} step={1} onChange={(n) => setAdjust({ zoom: n / 100 }, 'adjust:zoom')} />
                    <Range label="Ausschnitt horizontal (%)" value={Math.round(adjust.focusX * 100)} min={0} max={100} step={1} onChange={(n) => setAdjust({ focusX: n / 100 }, 'adjust:fx')} />
                    <Range label="Ausschnitt vertikal (%)" value={Math.round(adjust.focusY * 100)} min={0} max={100} step={1} onChange={(n) => setAdjust({ focusY: n / 100 }, 'adjust:fy')} />
                    <Range label="Helligkeit (%)" value={Math.round(adjust.brightness * 100)} min={50} max={150} step={1} onChange={(n) => setAdjust({ brightness: n / 100 }, 'adjust:b')} />
                    <Range label="Kontrast (%)" value={Math.round(adjust.contrast * 100)} min={50} max={150} step={1} onChange={(n) => setAdjust({ contrast: n / 100 }, 'adjust:c')} />
                    <Range label="Sättigung (%)" value={Math.round(adjust.saturation * 100)} min={0} max={200} step={1} onChange={(n) => setAdjust({ saturation: n / 100 }, 'adjust:s')} />
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <Button size="sm" disabled={sameAdjust(adjust, DEFAULT_ADJUST)} onClick={() => history.set((d) => ({ ...d, adjust: DEFAULT_ADJUST }))}>
                      Anpassungen zurücksetzen
                    </Button>
                    <Button size="sm" icon={<ImagePlus size={14} />} loading={uploading === 'base'} onClick={() => baseInput.current?.click()}>
                      Motiv ersetzen
                    </Button>
                  </div>
                </>
              ) : (
                <Button size="sm" icon={<ImagePlus size={14} />} loading={uploading === 'base'} onClick={() => baseInput.current?.click()}>
                  Motiv hochladen
                </Button>
              )}
              <input ref={baseInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0], 'background').finally(() => (e.target.value = ''))} />
              <p className="muted small" style={{ margin: 0 }}>
                Das Original bleibt unverändert gespeichert; frühere Versionen behalten ihr Motiv. Hintergrund freistellen bzw. per KI verändern ist erst mit freigeschalteter KI-Bildbearbeitung möglich.
              </p>
              {doc.baseAssetId !== saved.baseAssetId ? <Notice tone="info">Neues Motiv – wird mit der nächsten Version gespeichert.</Notice> : null}
            </div>
          ) : null}

          {section === 'checks' ? (
            <div className="stack" style={{ gap: 10 }}>
              <h3 style={{ fontSize: 15, margin: 0 }}>Live-Prüfung</h3>
              <ul className="issue-list">
                {live.map((c) => (
                  <li key={c.key} data-severity={c.status === 'warn' ? 'warning' : 'ok'}>
                    {c.status === 'pass' ? <CheckCircle2 size={16} color="#4ade80" aria-hidden /> : null}
                    <span style={{ flex: 1 }}>
                      <Badge tone={c.status === 'pass' ? 'success' : 'warning'}>{c.status === 'pass' ? 'ok' : 'prüfen'}</Badge> {c.message}
                    </span>
                    {c.layerId ? (
                      <button type="button" className="link-btn small" onClick={() => { setSelected(c.layerId!); setSection('layers'); }}>
                        Ebene zeigen
                      </button>
                    ) : null}
                  </li>
                ))}
                {!live.length ? <li className="muted small">Keine Texte oder Logos zu prüfen.</li> : null}
              </ul>
              <h3 style={{ fontSize: 15, margin: 0 }}>Prüfung der gespeicherten Version</h3>
              <ul className="issue-list">
                {(v?.checks ?? []).map((c) => (
                  <li key={c.key} data-severity={c.status === 'fail' ? 'blocker' : c.status === 'warn' ? 'warning' : 'ok'}>
                    {c.status === 'pass' ? <CheckCircle2 size={16} color="#4ade80" aria-hidden /> : null}
                    <span style={{ flex: 1 }}>
                      <Badge tone={c.status === 'pass' ? 'success' : c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'neutral'}>{c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'Fehler' : c.status === 'warn' ? 'prüfen' : 'nicht geprüft'}</Badge> {c.message}
                      {c.details?.length ? (
                        <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                          {c.details.map((d) => (
                            <li key={d}>{d}</li>
                          ))}
                        </ul>
                      ) : null}
                    </span>
                  </li>
                ))}
                {!v?.checks.length ? <li>Keine Prüfergebnisse.</li> : null}
                <li className="muted small">Wird beim Speichern einer Version aktualisiert. Kontrast auf dem Motiv ist eine Schätzung über die mittlere Helligkeit des Bereichs.</li>
              </ul>
            </div>
          ) : null}

          {section === 'versions' ? (
            <ul className="list">
              {(versions.data ?? []).map((ver) => (
                <li key={ver.id} className="list__item">
                  <History size={16} aria-hidden />
                  <span style={{ flex: 1 }}>
                    Version {ver.versionNo} {ver.isAutosave ? '(Zwischenstand)' : ''}
                    <span className="muted small" style={{ display: 'block' }}>
                      {formatDateTimeDe(ver.createdAt)}
                      {ver.note ? ` · ${ver.note}` : ''}
                    </span>
                  </span>
                  {ver.id === v?.id ? <Badge tone="orange">Aktuell</Badge> : null}
                </li>
              ))}
            </ul>
          ) : null}

          <Field label="Notiz zur Version (optional)">{(p) => <Input {...p} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button variant="primary" loading={saving} onClick={() => void save()}>
              Version speichern
            </Button>
            {creative.status !== 'approved' && creative.status !== 'active' ? (
              <Button
                icon={<CheckCircle2 size={16} />}
                loading={approve.isPending}
                disabled={dirty || blockers.length > 0}
                onClick={() => (brandDeviations.length ? setBrandConfirm(true) : approve.mutate({ creativeId: creative.id, acknowledgeChecks: true }))}
                title={dirty ? 'Bitte zuerst speichern' : undefined}
              >
                Prüfhinweise gelesen – freigeben
              </Button>
            ) : (
              <Badge tone="success">Freigegeben</Badge>
            )}
          </div>
          {dirty ? <Notice tone="info">Ungespeicherte Änderungen – zum Freigeben bitte zuerst speichern.</Notice> : null}
        </div>
      </div>
      <Modal
        open={brandConfirm}
        onClose={() => setBrandConfirm(false)}
        title="Abweichungen vom Markenprofil bestätigen"
        footer={
          <>
            <Button variant="ghost" onClick={() => setBrandConfirm(false)}>
              Zurück zum Editor
            </Button>
            <Button
              variant="primary"
              disabled={!brandAck}
              loading={approve.isPending}
              onClick={() =>
                approve.mutate(
                  { creativeId: creative.id, acknowledgeChecks: true, acknowledgeBrandDeviations: true },
                  {
                    onSuccess: () => {
                      setBrandConfirm(false);
                      setBrandAck(false);
                    },
                  },
                )
              }
            >
              Bestätigen und freigeben
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <p style={{ margin: 0 }}>Dieses Creative weicht vom bestätigten Markenprofil ab:</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {brandDeviations.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <label className="check">
            <input type="checkbox" checked={brandAck} onChange={(e) => setBrandAck(e.target.checked)} />
            <span>Die Abweichungen sind für diese Kampagne gewollt. Die Bestätigung wird an dieser Version gespeichert.</span>
          </label>
        </div>
      </Modal>
      <Modal
        open={confirmClose}
        onClose={() => setConfirmClose(false)}
        title="Ungespeicherte Änderungen"
        footer={
          <>
            <Button onClick={() => setConfirmClose(false)}>Weiter bearbeiten</Button>
            <Button variant="ghost" onClick={onClose}>
              Verwerfen
            </Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={async () => {
                await save();
                onClose();
              }}
            >
              Speichern und schließen
            </Button>
          </>
        }
      >
        <p>Möchtest du die Änderungen als neue Version speichern?</p>
      </Modal>
    </Panel>
  );
}
