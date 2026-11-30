/**
 * Superadmin: Zugang neuer Kunden (Vorgabe OKUN). Selbst registrierte Unternehmen warten auf Freischaltung, bis ein
 * Tarif gebucht ist (automatisch) oder nach einer Demo (hier). Demo-Termin festhalten, Demo abschließen, freischalten –
 * jeweils protokolliert.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { CalendarClock, CheckCircle2, KeyRound, Presentation, XCircle } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { errorMessage } from '../../app/api';
import { Badge, Button, EmptyState, ErrorState, Field, Input, Modal, Skeleton, Textarea } from '../../components/ui';
import { hasRole, useStaff } from './AdminApp';
import { PageHead, useAdmin, useAdminPost } from './AdminPages';

export interface DemoRequestView {
  id: string;
  status: 'requested' | 'scheduled' | 'completed' | 'cancelled';
  contactName: string;
  phone: string | null;
  preferredTimes: string;
  message: string;
  scheduledFor: string | null;
  staffNote: string;
  requestedAt?: string;
  createdAt?: string;
}

interface QueueItem {
  tenantId: string;
  name: string;
  registeredAt: string;
  demo: DemoRequestView | null;
}

const DEMO_LABEL: Record<DemoRequestView['status'], [string, 'info' | 'success' | 'neutral' | 'warning']> = {
  requested: ['Demo angefragt', 'info'],
  scheduled: ['Termin vereinbart', 'success'],
  completed: ['Demo durchgeführt', 'neutral'],
  cancelled: ['Demo abgesagt', 'warning'],
};

/** Liste aller Unternehmen ohne Freischaltung mit Demo-Status */
export function AdminAccessPage() {
  const q = useAdmin<{ items: QueueItem[] }>(['access-queue'], '/api/admin/access');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<KeyRound size={28} />} title="Freischaltungen" subtitle="Neue Kunden erhalten Zugang nach gebuchtem Tarif (automatisch) oder nach einer Demo (hier freischalten)." />
      {q.isLoading ? <Skeleton height={200} /> : q.isError ? <ErrorState message={errorMessage(q.error)} /> : !q.data?.items.length ? <EmptyState title="Keine offenen Freischaltungen" text="Alle registrierten Unternehmen haben Zugang." /> : null}
      {q.data?.items.map((i) => (
        <section key={i.tenantId} className="card">
          <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="card__title" style={{ margin: 0 }}>
              <Link to={`/admin/tenants/${i.tenantId}`}>{i.name}</Link>
            </h2>
            <span className="muted small">registriert {formatDateTimeDe(i.registeredAt)}</span>
          </div>
          <AccessControls tenantId={i.tenantId} demo={i.demo} />
        </section>
      ))}
    </div>
  );
}

/** Zugangsstatus und Demo im Kundendetail */
export function TenantAccessCard({ tenantId, access, grantedAt, grantedVia, demo }: { tenantId: string; access: 'granted' | 'pending'; grantedAt: string | null; grantedVia: string | null; demo: DemoRequestView | null }) {
  return (
    <section className="card">
      <h2 className="card__title">
        <KeyRound size={18} aria-hidden /> Produktzugang
      </h2>
      {access === 'granted' ? (
        <p className="small">
          <Badge tone="success">Freigeschaltet</Badge> {grantedAt ? `am ${formatDateTimeDe(grantedAt)}` : ''}
          {grantedVia ? ` · ${grantedVia === 'subscription' ? 'durch Tarifbuchung' : grantedVia === 'demo' ? 'nach Demo' : 'durch OKUN'}` : ''}
        </p>
      ) : (
        <AccessControls tenantId={tenantId} demo={demo} />
      )}
    </section>
  );
}

