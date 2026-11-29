/**
 * Leadformular- & Quiz-Builder (F08–F36) – Formular-Workspace innerhalb der Kampagne (keine weitere
 * Hauptnavigation). Ein Entwurf mit Autosave, Undo/Redo und Revisionsschutz; Veröffentlichung erzeugt eine
 * neue Version unter der öffentlichen Adresse. Vorschau nutzt denselben Renderer wie das Live-Formular.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, CheckCircle2, ChevronRight, Cog, Eye, FileStack, Filter, Gauge, GitBranch, ListChecks, Palette, Rocket, UserCheck, Users } from 'lucide-react';
import { FORM_TYPE_LABEL, formatDateTimeDe, validateFormDefinition, type FormDefinition, type FormIssue, type FormType } from '@okun/shared';
import { ApiError, apiGet, errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { useUnsavedChanges } from '../../../app/unsaved';
import { useSession } from '../../../app/session';
import { Badge, Button, ErrorState, Notice, Skeleton, useToast } from '../../../components/ui';
import type { FormDetail } from './model';
import { BuilderTab } from './BuilderTab';
import { LogicTab } from './LogicTab';
import { DesignTab } from './DesignTab';
import { FormSettingsTab } from './FormSettingsTab';
import { TemplatesTab } from './TemplatesTab';
import { PerformanceView } from './PerformanceView';
import { FormPreview } from './FormPreview';

export type FormTab = 'builder' | 'templates' | 'logic' | 'design' | 'settings' | 'performance';
const TABS: { key: Exclude<FormTab, 'performance'>; label: string; icon: React.ReactNode }[] = [
  { key: 'builder', label: 'Builder', icon: <ListChecks size={18} aria-hidden /> },
  { key: 'templates', label: 'Vorlagen', icon: <FileStack size={18} aria-hidden /> },
  { key: 'logic', label: 'Logik & Scoring', icon: <GitBranch size={18} aria-hidden /> },
  { key: 'design', label: 'Design & Branding', icon: <Palette size={18} aria-hidden /> },
  { key: 'settings', label: 'Einstellungen', icon: <Cog size={18} aria-hidden /> },
];

export interface Snap {
  def: FormDefinition;
  name: string;
  type: FormType;
}

export interface EditorApi {
  def: FormDefinition;
  name: string;
  type: FormType;
  issues: FormIssue[];
  detail: FormDetail;
  campaignId: string;
  selected: number;
  select: (index: number) => void;
  commit: (next: FormDefinition, coalesceKey?: string) => void;
  /** Mehrere Teile (Definition, Name, Typ) als ein Verlaufsschritt ändern */
  update: (patch: Partial<Snap>, coalesceKey?: string) => void;
  flush: () => Promise<boolean>;
  reload: () => void;
  canEdit: boolean;
}

export default function FormBuilderPage() {
  const { id: campaignId, formId } = useParams();
  const [reloadKey, setReloadKey] = useState(0);
  const q = useQuery({ queryKey: ['form', formId], queryFn: () => apiGet<FormDetail>(`/api/forms/${formId}`) });
  if (q.isLoading) {
    return (
      <div className="page">
        <Skeleton height={120} />
        <div style={{ height: 16 }} />
        <Skeleton height={56} />
        <div style={{ height: 16 }} />
        <Skeleton height={520} />
      </div>
    );
  }
  if (q.isError || !q.data || q.data.form.campaignId !== campaignId) {
    return (
      <div className="page">
        <ErrorState message="Das Formular konnte nicht geladen werden. Es existiert nicht oder gehört nicht zu dieser Kampagne." onRetry={() => void q.refetch()} />
      </div>
    );
  }
  return (
    <FormBuilder
      key={`${formId}:${reloadKey}`}
      detail={q.data}
      reload={() => {
        void q.refetch().then(() => setReloadKey((k) => k + 1));
      }}
    />
  );
}

