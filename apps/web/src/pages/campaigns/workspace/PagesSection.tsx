/**
 * Landingpages der Kampagne (L08, L16): Liste mit Status, Adresse und Kennzahlen; neue Seite anlegen
 * (Typ wählen) und im Builder öffnen. Mehrere Seiten pro Kampagne möglich.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarCheck, CheckCircle2, LayoutTemplate, Plus, Sparkles } from 'lucide-react';
import { PAGE_TYPE_LABEL, formatDateTimeDe, type PageIssue, type PageType } from '@okun/shared';
import { apiGet } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Card, Field, Input, Modal, Skeleton } from '../../../components/ui';
import type { WorkspaceData } from './types';

interface PageRow {
  id: string;
  name: string;
  pageType: PageType;
  status: 'draft' | 'published' | 'unpublished' | 'archived';
  slug: string;
  url: string;
  latestVersionNo: number;
  updatedAt: string;
  issues: PageIssue[];
  stats: { views: number; ctaClicks: number; leads: number; qualified: number };
}

const TYPE_ICON: Record<PageType, React.ReactNode> = {
  landing: <LayoutTemplate size={20} aria-hidden />,
  quiz: <Sparkles size={20} aria-hidden />,
  appointment: <CalendarCheck size={20} aria-hidden />,
  thank_you: <CheckCircle2 size={20} aria-hidden />,
};

export function PagesSection({ d, canEdit }: { d: WorkspaceData; canEdit: boolean }) {
  const id = d.campaign.id;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['pages', id], queryFn: () => apiGet<{ pages: PageRow[] }>(`/api/campaigns/${id}/pages`) });
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<PageType>('landing');
  const [name, setName] = useState('');
  const create = useActionMutation<unknown, { pageId: string }>('page.create', { invalidate: [['pages', id]], onSuccess: (r) => navigate(`/campaigns/${id}/pages/${r.data.pageId}`) });

  return (
    <Card>
      <div className="card__header">
        <div>
          <h2 className="card__title">Landingpages</h2>
          <p className="muted small">Kampagnenseiten mit eingebettetem Formular – stabile Adresse, Versionen, KI-Entwurf.</p>
        </div>
        <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={!canEdit} onClick={() => setOpen(true)}>
          Neue Seite
        </Button>
      </div>
      {q.isLoading ? <Skeleton height={80} /> : null}
      {q.data && !q.data.pages.length ? <p className="muted">Noch keine Landingpages. Lege eine Seite an und lass Growth AI einen Entwurf aus der Strategie erstellen.</p> : null}
      <div className="grid grid--2">
        {q.data?.pages.map((p) => {
          const blockers = p.issues.filter((i) => i.severity === 'blocker');
          return (
            <Link key={p.id} to={`/campaigns/${id}/pages/${p.id}`} className="card card--interactive fb-card">
              <div className="row row--between" style={{ gap: 10 }}>
                <span className="row" style={{ gap: 10 }}>
                  <span className="icon-tile icon-tile--sm">{TYPE_ICON[p.pageType]}</span>
                  <strong>{p.name}</strong>
                </span>
                {p.status === 'published' ? (
                  <Badge tone="success" dot>
                    Online
                  </Badge>
                ) : (
                  <Badge tone="neutral" dot>
                    {p.status === 'unpublished' ? 'Offline' : 'Entwurf'}
                  </Badge>
                )}
              </div>
              <span className="muted small">
                {PAGE_TYPE_LABEL[p.pageType]} · /{p.slug} · geändert {formatDateTimeDe(p.updatedAt)}
              </span>
              {p.latestVersionNo ? (
                <span className="small">
                  {p.stats.views.toLocaleString('de-DE')} Aufrufe · {p.stats.leads.toLocaleString('de-DE')} Leads · {p.stats.qualified.toLocaleString('de-DE')} qualifiziert
                </span>
              ) : null}
              {blockers.length ? (
                <span className="small" style={{ color: 'var(--warning)' }}>
                  <AlertTriangle size={14} aria-hidden /> {blockers.length} offene Punkte: {blockers[0]!.message}
                </span>
              ) : (
                <span className="small" style={{ color: '#4ade80' }}>
                  <CheckCircle2 size={14} aria-hidden /> Startprüfung bestanden
                </span>
              )}
            </Link>
          );
        })}
      </div>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Neue Seite"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate({ campaignId: id, pageType: type, name: name.trim() })}>
              Anlegen und bearbeiten
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 14 }}>
          <div className="fb-types pb-types" role="radiogroup" aria-label="Seitentyp">
            {(Object.keys(PAGE_TYPE_LABEL) as PageType[]).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={type === t} className="fb-type" onClick={() => setType(t)}>
                {TYPE_ICON[t]}
                <span className="fb-type__title">{PAGE_TYPE_LABEL[t].replace(/ \(.*\)$/, '')}</span>
                <span className="fb-type__sub">{PAGE_TYPE_LABEL[t].match(/\((.*)\)/)?.[1]}</span>
              </button>
            ))}
          </div>
          <Field label="Name" hint="Aus dem Namen entsteht die Adresse, z. B. „Beratung Mittelstand“ → /beratung-mittelstand.">
            {(p) => <Input {...p} value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} />}
          </Field>
        </div>
      </Modal>
    </Card>
  );
}
