/**
 * Temporärer Creative-Editor (S24–S32): Texte, Ebenen (Sichtbarkeit, Position, Größe, Farbe),
 * Branding aus dem Markenprofil, Prüfhinweise, Versionen. Speichern rendert ein PNG für Anzeigen.
 * Live-Anzeigen bleiben unverändert, bis eine neue Version separat freigegeben und übertragen wurde.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CheckCircle2, Eye, EyeOff, History, Plus, Type } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, apiUpload, errorMessage, newIdempotencyKey, runAction } from '../../../../app/api';
import { useActionMutation } from '../../../../app/hooks';
import { useUnsavedChanges } from '../../../../app/unsaved';
import { Badge, Button, Field, Input, Modal, Notice, Panel, Textarea, useToast } from '../../../../components/ui';
import { CreativePreview } from './CreativePreview';
import { renderCreativePng, FORMAT_LABEL, type CreativeFormat, type Layer } from './render';
import { useQueryClient } from '@tanstack/react-query';

export interface CreativeItem {
  id: string;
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
    renderAssetId: string | null;
    layers: Layer[];
    copy: { headline: string; primaryText: string; description: string; cta: string; hooks: string[]; keywords: string[] };
    checks: { key: string; status: 'pass' | 'warn' | 'fail' | 'not_checked'; message: string }[];
    note: string;
    isAutosave: boolean;
    createdAt: string;
  } | null;
}

const POSITIONS: { key: string; label: string; y: number }[] = [
  { key: 'top', label: 'Oben', y: 0.06 },
  { key: 'middle', label: 'Mitte', y: 0.43 },
  { key: 'bottom', label: 'Unten', y: 0.68 },
];

export function CreativeEditor({ creative, campaignId, brand, onClose }: { creative: CreativeItem; campaignId: string; brand: { colors: { hex: string; name: string }[]; logoAssetIds: string[] } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const v = creative.version;
  const [copy, setCopy] = useState(v?.copy ?? { headline: '', primaryText: '', description: '', cta: '', hooks: [], keywords: [] });
  const [layers, setLayers] = useState<Layer[]>(v?.layers ?? []);
  const [selected, setSelected] = useState<string | null>(layers[0]?.id ?? null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [section, setSection] = useState<'text' | 'layers' | 'checks' | 'versions'>('text');
  const dirty = JSON.stringify(copy) !== JSON.stringify(v?.copy) || JSON.stringify(layers) !== JSON.stringify(v?.layers);
  useUnsavedChanges(`creative-${creative.id}`, dirty);
  const approve = useActionMutation('creative.approve', { invalidate: [['creatives', campaignId]] });
  const versions = useQuery({ queryKey: ['creative-versions', creative.id], queryFn: () => apiGet<NonNullable<CreativeItem['version']>[]>(`/api/creatives/${creative.id}/versions`), enabled: section === 'versions' });
  const sel = layers.find((l) => l.id === selected) ?? null;
  const setLayer = (id: string, patch: Partial<Layer>) => setLayers((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch, style: { ...l.style, ...(patch.style ?? {}) } } : l)));
  const palette = useMemo(() => ['#ffffff', '#080A0D', '#FF7900', ...(brand?.colors.map((c) => c.hex) ?? [])].filter((x, i, a) => a.indexOf(x) === i), [brand]);

  // Texte der Ebenen folgen dem Werbetext, solange sie dieselbe Rolle haben
  useEffect(() => {
    setLayers((ls) => ls.map((l) => (l.role === 'headline' ? { ...l, text: copy.headline } : l.role === 'cta' ? { ...l, text: copy.cta } : l)));
  }, [copy.headline, copy.cta]);

  const save = async () => {
    setSaving(true);
    try {
      // S31/S33: Fassung für Anzeigen als PNG rendern (Original bleibt erhalten)
      const blob = await renderCreativePng({ baseUrl: v?.baseAssetId ? `/api/assets/${v.baseAssetId}` : null, layers, format: creative.format });
      const form = new FormData();
      form.append('purpose', 'render');
      form.append('campaignId', campaignId);
      form.append('file', new File([blob], 'creative.png', { type: 'image/png' }));
      const up = await apiUpload<{ assetId: string }>('/api/assets', form);
      const r = await runAction('creative.saveVersion', { creativeId: creative.id, expectedVersionId: v?.id, copy, layers, renderAssetId: up.assetId, note }, newIdempotencyKey());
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

  const addTextLayer = () => {
    const id = `text-${Date.now().toString(36)}`;
    setLayers((ls) => [...ls, { id, kind: 'text', role: 'subline', x: 0.07, y: 0.5, w: 0.86, h: 0.1, rotation: 0, locked: false, hidden: false, text: 'Neuer Text', style: { fontFamily: 'Inter', fontSize: 0.04, fontWeight: 600, color: '#ffffff', align: 'left' } }]);
    setSelected(id);
    setSection('layers');
  };

  const close = () => (dirty ? setConfirmClose(true) : onClose());
  const blockers = v?.checks.filter((c) => c.status === 'fail') ?? [];

  return (
    <Panel open wide onClose={close} title={creative.name} subtitle={`${FORMAT_LABEL[creative.format]} · Version ${v?.versionNo ?? '–'} · ${creative.status === 'approved' ? 'freigegeben' : creative.status === 'active' ? 'in Verwendung' : 'Entwurf'}`}>
      <div className="creative-editor">
        <div className="stack" style={{ gap: 10 }}>
          <CreativePreview baseAssetId={v?.baseAssetId ?? null} layers={layers} format={creative.format} selectedLayer={selected} onSelectLayer={(id) => { setSelected(id); setSection('layers'); }} />
          {creative.conceptRationale ? <p className="muted small">Ansatz: {creative.conceptRationale}</p> : null}
          {creative.usedInAds.length ? <p className="small">Verwendet in: {creative.usedInAds.map((a) => a.name).join(', ')} – laufende Anzeigen behalten ihre freigegebene Version.</p> : null}
        </div>
        <div className="stack" style={{ gap: 12 }}>
          <div className="segmented" role="group" aria-label="Editorbereich">
            {(
              [
                ['text', 'Texte'],
                ['layers', 'Ebenen'],
                ['checks', 'Prüfung'],
                ['versions', 'Versionen'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" className="segmented__item" aria-pressed={section === k} onClick={() => setSection(k)}>
                {label}
              </button>
            ))}
          </div>

          {section === 'text' ? (
            <div className="stack" style={{ gap: 10 }}>
              <Field label="Überschrift (auch Bildebene)">{(p) => <Input {...p} value={copy.headline} maxLength={200} onChange={(e) => setCopy({ ...copy, headline: e.target.value })} />}</Field>
              <Field label="Primärtext der Anzeige">{(p) => <Textarea {...p} rows={3} value={copy.primaryText} maxLength={2200} onChange={(e) => setCopy({ ...copy, primaryText: e.target.value })} />}</Field>
              <Field label="Beschreibung">{(p) => <Input {...p} value={copy.description} maxLength={300} onChange={(e) => setCopy({ ...copy, description: e.target.value })} />}</Field>
              <Field label="Handlungsaufforderung (Button)">{(p) => <Input {...p} value={copy.cta} maxLength={40} onChange={(e) => setCopy({ ...copy, cta: e.target.value })} />}</Field>
            </div>
          ) : null}

          {section === 'layers' ? (
            <div className="stack" style={{ gap: 10 }}>
              <ul className="layer-list">
                {layers.map((l, i) => (
                  <li key={l.id} data-selected={selected === l.id}>
                    <button type="button" className="layer-list__name" onClick={() => setSelected(l.id)}>
                      {l.kind === 'logo' ? 'Logo' : l.kind === 'cta' ? 'Button' : l.role === 'headline' ? 'Überschrift' : l.text?.slice(0, 24) || 'Text'}
                    </button>
                    <button type="button" className="icon-btn" aria-label={l.hidden ? 'Einblenden' : 'Ausblenden'} onClick={() => setLayer(l.id, { hidden: !l.hidden })}>
                      {l.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button type="button" className="icon-btn" aria-label="Nach vorne" disabled={i === layers.length - 1} onClick={() => setLayers((ls) => { const n = [...ls]; [n[i], n[i + 1]] = [n[i + 1]!, n[i]!]; return n; })}>
                      <ArrowUp size={14} />
                    </button>
                    <button type="button" className="icon-btn" aria-label="Nach hinten" disabled={i === 0} onClick={() => setLayers((ls) => { const n = [...ls]; [n[i], n[i - 1]] = [n[i - 1]!, n[i]!]; return n; })}>
                      <ArrowDown size={14} />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <Button size="sm" icon={<Type size={14} />} onClick={addTextLayer}>
                  Textebene
                </Button>
                {brand?.logoAssetIds[0] && !layers.some((l) => l.kind === 'logo') ? (
                  <Button size="sm" icon={<Plus size={14} />} onClick={() => setLayers((ls) => [...ls, { id: 'logo', kind: 'logo', x: 0.07, y: 0.06, w: 0.26, h: 0.08, rotation: 0, locked: false, hidden: false, assetId: brand.logoAssetIds[0] }])}>
                    Logo aus Markenprofil
                  </Button>
                ) : null}
              </div>
              {sel ? (
                <div className="card" style={{ background: 'var(--surface-2)' }}>
                  {sel.kind !== 'logo' && sel.role !== 'headline' && sel.role !== 'cta' ? (
                    <Field label="Text">{(p) => <Input {...p} value={sel.text ?? ''} maxLength={300} onChange={(e) => setLayer(sel.id, { text: e.target.value })} />}</Field>
                  ) : null}
                  <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                    {POSITIONS.map((pos) => (
                      <Button key={pos.key} size="sm" onClick={() => setLayer(sel.id, { y: pos.y })}>
                        {pos.label}
                      </Button>
                    ))}
                  </div>
                  <div className="grid grid--2" style={{ marginTop: 8 }}>
                    <Field label={`Breite ${Math.round(sel.w * 100)} %`}>{(p) => <input {...p} type="range" min={10} max={100} value={Math.round(sel.w * 100)} onChange={(e) => setLayer(sel.id, { w: Number(e.target.value) / 100 })} />}</Field>
                    <Field label={`Abstand links ${Math.round(sel.x * 100)} %`}>{(p) => <input {...p} type="range" min={0} max={90} value={Math.round(sel.x * 100)} onChange={(e) => setLayer(sel.id, { x: Number(e.target.value) / 100 })} />}</Field>
                    <Field label={`Abstand oben ${Math.round(sel.y * 100)} %`}>{(p) => <input {...p} type="range" min={0} max={95} value={Math.round(sel.y * 100)} onChange={(e) => setLayer(sel.id, { y: Number(e.target.value) / 100 })} />}</Field>
                    {sel.kind !== 'logo' ? (
                      <Field label={`Schriftgröße ${Math.round((sel.style?.fontSize ?? 0.05) * 1000) / 10}`}>{(p) => <input {...p} type="range" min={15} max={120} value={Math.round((sel.style?.fontSize ?? 0.05) * 1000)} onChange={(e) => setLayer(sel.id, { style: { fontSize: Number(e.target.value) / 1000 } })} />}</Field>
                    ) : (
                      <Field label={`Höhe ${Math.round(sel.h * 100)} %`}>{(p) => <input {...p} type="range" min={3} max={30} value={Math.round(sel.h * 100)} onChange={(e) => setLayer(sel.id, { h: Number(e.target.value) / 100 })} />}</Field>
                    )}
                  </div>
                  {sel.kind !== 'logo' ? (
                    <div className="stack" style={{ gap: 6, marginTop: 8 }}>
                      <span className="small muted">Textfarbe</span>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                        {palette.map((c) => (
                          <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={`Textfarbe ${c}`} aria-pressed={sel.style?.color === c} onClick={() => setLayer(sel.id, { style: { color: c } })} />
                        ))}
                      </div>
                      {sel.kind === 'cta' ? (
                        <>
                          <span className="small muted">Buttonfarbe</span>
                          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                            {palette.map((c) => (
                              <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={`Buttonfarbe ${c}`} aria-pressed={sel.style?.background === c} onClick={() => setLayer(sel.id, { style: { background: c } })} />
                            ))}
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : (
                    <p className="muted small" style={{ marginTop: 8 }}>
                      Das Logo wird unverändert aus dem Markenprofil übernommen.
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {section === 'checks' ? (
            <ul className="issue-list">
              {(v?.checks ?? []).map((c) => (
                <li key={c.key} data-severity={c.status === 'fail' ? 'blocker' : c.status === 'warn' ? 'warning' : 'ok'}>
                  {c.status === 'pass' ? <CheckCircle2 size={16} color="#4ade80" aria-hidden /> : null}
                  <span style={{ flex: 1 }}>
                    <Badge tone={c.status === 'pass' ? 'success' : c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'neutral'}>{c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'Fehler' : c.status === 'warn' ? 'prüfen' : 'nicht geprüft'}</Badge> {c.message}
                  </span>
                </li>
              ))}
              {!v?.checks.length ? <li>Keine Prüfergebnisse.</li> : null}
              <li className="muted small">Die Prüfung wird beim Speichern einer Version aktualisiert.</li>
            </ul>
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
              <Button icon={<CheckCircle2 size={16} />} loading={approve.isPending} disabled={dirty || blockers.length > 0} onClick={() => approve.mutate({ creativeId: creative.id, acknowledgeChecks: true })} title={dirty ? 'Bitte zuerst speichern' : undefined}>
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