function FormBuilder({ detail, reload }: { detail: FormDetail; reload: () => void }) {
  const { tab: tabParam } = useParams();
  const tab: FormTab = (['builder', 'templates', 'logic', 'design', 'settings', 'performance'] as const).find((t) => t === tabParam) ?? 'builder';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { role } = useSession();
  const canEdit = role === 'owner' || role === 'admin' || role === 'marketing';
  const canPublish = canEdit;
  const formId = detail.form.id;
  const campaignId = detail.form.campaignId;
  const base = `/campaigns/${campaignId}/forms/${formId}`;

  // ---------------------------------------------------------------- Editorzustand mit Verlauf (F27)
  const latest = useRef<Snap>({ def: detail.form.draft, name: detail.form.name, type: detail.form.type });
  const [snap, setSnap] = useState<Snap>(latest.current);
  const past = useRef<Snap[]>([]);
  const future = useRef<Snap[]>([]);
  const lastCoalesce = useRef<{ key: string; at: number } | null>(null);
  const [selected, setSelected] = useState(() => Math.max(0, detail.form.draft.steps.findIndex((s) => s.kind === 'questions')) || 0);

  // ---------------------------------------------------------------- Autosave mit Revisionsschutz
  const revision = useRef(detail.form.revision);
  const editVersion = useRef(0);
  const savedVersion = useRef(0);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<number | null>(null);
  const [save, setSave] = useState<'saved' | 'pending' | 'saving' | 'error' | 'conflict'>('saved');
  useUnsavedChanges(`form-builder:${formId}`, save !== 'saved' && save !== 'conflict');

  const doSave = useCallback(async (): Promise<boolean> => {
    if (savedVersion.current === editVersion.current) return true;
    const v = editVersion.current;
    const s = latest.current;
    setSave('saving');
    try {
      const r = await runAction<{ revision: number }>('form.save', { formId, expectedRevision: revision.current, name: s.name, type: s.type, definition: s.def }, newIdempotencyKey());
      revision.current = r.data.revision;
      savedVersion.current = v;
      setSave(editVersion.current === v ? 'saved' : 'pending');
      void qc.invalidateQueries({ queryKey: ['forms', campaignId] });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conflict') setSave('conflict');
      else {
        setSave('error');
        toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
      }
      return false;
    }
  }, [formId, campaignId, qc, toast]);

  const flush = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    chain.current = chain.current.then(doSave, doSave);
    return chain.current;
  }, [doSave]);

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 800);
  }, [flush]);

  useEffect(
    () => () => {
      // Beim Verlassen ausstehende Änderungen sichern (F08)
      if (savedVersion.current !== editVersion.current) void flush();
    },
    [flush],
  );

  const apply = useCallback(
    (s: Snap) => {
      latest.current = s;
      setSnap(s);
      editVersion.current += 1;
      setSave('pending');
      schedule();
    },
    [schedule],
  );

  const pushHistory = (coalesceKey?: string) => {
    const now = Date.now();
    const coalesce = coalesceKey && lastCoalesce.current?.key === coalesceKey && now - lastCoalesce.current.at < 1500;
    if (!coalesce) {
      past.current.push(latest.current);
      if (past.current.length > 80) past.current.shift();
    }
    lastCoalesce.current = coalesceKey ? { key: coalesceKey, at: now } : null;
    future.current = [];
  };

  const commit = useCallback(
    (next: FormDefinition, coalesceKey?: string) => {
      if (!canEdit) return;
      pushHistory(coalesceKey);
      apply({ ...latest.current, def: next });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apply, canEdit],
  );
  const update = useCallback(
    (patch: Partial<Snap>, coalesceKey?: string) => {
      if (!canEdit) return;
      pushHistory(coalesceKey);
      apply({ ...latest.current, ...patch });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apply, canEdit],
  );
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(latest.current);
    lastCoalesce.current = null;
    apply(prev);
  }, [apply]);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(latest.current);
    lastCoalesce.current = null;
    apply(next);
  }, [apply]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const issues = useMemo(() => validateFormDefinition(snap.def), [snap.def]);
  const blockers = issues.filter((i) => i.severity === 'blocker');
  const sel = Math.min(selected, snap.def.steps.length - 1);

  // ---------------------------------------------------------------- Veröffentlichen
  const [publishing, setPublishing] = useState(false);
  const publish = async () => {
    setPublishing(true);
    try {
      if (!(await flush())) return;
      const r = await runAction<{ versionNo: number; url: string }>('form.publishWeb', { formId }, newIdempotencyKey());
      toast.push({ tone: 'success', title: r.summary, text: r.data.url });
      await qc.invalidateQueries({ queryKey: ['form', formId] });
      void qc.invalidateQueries({ queryKey: ['forms', campaignId] });
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht veröffentlicht', text: errorMessage(err) });
    } finally {
      setPublishing(false);
    }
  };

  const api: EditorApi = { def: snap.def, name: snap.name, type: snap.type, issues, detail, campaignId, selected: sel, select: setSelected, commit, update, flush, reload, canEdit };
  const live = detail.live;
  const changedSinceLive = Boolean(live) && (live!.draftChanged || editVersion.current > 0);
  const stepId = snap.def.steps[sel]?.id ?? null;

  return (
    <div className="page fb">
      <nav className="breadcrumb" aria-label="Brotkrumen">
        <Link to="/campaigns">Kampagnen</Link>
        <ChevronRight size={16} aria-hidden />
        <Link to={`/campaigns/${campaignId}/ads`}>{detail.campaign?.name ?? 'Kampagne'}</Link>
        <ChevronRight size={16} aria-hidden />
        <span aria-current="page">Leadformular- & Quiz-Builder</span>
      </nav>

      <header className="fb-head">
        <div className="fb-head__title">
          <span className="icon-tile" aria-hidden>
            <ListChecks size={28} />
          </span>
          <div>
            <h1>Leadformular- & Quiz-Builder</h1>
            <p className="muted">
              {snap.name} · {FORM_TYPE_LABEL[snap.type]} ·{' '}
              {detail.form.status === 'ready' && live ? (
                <Badge tone="success" dot>
                  Live · Version {detail.form.latestVersionNo}
                </Badge>
              ) : detail.form.latestVersionNo ? (
                <Badge tone="neutral" dot>
                  Offline · zuletzt Version {detail.form.latestVersionNo}
                </Badge>
              ) : (
                <Badge tone="neutral" dot>
                  Entwurf
                </Badge>
              )}
            </p>
          </div>
        </div>
        <KpiStrip detail={detail} onPerformance={() => navigate(`${base}/performance`)} />
      </header>

      <nav className="fb-tabs" aria-label="Bereiche des Formulars">
        {TABS.map((t) => (
          <Link key={t.key} to={t.key === 'builder' ? base : `${base}/${t.key}`} className="fb-tab" aria-current={tab === t.key ? 'page' : undefined}>
            {t.icon} {t.label}
          </Link>
        ))}
      </nav>

      {save === 'conflict' ? (
        <Notice tone="warning" title="Das Formular wurde zwischenzeitlich an anderer Stelle geändert">
          Zum Beispiel durch Growth AI oder eine andere Person. Lade den aktuellen Stand, um weiterzuarbeiten – deine letzten Änderungen hier wurden nicht gespeichert.{' '}
          <button type="button" className="link-btn" onClick={reload}>
            Aktuellen Stand laden
          </button>
        </Notice>
      ) : null}
      {!canEdit ? <Notice tone="info">Du kannst dieses Formular ansehen, aber nicht bearbeiten (Rolle ohne Bearbeitungsrecht).</Notice> : null}

      <div className={tab === 'builder' || tab === 'logic' || tab === 'design' ? 'fb-layout' : 'fb-layout fb-layout--wide'}>
        <div className="fb-main">
          {tab === 'builder' ? <BuilderTab api={api} undo={undo} redo={redo} canUndo={past.current.length > 0} canRedo={future.current.length > 0} /> : null}
          {tab === 'logic' ? <LogicTab api={api} /> : null}
          {tab === 'design' ? <DesignTab api={api} /> : null}
          {tab === 'settings' ? <FormSettingsTab api={api} /> : null}
          {tab === 'templates' ? <TemplatesTab api={api} /> : null}
          {tab === 'performance' ? <PerformanceView detail={detail} def={snap.def} /> : null}
        </div>
        {tab === 'builder' || tab === 'logic' || tab === 'design' ? <FormPreview formId={formId} def={snap.def} stepId={stepId} title={FORM_TYPE_LABEL[snap.type].replace(/ \(.*\)$/, '')} /> : null}
      </div>

      <div className="fb-savebar" role="region" aria-label="Speichern und Veröffentlichen">
        <div className="fb-savebar__issues">
          {blockers.length ? (
            <span className="fb-issue fb-issue--blocker">
              <AlertTriangle size={16} aria-hidden /> {blockers.length} {blockers.length === 1 ? 'offener Punkt' : 'offene Punkte'}
              <span className="fb-hide-sm">: {blockers[0]!.message}</span>
            </span>
          ) : (
            <span className="fb-issue fb-issue--ok">
              <CheckCircle2 size={16} aria-hidden /> Bereit<span className="fb-hide-sm"> zur Veröffentlichung{issues.length ? ` · ${issues.length} Hinweis${issues.length === 1 ? '' : 'e'}` : ''}</span>
            </span>
          )}
        </div>
        <div className="row fb-savebar__actions" style={{ gap: 10 }}>
          <SaveStatus state={save} onRetry={() => void flush()} />
          {live ? (
            <a className="btn btn--outline btn--sm fb-hide-sm" href={live.url} target="_blank" rel="noopener noreferrer">
              <Eye size={14} aria-hidden /> Live ansehen
            </a>
          ) : null}
          {canPublish ? (
            <Button variant="primary" size="sm" icon={<Rocket size={14} />} loading={publishing} disabled={blockers.length > 0 || save === 'conflict'} onClick={() => void publish()} title={blockers.length ? 'Erst die markierten Punkte beheben' : undefined}>
              <span className="fb-hide-sm">{live ? (changedSinceLive ? 'Änderungen veröffentlichen' : 'Erneut veröffentlichen') : 'Veröffentlichen'}</span>
              <span className="fb-show-sm">Veröffentlichen</span>
            </Button>
          ) : null}
        </div>
      </div>
      {live ? (
        <p className="muted small" style={{ marginTop: 8 }}>
          Live seit {formatDateTimeDe(live.since)}. Änderungen am Entwurf werden erst mit der nächsten Veröffentlichung sichtbar.
        </p>
      ) : null}
    </div>
  );
}

