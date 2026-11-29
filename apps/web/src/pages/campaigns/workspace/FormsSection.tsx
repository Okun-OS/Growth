/**
 * OKUN-Webformulare der Kampagne (F08–F16): Liste mit Status und Kennzahlen, neues Formular anlegen,
 * Einstieg in den Builder. Native Plattformformulare bleiben im Anzeigenmanager (eigener Abschnitt).
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarCheck, CheckCircle2, GitBranch, ListChecks, Plus } from 'lucide-react';
import { FORM_TYPE_LABEL, formatDateTimeDe, type FormIssue, type FormType } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, Field, Input, Modal, Skeleton } from '../../../components/ui';
import type { WorkspaceData } from './types';

interface FormRow {
  id: string;
  name: string;
  type: FormType;
  status: 'draft' | 'publishing' | 'ready' | 'error' | 'archived';
  latestVersionNo: number;
  updatedAt: string;
  issues: FormIssue[];
  stats: { views: number; starts: number; submits: number; leads: number; qualified: number };
}

const TYPE_ICON: Record<FormType, React.ReactNode> = {
  contact: <ListChecks size={20} aria-hidden />,
  quiz: <GitBranch size={20} aria-hidden />,
  appointment: <CalendarCheck size={20} aria-hidden />,
};

export function FormsSection({ d, canEdit }: { d: WorkspaceData; canEdit: boolean }) {
  const id = d.campaign.id;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['forms', id], queryFn: () => apiGet<{ forms: FormRow[] }>(`/api/campaigns/${id}/forms`) });
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<FormType>('quiz');
  const [name, setName] = useState('');
  const create = useActionMutation<unknown, { formId: string }>('form.create', { invalidate: [['forms', id]], onSuccess: (r) => navigate(`/campaigns/${id}/forms/${r.data.formId}`) });
  const usedBy = (formId: string) => d.campaign.platforms.filter((p) => d.campaign.conversionPaths[p]?.path === 'okun_form' && (d.campaign.conversionPaths[p] as { ref?: string | null } | undefined)?.ref === formId);

  return (
    <Card>
      <div className="card__header">
        <div>
          <h2 className="card__title">Leadformulare & Quiz-Funnel</h2>
          <p className="muted small">Eigene OKUN-Webformulare mit Regeln, Scoring und eigenem Design – als Ziel deiner Anzeigen oder zum Einbetten.</p>
        </div>
        <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={!canEdit} onClick={() => setOpen(true)}>
          Neues Formular
        </Button>
      </div>
      {q.isLoading ? <Skeleton height={80} /> : null}
      {q.data && !q.data.forms.length ? <p className="muted">Noch keine Webformulare. Lege ein einstufiges Leadformular, einen mehrstufigen Quiz-Funnel oder ein Terminformular an.</p> : null}
      <div className="grid grid--2">
        {q.data?.forms.map((f) => {
          const blockers = f.issues.filter((i) => i.severity === 'blocker');
          const platforms = usedBy(f.id);
          return (
            <Link key={f.id} to={`/campaigns/${id}/forms/${f.id}`} className="card card--interactive fb-card">
              <div className="row row--between" style={{ gap: 10 }}>
                <span className="row" style={{ gap: 10 }}>
                  <span className="icon-tile icon-tile--sm">{TYPE_ICON[f.type]}</span>
                  <strong>{f.name}</strong>
                </span>
                {f.status === 'ready' ? (
                  <Badge tone="success" dot>
                    Live · v{f.latestVersionNo}
                  </Badge>
                ) : (
                  <Badge tone="neutral" dot>
                    {f.latestVersionNo ? 'Offline' : 'Entwurf'}
                  </Badge>
                )}
              </div>
              <span className="muted small">
                {FORM_TYPE_LABEL[f.type]} · geändert {formatDateTimeDe(f.updatedAt)}
                {platforms.length ? ` · Ziel für ${platforms.map((p) => (p === 'meta' ? 'Meta' : 'Google')).join(' & ')}` : ''}
              </span>
              {f.latestVersionNo ? (
                <span className="small">
                  {f.stats.views.toLocaleString('de-DE')} Aufrufe · {f.stats.submits.toLocaleString('de-DE')} Abschlüsse · {f.stats.qualified.toLocaleString('de-DE')} qualifiziert
                </span>
              ) : null}
              {blockers.length ? (
                <span className="small" style={{ color: 'var(--warning)' }}>
                  <AlertTriangle size={14} aria-hidden /> {blockers.length} offene Punkte: {blockers[0]!.message}
                </span>
              ) : (
                <span className="small" style={{ color: '#4ade80' }}>
                  <CheckCircle2 size={14} aria-hidden /> Bereit zur Veröffentlichung
                </span>
              )}
            </Link>
          );
        })}
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Neues Formular"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate({ campaignId: id, type, name: name.trim() })}>
              Anlegen und bearbeiten
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 14 }}>
          <div className="fb-types" role="radiogroup" aria-label="Formulartyp">
            {(['contact', 'quiz', 'appointment'] as FormType[]).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={type === t} className="fb-type" onClick={() => setType(t)}>
                {TYPE_ICON[t]}
                <span className="fb-type__title">{FORM_TYPE_LABEL[t].replace(/ \(.*\)$/, '')}</span>
                <span className="fb-type__sub">{FORM_TYPE_LABEL[t].match(/\((.*)\)/)?.[1]}</span>
              </button>
            ))}
          </div>
          <Field label="Name (intern)" hint="Zum Beispiel „Potenzial-Check Mittelstand“.">
            {(p) => <Input {...p} value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} />}
          </Field>
        </div>
      </Modal>
    </Card>
  );
}
