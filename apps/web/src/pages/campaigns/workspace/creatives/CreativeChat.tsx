/**
 * Creative Studio wie im Bild-Chat: freie Beschreibung, Logo und Marke als Vorlage, Creative-Ideen aus der Strategie,
 * eigene Vorlagenbilder. Der Verlauf zeigt jede Anfrage mit ihren Ergebnissen; jedes Ergebnis lässt sich per Anweisung
 * weiter anpassen (neue Version). Erzeugen ist nie eine Veröffentlichung.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ImagePlus, Lightbulb, Palette, Paperclip, Pencil, RefreshCw, Send, Sparkles, Upload, Wand2, X } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiUpload, errorMessage } from '../../../../app/api';
import { useActionMutation } from '../../../../app/hooks';
import { Badge, Button, Card, Modal, Notice, ProgressBar, SandboxBadge, Segmented, Textarea, useToast } from '../../../../components/ui';
import type { CreativeIdea } from '../../CampaignSetupPage';
import { CreativePreview, FORMAT_RATIO } from './CreativePreview';
import type { CreativeItem } from './CreativeEditor';
import { FORMAT_LABEL, type BaseAdjust, type CreativeFormat, type Layer } from './render';

export interface StudioJob {
  id: string;
  status: 'queued' | 'running' | 'partial' | 'completed' | 'failed' | 'cancelled';
  variantsRequested: number;
  variantsCompleted: number;
  provider: string;
  error: string | null;
  createdAt: string;
  estimatedCostUsdMicros: number;
  creativeIds: string[];
  resultVersionIds: string[];
  brief: {
    kind?: 'generate' | 'refine';
    mode?: 'complete' | 'layers';
    prompt: string;
    format: CreativeFormat;
    idea?: CreativeIdea | null;
    logoAssetId?: string | null;
    referenceAssetIds?: string[];
    refine?: { creativeId: string; instruction: string } | null;
    concepts?: string[];
  };
}

export interface StudioResult {
  id: string;
  creativeId: string;
  versionNo: number;
  baseAssetId: string | null;
  renderAssetId: string | null;
  baseAdjust: BaseAdjust | null;
  layers: Layer[];
}

export interface StudioChatData {
  campaign: { id: string; name: string; platforms: string[] };
  creatives: CreativeItem[];
  jobs: StudioJob[];
  results: StudioResult[];
  brand: { colors: { hex: string; name: string; role: string }[]; fonts: { family: string }[]; logoAssetIds: string[]; status: string; tone?: string } | null;
  ideas: { strategyId: string; version: number; status: string; items: CreativeIdea[] } | null;
  pricing: { sandbox: boolean; fastUsdPerImage: number; premiumUsdPerImage: number };
}

const ACTIVE = ['queued', 'running'];
const JOB_STATUS: Record<StudioJob['status'], string> = {
  queued: 'Wartet auf den Start …',
  running: 'Wird gestaltet …',
  partial: 'Teilweise erstellt',
  completed: 'Fertig',
  failed: 'Fehlgeschlagen',
  cancelled: 'Abgebrochen',
};

/** Vorlagenbild hochladen (PNG, JPG, WebP bis 8 MB) */
async function uploadReference(file: File, campaignId: string) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Bitte PNG, JPG oder WebP verwenden.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Bitte ein Bild bis 8 MB wählen.');
  const fd = new FormData();
  fd.append('purpose', 'reference');
  fd.append('campaignId', campaignId);
  fd.append('file', file);
  return apiUpload<{ assetId: string; name: string }>('/api/assets', fd);
}