function SaveStatus({ state, onRetry }: { state: 'saved' | 'pending' | 'saving' | 'error' | 'conflict'; onRetry: () => void }) {
  if (state === 'saved')
    return (
      <span className="fb-saved" role="status">
        <CheckCircle2 size={16} aria-hidden /> <span className="fb-hide-sm">Änderungen </span>gespeichert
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
  if (state === 'conflict') return <span className="save-status" role="status">Nicht gespeichert (Konflikt)</span>;
  return (
    <span className="save-status" role="status">
      <span className="spinner" aria-hidden /> {state === 'saving' ? 'Speichert …' : 'Ungespeicherte Änderungen'}
    </span>
  );
}

/** F09: nur messbare Daten (eigenes Tracking, Testsitzungen ausgeschlossen); vor der Veröffentlichung keine Werte. */
function KpiStrip({ detail, onPerformance }: { detail: FormDetail; onPerformance: () => void }) {
  const s = detail.stats;
  const measured = detail.form.latestVersionNo > 0;
  const rate = measured && s.views > 0 ? `${((s.submits / s.views) * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '–';
  const items = [
    { icon: <Users size={22} aria-hidden />, value: measured ? s.views.toLocaleString('de-DE') : '–', label: 'Formular-Aufrufe' },
    { icon: <Filter size={22} aria-hidden />, value: measured ? s.submits.toLocaleString('de-DE') : '–', label: 'Abgeschlossene Formulare' },
    { icon: <Gauge size={22} aria-hidden />, value: rate, label: 'Abschlussrate' },
    { icon: <UserCheck size={22} aria-hidden />, value: measured ? s.qualified.toLocaleString('de-DE') : '–', label: 'Qualifizierte Leads' },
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
      {!measured ? <span className="muted small fb-kpis__hint">Kennzahlen entstehen nach der Veröffentlichung (letzte {s.periodDays} Tage, ohne Testsitzungen).</span> : null}
    </div>
  );
}
