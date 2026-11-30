/**
 * Creative Studio (C11, S05–S38): Generieren (KI-Vorschläge, eigene Idee, Upload), Galerie mit Filtern und
 * Mehrfachauswahl, temporärer Editor, Varianten, Brand & Assets, Performance (nur echte Messdaten).
 * Erstellung und Bearbeitung sind keine Veröffentlichung.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Copy, Download, ImagePlus, Layers, MoreHorizontal, Pencil, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, apiUpload, errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, Notice, ProgressBar, SandboxBadge, Skeleton, Textarea, usePopover, useToast } from '../../../components/ui';
import type { WorkspaceData } from './types';
import { CreativeEditor, type CreativeItem } from './creatives/CreativeEditor';
import { CreativePreview } from './creatives/CreativePreview';
import { FORMAT_LABEL, type CreativeFormat } from './creatives/render';

interface StudioData {
  campaign: { id: string; name: string; platforms: string[] };
  creatives: CreativeItem[];
  jobs: { id: string; status: 'queued' | 'running' | 'partial' | 'completed' | 'failed' | 'cancelled'; variantsRequested: number; variantsCompleted: number; provider: string; error: string | null; createdAt: string; estimatedCostUsdMicros: number }[];
  counts: { total: number; active: number };
  brand: { colors: { hex: string; name: string; role: string }[]; fonts: { family: string }[]; logoAssetIds: string[]; status: string } | null;
  pricing: { sandbox: boolean; fastUsdPerImage: number; premiumUsdPerImage: number };
}

const APPROACHES = [
  { key: 'provocative', label: 'Provokativ' },
  { key: 'problem', label: 'Problemorientiert' },
  { key: 'comparison', label: 'Vergleich' },
  { key: 'product', label: 'Produkt' },
  { key: 'result', label: 'Ergebnisorientiert' },
] as const;

const STATUS: Record<CreativeItem['status'], { label: string; tone: 'neutral' | 'success' | 'warning' | 'error' | 'orange' }> = {
  draft: { label: 'Entwurf', tone: 'neutral' },
  generating: { label: 'In Erstellung', tone: 'warning' },
  ready: { label: 'Zu prüfen', tone: 'warning' },
  approved: { label: 'Freigegeben', tone: 'success' },
  active: { label: 'Aktiv', tone: 'orange' },
  archived: { label: 'Archiviert', tone: 'neutral' },
  failed: { label: 'Fehler', tone: 'error' },
};

type Sub = 'generate' | 'library' | 'variants' | 'brand' | 'performance';

export function CreativesTab({ d }: { d: WorkspaceData }) {
  const id = d.campaign.id;
  const [params, setParams] = useSearchParams();
  const sub: Sub = (params.get('studio') as Sub) || 'generate';
  const q = useQuery({
    queryKey: ['creatives', id],
    queryFn: () => apiGet<StudioData>(`/api/campaigns/${id}/creatives`),
    refetchInterval: (query) => (query.state.data?.jobs.some((j) => ['queued', 'running'].includes(j.status)) ? 2500 : false),
  });
  const s = q.data;
  const openId = params.get('creative');
  const open = s?.creatives.find((c) => c.id === openId) ?? null;
  const setSub = (k: Sub) => setParams((p) => { const n = new URLSearchParams(p); n.set('studio', k); return n; }, { replace: true });
  const setOpen = (cid: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (cid) n.set('creative', cid); else n.delete('creative'); return n; }, { replace: true });

  if (q.isLoading) return <Skeleton height={420} />;
  if (q.isError || !s) return <ErrorState message="Das Creative Studio konnte nicht geladen werden." onRetry={() => void q.refetch()} />;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid--3">
        <div className="card kpi">
          <span className="kpi__label">Creatives</span>
          <span className="kpi__value num">{s.counts.total}</span>
        </div>
        <div className="card kpi">
          <span className="kpi__label">Aktiv in Anzeigen</span>
          <span className="kpi__value num">{s.counts.active}</span>
        </div>
        <div className="card kpi">
          <span className="kpi__label">CPL aktiver Creatives</span>
          <span className="kpi__value num">–</span>
          <span className="kpi__meta">Noch keine Messdaten je Creative</span>
        </div>
      </div>

      <nav className="subnav subnav--compact" aria-label="Bereiche des Creative Studios">
        {(
          [
            ['generate', 'Generieren'],
            ['library', `Meine Creatives (${s.creatives.length})`],
            ['variants', 'Varianten & Tests'],
            ['brand', 'Brand & Assets'],
            ['performance', 'Performance'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" className="subnav__item" aria-current={sub === k ? 'page' : undefined} onClick={() => setSub(k)}>
            {label}
          </button>
        ))}
      </nav>

      {sub === 'generate' ? (
        <div className="studio">
          <GeneratePanel d={d} s={s} />
          <Gallery s={s} campaignId={id} onOpen={setOpen} compact />
        </div>
      ) : null}
      {sub === 'library' ? <Gallery s={s} campaignId={id} onOpen={setOpen} /> : null}
      {sub === 'variants' ? <VariantsView s={s} onOpen={setOpen} /> : null}
      {sub === 'brand' ? <BrandView s={s} /> : null}
      {sub === 'performance' ? <EmptyState title="Noch keine Creative-Performance" text="Impressionen, Klicks, CTR und CPL je Creative erscheinen, sobald veröffentlichte Anzeigen Messdaten von den Plattformen liefern. Es werden keine Werte geschätzt." /> : null}

      {open ? <CreativeEditor key={`${open.id}-${open.version?.id}`} creative={open} campaignId={id} brand={s.brand} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function GeneratePanel({ d, s }: { d: WorkspaceData; s: StudioData }) {
  const id = d.campaign.id;
  const qc = useQueryClient();
  const toast = useToast();
  const { role } = useSession();
  const canGenerate = role === 'owner' || role === 'admin' || role === 'marketing';
  const [approaches, setApproaches] = useState<string[]>(['problem', 'result', 'provocative']);
  const [prompt, setPrompt] = useState('');
  const [format, setFormat] = useState<CreativeFormat>('1:1');
  const [variants, setVariants] = useState(3);
  const [quality, setQuality] = useState<'fast' | 'premium'>('fast');
  const [uploading, setUploading] = useState(false);
  const [rights, setRights] = useState(false);
  const gen = useActionMutation('creative.generate', { invalidate: [['creatives', id]] });
  const cancel = useActionMutation('creative.cancelGeneration', { invalidate: [['creatives', id]] });
  const cost = s.pricing.sandbox ? 0 : variants * (quality === 'premium' ? s.pricing.premiumUsdPerImage : s.pricing.fastUsdPerImage);
  const running = s.jobs.filter((j) => ['queued', 'running', 'partial', 'failed'].includes(j.status)).slice(0, 3);

  return (
    <div className="stack" style={{ gap: 14 }}>
      <Card accent>
        <h2 className="card__title" style={{ color: 'var(--brand)' }}>
          <Sparkles size={18} aria-hidden /> Creatives generieren
        </h2>
        <p className="muted small">Strategie, Angebot und Markenprofil werden übernommen. Ergebnisse werden als Entwurf gespeichert.</p>
        <fieldset style={{ border: 0, padding: 0, marginTop: 10 }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
            Werbeansätze
          </legend>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {APPROACHES.map((a) => (
              <button key={a.key} type="button" className="chip" aria-pressed={approaches.includes(a.key)} data-active={approaches.includes(a.key)} onClick={() => setApproaches(approaches.includes(a.key) ? approaches.filter((x) => x !== a.key) : [...approaches, a.key])}>
                {a.label}
              </button>
            ))}
          </div>
        </fieldset>
        <div style={{ marginTop: 10 }}>
          <Field label="Eigene Idee (optional)" hint="z. B. „Ruhige Büroszene, Fokus auf Entscheider, warme Lichtstimmung“">
            {(p) => <Textarea {...p} rows={3} maxLength={2000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}
          </Field>
        </div>
        <div className="grid grid--3" style={{ marginTop: 8 }}>
          <Field label="Format">
            {(p) => (
              <select {...p} className="select" value={format} onChange={(e) => setFormat(e.target.value as CreativeFormat)}>
                {(Object.keys(FORMAT_LABEL) as CreativeFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABEL[f]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Anzahl">
            {(p) => (
              <select {...p} className="select" value={variants} onChange={(e) => setVariants(Number(e.target.value))}>
                {[1, 3, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Qualität">
            {(p) => (
              <select {...p} className="select" value={quality} onChange={(e) => setQuality(e.target.value as 'fast' | 'premium')}>
                <option value="fast">Schnell</option>
                <option value="premium">Premium</option>
              </select>
            )}
          </Field>
        </div>
        <p className="small" style={{ marginTop: 8 }}>
          {s.pricing.sandbox ? <SandboxBadge label="Testmodus – Testbilder, keine Kosten" /> : `Geschätzte Kosten: ${cost.toFixed(2)} USD (wird gegen dein KI-Kostenlimit geprüft)`}
        </p>
        {canGenerate ? (
          <div style={{ marginTop: 10 }}>
            <Button variant="primary" icon={<Sparkles size={16} />} loading={gen.isPending} disabled={!approaches.length && !prompt.trim()} onClick={() => gen.mutate({ campaignId: id, approaches, prompt, format, variants, quality })}>
              {variants} Creative{variants > 1 ? 's' : ''} generieren
            </Button>
          </div>
        ) : (
          <Notice tone="info">Generieren dürfen Inhaber:innen, Admins und Marketing.</Notice>
        )}
      </Card>

      {running.length ? (
        <Card>
          <h3 style={{ fontSize: 15 }}>Aufträge</h3>
          <div className="stack" style={{ gap: 10, marginTop: 8 }}>
            {running.map((j) => (
              <div key={j.id} className="stack" style={{ gap: 4 }}>
                <div className="row row--between">
                  <span className="small">
                    {j.status === 'queued' ? 'Wartet' : j.status === 'running' ? 'Wird erstellt' : j.status === 'partial' ? 'Teilweise erstellt – Wiederholung läuft' : 'Fehlgeschlagen'} · {j.variantsCompleted}/{j.variantsRequested}
                  </span>
                  {['queued', 'running'].includes(j.status) ? (
                    <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={() => cancel.mutate({ generationJobId: j.id })}>
                      Abbrechen
                    </Button>
                  ) : null}
                </div>
                <ProgressBar value={(j.variantsCompleted / j.variantsRequested) * 100} label="Fortschritt" />
                {j.error ? <span className="small" style={{ color: '#f87171' }}>{j.error}</span> : null}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card>
        <h3 style={{ fontSize: 15 }}>
          <Upload size={16} aria-hidden /> Eigenes Motiv hochladen
        </h3>
        <label className="check" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
          <span className="small">Ich habe die Nutzungsrechte an diesem Bild (inkl. abgebildeter Personen und Marken).</span>
        </label>
        <label className="dropzone" style={{ minHeight: 90, marginTop: 8, opacity: rights ? 1 : 0.5 }}>
          <input
            type="file"
            className="sr-only"
            accept="image/png,image/jpeg,image/webp"
            disabled={!rights || uploading}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setUploading(true);
              try {
                const form = new FormData();
                form.append('purpose', 'unchanged');
                form.append('campaignId', id);
                form.append('file', f);
                const up = await apiUpload<{ assetId: string }>('/api/assets', form);
                const r = await runAction('creative.createFromUpload', { campaignId: id, assetId: up.assetId, format, rightsConfirmed: true }, newIdempotencyKey());
                toast.push({ tone: 'success', title: r.summary });
                await qc.invalidateQueries({ queryKey: ['creatives', id] });
              } catch (err) {
                toast.push({ tone: 'error', title: 'Upload fehlgeschlagen', text: errorMessage(err) });
              } finally {
                setUploading(false);
                e.target.value = '';
              }
            }}
          />
          <span>
            <ImagePlus size={18} aria-hidden /> {uploading ? 'Lädt hoch …' : 'PNG, JPG oder WebP auswählen'}
          </span>
        </label>
      </Card>
    </div>
  );
}

function Gallery({ s, campaignId, onOpen, compact = false }: { s: StudioData; campaignId: string; onOpen: (id: string) => void; compact?: boolean }) {
  const [status, setStatus] = useState('');
  const [format, setFormat] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'updated' | 'name'>('updated');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const inv = { invalidate: [['creatives', campaignId], ['publishing', campaignId], ['campaign', campaignId]] };
  const assign = useActionMutation<{ campaignId: string; creativeIds: string[] }>('creative.assignToAds', { ...inv, onSuccess: () => setSelection(new Set()) });
  const archive = useActionMutation('creative.archive', inv);
  const list = useMemo(
    () =>
      s.creatives
        .filter((c) => (!status || c.status === status) && (!format || c.format === format) && (!search || c.name.toLowerCase().includes(search.toLowerCase())))
        .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name, 'de') : b.updatedAt.localeCompare(a.updatedAt))),
    [s.creatives, status, format, search, sort],
  );
  const selected = s.creatives.filter((c) => selection.has(c.id));
  // S21: Sammelaktion Archivieren – je Creative einzeln, damit verwendete Creatives sichtbar übersprungen werden
  const archiveSelected = async () => {
    setArchiving(true);
    let ok = 0;
    const failed: string[] = [];
    for (const c of selected) {
      try {
        await runAction('creative.archive', { creativeId: c.id }, newIdempotencyKey());
        ok++;
      } catch (err) {
        failed.push(`${c.name}: ${errorMessage(err)}`);
      }
    }
    for (const k of inv.invalidate) await qc.invalidateQueries({ queryKey: k });
    setArchiving(false);
    setConfirmArchive(false);
    setSelection(new Set());
    toast.push({ tone: failed.length ? 'info' : 'success', title: `${ok} archiviert${failed.length ? `, ${failed.length} nicht archiviert` : ''}`, text: failed.length ? failed.slice(0, 3).join(' · ') : undefined });
  };
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="toolbar">
        <Input aria-label="Creatives durchsuchen" placeholder="Suchen …" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 240 }} />
        <select aria-label="Status" className="select select--auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Alle Status</option>
          {(['ready', 'approved', 'active'] as const).map((k) => (
            <option key={k} value={k}>
              {STATUS[k].label}
            </option>
          ))}
        </select>
        <select aria-label="Format" className="select select--auto" value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="">Alle Formate</option>
          {(Object.keys(FORMAT_LABEL) as CreativeFormat[]).map((f) => (
            <option key={f} value={f}>
              {FORMAT_LABEL[f]}
            </option>
          ))}
        </select>
        <select aria-label="Sortierung" className="select select--auto" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="updated">Zuletzt bearbeitet</option>
          <option value="name">Name A–Z</option>
          <option value="ctr" disabled>
            Nach CTR – sobald Messwerte vorliegen
          </option>
          <option value="cpl" disabled>
            Nach CPL – sobald Messwerte vorliegen
          </option>
        </select>
      </div>
      {selection.size ? (
        <div className="bulk-bar" role="region" aria-label="Auswahl">
          <strong>{selection.size} ausgewählt</strong>
          {s.campaign.platforms.includes('meta') ? (
            <Button size="sm" variant="primary" loading={assign.isPending} disabled={selected.some((c) => !['approved', 'active'].includes(c.status))} onClick={() => assign.mutate({ campaignId, creativeIds: [...selection] })} title={selected.some((c) => !['approved', 'active'].includes(c.status)) ? 'Nur freigegebene Creatives' : undefined}>
              In Meta-Anzeigenentwürfe übernehmen
            </Button>
          ) : null}
          {selection.size <= 50 ? (
            <a className="btn btn--outline btn--sm" href={`/api/campaigns/${campaignId}/creatives/export?ids=${[...selection].join(',')}`} download>
              <Download size={14} aria-hidden /> Exportieren (ZIP)
            </a>
          ) : (
            <Button size="sm" disabled title="Höchstens 50 Creatives je Export">
              Exportieren (ZIP)
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<Archive size={14} />} onClick={() => setConfirmArchive(true)}>
            Archivieren
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelection(new Set())}>
            Auswahl aufheben
          </Button>
          <span className="muted small">Auswahl ist keine Veröffentlichung. Export: Motive und Werbetexte (CSV).</span>
        </div>
      ) : null}
      <Modal
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        title={`${selection.size} Creative(s) archivieren?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmArchive(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={archiving} onClick={() => void archiveSelected()}>
              Archivieren
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>Versionen und Historie bleiben erhalten. Creatives in laufenden Anzeigen werden übersprungen – pausiere die Anzeige zuerst.</p>
      </Modal>
      {list.length === 0 ? <EmptyState icon={<Layers size={26} />} title={s.creatives.length ? 'Keine Creatives für diese Filter' : 'Noch keine Creatives'} text={s.creatives.length ? undefined : 'Generiere Vorschläge oder lade eigene Motive hoch.'} /> : null}
      <div className={compact ? 'creative-grid creative-grid--compact' : 'creative-grid'}>
        {list.map((c) => (
          <article key={c.id} className="creative-card" data-selected={selection.has(c.id)}>
            <button type="button" className="creative-card__preview" onClick={() => onOpen(c.id)} aria-label={`${c.name} bearbeiten`}>
              <CreativePreview baseAssetId={c.version?.baseAssetId ?? null} renderAssetId={c.version?.renderAssetId} layers={c.version?.layers ?? []} format={c.format} adjust={c.version?.baseAdjust} />
            </button>
            <div className="creative-card__meta">
              <label className="check">
                <input type="checkbox" checked={selection.has(c.id)} onChange={(e) => setSelection((sel) => { const n = new Set(sel); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} aria-label={`${c.name} auswählen`} />
                <strong className="small">{c.name}</strong>
              </label>
              <CardMenu c={c} campaignId={campaignId} onOpen={() => onOpen(c.id)} onArchive={() => archive.mutate({ creativeId: c.id })} />
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
              <span className="muted small">
                {c.format} · v{c.version?.versionNo ?? '–'}
              </span>
              {c.version?.checks.some((x) => x.key === 'rights' && x.status === 'warn' && x.message.includes('Testbild')) ? <SandboxBadge label="Testbild" /> : null}
            </div>
            <span className="muted small">{c.status === 'active' || c.usedInAds.length ? `In ${c.usedInAds.length} Anzeige(n)` : c.conceptRationale ? c.conceptRationale.slice(0, 80) : 'Noch keine Performance – Entwurf'}</span>
          </article>
        ))}
      </div>
    </div>
  );
}

function CardMenu({ c, campaignId, onOpen, onArchive }: { c: CreativeItem; campaignId: string; onOpen: () => void; onArchive: () => void }) {
  const pop = usePopover();
  const [rename, setRename] = useState(false);
  const [name, setName] = useState(c.name);
  const inv = { invalidate: [['creatives', campaignId]] };
  const ren = useActionMutation('creative.rename', { ...inv, onSuccess: () => setRename(false) });
  const dup = useActionMutation('creative.duplicate', inv);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const del = useActionMutation('creative.deleteDraft', { ...inv, onSuccess: () => setConfirmDelete(false) });
  const deletable = ['draft', 'ready', 'failed'].includes(c.status) && !c.usedInAds.length;
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="icon-btn" aria-label={`Aktionen für ${c.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <MoreHorizontal size={16} />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" style={{ width: 230, right: 0 }}>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); onOpen(); }}>
            <Pencil size={14} /> Öffnen & bearbeiten
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); setRename(true); }}>
            Umbenennen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); dup.mutate({ creativeId: c.id }); }}>
            <Copy size={14} /> Duplizieren
          </button>
          {(['4:5', '9:16', '1:1'] as const)
            .filter((f) => f !== c.format)
            .map((f) => (
              <button key={f} type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); dup.mutate({ creativeId: c.id, format: f }); }}>
                Formatvariante {f}
              </button>
            ))}
          {c.version?.renderAssetId || c.version?.baseAssetId ? (
            <a role="menuitem" className="menu__item" href={`/api/assets/${c.version.renderAssetId ?? c.version.baseAssetId}`} download>
              Herunterladen
            </a>
          ) : null}
          <button type="button" role="menuitem" className="menu__item" onClick={() => { pop.setOpen(false); onArchive(); }}>
            Archivieren
          </button>
          {deletable ? (
            <button type="button" role="menuitem" className="menu__item menu__item--danger" onClick={() => { pop.setOpen(false); setConfirmDelete(true); }}>
              <Trash2 size={14} /> Entwurf löschen
            </button>
          ) : null}
        </div>
      ) : null}
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Entwurf „${c.name}“ löschen?`}
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Abbrechen</Button>
            <Button variant="danger" loading={del.isPending} onClick={() => del.mutate({ creativeId: c.id, confirm: true })}>
              Endgültig löschen
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>Der Entwurf und seine {c.versionCount} Version(en) werden gelöscht. Das lässt sich nicht rückgängig machen. Freigegebene oder verwendete Creatives werden nie gelöscht, sondern nur archiviert.</p>
      </Modal>
      <Modal
        open={rename}
        onClose={() => setRename(false)}
        title="Creative umbenennen"
        footer={
          <>
            <Button onClick={() => setRename(false)}>Abbrechen</Button>
            <Button variant="primary" loading={ren.isPending} disabled={name.trim().length < 2} onClick={() => ren.mutate({ creativeId: c.id, name: name.trim() })}>
              Speichern
            </Button>
          </>
        }
      >
        <Field label="Name">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
      </Modal>
    </div>
  );
}

/** S09/S33/S34: Varianten je Master-Creative; Tests nur mit Plattformexperiment (folgt mit der Optimierung). */
function VariantsView({ s, onOpen }: { s: StudioData; onOpen: (id: string) => void }) {
  const masters = s.creatives.filter((c) => !c.masterCreativeId);
  const variantsOf = (id: string) => s.creatives.filter((c) => c.masterCreativeId === id);
  const withVariants = masters.filter((m) => variantsOf(m.id).length > 0);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Notice tone="info">A/B-Tests werden als Plattformexperiment angelegt, sobald veröffentlichte Anzeigen vorliegen. Einfache Vergleiche ohne Randomisierung werden als solche gekennzeichnet.</Notice>
      {withVariants.length === 0 ? <EmptyState title="Noch keine Varianten" text="Erstelle über das Menü eines Creatives eine Formatvariante oder Kopie." /> : null}
      {withVariants.map((m) => (
        <Card key={m.id}>
          <h3 style={{ fontSize: 15 }}>{m.name}</h3>
          <div className="row" style={{ flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
            {[m, ...variantsOf(m.id)].map((c) => (
              <button key={c.id} type="button" className="variant-thumb" onClick={() => onOpen(c.id)}>
                <CreativePreview baseAssetId={c.version?.baseAssetId ?? null} renderAssetId={c.version?.renderAssetId} layers={c.version?.layers ?? []} format={c.format} adjust={c.version?.baseAdjust} />
                <span className="small">
                  {c.format} · {STATUS[c.status].label}
                </span>
              </button>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}

function BrandView({ s }: { s: StudioData }) {
  return (
    <Card>
      <div className="card__header">
        <h2 className="card__title">Markenprofil im Studio</h2>
        <Link className="btn btn--sm" to="/settings/company/brand">
          Markenprofil bearbeiten
        </Link>
      </div>
      {!s.brand ? <Notice tone="info">Noch kein Markenprofil hinterlegt. Logo, Farben und Tonalität werden dann automatisch übernommen.</Notice> : null}
      {s.brand ? (
        <div className="stack" style={{ gap: 10 }}>
          <span>Status: {s.brand.status === 'confirmed' ? <Badge tone="success">Bestätigt</Badge> : <Badge tone="warning">Entwurf</Badge>}</span>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {s.brand.colors.map((c) => (
              <span key={c.hex + c.name} className="row small" style={{ gap: 6 }}>
                <span className="swatch" style={{ background: c.hex }} aria-hidden /> {c.name || c.hex}
              </span>
            ))}
          </div>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {s.brand.logoAssetIds.map((a) => (
              <div key={a} className="logo-tile">
                <img src={`/api/assets/${a}`} alt="Logo" />
              </div>
            ))}
          </div>
          <p className="muted small">Änderungen am globalen Markenprofil nur mit entsprechender Rolle.</p>
        </div>
      ) : null}
      <p className="muted small" style={{ marginTop: 10 }}>
        Stand der Daten: {formatDateTimeDe(new Date().toISOString())}
      </p>
    </Card>
  );
}
