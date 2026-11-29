/**
 * Kontextbezogene Werkzeuge je Abschnitt (L19–L22, L25): Inhalte, Bilder, Buttons/Aktionen, Formular-Einbettung.
 * Keine erfundenen Belege: Referenzen brauchen Quelle und Bestätigung.
 */
import { Link } from 'react-router';
import { ArrowDown, ArrowUp, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { PAGE_ICONS, type CtaAction, type PageDocument, type PageIcon, type PageSection } from '@okun/shared';
import { Field, Input, Notice, Segmented, Select, Textarea } from '../../../components/ui';
import { AssetPicker } from '../forms/AssetPicker';
import type { PageDetail } from './model';

const ICON_LABEL: Record<PageIcon, string> = { check: 'Haken', target: 'Ziel', layers: 'Ebenen', chart: 'Diagramm', clock: 'Uhr', shield: 'Schutz', star: 'Stern', users: 'Personen', rocket: 'Rakete', spark: 'Funke', phone: 'Telefon', calendar: 'Kalender' };

type Patch = (fn: (s: PageSection) => void, key?: string) => void;

export function SectionEditor({ section, doc, detail, patch, canEdit }: { section: PageSection; doc: PageDocument; detail: PageDetail; patch: Patch; canEdit: boolean }) {
  const s = section;
  const set = <T,>(field: string, key = true) => (v: T) => patch((x) => void ((x.props as Record<string, unknown>)[field] = v), key ? `${s.id}:${field}` : undefined);
  const text = (label: string, field: string, max: number, opts: { area?: boolean; hint?: string; rows?: number } = {}) => (
    <Field label={label} hint={opts.hint}>
      {(p) =>
        opts.area ? (
          <Textarea {...p} rows={opts.rows ?? 3} maxLength={max} disabled={!canEdit} value={String((s.props as Record<string, unknown>)[field] ?? '')} onChange={(e) => set<string>(field)(e.target.value)} />
        ) : (
          <Input {...p} maxLength={max} disabled={!canEdit} value={String((s.props as Record<string, unknown>)[field] ?? '')} onChange={(e) => set<string>(field)(e.target.value)} />
        )
      }
    </Field>
  );

  switch (s.kind) {
    case 'hero':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Kleine Überzeile (optional)', 'eyebrow', 80)}
          {text('Überschrift', 'headline', 140, { hint: 'Konkreter Nutzen statt Superlativ.' })}
          {text('Hervorgehobener Teil (in Primärfarbe, optional)', 'highlight', 80)}
          {text('Unterzeile', 'subline', 400, { area: true })}
          <ListEditor label="Stichpunkte" items={s.props.bullets} max={6} canEdit={canEdit} empty="" onChange={(items, key) => patch((x) => void ((x as typeof s).props.bullets = items), key)} render={(v, onChange) => <Input aria-label="Stichpunkt" maxLength={120} value={v} disabled={!canEdit} onChange={(e) => onChange(e.target.value)} />} sid={s.id} />
          <CtaEditor doc={doc} sectionId={s.id} label={s.props.ctaLabel} cta={s.props.cta} canEdit={canEdit} onLabel={(v) => patch((x) => void ((x as typeof s).props.ctaLabel = v), `${s.id}:cta-label`)} onCta={(c) => patch((x) => void ((x as typeof s).props.cta = c), `${s.id}:cta`)} />
          <AssetPicker label="Bild" value={s.props.imageAssetId ?? null} campaignId={detail.page.campaignId} disabled={!canEdit} onChange={(id) => patch((x) => { const h = x as typeof s; if (id) h.props.imageAssetId = id; else delete h.props.imageAssetId; })} />
          {s.props.imageAssetId ? text('Alternativtext (Barrierefreiheit)', 'imageAlt', 200, { hint: 'Beschreibe kurz, was auf dem Bild zu sehen ist.' }) : null}
          <div className="field">
            <span className="field__label">Anordnung</span>
            <Segmented label="Anordnung" value={s.props.layout} options={[{ value: 'split', label: 'Bild rechts' }, { value: 'centered', label: 'Zentriert' }, { value: 'background', label: 'Hintergrund' }]} onChange={(v) => canEdit && patch((x) => void ((x as typeof s).props.layout = v))} />
          </div>
        </div>
      );
    case 'benefits':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Titel', 'title', 120)}
          {text('Untertitel (optional)', 'subtitle', 300)}
          <ListEditor
            label="Vorteile"
            items={s.props.items}
            max={9}
            canEdit={canEdit}
            sid={s.id}
            empty={{ icon: 'check' as PageIcon, title: 'Vorteil', text: '' }}
            onChange={(items, key) => patch((x) => void ((x as typeof s).props.items = items), key)}
            render={(v, onChange) => (
              <div className="stack" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 6 }}>
                  <select className="select select--auto" aria-label="Icon" value={v.icon} disabled={!canEdit} onChange={(e) => onChange({ ...v, icon: e.target.value as PageIcon })}>
                    {PAGE_ICONS.map((i) => (
                      <option key={i} value={i}>
                        {ICON_LABEL[i]}
                      </option>
                    ))}
                  </select>
                  <Input aria-label="Titel des Vorteils" maxLength={80} value={v.title} disabled={!canEdit} onChange={(e) => onChange({ ...v, title: e.target.value })} />
                </div>
                <Textarea aria-label="Text des Vorteils" rows={2} maxLength={300} value={v.text} disabled={!canEdit} onChange={(e) => onChange({ ...v, text: e.target.value })} />
              </div>
            )}
          />
        </div>
      );
    case 'process':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Titel', 'title', 120)}
          {text('Untertitel (optional)', 'subtitle', 300)}
          <ListEditor label="Schritte" items={s.props.steps} max={6} canEdit={canEdit} sid={s.id} empty={{ title: 'Schritt', text: '' }} onChange={(items, key) => patch((x) => void ((x as typeof s).props.steps = items), key)} render={(v, onChange) => (
            <div className="stack" style={{ gap: 6 }}>
              <Input aria-label="Titel des Schritts" maxLength={80} value={v.title} disabled={!canEdit} onChange={(e) => onChange({ ...v, title: e.target.value })} />
              <Textarea aria-label="Beschreibung des Schritts" rows={2} maxLength={300} value={v.text} disabled={!canEdit} onChange={(e) => onChange({ ...v, text: e.target.value })} />
            </div>
          )} />
        </div>
      );
    case 'testimonials':
      return (
        <div className="stack" style={{ gap: 10 }}>
          <Notice tone="warning" title="Nur echte Referenzen">Nur Kundenstimmen, die es wirklich gibt und deren Veröffentlichung freigegeben ist. Ohne Quelle und Bestätigung wird eine Referenz nicht veröffentlicht.</Notice>
          {text('Titel', 'title', 120)}
          <ListEditor label="Referenzen" items={s.props.items} max={9} canEdit={canEdit} sid={s.id} empty={{ quote: '', author: '', role: '', source: '', confirmed: false }} onChange={(items, key) => patch((x) => void ((x as typeof s).props.items = items), key)} render={(v, onChange) => (
            <div className="stack" style={{ gap: 6 }}>
              <Textarea aria-label="Zitat" rows={2} maxLength={500} placeholder="Zitat" value={v.quote} disabled={!canEdit} onChange={(e) => onChange({ ...v, quote: e.target.value })} />
              <div className="row" style={{ gap: 6 }}>
                <Input aria-label="Name" maxLength={120} placeholder="Name" value={v.author} disabled={!canEdit} onChange={(e) => onChange({ ...v, author: e.target.value })} />
                <Input aria-label="Funktion/Firma" maxLength={120} placeholder="Funktion, Firma" value={v.role} disabled={!canEdit} onChange={(e) => onChange({ ...v, role: e.target.value })} />
              </div>
              <Input aria-label="Quelle" maxLength={300} placeholder="Quelle (z. B. E-Mail vom 03.11.2026, Google-Bewertung)" value={v.source} disabled={!canEdit} onChange={(e) => onChange({ ...v, source: e.target.value })} />
              <label className="row small" style={{ gap: 8 }}>
                <input type="checkbox" checked={v.confirmed} disabled={!canEdit} onChange={(e) => onChange({ ...v, confirmed: e.target.checked })} /> Echte Kundenstimme, Veröffentlichung ist freigegeben
              </label>
            </div>
          )} />
        </div>
      );
    case 'faq':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Titel', 'title', 120)}
          <ListEditor label="Fragen" items={s.props.items} max={15} canEdit={canEdit} sid={s.id} empty={{ q: '', a: '' }} onChange={(items, key) => patch((x) => void ((x as typeof s).props.items = items), key)} render={(v, onChange) => (
            <div className="stack" style={{ gap: 6 }}>
              <Input aria-label="Frage" maxLength={200} placeholder="Frage" value={v.q} disabled={!canEdit} onChange={(e) => onChange({ ...v, q: e.target.value })} />
              <Textarea aria-label="Antwort" rows={3} maxLength={1500} placeholder="Antwort" value={v.a} disabled={!canEdit} onChange={(e) => onChange({ ...v, a: e.target.value })} />
            </div>
          )} />
        </div>
      );
    case 'cta':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Überschrift', 'headline', 140)}
          {text('Text (optional)', 'text', 400, { area: true, rows: 2 })}
          <CtaEditor doc={doc} sectionId={s.id} label={s.props.ctaLabel} cta={s.props.cta} canEdit={canEdit} onLabel={(v) => patch((x) => void ((x as typeof s).props.ctaLabel = v), `${s.id}:cta-label`)} onCta={(c) => patch((x) => void ((x as typeof s).props.cta = c), `${s.id}:cta`)} />
        </div>
      );
    case 'form': {
      const sel = detail.forms.find((f) => f.id === s.props.formId);
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Überschrift (optional)', 'title', 120)}
          {text('Text (optional)', 'text', 400, { area: true, rows: 2 })}
          <Field label="Formular oder Quiz" hint="Es wird das veröffentlichte Formular eingebettet – Fragen, Logik und Scoring bleiben im Formular-Builder (keine doppelte Pflege).">
            {(p) => (
              <Select {...p} value={s.props.formId ?? ''} disabled={!canEdit} onChange={(e) => patch((x) => void ((x as typeof s).props.formId = e.target.value || null))}>
                <option value="">– Formular wählen –</option>
                {detail.forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.live ? '' : ' (nicht veröffentlicht)'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {sel && !sel.live ? <Notice tone="warning">„{sel.name}“ ist noch nicht veröffentlicht – die Seite kann erst danach online gehen.</Notice> : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {sel ? (
              <Link className="btn btn--outline btn--sm" to={`/campaigns/${detail.page.campaignId}/forms/${sel.id}`}>
                <ExternalLink size={14} aria-hidden /> Formular bearbeiten
              </Link>
            ) : null}
            <Link className="btn btn--sm" to={`/campaigns/${detail.page.campaignId}/ads#formulare`}>
              <Plus size={14} aria-hidden /> Neues Formular anlegen
            </Link>
          </div>
        </div>
      );
    }
    case 'text':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Überschrift (optional)', 'title', 140)}
          {text('Text', 'body', 5000, { area: true, rows: 8, hint: 'Leerzeile = neuer Absatz; Zeilen mit „- “ werden zur Liste.' })}
          <div className="field">
            <span className="field__label">Ausrichtung</span>
            <Segmented label="Ausrichtung" value={s.props.align} options={[{ value: 'left', label: 'Links' }, { value: 'center', label: 'Zentriert' }]} onChange={(v) => canEdit && patch((x) => void ((x as typeof s).props.align = v))} />
          </div>
        </div>
      );
    case 'image':
      return (
        <div className="stack" style={{ gap: 10 }}>
          <AssetPicker label="Bild" value={s.props.assetId ?? null} campaignId={detail.page.campaignId} disabled={!canEdit} onChange={(id) => patch((x) => { const i = x as typeof s; if (id) i.props.assetId = id; else delete i.props.assetId; })} />
          {text('Alternativtext (Barrierefreiheit)', 'alt', 200)}
          {text('Bildunterschrift (optional)', 'caption', 200)}
          <div className="field">
            <span className="field__label">Breite</span>
            <Segmented label="Breite" value={s.props.width} options={[{ value: 'contained', label: 'Inhaltsbreite' }, { value: 'full', label: 'Volle Breite' }]} onChange={(v) => canEdit && patch((x) => void ((x as typeof s).props.width = v))} />
          </div>
        </div>
      );
    case 'video':
      return (
        <div className="stack" style={{ gap: 10 }}>
          <Field label="Video-Link oder ID (YouTube oder Vimeo)" hint="Das Video wird erst nach Klick geladen (Datenübertragung an den Anbieter wird angezeigt).">
            {(p) => (
              <Input
                {...p}
                disabled={!canEdit}
                placeholder="https://www.youtube.com/watch?v=…"
                defaultValue={s.props.videoId}
                onBlur={(e) => {
                  const parsed = parseVideo(e.target.value.trim());
                  if (parsed) patch((x) => void Object.assign((x as typeof s).props, parsed));
                }}
              />
            )}
          </Field>
          <p className="small muted">Erkannt: {s.props.videoId ? `${s.props.provider === 'vimeo' ? 'Vimeo' : 'YouTube'} · ${s.props.videoId}` : '–'}</p>
          {text('Titel', 'title', 120)}
        </div>
      );
    case 'countdown':
      return (
        <div className="stack" style={{ gap: 10 }}>
          <Notice tone="info">Nur mit echtem Enddatum (z. B. Anmeldeschluss). Abgelaufene Timer werden ausgeblendet.</Notice>
          {text('Titel', 'title', 120)}
          <Field label="Endet am">
            {(p) => <Input {...p} type="datetime-local" disabled={!canEdit} value={toLocalInput(s.props.endsAt)} onChange={(e) => patch((x) => void ((x as typeof s).props.endsAt = e.target.value ? new Date(e.target.value).toISOString() : ''), `${s.id}:ends`)} />}
          </Field>
        </div>
      );
    case 'booking':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {detail.calendarConnected ? null : <Notice tone="warning">Es ist kein Kalender verbunden. Die Terminbuchung erscheint erst mit echter Verfügbarkeit (Integrationscenter → Kalender) – bis dahin kann die Seite mit diesem Abschnitt nicht veröffentlicht werden.</Notice>}
          {text('Titel', 'title', 120)}
          {text('Text', 'text', 400, { area: true, rows: 2 })}
        </div>
      );
    case 'spacer':
      return (
        <div className="field">
          <span className="field__label">Höhe</span>
          <Segmented label="Höhe" value={s.props.size} options={[{ value: 'sm', label: 'Klein' }, { value: 'md', label: 'Mittel' }, { value: 'lg', label: 'Groß' }]} onChange={(v) => canEdit && patch((x) => void ((x as typeof s).props.size = v))} />
        </div>
      );
    case 'footer':
      return (
        <div className="stack" style={{ gap: 10 }}>
          {text('Text (optional, z. B. © Firma)', 'text', 300)}
          <p className="small muted">Impressum- und Datenschutz-Link kommen aus den Einstellungen und erscheinen automatisch.</p>
        </div>
      );
    case 'divider':
      return <p className="muted small">Ein Trenner hat keine Inhalte.</p>;
  }
}