function AccessControls({ tenantId, demo }: { tenantId: string; demo: DemoRequestView | null }) {
  const staff = useStaff();
  const can = hasRole(staff, 'management', 'support');
  const inv = [['access-queue'], ['tenant', tenantId], ['tenants']];
  const grant = useAdminPost<{ via: 'demo' | 'staff'; reason: string }>(`/api/admin/tenants/${tenantId}/access`, inv, 'Zugang freigeschaltet');
  const update = useAdminPost<{ status: string; scheduledFor?: string | null; staffNote?: string }>(demo ? `/api/admin/demo-requests/${demo.id}` : '/api/admin/demo-requests/none', inv, 'Demo aktualisiert');
  const [grantOpen, setGrantOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [when, setWhen] = useState('');
  const [note, setNote] = useState(demo?.staffNote ?? '');
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="small" style={{ margin: 0 }}>
        <Badge tone="warning">Zugang ausstehend</Badge>{' '}
        {demo ? <Badge tone={DEMO_LABEL[demo.status][1]}>{DEMO_LABEL[demo.status][0]}</Badge> : <span className="muted">Noch keine Demo angefragt und kein Tarif gebucht.</span>}
      </p>
      {demo ? (
        <dl className="dl small">
          <dt>Ansprechpartner:in</dt>
          <dd>{demo.contactName}</dd>
          <dt>Telefon</dt>
          <dd>{demo.phone ?? '–'}</dd>
          <dt>Wunschzeiten</dt>
          <dd>{demo.preferredTimes || '–'}</dd>
          {demo.message ? (
            <>
              <dt>Nachricht</dt>
              <dd>{demo.message}</dd>
            </>
          ) : null}
          <dt>Termin</dt>
          <dd>{demo.scheduledFor ? formatDateTimeDe(demo.scheduledFor) : 'noch nicht vereinbart'}</dd>
          {demo.staffNote ? (
            <>
              <dt>Notiz</dt>
              <dd>{demo.staffNote}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {can ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {demo && (demo.status === 'requested' || demo.status === 'scheduled') ? (
            <>
              <Button size="sm" icon={<CalendarClock size={14} />} onClick={() => setScheduleOpen(true)}>
                Termin festhalten
              </Button>
              <Button size="sm" icon={<Presentation size={14} />} loading={update.isPending} onClick={() => update.mutate({ status: 'completed' })}>
                Demo durchgeführt
              </Button>
              <Button size="sm" variant="ghost" icon={<XCircle size={14} />} loading={update.isPending} onClick={() => update.mutate({ status: 'cancelled' })}>
                Absagen
              </Button>
            </>
          ) : null}
          <Button size="sm" variant="primary" icon={<CheckCircle2 size={14} />} onClick={() => setGrantOpen(true)}>
            Zugang freischalten
          </Button>
        </div>
      ) : (
        <p className="muted small">Freischalten dürfen Management und Support.</p>
      )}
      <Modal
        open={grantOpen}
        onClose={() => setGrantOpen(false)}
        title="Zugang freischalten"
        footer={
          <>
            <Button onClick={() => setGrantOpen(false)}>Abbrechen</Button>
            <Button variant="primary" disabled={reason.trim().length < 5} loading={grant.isPending} onClick={() => grant.mutate({ via: demo ? 'demo' : 'staff', reason }, { onSuccess: () => setGrantOpen(false) })}>
              Freischalten
            </Button>
          </>
        }
      >
        <p className="small">Der Kunde erhält sofort Zugang zum Kundenbereich und wird benachrichtigt. Ein Tarif wird dadurch nicht gebucht.</p>
        <Field label="Begründung (wird protokolliert)">{(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={demo ? 'z. B. Demo am … durchgeführt, Kunde startet' : 'z. B. Pilotkunde laut Absprache'} />}</Field>
      </Modal>
      <Modal
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        title="Demo-Termin festhalten"
        footer={
          <>
            <Button onClick={() => setScheduleOpen(false)}>Abbrechen</Button>
            <Button variant="primary" disabled={!when} loading={update.isPending} onClick={() => update.mutate({ status: 'scheduled', scheduledFor: new Date(when).toISOString(), staffNote: note }, { onSuccess: () => setScheduleOpen(false) })}>
              Speichern
            </Button>
          </>
        }
      >
        <p className="small">Der Kunde sieht den Termin auf seiner Zugangsseite und wird benachrichtigt.</p>
        <Field label="Termin">{(p) => <Input {...p} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />}</Field>
        <Field label="Interne Notiz (optional)">{(p) => <Textarea {...p} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </Modal>
    </div>
  );
}
