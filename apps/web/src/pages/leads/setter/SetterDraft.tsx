/**
 * Gemeinsamer Setter-Entwurfseditor (WA06, WA32): Auswahl Standard/Kampagne, Autosave mit Revisionsschutz,
 * Freigabestatus und offene Punkte. Änderungen wirken erst nach Freigabe einer Version.
 */
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDot, RotateCcw } from 'lucide-react';
import { roleHas, SETTER_CONFIG_STATUS_LABEL, type SetterDefinition } from '@okun/shared';
import { apiGet, runAction } from '../../../app/api';
import { useSession } from '../../../app/session';
import { useDraftEditor } from '../../../app/useDraftEditor';
import { Badge, Button, Notice, Select, Skeleton, Toggle } from '../../../components/ui';
import type { ConfigDetail, SetterOverview } from './types';

export function useCanManageSetter() {
  const { role } = useSession();
  return Boolean(role && roleHas(role, 'setter:manage'));
}

export function ConfigPicker({ overview, value, onChange }: { overview: SetterOverview; value: string | null; onChange: (id: string) => void }) {
  if (overview.configs.length <= 1) return null;
  return (
    <label className="row small" style={{ gap: 8 }}>
      <span className="muted">Konfiguration</span>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label="Setter-Konfiguration wählen">
        {overview.configs.map((c) => (
          <option key={c.id} value={c.id}>
            {c.campaignId ? `Kampagne: ${c.campaignName ?? 'ohne Namen'}` : 'Unternehmensweiter Standard'} · {SETTER_CONFIG_STATUS_LABEL[c.status]}
          </option>
        ))}
      </Select>
    </label>
  );
}

export interface DraftApi {
  def: SetterDefinition;
  update: (fn: (d: SetterDefinition) => SetterDefinition, coalesceKey?: string) => void;
  canEdit: boolean;
  detail: ConfigDetail;
}

function SaveLine({ state, onRetry }: { state: string; onRetry: () => void }) {
  if (state === 'saved')
    return (
      <span className="fb-saved" role="status">
        <CheckCircle2 size={16} aria-hidden /> Entwurf gespeichert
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
  if (state === 'conflict') return <span className="save-status">Konflikt – bitte Seite neu laden</span>;
  return (
    <span className="save-status" role="status">
      <span className="spinner" aria-hidden /> {state === 'saving' ? 'Speichert …' : 'Ungespeicherte Änderungen'}
    </span>
  );
}

/** Lädt eine Konfiguration und stellt den Entwurf zum Bearbeiten bereit. */
export function SetterDraft({ configId, epoch = 0, children }: { configId: string; epoch?: number; children: (api: DraftApi) => ReactNode }) {
  const q = useQuery({
    queryKey: ['setter-config', configId],
    queryFn: () => apiGet<ConfigDetail>(`/api/setter/configs/${configId}`),
  });
  if (q.isLoading || !q.data) return <Skeleton height={320} />;
  // Neu einhängen nur bei anderer Konfiguration oder nach serverseitigem Austausch des Entwurfs (Zurücksetzen)
  return (
    <DraftInner key={`${configId}:${epoch}`} detail={q.data}>
      {children}
    </DraftInner>
  );
}

function DraftInner({ detail, children }: { detail: ConfigDetail; children: (api: DraftApi) => ReactNode }) {
  const qc = useQueryClient();
  const canEdit = useCanManageSetter();
  const editor = useDraftEditor<SetterDefinition>({
    key: `setter-${detail.config.id}`,
    initial: detail.config.draft,
    initialRevision: detail.config.revision,
    canEdit,
    save: async (snap, expectedRevision) => {
      const r = await runAction<{ revision: number }>('setter.saveDraft', {
        campaignId: detail.config.campaignId,
        definition: snap,
        expectedRevision,
      });
      return r.data.revision;
    },
    onSaved: () => {
      void qc.invalidateQueries({
        queryKey: ['setter-config', detail.config.id],
        refetchType: 'none',
      });
      void qc.invalidateQueries({ queryKey: ['setter-overview'] });
    },
  });
  const update = (fn: (d: SetterDefinition) => SetterDefinition, coalesceKey?: string) => editor.update((cur) => fn(structuredClone(cur)), coalesceKey);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="setter-draftbar">
        <span className="row" style={{ gap: 8 }}>
          <CircleDot size={16} aria-hidden className="accent" />
          <strong>{detail.config.campaignId ? 'Kampagnen-Setter' : 'Standard-Setter'}</strong>
          <Badge tone={detail.config.status === 'active' ? 'success' : detail.config.status === 'paused' ? 'warning' : 'neutral'}>{SETTER_CONFIG_STATUS_LABEL[detail.config.status]}</Badge>
          <span className="muted small">{detail.config.publishedVersionNo ? `Freigegeben: Version ${detail.config.publishedVersionNo}` : 'Noch keine Version freigegeben'}</span>
        </span>
        <span className="row" style={{ gap: 10 }}>
          {canEdit ? <SaveLine state={editor.save} onRetry={() => void editor.flush()} /> : <span className="muted small">Nur Leserechte</span>}
          {canEdit ? (
            <Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} disabled={!editor.canUndo} onClick={editor.undo}>
              Rückgängig
            </Button>
          ) : null}
        </span>
      </div>
      <Notice tone="info">Änderungen werden als Entwurf gespeichert und wirken erst, wenn du unter „Einstellungen“ eine neue Version freigibst. Teste den Entwurf vorher in der Simulation.</Notice>
      {children({ def: editor.snap, update, canEdit, detail })}
    </div>
  );
}

export function IssueList({ issues }: { issues: { level: 'error' | 'warning'; message: string }[] }) {
  const [open, setOpen] = useState(true);
  if (!issues.length)
    return (
      <p className="row small" style={{ gap: 6, color: 'var(--success)' }}>
        <CheckCircle2 size={16} aria-hidden /> Keine offenen Punkte – bereit zur Freigabe.
      </p>
    );
  return (
    <div className="setter-issues">
      <button type="button" className="link-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        {issues.filter((i) => i.level === 'error').length} Blocker, {issues.filter((i) => i.level === 'warning').length} Hinweise
      </button>
      {open ? (
        <ul>
          {issues.map((i, k) => (
            <li key={k} className={i.level === 'error' ? 'is-error' : 'is-warning'}>
              <AlertTriangle size={14} aria-hidden /> {i.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Schalter mit sichtbarer Beschriftung (Klick auf den Text schaltet ebenfalls). */
export function SwitchRow({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <div className={`setter-toggle ${disabled ? 'is-disabled' : ''}`}>
      <Toggle label={label} checked={checked} disabled={disabled} onChange={onChange} />
      <span className="setter-toggle__text" onClick={() => !disabled && onChange(!checked)} aria-hidden>
        {label}
        {hint ? <span className="muted small"> – {hint}</span> : null}
      </span>
    </div>
  );
}
