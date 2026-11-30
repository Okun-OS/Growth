/**
 * KI-Landingpage-Builder (L05–L40) innerhalb der Kampagne (keine weitere Hauptnavigation).
 * Leinwand mit demselben Renderer wie die Live-Seite, kontextbezogene Werkzeuge je Abschnitt, Autosave mit
 * Revisionsschutz, Undo/Redo, Startprüfung und getrennte Online-Veröffentlichung.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  CalendarCheck,
  CheckCircle2,
  ChevronRight,
  Cog,
  Copy,
  ExternalLink,
  Eye,
  FileStack,
  FlaskConical,
  Globe,
  History,
  LayoutTemplate,
  Lightbulb,
  Monitor,
  MousePointerClick,
  Palette,
  Pencil,
  Plug,
  Redo2,
  Smartphone,
  Sparkles,
  Target,
  Trash2,
  Undo2,
  UserCheck,
  Users,
  ArrowDown,
  ArrowUp,
  GripVertical,
} from 'lucide-react';
import { PAGE_TYPE_LABEL, SECTION_LABEL, formatDateTimeDe, validatePage, type PageDocument, type PageSection, type PageType } from '@okun/shared';
import { apiGet, errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { useDraftEditor } from '../../../app/useDraftEditor';
import { useSession } from '../../../app/session';
import { Badge, Button, ErrorState, Field, Input, Modal, Notice, SandboxBadge, Skeleton, useToast } from '../../../components/ui';
import { PageCanvas } from './PageCanvas';
import { SectionEditor, sectionTitle } from './SectionEditor';
import { ELEMENTS, PAGE_TEMPLATES, SECTION_TEMPLATES, duplicateSection, insertSection, moveSection, patchSection, removeSection, type PageDetail, type PageSnap } from './model';
import { PageSettingsTab } from './PageSettingsTab';
import { PageDesignTab } from './PageDesignTab';
import { PagePerformance } from './PagePerformance';
import { SectionRewrite } from './SectionRewrite';

type Tab = 'builder' | 'templates' | 'design' | 'ab' | 'settings' | 'performance';
const TABS: { key: Exclude<Tab, 'performance'>; label: string; icon: React.ReactNode }[] = [
  { key: 'builder', label: 'Builder', icon: <Pencil size={18} aria-hidden /> },
  { key: 'templates', label: 'Vorlagen', icon: <FileStack size={18} aria-hidden /> },
  { key: 'design', label: 'Design & Branding', icon: <Palette size={18} aria-hidden /> },
  { key: 'ab', label: 'A/B-Tests', icon: <FlaskConical size={18} aria-hidden /> },
  { key: 'settings', label: 'Einstellungen', icon: <Cog size={18} aria-hidden /> },
];

export interface PageEditorApi {
  snap: PageSnap;
  detail: PageDetail;
  update: (fn: (s: PageSnap) => PageSnap, key?: string) => void;
  flush: () => Promise<boolean>;
  reload: () => void;
  canEdit: boolean;
}

export default function PageBuilderPage() {
  const { id: campaignId, pageId } = useParams();
  const [reloadKey, setReloadKey] = useState(0);
  // Ergebnis der KI-Erstellung bleibt über das Neuladen des Editors hinweg sichtbar
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const q = useQuery({ queryKey: ['page', pageId], queryFn: () => apiGet<PageDetail>(`/api/pages/${pageId}`) });
  if (q.isLoading)
    return (
      <div className="page">
        <Skeleton height={120} />
        <div style={{ height: 16 }} />
        <Skeleton height={600} />
      </div>
    );
  if (q.isError || !q.data || q.data.page.campaignId !== campaignId)
    return (
      <div className="page">
        <ErrorState message="Die Seite konnte nicht geladen werden. Sie existiert nicht oder gehört nicht zu dieser Kampagne." onRetry={() => void q.refetch()} />
      </div>
    );
  return <PageBuilder key={`${pageId}:${reloadKey}`} detail={q.data} reload={() => void q.refetch().then(() => setReloadKey((k) => k + 1))} aiResult={aiResult} setAiResult={setAiResult} />;
}

interface AiResult {
  openPoints: string[];
  isSandbox: boolean;
}

function PageBuilder({ detail, reload, aiResult, setAiResult }: { detail: PageDetail; reload: () => void; aiResult: AiResult | null; setAiResult: (r: AiResult | null) => void }) {
  const { tab: tabParam } = useParams();
  const tab: Tab = (['builder', 'templates', 'design', 'ab', 'settings', 'performance'] as const).find((t) => t === tabParam) ?? 'builder';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { role } = useSession();
  const canEdit = role === 'owner' || role === 'admin' || role === 'marketing';
  const pageId = detail.page.id;
  const base = `/campaigns/${detail.page.campaignId}/pages/${pageId}`;
  const editor = useDraftEditor<PageSnap>({
    key: `page-builder:${pageId}`,
    initial: { doc: detail.page.draft, name: detail.page.name, pageType: detail.page.pageType },
    initialRevision: detail.page.revision,
    canEdit,
    save: async (s, expectedRevision) => {
      const r = await runAction<{ revision: number }>('page.save', { pageId, expectedRevision, name: s.name, pageType: s.pageType, document: s.doc }, newIdempotencyKey());
      return r.data.revision;
    },
    onSaved: () => void qc.invalidateQueries({ queryKey: ['pages', detail.page.campaignId] }),
  });
  const { snap } = editor;
  const doc = snap.doc;
  const [selectedId, setSelectedId] = useState<string | null>(doc.sections[0]?.id ?? null);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [checkOpen, setCheckOpen] = useState(false);
  const ctx = useMemo(() => ({ forms: Object.fromEntries(detail.forms.map((f) => [f.id, { name: f.name, live: f.live }])), calendarConnected: detail.calendarConnected }), [detail.forms, detail.calendarConnected]);
  const issues = useMemo(() => validatePage(doc, ctx), [doc, ctx]);
  const blockers = issues.filter((i) => i.severity === 'blocker');
  const formNames = useMemo(() => Object.fromEntries(detail.forms.map((f) => [f.id, f.name])), [detail.forms]);
  const api: PageEditorApi = { snap, detail, update: (fn, key) => editor.update(fn, key), flush: editor.flush, reload, canEdit };
  const setDoc = (d: PageDocument, key?: string) => editor.update((s) => ({ ...s, doc: d }), key);

  const [publishing, setPublishing] = useState(false);
  const publish = async () => {
    if (blockers.length) {
      setCheckOpen(true);
      return;
    }
    setPublishing(true);
    try {
      if (!(await editor.flush())) return;
      const r = await runAction<{ url: string }>('page.publish', { pageId }, newIdempotencyKey());
      toast.push({ tone: 'success', title: r.summary, text: r.data.url });
      await qc.invalidateQueries({ queryKey: ['page', pageId] });
      void qc.invalidateQueries({ queryKey: ['pages', detail.page.campaignId] });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht veröffentlicht', text: errorMessage(err) });
    } finally {
      setPublishing(false);
    }
  };

  const live = detail.live;
  const changedSinceLive = Boolean(live) && (live!.draftChanged || editor.editedInSession);

  return (
    <div className="page pb">
      <nav className="breadcrumb" aria-label="Brotkrumen">
        <Link to="/campaigns">Kampagnen</Link>
        <ChevronRight size={16} aria-hidden />
        <Link to={`/campaigns/${detail.page.campaignId}/ads`}>{detail.campaign?.name ?? 'Kampagne'}</Link>
        <ChevronRight size={16} aria-hidden />
        <span aria-current="page">Landingpage-Builder</span>
      </nav>
      <header className="fb-head">
        <div className="fb-head__title">
          <span className="icon-tile" aria-hidden>
            <LayoutTemplate size={28} />
          </span>
          <div>
            <h1>KI-Landingpage-Builder</h1>
            <p className="muted">
              {snap.name} · {PAGE_TYPE_LABEL[snap.pageType].replace(/ \(.*\)$/, '')} ·{' '}
              {detail.page.status === 'published' && live ? (
                <Badge tone="success" dot>
                  Online · Version {live.versionNo}
                </Badge>
              ) : (
                <Badge tone="neutral" dot>
                  {detail.page.status === 'unpublished' ? 'Offline' : 'Entwurf'}
                </Badge>
              )}
            </p>
          </div>
        </div>
        <PageKpis detail={detail} onPerformance={() => navigate(`${base}/performance`)} />
      </header>

      <nav className="fb-tabs" aria-label="Bereiche der Seite">
        {TABS.map((t) => (
          <Link key={t.key} to={t.key === 'builder' ? base : `${base}/${t.key}`} className="fb-tab" aria-current={tab === t.key ? 'page' : undefined}>
            {t.icon} {t.label}
          </Link>
        ))}
      </nav>

      {editor.save === 'conflict' ? (
        <Notice tone="warning" title="Die Seite wurde zwischenzeitlich an anderer Stelle geändert">
          Zum Beispiel durch Growth AI. Lade den aktuellen Stand – deine letzten Änderungen hier wurden nicht gespeichert.{' '}
          <button type="button" className="link-btn" onClick={reload}>
            Aktuellen Stand laden
          </button>
        </Notice>
      ) : null}
      {!canEdit ? <Notice tone="info">Du kannst diese Seite ansehen, aber nicht bearbeiten.</Notice> : null}

      {tab === 'builder' ? (
        <div className="pb-layout">
          <LeftColumn api={api} onSelect={setSelectedId} aiResult={aiResult} setAiResult={setAiResult} />
          <section className="card pb-editor" aria-label="Landingpage bearbeiten">
            <div className="card__header">
              <h2 className="card__title">
                <Pencil size={20} className="accent" aria-hidden /> Landingpage bearbeiten
              </h2>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <div className="segmented segmented--sm" role="group" aria-label="Gerät">
                  <button type="button" className="segmented__item" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')}>
                    <Monitor size={16} aria-hidden /> Desktop
                  </button>
                  <button type="button" className="segmented__item" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')}>
                    <Smartphone size={16} aria-hidden /> Mobil
                  </button>
                </div>
                <button type="button" className="icon-btn" aria-label="Rückgängig (Strg+Z)" title="Rückgängig" disabled={!editor.canUndo} onClick={editor.undo}>
                  <Undo2 size={18} />
                </button>
                <button type="button" className="icon-btn" aria-label="Wiederholen (Strg+Umschalt+Z)" title="Wiederholen" disabled={!editor.canRedo} onClick={editor.redo}>
                  <Redo2 size={18} />
                </button>
                <a className="btn btn--outline btn--sm" href={`/api/pages/${pageId}/preview`} target="_blank" rel="noopener noreferrer" onClick={() => void editor.flush()}>
                  Vorschau <ExternalLink size={14} aria-hidden />
                </a>
              </div>
            </div>
            <PageCanvas doc={doc} device={device} selectedId={selectedId} onSelect={setSelectedId} formNames={formNames} company={detail.company} />
          </section>
          <ToolPanel api={api} selectedId={selectedId} setSelectedId={setSelectedId} setDoc={setDoc} issues={issues} />
        </div>
      ) : null}
      {tab === 'templates' ? <TemplatesView api={api} setDoc={setDoc} /> : null}
      {tab === 'design' ? <PageDesignTab api={api} /> : null}
      {tab === 'ab' ? <AbTestsView /> : null}
      {tab === 'settings' ? <PageSettingsTab api={api} /> : null}
      {tab === 'performance' ? <PagePerformance detail={detail} /> : null}

      <div className="fb-savebar pb-savebar" role="region" aria-label="Speichern und Veröffentlichen">
        <SaveState state={editor.save} onRetry={() => void editor.flush()} />
        <div className="pb-savebar__links">
          <Link className="pb-savebar__link" to={`${base}/settings#versionen`}>
            <History size={16} aria-hidden /> Versionen
          </Link>
          <Link className="pb-savebar__link" to={`${base}/ab`}>
            <FlaskConical size={16} aria-hidden /> A/B-Test
          </Link>
          <button type="button" className="pb-savebar__link" onClick={() => setCheckOpen(true)}>
            {blockers.length ? <AlertTriangle size={16} aria-hidden /> : <CheckCircle2 size={16} aria-hidden />} Startprüfung{blockers.length ? ` (${blockers.length})` : ''}
          </button>
          <Link className="pb-savebar__link" to={`${base}/settings#tracking`}>
            <Target size={16} aria-hidden /> Ziel & Tracking
          </Link>
          <Link className="pb-savebar__link" to={`${base}/settings#integration`}>
            <Plug size={16} aria-hidden /> Integration
          </Link>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {live ? (
            <a className="btn btn--outline btn--sm fb-hide-sm" href={detail.url} target="_blank" rel="noopener noreferrer">
              <Eye size={14} aria-hidden /> Live ansehen
            </a>
          ) : null}
          {canEdit ? (
            <Button variant="primary" icon={<Globe size={16} />} loading={publishing} disabled={editor.save === 'conflict'} onClick={() => void publish()}>
              <span className="fb-hide-sm">{live ? (changedSinceLive ? 'Änderungen veröffentlichen' : 'Erneut veröffentlichen') : 'Online veröffentlichen'}</span>
              <span className="fb-show-sm">Veröffentlichen</span>
            </Button>
          ) : null}
        </div>
      </div>

      <Modal open={checkOpen} onClose={() => setCheckOpen(false)} title="Startprüfung" wide>
        <div className="stack" style={{ gap: 10 }}>
          <p className="muted">Mobile Darstellung, Buttons und Links, Formularpfad, Rechtstexte, echte Belege und Fristen. Blocker müssen vor der Veröffentlichung behoben werden.</p>
          {issues.length === 0 ? (
            <Notice tone="info" title="Alles bereit">Keine offenen Punkte.</Notice>
          ) : (
            <ul className="issue-list">
              {issues.map((i, n) => (
                <li key={n}>
                  <Badge tone={i.severity === 'blocker' ? 'error' : 'warning'}>{i.severity === 'blocker' ? 'Blocker' : 'Hinweis'}</Badge> {i.message}{' '}
                  {i.sectionId ? (
                    <button type="button" className="link-btn" onClick={() => { setSelectedId(i.sectionId!); setCheckOpen(false); navigate(base); }}>
                      Abschnitt öffnen
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">Die Veröffentlichung der Seite ist getrennt von der Anzeigenfreigabe – es entstehen keine Werbeausgaben.</p>
        </div>
      </Modal>
    </div>
  );
}

function SaveState({ state, onRetry }: { state: string; onRetry: () => void }) {
  if (state === 'saved')
    return (
      <span className="fb-saved" role="status">
        <CheckCircle2 size={16} aria-hidden /> Automatisch gespeichert
      </span>
    );
  if (state === 'error')
    return (
      <span className="save-status" role="status" style={{ color: 'var(--error)' }}>
        Nicht gespeichert –{' '}
        <button type="button" className="link-btn" onClick={onRetry}>
          erneut versuchen
        </button>
      </span>
    );
  if (state === 'conflict') return <span className="save-status">Konflikt – nicht gespeichert</span>;
  return (
    <span className="save-status" role="status">
      <span className="spinner" aria-hidden /> {state === 'saving' ? 'Speichert …' : 'Ungespeicherte Änderungen'}
    </span>
  );
}

/** L06: nur gemessene Werte; Termine erst mit Kalenderintegration. */
function PageKpis({ detail, onPerformance }: { detail: PageDetail; onPerformance: () => void }) {
  const s = detail.stats;
  const measured = detail.page.latestVersionNo > 0 && detail.versions.some((v) => v.publishedAt);
  const rate = measured && s.views > 0 ? `${((s.leads / s.views) * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '–';
  const items = [
    { icon: <Users size={22} aria-hidden />, value: measured ? s.views.toLocaleString('de-DE') : '–', label: 'Seitenaufrufe' },
    { icon: <UserCheck size={22} aria-hidden />, value: measured ? s.leads.toLocaleString('de-DE') : '–', label: 'Leads' },
    { icon: <MousePointerClick size={22} aria-hidden />, value: rate, label: 'Conversion-Rate' },
    { icon: <CalendarCheck size={22} aria-hidden />, value: '–', label: 'Gebuchte Termine' },
  ];
  return (
    <div className="fb-kpis" aria-label={`Kennzahlen der letzten ${s.periodDays} Tage`}>
      {items.map((k) => (
        <div key={k.label} className="fb-kpi">
          <span className="fb-kpi__icon">{k.icon}</span>
          <span className="fb-kpi__value num">{k.value}</span>
          <span className="fb-kpi__label">{k.label}</span>
        </div>
      ))}
      <Button variant="outline" size="sm" icon={<BarChart3 size={16} />} onClick={onPerformance}>
        Performance
      </Button>
      <span className="muted small fb-kpis__hint">{measured ? `Letzte ${s.periodDays} Tage, ohne Testsitzungen. Termine erscheinen mit verbundenem Kalender.` : 'Kennzahlen entstehen nach der Veröffentlichung.'}</span>
    </div>
  );
}

// ---------------------------------------------------------------- Linke Spalte: KI, Seitentyp, Vorlagen, Empfehlung

const TYPE_ICON: Record<PageType, React.ReactNode> = {
  landing: <LayoutTemplate size={22} aria-hidden />,
  quiz: <Sparkles size={22} aria-hidden />,
  appointment: <CalendarCheck size={22} aria-hidden />,
  thank_you: <CheckCircle2 size={22} aria-hidden />,
};

function LeftColumn({ api, onSelect, aiResult, setAiResult }: { api: PageEditorApi; onSelect: (id: string) => void; aiResult: AiResult | null; setAiResult: (r: AiResult | null) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const generate = async () => {
    setBusy(true);
    try {
      await api.flush();
      const r = await runAction<AiResult>('page.generate', { pageId: api.detail.page.id, guidance: guidance || undefined }, newIdempotencyKey());
      setAiResult(r.data);
      setOpen(false);
      toast.push({ tone: 'success', title: r.summary });
      api.reload();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Kein Entwurf erstellt', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  const rec = api.detail.recommendation;
  return (
    <aside className="fb-side pb-left" aria-label="Seite erstellen">
      <section className="card fb-ai">
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <Sparkles size={28} className="accent" aria-hidden />
          <div>
            <h2 className="card__title">Mit Growth AI erstellen</h2>
            <p className="muted small">Kompletter Seitenentwurf aus Kampagnenstrategie, Angebot und Profil – ohne erfundene Belege. Dein bisheriger Stand wird als Version gesichert.</p>
          </div>
        </div>
        <Button variant="primary" block icon={<Sparkles size={16} />} disabled={!api.canEdit} onClick={() => setOpen(true)}>
          Landingpage mit KI erstellen
        </Button>
      </section>

      {aiResult ? (
        <section className="card stack" style={{ gap: 8 }} aria-live="polite">
          <div className="row row--between" style={{ gap: 8 }}>
            <h2 className="card__title">KI-Entwurf erstellt</h2>
            {aiResult.isSandbox ? <SandboxBadge /> : null}
          </div>
          {aiResult.isSandbox ? <p className="small muted">Kein Sprachmodell verbunden – der Entwurf enthält Platzhaltertexte.</p> : null}
          {aiResult.openPoints.length ? (
            <>
              <strong className="small">Bitte prüfen:</strong>
              <ul className="list small">
                {aiResult.openPoints.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="small muted">Der vorherige Stand ist als Version gesichert (Einstellungen → Versionen).</p>
          <div>
            <Button size="sm" variant="ghost" onClick={() => setAiResult(null)}>
              Ausblenden
            </Button>
          </div>
        </section>
      ) : null}

      <section className="card">
        <h2 className="card__title" id="pb-type">
          Seitentyp
        </h2>
        <div className="fb-types pb-types" role="radiogroup" aria-labelledby="pb-type">
          {(Object.keys(PAGE_TYPE_LABEL) as PageType[]).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={api.snap.pageType === t} className="fb-type" disabled={!api.canEdit} onClick={() => api.update((s) => ({ ...s, pageType: t }))}>
              {TYPE_ICON[t]}
              <span className="fb-type__title">{PAGE_TYPE_LABEL[t].replace(/ \(.*\)$/, '')}</span>
              <span className="fb-type__sub">{PAGE_TYPE_LABEL[t].match(/\((.*)\)/)?.[1]}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <h2 className="card__title">Abschnitte</h2>
        <SectionOutline api={api} onSelect={onSelect} />
      </section>

      {rec.length ? (
        <section className="card">
          <div className="row row--between" style={{ gap: 8 }}>
            <h2 className="card__title">
              <Lightbulb size={18} className="accent" aria-hidden /> Growth AI Empfehlung
            </h2>
          </div>
          <ul className="list small" style={{ marginTop: 8 }}>
            {rec.map((r) => (
              <li key={r.platform} className="list__item">
                <strong>{r.platform === 'meta' ? 'Meta' : 'Google'}:</strong> {r.path === 'okun_landing_page' ? 'Landingpage' : r.path === 'meta_instant_form' ? 'natives Meta-Formular' : r.path === 'google_lead_form' ? 'Google-Leadformular' : r.path === 'okun_form' ? 'OKUN-Formular' : 'externe Website'} – {r.reasons.join('; ')}
                <span className="muted"> · Unsicherheit: {r.uncertainty}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">Native Formulare werden nicht benachteiligt: Wo sie weniger Reibung versprechen, empfiehlt Growth AI sie ausdrücklich.</p>
        </section>
      ) : null}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Landingpage mit KI erstellen"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Schließen
            </Button>
            <Button variant="primary" icon={<Sparkles size={16} />} loading={busy} onClick={() => void generate()}>
              Entwurf erstellen
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted">Growth AI nutzt Strategie, Angebot, Zielgruppe und Unternehmensprofil. Bilder, echte Referenzen und Belege fügst du selbst hinzu. Der aktuelle Entwurf wird vorher als Version gesichert.</p>
          <Field label="Worauf soll die Seite achten? (optional)">{(p) => <Input {...p} value={guidance} maxLength={1000} placeholder="z. B. kurz halten, Fokus auf kostenloses Erstgespräch" onChange={(e) => setGuidance(e.target.value)} />}</Field>

        </div>
      </Modal>
    </aside>
  );
}

/** L18: Abschnitte auswählen, verschieben (Ziehen oder Tasten), duplizieren, löschen. */
function SectionOutline({ api, onSelect }: { api: PageEditorApi; onSelect: (id: string) => void }) {
  const doc = api.snap.doc;
  const [drag, setDrag] = useState<string | null>(null);
  const setDoc = (d: PageDocument) => api.update((s) => ({ ...s, doc: d }));
  return (
    <ol className="pb-outline">
      {doc.sections.map((s, i) => (
        <li
          key={s.id}
          className="pb-outline__item"
          draggable={api.canEdit}
          onDragStart={() => setDrag(s.id)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (!drag || drag === s.id) return;
            const from = doc.sections.findIndex((x) => x.id === drag);
            const next = structuredClone(doc);
            const [m] = next.sections.splice(from, 1);
            next.sections.splice(i, 0, m!);
            setDoc(next);
            setDrag(null);
          }}
        >
          <GripVertical size={14} className="muted" aria-hidden />
          <button type="button" className="pb-outline__main" onClick={() => onSelect(s.id)}>
            {sectionTitle(s)}
          </button>
          <button type="button" className="icon-btn icon-btn--xs" aria-label={`${SECTION_LABEL[s.kind]} nach oben`} disabled={!api.canEdit || i === 0} onClick={() => setDoc(moveSection(doc, s.id, -1))}>
            <ArrowUp size={12} />
          </button>
          <button type="button" className="icon-btn icon-btn--xs" aria-label={`${SECTION_LABEL[s.kind]} nach unten`} disabled={!api.canEdit || i === doc.sections.length - 1} onClick={() => setDoc(moveSection(doc, s.id, 1))}>
            <ArrowDown size={12} />
          </button>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- Werkzeuge rechts (L19–L24)

function ToolPanel({ api, selectedId, setSelectedId, setDoc, issues }: { api: PageEditorApi; selectedId: string | null; setSelectedId: (id: string | null) => void; setDoc: (d: PageDocument, key?: string) => void; issues: ReturnType<typeof validatePage> }) {
  const [tool, setTool] = useState<'elements' | 'design' | 'content' | 'ai'>('content');
  const doc = api.snap.doc;
  const section = doc.sections.find((s) => s.id === selectedId) ?? null;
  const add = (s: PageSection) => {
    const r = insertSection(doc, s, selectedId);
    setDoc(r.doc);
    setSelectedId(r.id);
    setTool('content');
  };
  const patch = (fn: (s: PageSection) => void, key?: string) => section && setDoc(patchSection(doc, section.id, fn as never), key);
  const sectionIssues = section ? issues.filter((i) => i.sectionId === section.id) : [];
  return (
    <aside className="card pb-tools" aria-label="Werkzeuge">
      <div className="pb-tooltabs" role="tablist" aria-label="Werkzeuge">
        {(
          [
            ['elements', 'Elemente', <LayoutTemplate key="e" size={18} aria-hidden />],
            ['design', 'Design', <Palette key="d" size={18} aria-hidden />],
            ['content', 'Inhalt', <Pencil key="c" size={18} aria-hidden />],
            ['ai', 'KI-Tools', <Sparkles key="a" size={18} aria-hidden />],
          ] as const
        ).map(([k, label, icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tool === k} className="pb-tooltab" onClick={() => setTool(k)}>
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </div>

      {tool === 'elements' ? (
        <div className="stack" style={{ gap: 14 }}>
          <h3 className="pb-tools__title">Elemente hinzufügen</h3>
          <div className="pb-elements">
            {ELEMENTS.map((el) => (
              <button key={el.key} type="button" className="pb-element" disabled={!api.canEdit} onClick={() => add(el.build())}>
                <span className="pb-element__label">{el.label}</span>
              </button>
            ))}
          </div>
          <h3 className="pb-tools__title">Abschnitts-Vorlagen</h3>
          <div className="pb-elements pb-elements--2">
            {SECTION_TEMPLATES.map((t) => (
              <button key={t.key} type="button" className="pb-element" disabled={!api.canEdit} onClick={() => add(t.build())}>
                <span className="pb-element__label">{t.label}</span>
              </button>
            ))}
          </div>
          <p className="muted small">Neue Elemente werden hinter dem ausgewählten Abschnitt eingefügt.</p>
        </div>
      ) : null}

      {tool === 'content' ? (
        section ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="row row--between" style={{ gap: 8 }}>
              <h3 className="pb-tools__title">{SECTION_LABEL[section.kind]}</h3>
              <SectionActions api={api} section={section} setDoc={setDoc} setSelectedId={setSelectedId} />
            </div>
            {sectionIssues.map((i) => (
              <p key={i.message} className={`fb-issue ${i.severity === 'blocker' ? 'fb-issue--blocker' : 'fb-issue--warning'}`}>
                {i.message}
              </p>
            ))}
            <SectionEditor section={section} doc={doc} detail={api.detail} patch={patch} canEdit={api.canEdit} />
            <SectionRewrite api={api} section={section} />
          </div>
        ) : (
          <p className="muted">Wähle auf der Leinwand oder in der Abschnittsliste einen Abschnitt aus.</p>
        )
      ) : null}

      {tool === 'design' ? (
        section ? (
          <div className="stack" style={{ gap: 12 }}>
            <h3 className="pb-tools__title">{SECTION_LABEL[section.kind]} – Gestaltung</h3>
            <div className="field">
              <span className="field__label">Hintergrund</span>
              <div className="segmented segmented--sm" role="group" aria-label="Hintergrund">
                {(['default', 'alt', 'primary', 'dark'] as const).map((b) => (
                  <button key={b} type="button" className="segmented__item" aria-pressed={(section.background ?? 'default') === b} disabled={!api.canEdit} onClick={() => setDoc(patchSection(doc, section.id, (s) => void (s.background = b)))}>
                    {b === 'default' ? 'Standard' : b === 'alt' ? 'Abgesetzt' : b === 'primary' ? 'Primärfarbe' : 'Dunkel'}
                  </button>
                ))}
              </div>
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={Boolean(section.hidden?.mobile)} disabled={!api.canEdit} onChange={(e) => setDoc(patchSection(doc, section.id, (s) => void (s.hidden = { ...s.hidden, mobile: e.target.checked })))} /> Auf Mobilgeräten ausblenden
            </label>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={Boolean(section.hidden?.desktop)} disabled={!api.canEdit} onChange={(e) => setDoc(patchSection(doc, section.id, (s) => void (s.hidden = { ...s.hidden, desktop: e.target.checked })))} /> Auf dem Desktop ausblenden
            </label>
            <p className="muted small">Farben, Schrift und Rundungen für die ganze Seite unter „Design & Branding“. Kontrast der Button-Schrift wird automatisch gewählt.</p>
          </div>
        ) : (
          <p className="muted">Wähle einen Abschnitt aus.</p>
        )
      ) : null}

      {tool === 'ai' ? (
        <div className="stack" style={{ gap: 12 }}>
          <h3 className="pb-tools__title">KI-Tools</h3>
          <p className="muted small">„Landingpage mit KI erstellen“ (links) erzeugt einen vollständigen Entwurf; der vorherige Stand wird als Version gesichert und kann jederzeit wiederhergestellt werden.</p>
          <p className="muted small">Einzelne Abschnitte per KI umformulieren (L24) und Bilder per KI erzeugen folgen; Bilder erstellst du bis dahin im Creative Studio der Kampagne.</p>
          <Link className="btn btn--outline btn--sm" to={`/campaigns/${api.detail.page.campaignId}/creatives`}>
            <Sparkles size={14} aria-hidden /> Zum Creative Studio
          </Link>
        </div>
      ) : null}
    </aside>
  );
}

function SectionActions({ api, section, setDoc, setSelectedId }: { api: PageEditorApi; section: PageSection; setDoc: (d: PageDocument) => void; setSelectedId: (id: string | null) => void }) {
  const doc = api.snap.doc;
  return (
    <div className="row" style={{ gap: 4 }}>
      <button type="button" className="icon-btn" aria-label="Abschnitt nach oben" disabled={!api.canEdit} onClick={() => setDoc(moveSection(doc, section.id, -1))}>
        <ArrowUp size={16} />
      </button>
      <button type="button" className="icon-btn" aria-label="Abschnitt nach unten" disabled={!api.canEdit} onClick={() => setDoc(moveSection(doc, section.id, 1))}>
        <ArrowDown size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Abschnitt duplizieren"
        disabled={!api.canEdit}
        onClick={() => {
          const r = duplicateSection(doc, section.id);
          setDoc(r.doc);
          setSelectedId(r.id);
        }}
      >
        <Copy size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Abschnitt löschen"
        disabled={!api.canEdit}
        onClick={() => {
          const idx = doc.sections.findIndex((s) => s.id === section.id);
          setDoc(removeSection(doc, section.id));
          setSelectedId(doc.sections[idx + 1]?.id ?? doc.sections[idx - 1]?.id ?? null);
        }}
      >
        <Trash2 size={16} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- Vorlagen-Tab (L09)

function TemplatesView({ api, setDoc }: { api: PageEditorApi; setDoc: (d: PageDocument) => void }) {
  return (
    <section className="card">
      <h2 className="card__title">
        <FileStack size={20} className="accent" aria-hidden /> Seitenvorlagen
      </h2>
      <p className="muted small">Grundgerüste nach Ziel und Branche. Die Vorlage ersetzt nur den Entwurf (mit „Rückgängig“ umkehrbar) – die Live-Seite ändert sich erst bei der nächsten Veröffentlichung. Design, Rechtstexte und das verknüpfte Formular bleiben erhalten.</p>
      <div className="grid grid--3" style={{ marginTop: 12 }}>
        {PAGE_TEMPLATES.map((t) => (
          <article key={t.key} className="card" style={{ background: 'var(--surface-2)' }}>
            <strong>{t.name}</strong>
            <span className="muted small">
              {t.goal} · {t.industry}
            </span>
            <p className="small" style={{ margin: '8px 0' }}>
              {t.description}
            </p>
            <Button size="sm" disabled={!api.canEdit} onClick={() => window.confirm(`Den Entwurf durch „${t.name}“ ersetzen? Mit „Rückgängig“ umkehrbar.`) && setDoc(t.build(api.snap.doc))}>
              Vorlage übernehmen
            </Button>
          </article>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- A/B-Tests (L11, L35)

function AbTestsView() {
  return (
    <section className="card stack" style={{ gap: 12 }}>
      <h2 className="card__title">
        <FlaskConical size={20} className="accent" aria-hidden /> A/B-Tests
      </h2>
      <Notice tone="info" title="Noch nicht verfügbar">
        Für A/B-Tests müssen Besucher stabil einer Variante zugeordnet werden (Variantenbindung). Das setzt ein freigegebenes Consent-Konzept voraus, das noch aussteht. Bis dahin kannst du Varianten als eigene Seiten anlegen (Seite duplizieren) und getrennt einsetzen – die Kennzahlen je Seite siehst du unter „Performance“.
      </Notice>
      <p className="muted small">Geplant: Varianten über die stabile Kampagnen-URL, Ziel-KPI, Traffic-Verteilung, Laufzeit, Mindestdatenmenge; Gewinner nur bei belastbarer Datenlage und gemäß Freigabemodus.</p>
    </section>
  );
}