export function CreativeChat({ s, canGenerate, onOpen }: { s: StudioChatData; canGenerate: boolean; onOpen: (creativeId: string) => void }) {
  const [params, setParams] = useSearchParams();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const feedEnd = useRef<HTMLDivElement>(null);
  const ideaParam = params.get('idea');
  const [ideaIndex, setIdeaIndex] = useState<number | null>(ideaParam !== null && /^\d+$/.test(ideaParam) ? Number(ideaParam) : null);
  const [refineTarget, setRefineTarget] = useState<CreativeItem | null>(null);
  const ideas = s.ideas?.items ?? [];
  const idea = ideaIndex !== null ? (ideas[ideaIndex] ?? null) : null;
  const jobs = useMemo(() => [...s.jobs].reverse(), [s.jobs]);
  const lastJobId = jobs.at(-1)?.id;

  // Neue Anfrage oder neues Ergebnis → ans Ende des Verlaufs
  useEffect(() => {
    feedEnd.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [lastJobId, jobs.at(-1)?.status]);

  const useIdea = (i: number | null) => {
    setIdeaIndex(i);
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (i === null) n.delete('idea');
      else n.set('idea', String(i));
      return n;
    }, { replace: true });
    composerRef.current?.focus();
  };

  return (
    <div className="studio-chat">
      <div className="studio-chat__main">
        <div className="studio-chat__feed" aria-live="polite">
          {jobs.length === 0 ? <ChatIntro hasLogo={Boolean(s.brand?.logoAssetIds.length)} /> : null}
          {jobs.map((j) => (
            <ChatTurn key={j.id} job={j} s={s} onOpen={onOpen} onRefine={canGenerate ? setRefineTarget : undefined} />
          ))}
          <div ref={feedEnd} />
        </div>
        {canGenerate ? (
          <Composer s={s} idea={idea} ideaIndex={ideaIndex} onClearIdea={() => useIdea(null)} textareaRef={composerRef} />
        ) : (
          <Notice tone="info">Creatives generieren dürfen Inhaber:innen, Admins und Marketing.</Notice>
        )}
      </div>
      <aside className="studio-chat__side stack" style={{ gap: 14 }}>
        <IdeasCard s={s} selected={ideaIndex} onUse={useIdea} />
        <UploadCard campaignId={s.campaign.id} />
      </aside>
      <RefineModal creative={refineTarget} onClose={() => setRefineTarget(null)} pricing={s.pricing} />
    </div>
  );
}

function ChatIntro({ hasLogo }: { hasLogo: boolean }) {
  return (
    <div className="chat-intro">
      <Sparkles size={22} aria-hidden className="cp-accent" />
      <h3>Beschreibe dein Creative – wie in einem Chat</h3>
      <p className="muted small">
        Zum Beispiel: „Handwerker schaut entspannt aufs Smartphone. Headline: Nie wieder Papierkram. Hell und modern.“ Growth AI nutzt Angebot, Strategie und Markenprofil
        {hasLogo ? ' und übernimmt dein Logo als Vorlage ins Bild' : ''}. Ergebnisse passt du danach per Anweisung weiter an.
      </p>
    </div>
  );
}

