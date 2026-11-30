/**
 * Anzeigeneditor (P20, P21, P24): plattformgerechte Felder mit Zeichenzählern, Prüfhinweisen und
 * simulierter Vorschau (klar als Simulation gekennzeichnet). Speichern ist nie eine Veröffentlichung.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { apiGet } from '../../../../app/api';
import { useActionMutation } from '../../../../app/hooks';
import { CreativePreview } from '../creatives/CreativePreview';
import type { CreativeItem } from '../creatives/CreativeEditor';
import { Badge, Button, Field, Input, Notice, Panel, Textarea } from '../../../../components/ui';
import { NAME, type AdContent, type AdRow } from './types';

const CTA: Record<string, string> = {
  LEARN_MORE: 'Mehr dazu',
  SIGN_UP: 'Registrieren',
  CONTACT_US: 'Kontakt aufnehmen',
  GET_QUOTE: 'Angebot anfordern',
  APPLY_NOW: 'Jetzt bewerben',
  BOOK_NOW: 'Termin buchen',
  DOWNLOAD: 'Herunterladen',
};

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <span className="small" style={{ color: value.length > max ? '#f87171' : 'var(--muted)' }}>
      {value.length}/{max}
    </span>
  );
}

export function AdEditor({ ad, campaignId, platform, onClose, companyName }: { ad: AdRow | null; campaignId: string; platform: 'meta' | 'google'; onClose: () => void; companyName: string }) {
  const empty: AdContent = { headlines: platform === 'google' ? ['', '', ''] : [''], descriptions: platform === 'google' ? ['', ''] : [], primaryText: '', cta: 'LEARN_MORE', keywords: [], negativeKeywords: [] };
  const [name, setName] = useState(ad?.name ?? (platform === 'meta' ? 'Meta-Anzeige' : 'Google-Suchanzeige'));
  const [content, setContent] = useState<AdContent>(ad?.content ?? empty);
  const [url, setUrl] = useState(ad?.destinationUrl ?? '');
  const [kw, setKw] = useState('');
  const [versionIds, setVersionIds] = useState<string[]>(ad?.creativeVersionIds ?? []);
  const studio = useQuery({ queryKey: ['creatives', campaignId], queryFn: () => apiGet<{ creatives: CreativeItem[] }>(`/api/campaigns/${campaignId}/creatives`), enabled: platform === 'meta' });
  const approved = (studio.data?.creatives ?? []).filter((c) => ['approved', 'active'].includes(c.status) && c.version);
  const selectedCreative = (studio.data?.creatives ?? []).find((c) => c.version && versionIds.includes(c.version.id)) ?? null;
  const inv = { invalidate: [['publishing', campaignId]] };
  const create = useActionMutation('ad.createDraft', { ...inv, onSuccess: onClose });
  const update = useActionMutation('ad.update', { ...inv, onSuccess: onClose });
  const live = ad?.publishedRevision !== null && ad?.publishedRevision !== undefined;
  const set = (patch: Partial<AdContent>) => setContent((c) => ({ ...c, ...patch }));
  const save = () => {
    const body = { name, content: { ...content, headlines: content.headlines.map((h) => h.trim()).filter(Boolean), descriptions: content.descriptions.map((d) => d.trim()).filter(Boolean) }, destinationUrl: url.trim() || null, ...(platform === 'meta' ? { creativeVersionIds: versionIds } : {}) };
    if (ad) update.mutate({ adId: ad.id, expectedRevision: ad.revision, ...body });
    else create.mutate({ campaignId, platform, ...body });
  };
  const needsUrl = ad ? ad.destination === 'external_url' || ad.destination === 'landing_page' : true;

  return (
    <Panel open wide onClose={onClose} title={ad ? `Anzeige bearbeiten · ${NAME[platform]}` : `Neue ${NAME[platform]}-Anzeige`} subtitle={platform === 'meta' ? 'Einzelbild-Anzeige für Facebook und Instagram' : 'Responsive Suchanzeige'}>
      <div className="ad-editor">
        <div className="stack" style={{ gap: 12 }}>
          {live ? <Notice tone="info">Diese Anzeige ist veröffentlicht. Änderungen werden als neue Version gespeichert und erst nach erneuter Freigabe übertragen.</Notice> : null}
          <Field label="Interner Name">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
          {platform === 'meta' ? (
            <>
              <Field label="Primärtext" hint={<Counter value={content.primaryText} max={125} />}>
                {(p) => <Textarea {...p} rows={3} value={content.primaryText} onChange={(e) => set({ primaryText: e.target.value })} />}
              </Field>
              <Field label="Überschrift" hint={<Counter value={content.headlines[0] ?? ''} max={40} />}>
                {(p) => <Input {...p} value={content.headlines[0] ?? ''} onChange={(e) => set({ headlines: [e.target.value] })} />}
              </Field>
              <Field label="Beschreibung (optional)">{(p) => <Input {...p} value={content.descriptions[0] ?? ''} maxLength={255} onChange={(e) => set({ descriptions: e.target.value ? [e.target.value] : [] })} />}</Field>
              <Field label="Handlungsaufforderung">
                {(p) => (
                  <select {...p} className="select" value={content.cta} onChange={(e) => set({ cta: e.target.value })}>
                    {Object.entries(CTA).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <fieldset style={{ border: 0, padding: 0 }}>
                <legend style={{ fontWeight: 600, marginBottom: 6 }}>Motiv (freigegebene Creatives)</legend>
                {approved.length === 0 ? (
                  <Notice tone="info">Noch kein freigegebenes Creative. Erstelle und gib Motive im Creative Studio dieser Kampagne frei.</Notice>
                ) : (
                  <div className="row" style={{ flexWrap: 'wrap', gap: 10 }} role="radiogroup" aria-label="Motiv">
                    {approved.map((c) => (
                      <button key={c.id} type="button" role="radio" aria-checked={versionIds.includes(c.version!.id)} className="variant-thumb pick-thumb" onClick={() => setVersionIds([c.version!.id])}>
                        <CreativePreview baseAssetId={c.version!.baseAssetId} renderAssetId={c.version!.renderAssetId} layers={c.version!.layers} format={c.format} adjust={c.version!.baseAdjust} preferRender />
                        <span className="small">{c.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </fieldset>
            </>
          ) : (
            <>
              <fieldset className="stack" style={{ border: 0, padding: 0, gap: 8 }}>
                <legend style={{ fontWeight: 600 }}>Anzeigentitel (3–15, je max. 30 Zeichen)</legend>
                {content.headlines.map((h, i) => (
                  <div key={i} className="row">
                    <Input aria-label={`Anzeigentitel ${i + 1}`} value={h} onChange={(e) => set({ headlines: content.headlines.map((x, j) => (j === i ? e.target.value : x)) })} />
                    <Counter value={h} max={30} />
                    {content.headlines.length > 3 ? (
                      <button type="button" className="icon-btn" aria-label={`Anzeigentitel ${i + 1} entfernen`} onClick={() => set({ headlines: content.headlines.filter((_, j) => j !== i) })}>
                        <Trash2 size={14} />
                      </button>
                    ) : null}
                  </div>
                ))}
                {content.headlines.length < 15 ? (
                  <div>
                    <Button size="sm" icon={<Plus size={14} />} onClick={() => set({ headlines: [...content.headlines, ''] })}>
                      Anzeigentitel
                    </Button>
                  </div>
                ) : null}
              </fieldset>
              <fieldset className="stack" style={{ border: 0, padding: 0, gap: 8 }}>
                <legend style={{ fontWeight: 600 }}>Beschreibungen (2–4, je max. 90 Zeichen)</legend>
                {content.descriptions.map((d, i) => (
                  <div key={i} className="row">
                    <Input aria-label={`Beschreibung ${i + 1}`} value={d} onChange={(e) => set({ descriptions: content.descriptions.map((x, j) => (j === i ? e.target.value : x)) })} />
                    <Counter value={d} max={90} />
                    {content.descriptions.length > 2 ? (
                      <button type="button" className="icon-btn" aria-label={`Beschreibung ${i + 1} entfernen`} onClick={() => set({ descriptions: content.descriptions.filter((_, j) => j !== i) })}>
                        <Trash2 size={14} />
                      </button>
                    ) : null}
                  </div>
                ))}
                {content.descriptions.length < 4 ? (
                  <div>
                    <Button size="sm" icon={<Plus size={14} />} onClick={() => set({ descriptions: [...content.descriptions, ''] })}>
                      Beschreibung
                    </Button>
                  </div>
                ) : null}
              </fieldset>
              <fieldset className="stack" style={{ border: 0, padding: 0, gap: 8 }}>
                <legend style={{ fontWeight: 600 }}>Keywords</legend>
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  {content.keywords.map((k, i) => (
                    <span key={`${k.text}-${i}`} className="chip">
                      {k.match === 'exact' ? `[${k.text}]` : k.match === 'phrase' ? `"${k.text}"` : k.text}
                      <button type="button" className="chip__remove" aria-label={`Keyword ${k.text} entfernen`} onClick={() => set({ keywords: content.keywords.filter((_, j) => j !== i) })}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const t = kw.trim();
                    if (!t) return;
                    const match = t.startsWith('[') && t.endsWith(']') ? 'exact' : t.startsWith('"') && t.endsWith('"') ? 'phrase' : 'broad';
                    set({ keywords: [...content.keywords, { text: t.replace(/^[\["]|[\]"]$/g, ''), match }] });
                    setKw('');
                  }}
                >
                  <Input aria-label="Keyword hinzufügen" placeholder='Keyword, "Wortgruppe" oder [exakt]' value={kw} maxLength={82} onChange={(e) => setKw(e.target.value)} />
                  <Button size="sm" type="submit">
                    Hinzufügen
                  </Button>
                </form>
              </fieldset>
            </>
          )}
          {needsUrl ? <Field label="Ziel-URL" hint="https, mobil nutzbar, mit geprüftem Tracking">{(p) => <Input {...p} type="url" value={url} onChange={(e) => setUrl(e.target.value)} />}</Field> : <p className="muted small">Ziel: natives Leadformular der Plattform.</p>}
          {ad?.issues.length ? (
            <div className="stack" style={{ gap: 6 }}>
              {ad.issues.map((i) => (
                <Notice key={i.field + i.message} tone={i.severity === 'blocker' ? 'warning' : 'info'}>
                  {i.message}
                </Notice>
              ))}
            </div>
          ) : null}
          <div className="row">
            <Button variant="primary" loading={create.isPending || update.isPending} disabled={name.trim().length < 2} onClick={save}>
              Entwurf speichern
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
          </div>
        </div>
        <AdPreview platform={platform} content={content} url={url} companyName={companyName} creative={selectedCreative} />
      </div>
    </Panel>
  );
}

/** P24: Vorschau – solange keine Plattformvorschau verfügbar ist, klar als Simulation gekennzeichnet. */
export function AdPreview({ platform, content, url, companyName, creative = null }: { platform: 'meta' | 'google'; content: AdContent; url: string; companyName: string; creative?: CreativeItem | null }) {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return 'example.com';
    }
  })();
  return (
    <div className="stack" style={{ gap: 8 }}>
      <Badge tone="neutral">Vorschau – Simulation, nicht die Plattformvorschau</Badge>
      {platform === 'meta' ? (
        <div className="preview-meta">
          <div className="preview-meta__head">
            <span className="preview-meta__avatar" aria-hidden />
            <span>
              <strong>{companyName || 'Dein Unternehmen'}</strong>
              <span className="small muted" style={{ display: 'block' }}>
                Gesponsert
              </span>
            </span>
          </div>
          <p className="preview-meta__text">{content.primaryText || 'Primärtext …'}</p>
          {creative?.version ? (
            <CreativePreview baseAssetId={creative.version.baseAssetId} renderAssetId={creative.version.renderAssetId} layers={creative.version.layers} format={creative.format} adjust={creative.version.baseAdjust} preferRender />
          ) : (
            <div className="preview-meta__image">Motiv aus dem Creative Studio</div>
          )}
          <div className="preview-meta__foot">
            <span>
              <span className="small muted" style={{ display: 'block' }}>
                {host.toUpperCase()}
              </span>
              <strong>{content.headlines[0] || 'Überschrift'}</strong>
            </span>
            <span className="preview-meta__cta">{CTA[content.cta] ?? 'Mehr dazu'}</span>
          </div>
        </div>
      ) : (
        <div className="preview-google">
          <span className="small">
            <strong>Gesponsert</strong> · {host}
          </span>
          <span className="preview-google__title">{content.headlines.filter(Boolean).slice(0, 3).join(' | ') || 'Anzeigentitel 1 | Anzeigentitel 2 | Anzeigentitel 3'}</span>
          <span className="small">{content.descriptions.filter(Boolean).slice(0, 2).join(' ') || 'Beschreibung …'}</span>
        </div>
      )}
      <p className="muted small">Die Plattform kann Texte kürzen oder kombinieren. Maßgeblich ist die Darstellung beim Anbieter.</p>
    </div>
  );
}