function CtaEditor({ doc, sectionId, label, cta, canEdit, onLabel, onCta }: { doc: PageDocument; sectionId: string; label: string; cta: CtaAction; canEdit: boolean; onLabel: (v: string) => void; onCta: (c: CtaAction) => void }) {
  const targets = doc.sections.filter((x) => x.id !== sectionId && x.kind !== 'divider' && x.kind !== 'spacer');
  return (
    <div className="pb-cta">
      <Field label="Button-Beschriftung">{(p) => <Input {...p} maxLength={40} disabled={!canEdit} value={label} onChange={(e) => onLabel(e.target.value)} />}</Field>
      <Field label="Aktion">
        {(p) => (
          <Select {...p} disabled={!canEdit} value={cta.type} onChange={(e) => onCta(e.target.value === 'form' ? { type: 'form' } : e.target.value === 'scroll' ? { type: 'scroll', target: targets[0]?.id ?? '' } : { type: 'link', url: 'https://' })}>
            <option value="form">Zum Formular scrollen</option>
            <option value="scroll">Zu Abschnitt springen</option>
            <option value="link">Link öffnen</option>
          </Select>
        )}
      </Field>
      {cta.type === 'scroll' ? (
        <Field label="Ziel-Abschnitt">
          {(p) => (
            <Select {...p} disabled={!canEdit} value={cta.target} onChange={(e) => onCta({ type: 'scroll', target: e.target.value })}>
              {targets.map((x) => (
                <option key={x.id} value={x.id}>
                  {sectionTitle(x)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {cta.type === 'link' ? <Field label="Link (https)">{(p) => <Input {...p} type="url" disabled={!canEdit} value={cta.url} onChange={(e) => onCta({ type: 'link', url: e.target.value })} />}</Field> : null}
    </div>
  );
}

export function sectionTitle(s: PageSection): string {
  const p = s.props as Record<string, unknown>;
  const t = (typeof p.headline === 'string' && p.headline) || (typeof p.title === 'string' && p.title) || '';
  const labels: Record<string, string> = { hero: 'Hero', benefits: 'Vorteile', process: 'Ablauf', testimonials: 'Referenzen', faq: 'FAQ', cta: 'Call-to-Action', form: 'Formular', text: 'Text', image: 'Bild', video: 'Video', countdown: 'Timer', booking: 'Terminbuchung', divider: 'Trenner', spacer: 'Abstand', footer: 'Footer' };
  return t ? `${labels[s.kind]}: ${t.slice(0, 40)}` : labels[s.kind]!;
}

function ListEditor<T>({ label, items, max, empty, onChange, render, canEdit, sid }: { label: string; items: T[]; max: number; empty: T; onChange: (items: T[], key?: string) => void; render: (v: T, onChange: (v: T) => void) => React.ReactNode; canEdit: boolean; sid: string }) {
  return (
    <div className="field">
      <span className="field__label">{label}</span>
      <div className="stack" style={{ gap: 8 }}>
        {items.map((v, i) => (
          <div key={i} className="pb-item">
            <div className="pb-item__body">{render(v, (nv) => onChange(items.map((x, j) => (j === i ? nv : x)), `${sid}:${label}:${i}`))}</div>
            <div className="pb-item__tools">
              <button type="button" className="icon-btn icon-btn--xs" aria-label={`${label}: Eintrag ${i + 1} nach oben`} disabled={!canEdit || i === 0} onClick={() => { const n = [...items]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; onChange(n); }}>
                <ArrowUp size={12} />
              </button>
              <button type="button" className="icon-btn icon-btn--xs" aria-label={`${label}: Eintrag ${i + 1} nach unten`} disabled={!canEdit || i === items.length - 1} onClick={() => { const n = [...items]; [n[i + 1], n[i]] = [n[i]!, n[i + 1]!]; onChange(n); }}>
                <ArrowDown size={12} />
              </button>
              <button type="button" className="icon-btn icon-btn--xs" aria-label={`${label}: Eintrag ${i + 1} entfernen`} disabled={!canEdit} onClick={() => onChange(items.filter((_, j) => j !== i))}>
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        ))}
        <button type="button" className="chip chip--dashed" disabled={!canEdit || items.length >= max} onClick={() => onChange([...items, structuredClone(empty)])}>
          <Plus size={14} aria-hidden /> Hinzufügen
        </button>
      </div>
    </div>
  );
}

function parseVideo(input: string): { provider: 'youtube' | 'vimeo'; videoId: string } | null {
  if (!input) return null;
  const yt = input.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/);
  if (yt) return { provider: 'youtube', videoId: yt[1]! };
  const vm = input.match(/vimeo\.com\/(?:video\/)?(\d{6,12})/);
  if (vm) return { provider: 'vimeo', videoId: vm[1]! };
  if (/^\d{6,12}$/.test(input)) return { provider: 'vimeo', videoId: input };
  if (/^[A-Za-z0-9_-]{6,20}$/.test(input)) return { provider: 'youtube', videoId: input };
  return null;
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