function ChatTurn({ job, s, onOpen, onRefine }: { job: StudioJob; s: StudioChatData; onOpen: (id: string) => void; onRefine?: (c: CreativeItem) => void }) {
  const b = job.brief;
  const refineOf = b.kind === 'refine' && b.refine ? s.creatives.find((c) => c.id === b.refine!.creativeId) : null;
  const results = job.resultVersionIds.map((vid) => s.results.find((r) => r.id === vid)).filter((r): r is StudioResult => Boolean(r));
  const pending = Math.max(0, job.variantsRequested - job.variantsCompleted);
  const sandbox = job.provider === 'sandbox';
  return (
    <div className="chat-turn">
      <div className="studio-msg studio-msg--user">
        {b.kind === 'refine' ? (
          <p className="studio-msg__text">
            <Wand2 size={14} aria-hidden /> Anpassung von „{refineOf?.name ?? 'Creative'}“: {b.refine?.instruction}
          </p>
        ) : (
          <p className="studio-msg__text">{b.prompt || (b.idea ? `Setze die Idee „${b.idea.title || b.idea.angle}“ um.` : 'Creatives aus Angebot und Strategie vorschlagen.')}</p>
        )}
        <div className="chat-chips">
          {b.kind !== 'refine' ? <span className="chat-chip">{b.mode === 'complete' ? 'Fertiges Werbemotiv' : 'Motiv + Textebenen'}</span> : null}
          <span className="chat-chip">{FORMAT_LABEL[b.format]}</span>
          {b.idea ? (
            <span className="chat-chip">
              <Lightbulb size={12} aria-hidden /> {b.idea.title || b.idea.angle}
            </span>
          ) : null}
          {b.logoAssetId ? <span className="chat-chip">Logo als Vorlage</span> : null}
          {b.referenceAssetIds?.length ? (
            <span className="chat-chip">
              <Paperclip size={12} aria-hidden /> {b.referenceAssetIds.length} Vorlage{b.referenceAssetIds.length > 1 ? 'n' : ''}
            </span>
          ) : null}
          <span className="muted small">{formatDateTimeDe(job.createdAt)}</span>
        </div>
      </div>
      <div className="studio-msg studio-msg--ai">
        <div className="row row--between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="small">
            <Sparkles size={14} aria-hidden className="cp-accent" /> {JOB_STATUS[job.status]}
            {job.variantsRequested > 1 ? ` · ${job.variantsCompleted}/${job.variantsRequested}` : ''}
          </span>
          {sandbox ? <SandboxBadge label="Testmodus – Testbilder" /> : null}
        </div>
        {ACTIVE.includes(job.status) ? <ProgressBar value={((job.variantsCompleted + 0.35) / job.variantsRequested) * 100} label="Fortschritt" /> : null}
        {job.error ? <p className="small chat-error">{job.error}</p> : null}
        {results.length || (ACTIVE.includes(job.status) && pending) ? (
          <div className="chat-results">
            {results.map((r) => {
              const c = s.creatives.find((x) => x.id === r.creativeId);
              return (
                <figure key={r.id} className="chat-result">
                  <button type="button" className="chat-result__img" onClick={() => onOpen(r.creativeId)} aria-label={`${c?.name ?? 'Creative'} öffnen`}>
                    <CreativePreview baseAssetId={r.baseAssetId} renderAssetId={r.renderAssetId} layers={r.layers} format={b.format} adjust={r.baseAdjust} />
                  </button>
                  <figcaption className="chat-result__meta">
                    <span className="small">
                      {c ? c.name : 'Archiviert'} · v{r.versionNo}
                      {c && c.version && c.version.id !== r.id ? <span className="muted"> (inzwischen v{c.version.versionNo})</span> : null}
                    </span>
                    {c && c.status !== 'archived' ? (
                      <span className="row" style={{ gap: 6 }}>
                        <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => onOpen(c.id)}>
                          Öffnen
                        </Button>
                        {onRefine ? (
                          <Button size="sm" icon={<Wand2 size={14} />} onClick={() => onRefine(c)}>
                            Anpassen
                          </Button>
                        ) : null}
                      </span>
                    ) : null}
                  </figcaption>
                </figure>
              );
            })}
            {ACTIVE.includes(job.status)
              ? Array.from({ length: pending }, (_, k) => (
                  <div key={`p-${k}`} className="chat-result chat-result--pending" style={{ aspectRatio: FORMAT_RATIO[b.format] }}>
                    <RefreshCw size={18} aria-hidden className="spin" />
                  </div>
                ))
              : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Composer({ s, idea, ideaIndex, onClearIdea, textareaRef }: { s: StudioChatData; idea: CreativeIdea | null; ideaIndex: number | null; onClearIdea: () => void; textareaRef: React.RefObject<HTMLTextAreaElement | null> }) {
  const id = s.campaign.id;
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<'complete' | 'layers'>('complete');
  const [format, setFormat] = useState<CreativeFormat>(idea?.formats[0] ?? '4:5');
  const [variants, setVariants] = useState(2);
  const [quality, setQuality] = useState<'fast' | 'premium'>('fast');
  const hasLogo = Boolean(s.brand?.logoAssetIds.length);
  const [useLogo, setUseLogo] = useState(true);
  const [useBrand, setUseBrand] = useState(true);
  const [refs, setRefs] = useState<{ id: string; name: string }[]>([]);
  const [rightsOk, setRightsOk] = useState(false);
  const [askRights, setAskRights] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const gen = useActionMutation('creative.generate', { invalidate: [['creatives', id]], onSuccess: () => { setPrompt(''); setRefs([]); } });
  const cost = s.pricing.sandbox ? 0 : variants * (quality === 'premium' ? s.pricing.premiumUsdPerImage : s.pricing.fastUsdPerImage);
  const ready = Boolean(prompt.trim() || idea);

  useEffect(() => {
    if (idea?.formats[0]) setFormat(idea.formats[0]);
  }, [idea]);

  const submit = () => {
    if (!ready || gen.isPending) return;
    gen.mutate({
      campaignId: id,
      prompt: prompt.trim(),
      mode,
      format,
      variants,
      quality,
      useLogo: mode === 'complete' && useLogo,
      useBrand,
      referenceAssetIds: refs.map((r) => r.id),
      ...(idea && ideaIndex !== null ? { ideaIndex, strategyId: s.ideas?.strategyId } : {}),
    });
  };

  const attach = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of [...files].slice(0, 4 - refs.length)) {
        const up = await uploadReference(f, id);
        setRefs((r) => [...r, { id: up.assetId, name: up.name || f.name }]);
      }
    } catch (err) {
      toast.push({ tone: 'error', title: 'Vorlage konnte nicht angehängt werden', text: errorMessage(err) });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <Card accent className="composer">
      <label className="sr-only" htmlFor="creative-prompt">
        Beschreibung des Creatives
      </label>
      <Textarea
        id="creative-prompt"
        ref={textareaRef}
        rows={3}
        maxLength={2000}
        className="composer__input"
        placeholder={idea ? 'Optional: Was soll anders sein als in der Idee? (z. B. „heller, mit Kaffeetasse im Vordergrund“)' : 'Beschreibe dein Creative: Motiv, gewünschte Headline, Stimmung, Stil …'}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="chat-chips composer__chips">
        {idea ? (
          <span className="chat-chip chat-chip--active">
            <Lightbulb size={12} aria-hidden /> Idee: {idea.title || idea.angle}
            <button type="button" className="chat-chip__x" aria-label="Idee entfernen" onClick={onClearIdea}>
              <X size={12} />
            </button>
          </span>
        ) : null}
        {hasLogo ? (
          <button
            type="button"
            className="chat-chip chat-chip--toggle"
            aria-pressed={mode === 'complete' && useLogo}
            disabled={mode !== 'complete'}
            title={mode !== 'complete' ? 'Bei „Motiv + Textebenen“ wird das Logo als Ebene gesetzt' : undefined}
            onClick={() => setUseLogo(!useLogo)}
          >
            <img src={`/api/assets/${s.brand!.logoAssetIds[0]}`} alt="" className="chat-chip__thumb" /> Logo
          </button>
        ) : (
          <Link to="/settings/company/brand" className="chat-chip">
            Logo hinterlegen
          </Link>
        )}
        {s.brand ? (
          <button type="button" className="chat-chip chat-chip--toggle" aria-pressed={useBrand} onClick={() => setUseBrand(!useBrand)}>
            <Palette size={12} aria-hidden />
            {s.brand.colors.slice(0, 4).map((c) => (
              <span key={c.hex + c.name} className="swatch swatch--xs" style={{ background: c.hex }} aria-hidden />
            ))}
            Marke
          </button>
        ) : null}
        {refs.map((r) => (
          <span key={r.id} className="chat-chip chat-chip--active">
            <img src={`/api/assets/${r.id}`} alt="" className="chat-chip__thumb" /> {r.name.slice(0, 24)}
            <button type="button" className="chat-chip__x" aria-label={`${r.name} entfernen`} onClick={() => setRefs(refs.filter((x) => x.id !== r.id))}>
              <X size={12} />
            </button>
          </span>
        ))}
        {refs.length < 4 ? (
          <button
            type="button"
            className="chat-chip"
            disabled={uploading}
            onClick={() => {
              if (!rightsOk) setAskRights(true);
              else fileRef.current?.click();
            }}
          >
            <ImagePlus size={12} aria-hidden /> {uploading ? 'Lädt …' : 'Vorlage anhängen'}
          </button>
        ) : null}
        <input ref={fileRef} type="file" className="sr-only" accept="image/png,image/jpeg,image/webp" multiple onChange={(e) => void attach(e.target.files)} />
      </div>
      {askRights && !rightsOk ? (
        <label className="check composer__rights">
          <input
            type="checkbox"
            checked={rightsOk}
            onChange={(e) => {
              setRightsOk(e.target.checked);
              if (e.target.checked) {
                setAskRights(false);
                fileRef.current?.click();
              }
            }}
          />
          <span className="small">Ich darf die Bilder als Vorlage verwenden (z. B. eigene Produktfotos). Fremde Werbemittel bitte nicht als Vorlage nutzen.</span>
        </label>
      ) : null}
      <div className="composer__settings">
        <Segmented
          label="Gestaltung"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'complete', label: 'Fertiges Werbemotiv' },
            { value: 'layers', label: 'Motiv + Textebenen' },
          ]}
        />
        <select aria-label="Format" className="select select--auto" value={format} onChange={(e) => setFormat(e.target.value as CreativeFormat)}>
          {(Object.keys(FORMAT_LABEL) as CreativeFormat[]).map((f) => (
            <option key={f} value={f}>
              {FORMAT_LABEL[f]}
            </option>
          ))}
        </select>
        <select aria-label="Anzahl" className="select select--auto" value={variants} onChange={(e) => setVariants(Number(e.target.value))}>
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n} Variante{n > 1 ? 'n' : ''}
            </option>
          ))}
        </select>
        <select aria-label="Qualität" className="select select--auto" value={quality} onChange={(e) => setQuality(e.target.value as 'fast' | 'premium')}>
          <option value="fast">Schnell</option>
          <option value="premium">Premium</option>
        </select>
      </div>
      <div className="composer__foot">
        <span className="muted small">
          {s.pricing.sandbox ? <SandboxBadge label="Testmodus – Testbilder, keine Kosten" /> : `ca. ${cost.toFixed(2)} USD · gegen dein KI-Kostenlimit geprüft`}
          {mode === 'complete' ? ' · Text und Logo setzt die KI direkt ins Bild – Schreibweise bitte prüfen.' : ' · Texte folgen als bearbeitbare Ebenen.'}
        </span>
        <Button variant="primary" icon={<Send size={16} />} loading={gen.isPending} disabled={!ready} onClick={submit} title="Strg + Enter">
          {variants > 1 ? `${variants} Creatives erstellen` : 'Creative erstellen'}
        </Button>
      </div>
    </Card>
  );
}

