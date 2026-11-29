/**
 * Einstellungen der Seite (L12, L27, L30–L34, L38): Name, Adresse, SEO/Indexierung, Rechtstexte, Tracking,
 * Integration, Versionen/Rollback, Anzeigenziel, Offline-Nahme.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Copy, ExternalLink, History, Link2, Plug, PowerOff, Search, Target, Trash2 } from 'lucide-react';
import { formatDateTimeDe, type Platform } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Field, Input, Notice, Textarea, useToast } from '../../../components/ui';
import type { PageEditorApi } from './PageBuilderPage';

const PLATFORM_NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };

export function PageSettingsTab({ api }: { api: PageEditorApi }) {
  const { detail, snap } = api;
  const doc = snap.doc;
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const location = useLocation();
  useEffect(() => {
    const id = location.hash.replace('#', '');
    if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  }, [location.hash]);
  const inv = { invalidate: [['page', detail.page.id], ['pages', detail.page.campaignId], ['campaign', detail.page.campaignId], ['publishing', detail.page.campaignId]] };
  const rename = useActionMutation('page.rename', { ...inv, onSuccess: () => api.reload() });
  const restore = useActionMutation('page.restoreVersion', { ...inv, onSuccess: () => api.reload() });
  const rollback = useActionMutation('page.rollback', inv);
  const unpublish = useActionMutation('page.unpublish', inv);
  const duplicate = useActionMutation<unknown, { pageId: string }>('page.duplicate', { ...inv, onSuccess: (r) => navigate(`/campaigns/${detail.page.campaignId}/pages/${r.data.pageId}`) });
  const archive = useActionMutation('page.archive', { ...inv, onSuccess: () => navigate(`/campaigns/${detail.page.campaignId}/ads`) });
  const useAsTarget = useActionMutation('page.useAsDestination', inv);
  const [slug, setSlug] = useState(detail.page.slug);
  const [targets, setTargets] = useState<Platform[]>(detail.campaign?.platforms.filter((p) => !detail.usedBy.includes(p)) ?? []);
  const everPublished = detail.versions.some((v) => v.publishedAt);
  const setDoc = (fn: (d: typeof doc) => void, key?: string) =>
    api.update((s) => {
      const d = structuredClone(s.doc);
      fn(d);
      return { ...s, doc: d };
    }, key);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ tone: 'success', title: 'Adresse kopiert' });
    } catch {
      toast.push({ tone: 'error', title: 'Kopieren nicht möglich' });
    }
  };
  void qc;

  return (
    <div className="grid grid--2" style={{ gap: 16, alignItems: 'start' }}>
      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">
          <Link2 size={18} className="accent" aria-hidden /> Name & Adresse
        </h2>
        <Field label="Name (intern)">{(p) => <Input {...p} value={snap.name} maxLength={120} disabled={!api.canEdit} onChange={(e) => api.update((s) => ({ ...s, name: e.target.value }), 'name')} />}</Field>
        <Field label="Adresse" hint={everPublished ? 'Die Adresse einer veröffentlichten Seite bleibt stabil, damit Anzeigen und Links weiter funktionieren.' : 'Kann bis zur ersten Veröffentlichung geändert werden.'}>
          {(p) => (
            <div className="row" style={{ gap: 6 }}>
              <Input {...p} value={slug} maxLength={60} disabled={!api.canEdit || everPublished} onChange={(e) => setSlug(e.target.value)} />
              {!everPublished ? (
                <Button size="sm" disabled={!api.canEdit || slug === detail.page.slug} loading={rename.isPending} onClick={() => rename.mutate({ pageId: detail.page.id, slug })}>
                  Übernehmen
                </Button>
              ) : null}
            </div>
          )}
        </Field>
        <div className="row" style={{ gap: 6 }}>
          <Input readOnly value={detail.url} aria-label="Öffentliche Adresse" onFocus={(e) => e.target.select()} />
          <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy(detail.url)}>
            Kopieren
          </Button>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {detail.live ? (
            <>
              <Badge tone="success" dot>
                Online · Version {detail.live.versionNo}
              </Badge>
              <a className="btn btn--outline btn--sm" href={detail.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden /> Live ansehen
              </a>
            </>
          ) : (
            <Badge tone="neutral" dot>
              Nicht online
            </Badge>
          )}
          <a className="btn btn--outline btn--sm" href={`/api/pages/${detail.page.id}/preview`} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} aria-hidden /> Geschützte Vorschau
          </a>
        </div>
        <p className="muted small">Eigene Domains (DNS-Verifizierung, Zertifikat) folgen mit der Hosting-Entscheidung; bis dahin läuft jede Seite unter der stabilen OKUN-Adresse.</p>
      </section>

      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">
          <Search size={18} className="accent" aria-hidden /> SEO & Rechtstexte
        </h2>
        <Field label="Seitentitel (Browser, Suchmaschinen)">{(p) => <Input {...p} value={doc.meta.title} maxLength={70} disabled={!api.canEdit} onChange={(e) => setDoc((d) => void (d.meta.title = e.target.value), 'meta-title')} />}</Field>
        <Field label="Beschreibung (max. 160 Zeichen)">{(p) => <Textarea {...p} rows={2} value={doc.meta.description} maxLength={160} disabled={!api.canEdit} onChange={(e) => setDoc((d) => void (d.meta.description = e.target.value), 'meta-desc')} />}</Field>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={doc.meta.indexable} disabled={!api.canEdit} onChange={(e) => setDoc((d) => void (d.meta.indexable = e.target.checked))} /> In Suchmaschinen indexieren lassen (Kampagnenseiten meist nicht nötig)
        </label>
        <Field label="Impressum (https, Pflicht)">{(p) => <Input {...p} type="url" value={doc.legal.imprintUrl} placeholder="https://www.deine-website.de/impressum" disabled={!api.canEdit} onChange={(e) => setDoc((d) => void (d.legal.imprintUrl = e.target.value.trim()), 'imprint')} />}</Field>
        <Field label="Datenschutz (https, Pflicht)">{(p) => <Input {...p} type="url" value={doc.legal.privacyUrl} placeholder="https://www.deine-website.de/datenschutz" disabled={!api.canEdit} onChange={(e) => setDoc((d) => void (d.legal.privacyUrl = e.target.value.trim()), 'privacy')} />}</Field>
      </section>

      <section className="card stack" style={{ gap: 12 }} id="tracking">
        <h2 className="card__title">
          <Target size={18} className="accent" aria-hidden /> Ziel & Tracking
        </h2>
        <p className="small">OKUN misst anonym und ohne Cookies: Seitenaufrufe, Button-Klicks, Formularstarts und -abschlüsse; Leads erhalten Seite, Version, Anzeige (Parameter „oa“), UTM und Klick-IDs.</p>
        <Field label="Meta Pixel-ID (optional)" hint="Wird erst eingebunden, wenn das Consent-Konzept freigegeben ist (Einwilligung der Besucher).">
          {(p) => <Input {...p} inputMode="numeric" value={doc.tracking.metaPixelId ?? ''} maxLength={30} disabled={!api.canEdit} onChange={(e) => setDoc((d) => { const v = e.target.value.replace(/\D/g, ''); if (v) d.tracking.metaPixelId = v; else delete d.tracking.metaPixelId; }, 'pixel')} />}
        </Field>
        <Field label="Google-Tag-ID (optional)" hint="z. B. G-XXXX oder AW-XXXX – ebenfalls erst nach Consent-Freigabe aktiv.">
          {(p) => <Input {...p} value={doc.tracking.googleTagId ?? ''} maxLength={30} disabled={!api.canEdit} onChange={(e) => setDoc((d) => { const v = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''); if (v) d.tracking.googleTagId = v; else delete d.tracking.googleTagId; }, 'gtag')} />}
        </Field>
      </section>

      <section className="card stack" style={{ gap: 12 }} id="integration">
        <h2 className="card__title">
          <Plug size={18} className="accent" aria-hidden /> Integration & Anzeigenziel
        </h2>
        <p className="small">Leads aus eingebetteten Formularen landen im Lead Center (mit Seite und Version) und folgen den Regeln der Kampagne (CRM, Benachrichtigung; WhatsApp-Setter nur mit Opt-in).</p>
        {detail.usedBy.length ? <p>Aktuell Ziel für: {detail.usedBy.map((p) => PLATFORM_NAME[p]).join(', ')}</p> : <p className="muted">Noch keiner Plattform als Ziel zugeordnet.</p>}
        {detail.campaign?.platforms.length ? (
          <>
            <div className="row" style={{ gap: 12 }}>
              {detail.campaign.platforms.map((p) => (
                <label key={p} className="row" style={{ gap: 6 }}>
                  <input type="checkbox" checked={targets.includes(p)} onChange={(e) => setTargets((t) => (e.target.checked ? [...t, p] : t.filter((x) => x !== p)))} /> {PLATFORM_NAME[p]}
                </label>
              ))}
            </div>
            <div>
              <Button size="sm" variant="outline" disabled={!api.canEdit || !detail.live || !targets.length} loading={useAsTarget.isPending} onClick={() => useAsTarget.mutate({ pageId: detail.page.id, platforms: targets })}>
                Für Anzeigen verwenden
              </Button>
            </div>
            <p className="muted small">Bereits veröffentlichte Anzeigen werden erst nach deiner Freigabe im Anzeigenmanager umgestellt.</p>
          </>
        ) : (
          <p className="muted small">Wähle zuerst Plattformen für die Kampagne aus.</p>
        )}
      </section>

      <section className="card stack" style={{ gap: 10, gridColumn: '1 / -1' }} id="versionen">
        <h2 className="card__title">
          <History size={18} className="accent" aria-hidden /> Versionen
        </h2>
        {detail.versions.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Erstellt</th>
                  <th>Art</th>
                  <th aria-label="Aktionen" />
                </tr>
              </thead>
              <tbody>
                {detail.versions.map((v) => (
                  <tr key={v.id}>
                    <td>
                      {v.versionNo} {detail.live?.versionId === v.id ? <Badge tone="success">live</Badge> : null}
                    </td>
                    <td>{formatDateTimeDe(v.createdAt)}</td>
                    <td className="small muted">{v.note}</td>
                    <td>
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" disabled={!api.canEdit} onClick={() => window.confirm(`Version ${v.versionNo} als Entwurf wiederherstellen? Der aktuelle Entwurf wird vorher gesichert.`) && void api.flush().then(() => restore.mutate({ pageId: detail.page.id, versionId: v.id }))}>
                          Als Entwurf
                        </Button>
                        {v.publishedAt && detail.live?.versionId !== v.id ? (
                          <Button size="sm" variant="ghost" disabled={!api.canEdit} onClick={() => window.confirm(`Live-Seite auf Version ${v.versionNo} zurücksetzen?`) && rollback.mutate({ pageId: detail.page.id, versionId: v.id })}>
                            Live zurücksetzen
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Noch keine Versionen. Jede Veröffentlichung und jede KI-Erstellung legt eine Version an.</p>
        )}
      </section>

      <section className="card stack" style={{ gap: 10, gridColumn: '1 / -1' }}>
        <h2 className="card__title">Seite verwalten</h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" icon={<Copy size={14} />} disabled={!api.canEdit} onClick={() => void api.flush().then(() => duplicate.mutate({ pageId: detail.page.id }))}>
            Duplizieren
          </Button>
          {detail.live ? (
            <Button size="sm" icon={<PowerOff size={14} />} disabled={!api.canEdit} onClick={() => window.confirm('Seite offline nehmen? Anzeigen, die darauf verweisen, führen dann ins Leere.') && unpublish.mutate({ pageId: detail.page.id })}>
              Offline nehmen
            </Button>
          ) : null}
          <Button size="sm" variant="danger" icon={everPublished ? <Archive size={14} /> : <Trash2 size={14} />} disabled={!api.canEdit} onClick={() => window.confirm(everPublished ? 'Seite archivieren? Sie wird offline genommen; Versionen und Leads bleiben erhalten.' : 'Ungenutzten Entwurf endgültig löschen?') && archive.mutate({ pageId: detail.page.id, deleteIfUnused: !everPublished })}>
            {everPublished ? 'Archivieren' : 'Entwurf löschen'}
          </Button>
        </div>
        {detail.page.status === 'archived' ? <Notice tone="info">Diese Seite ist archiviert.</Notice> : null}
      </section>
    </div>
  );
}
