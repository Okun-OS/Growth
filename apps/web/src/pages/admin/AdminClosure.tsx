/**
 * Kontoschließung im Superadmin (SA39): offene Anträge, Voraussetzungen, kommerzielle Hinweise und die Entscheidung
 * (ausführen, nicht ausführen, wieder aktivieren). Ausführen und Wiederaktivieren nur durch die Geschäftsführung.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { DoorClosed, RotateCcw, XCircle } from 'lucide-react';
import { CLOSURE_REASON_LABEL, CLOSURE_STATUS_LABEL, formatDateTimeDe, type ClosureReason, type ClosureStatus } from '@okun/shared';
import { errorMessage } from '../../app/api';
import { Badge, Button, ErrorState, Field, Input, Modal, Notice, Skeleton, Textarea } from '../../components/ui';
import { eur, hasRole, useStaff } from './AdminApp';
import { useAdmin, useAdminPost } from './AdminPages';

interface ClosureRow {
  id: string;
  status: ClosureStatus;
  reason: ClosureReason;
  comment: string;
  requestedAt: string;
  requestedBy: string | null;
  decidedAt: string | null;
  decisionNote: string;
  closedAt: string | null;
  purgeAfter: string | null;
  purgedAt: string | null;
  result: { stopped?: Record<string, number>; purged?: Record<string, number>; retained?: Record<string, number>; manualFollowUps?: { system: string; detail: string }[]; error?: string };
}

interface ClosureDetail {
  tenant: { id: string; name: string; status: string };
  open: ClosureRow | null;
  history: ClosureRow[];
  blockers: { key: string; label: string }[];
  commercial: { unbilledLeads: number; unbilledCents: number; openInvoices: number; openInvoiceCents: number } | null;
  graceDays: number;
}

const STATUS_TONE: Record<ClosureStatus, 'warning' | 'neutral' | 'error' | 'success' | 'info'> = { requested: 'warning', withdrawn: 'neutral', declined: 'neutral', closed: 'error', reverted: 'success', purged: 'neutral' };
const sum = (r?: Record<string, number>) => Object.values(r ?? {}).reduce((a, b) => a + b, 0);

export function TenantClosureCard({ tenantId }: { tenantId: string }) {
  const staff = useStaff();
  const q = useAdmin<ClosureDetail>(['closure', tenantId], `/api/admin/tenants/${tenantId}/closure`);
  const [mode, setMode] = useState<'execute' | 'decline' | 'revert' | null>(null);
  const [note, setNote] = useState('');
  const [confirmName, setConfirmName] = useState('');
  const inv = [['closure', tenantId], ['tenant', tenantId], ['tenants'], ['closures']];
  const execute = useAdminPost<{ note: string; confirmName: string }>(`/api/admin/tenants/${tenantId}/closure/execute`, inv, 'Konto geschlossen – Löschung terminiert');
  const decline = useAdminPost<{ note: string }>(`/api/admin/tenants/${tenantId}/closure/decline`, inv, 'Antrag nicht ausgeführt – Begründung ist für den Kunden sichtbar');
  const revert = useAdminPost<{ note: string }>(`/api/admin/tenants/${tenantId}/closure/revert`, inv, 'Konto wieder aktiviert');
  if (q.isLoading) return <Skeleton height={120} />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d.history.length) return null;
  const o = d.open;
  const close = () => {
    setMode(null);
    setNote('');
    setConfirmName('');
  };
  const pending = execute.isPending || decline.isPending || revert.isPending;
  const submit = () => {
    const done = { onSuccess: close };
    if (mode === 'execute') execute.mutate({ note, confirmName }, done);
    else if (mode === 'decline') decline.mutate({ note }, done);
    else if (mode === 'revert') revert.mutate({ note }, done);
  };

  return (
    <section className="card" aria-labelledby="closure-title">
      <h2 className="card__title" id="closure-title">
        <DoorClosed size={20} aria-hidden /> Kontoschließung
      </h2>
      {o?.status === 'requested' ? (
        <div className="stack" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>
            <Badge tone="warning" dot>
              Antrag offen
            </Badge>{' '}
            seit {formatDateTimeDe(o.requestedAt)} von {o.requestedBy ?? 'Inhaber:in'} – {CLOSURE_REASON_LABEL[o.reason]}
          </p>
          {o.comment ? <blockquote className="closure-quote">{o.comment}</blockquote> : null}
          {d.blockers.length ? (
            <Notice tone="warning" title="Ausführung noch nicht möglich">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {d.blockers.map((b) => (
                  <li key={b.key}>{b.label}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {d.commercial ? (
            <p className="small muted" style={{ margin: 0 }}>
              Kommerziell zu klären (keine automatische Regel): {d.commercial.unbilledLeads} noch nicht abgerechnete Lead(s) ({eur(d.commercial.unbilledCents)}), {d.commercial.openInvoices} offene Rechnung(en) ({eur(d.commercial.openInvoiceCents)}). Vertragslaufzeit und Kündigungsfrist prüfen.
            </p>
          ) : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {hasRole(staff, 'management') ? (
              <Button size="sm" variant="danger" icon={<DoorClosed size={14} />} disabled={d.blockers.length > 0} onClick={() => setMode('execute')}>
                Schließung ausführen
              </Button>
            ) : null}
            {hasRole(staff, 'management', 'finance', 'support') ? (
              <Button size="sm" icon={<XCircle size={14} />} onClick={() => setMode('decline')}>
                Nicht ausführen
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {o?.status === 'closed' ? (
        <div className="stack" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>
            <Badge tone="error" dot>
              Geschlossen
            </Badge>{' '}
            am {o.closedAt ? formatDateTimeDe(o.closedAt) : '–'} · endgültige Löschung ab {o.purgeAfter ? formatDateTimeDe(o.purgeAfter) : '–'}
          </p>
          {o.result.error ? <Notice tone="error">{o.result.error}</Notice> : null}
          {o.result.manualFollowUps?.length ? (
            <Notice tone="info" title="Manuelle Nacharbeit">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {o.result.manualFollowUps.map((f) => (
                  <li key={f.system}>
                    <strong>{f.system}:</strong> {f.detail}
                  </li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {hasRole(staff, 'management') ? (
            <div>
              <Button size="sm" icon={<RotateCcw size={14} />} onClick={() => setMode('revert')}>
                Wieder aktivieren
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <ul className="list small" style={{ marginTop: o ? 12 : 0 }}>
        {d.history
          .filter((h) => h.id !== o?.id)
          .map((h) => (
            <li key={h.id} className="list__item">
              <Badge tone={STATUS_TONE[h.status]}>{CLOSURE_STATUS_LABEL[h.status]}</Badge> Antrag vom {formatDateTimeDe(h.requestedAt)} ({CLOSURE_REASON_LABEL[h.reason]})
              {h.decisionNote ? <span className="muted"> – {h.decisionNote}</span> : null}
              {h.status === 'purged' ? (
                <span className="muted" style={{ display: 'block' }}>
                  Gelöscht am {h.purgedAt ? formatDateTimeDe(h.purgedAt) : '–'}: {sum(h.result.purged)} Datensätze/Dateien; aufbewahrt: {sum(h.result.retained)} Nachweise (Rechnungen, Abrechnung, Audit)
                </span>
              ) : null}
            </li>
          ))}
      </ul>
      <Modal
        open={mode !== null}
        onClose={close}
        title={mode === 'execute' ? 'Schließung ausführen?' : mode === 'decline' ? 'Antrag nicht ausführen?' : 'Konto wieder aktivieren?'}
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Abbrechen
            </Button>
            <Button variant={mode === 'execute' ? 'danger' : 'primary'} loading={pending} disabled={note.trim().length < 5 || (mode === 'execute' && !confirmName.trim())} onClick={submit}>
              {mode === 'execute' ? 'Konto schließen' : mode === 'decline' ? 'Nicht ausführen' : 'Wieder aktivieren'}
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          {mode === 'execute' ? (
            <Notice tone="warning">
              Der Kunde verliert sofort den Zugriff. Verbindungen werden getrennt und Zugangsdaten entfernt, API-Schlüssel widerrufen, Webhooks und Setter angehalten, Hintergrundjobs pausiert. Nach {d.graceDays} Tagen werden alle Daten endgültig gelöscht; Rechnungen, Abrechnungsnachweise (anonymisiert), Verträge und Audit-Log bleiben erhalten.
            </Notice>
          ) : mode === 'decline' ? (
            <Notice tone="info">Die Begründung wird dem Kunden in den Datenschutz-Einstellungen angezeigt.</Notice>
          ) : (
            <Notice tone="info">Das Konto wird wieder freigeschaltet. Integrationen und API-Schlüssel müssen neu verbunden bzw. erstellt werden.</Notice>
          )}
          <Field label="Begründung (Audit-Log)">{(fp) => <Textarea {...fp} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          {mode === 'execute' ? <Field label={`Zur Bestätigung den Kundennamen „${d.tenant.name}“ eingeben`}>{(fp) => <Input {...fp} autoComplete="off" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />}</Field> : null}
        </div>
      </Modal>
    </section>
  );
}

/** Offene Anträge und geplante Löschungen über alle Kunden (Kundenliste). */
export function ClosureQueueNotice() {
  const q = useAdmin<{ id: string; tenantId: string; tenantName: string; status: ClosureStatus; requestedAt: string; purgeAfter: string | null }[]>(['closures'], '/api/admin/closures');
  if (!q.data?.length) return null;
  const requested = q.data.filter((c) => c.status === 'requested');
  const closed = q.data.filter((c) => c.status === 'closed');
  return (
    <Notice tone={requested.length ? 'warning' : 'info'} title={`${requested.length} offene(r) Schließungsantrag/-anträge · ${closed.length} geplante Löschung(en)`}>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {q.data.map((c) => (
          <li key={c.id}>
            <Link to={`/admin/tenants/${c.tenantId}`}>{c.tenantName}</Link> – {c.status === 'requested' ? `beantragt am ${formatDateTimeDe(c.requestedAt)}` : `Löschung ab ${c.purgeAfter ? formatDateTimeDe(c.purgeAfter) : '–'}`}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