function IdeasCard({ s, selected, onUse }: { s: StudioChatData; selected: number | null; onUse: (i: number | null) => void }) {
  const items = s.ideas?.items ?? [];
  return (
    <Card>
      <h3 className="card__title" style={{ fontSize: 15 }}>
        <Lightbulb size={16} aria-hidden className="cp-accent" /> Ideen aus deiner Strategie
      </h3>
      {s.ideas ? (
        <p className="muted small" style={{ marginTop: 0 }}>
          Strategie-Version {s.ideas.version} {s.ideas.status === 'accepted' ? <Badge tone="success">übernommen</Badge> : <Badge tone="neutral">Entwurf</Badge>}
        </p>
      ) : null}
      {items.length ? (
        <ul className="idea-list">
          {items.map((idea, i) => (
            <li key={`${idea.title}-${i}`} className="idea-list__item" data-selected={selected === i}>
              <strong className="small">{idea.title || idea.angle}</strong>
              <span className="small">„{idea.headline}“</span>
              <span className="muted small">{idea.visual.slice(0, 120)}</span>
              <Button size="sm" variant={selected === i ? 'primary' : 'outline'} onClick={() => onUse(selected === i ? null : i)}>
                {selected === i ? 'Ausgewählt' : 'Verwenden'}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          {s.ideas ? 'Diese Strategie-Version enthält noch keine Creative-Ideen.' : 'Noch keine Strategie.'} Erstelle im Bereich{' '}
          <Link to={`/campaigns/${s.campaign.id}/strategy`}>Strategie</Link> eine neue Version mit Growth AI – sie schlägt Motiv, Headline, Button und Aufbau je Idee vor.
        </p>
      )}
    </Card>
  );
}

/** Eigenes, fertiges Motiv hochladen (mit Rechtebestätigung) */
function UploadCard({ campaignId }: { campaignId: string }) {
  const [rights, setRights] = useState(false);
  const [uploading, setUploading] = useState(false);
  const create = useActionMutation<{ campaignId: string; assetId: string; rightsConfirmed: true }>('creative.createFromUpload', { invalidate: [['creatives', campaignId]] });
  const toast = useToast();
  return (
    <Card>
      <h3 className="card__title" style={{ fontSize: 15 }}>
        <Upload size={16} aria-hidden /> Eigenes Motiv hochladen
      </h3>
      <label className="check" style={{ marginTop: 4 }}>
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
        <span className="small">Ich habe die Nutzungsrechte an diesem Bild (inkl. abgebildeter Personen und Marken).</span>
      </label>
      <label className="dropzone" style={{ minHeight: 80, marginTop: 8, opacity: rights ? 1 : 0.5 }}>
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
              form.append('campaignId', campaignId);
              form.append('file', f);
              const up = await apiUpload<{ assetId: string }>('/api/assets', form);
              await create.mutateAsync({ campaignId, assetId: up.assetId, rightsConfirmed: true });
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
  );
}

/** Anpassung per Anweisung (neue Version) – aus Verlauf, Galerie und Editor */
export function RefineModal({ creative, onClose, pricing }: { creative: CreativeItem | null; onClose: () => void; pricing: StudioChatData['pricing'] }) {
  const [instruction, setInstruction] = useState('');
  const [keepLogo, setKeepLogo] = useState(true);
  const campaignId = creative?.campaignId;
  const refine = useActionMutation<{ creativeId: string; instruction: string; keepLogo: boolean }>('creative.refine', {
    invalidate: campaignId ? [['creatives', campaignId]] : [],
    onSuccess: () => {
      setInstruction('');
      onClose();
    },
  });
  const baked = creative?.version?.generation?.mode === 'complete';
  return (
    <Modal
      open={Boolean(creative)}
      onClose={onClose}
      title={creative ? `„${creative.name}“ mit KI anpassen` : 'Mit KI anpassen'}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" icon={<Wand2 size={16} />} loading={refine.isPending} disabled={instruction.trim().length < 3} onClick={() => creative && refine.mutate({ creativeId: creative.id, instruction: instruction.trim(), keepLogo })}>
            Anpassen
          </Button>
        </>
      }
    >
      {creative ? (
        <div className="refine">
          <div className="refine__preview">
            <CreativePreview baseAssetId={creative.version?.baseAssetId ?? null} renderAssetId={creative.version?.renderAssetId} layers={creative.version?.layers ?? []} format={creative.format} adjust={creative.version?.baseAdjust} />
          </div>
          <div className="stack" style={{ gap: 10 }}>
            <label className="field__label" htmlFor="refine-instruction">
              Was soll sich ändern?
            </label>
            <Textarea
              id="refine-instruction"
              rows={4}
              maxLength={2000}
              autoFocus
              placeholder="z. B. „Hintergrund heller, Headline größer, Button in Orange, Person lächelt“"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
            {baked ? (
              <label className="check">
                <input type="checkbox" checked={keepLogo} onChange={(e) => setKeepLogo(e.target.checked)} />
                <span className="small">Logo aus dem Markenprofil erneut als Vorlage mitgeben</span>
              </label>
            ) : null}
            <p className="muted small" style={{ margin: 0 }}>
              Das bisherige Bild dient als Vorlage, das Ergebnis wird eine neue Version – die bisherige bleibt erhalten.
              {pricing.sandbox ? ' Testmodus: Testbild, keine Kosten.' : ` Kosten ca. ${pricing.fastUsdPerImage.toFixed(2)} USD.`}
            </p>
            {creative.status === 'approved' || creative.status === 'active' ? <Notice tone="info">Die neue Version muss erneut freigegeben werden. Laufende Anzeigen nutzen weiter die freigegebene Version.</Notice> : null}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
