/**
 * Kontoschließung (SA39): Inhaber:innen beantragen die Schließung bei OKUN oder ziehen den Antrag zurück.
 * Ausgeführt wird sie von OKUN, weil Vertrags- und Kündigungsbedingungen individuell zu prüfen sind.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DoorClosed } from 'lucide-react';
import { CLOSURE_REASONS, CLOSURE_REASON_LABEL, formatDateTimeDe, type ClosureReason } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Button, Card, ErrorState, Field, Input, Modal, Notice, Skeleton, Textarea } from '../../components/ui';

interface ClosureInfo {
  current: { id: string; status: 'requested'; reason: ClosureReason; comment: string; requestedAt: string; requestedBy: string | null } | null;
  lastDeclined: { requestedAt: string; decidedAt: string | null; decisionNote: string } | null;
  blockers: { key: string; label: string; count: number }[];
  graceDays: number;
}

export function AccountClosureCard() {
  const { role, tenantName } = useSession();
  const isOwner = role === 'owner';
  const q = useQuery({ queryKey: ['account-closure'], queryFn: () => apiGet<ClosureInfo>('/api/account/closure') });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ClosureReason>('no_longer_needed');
  const [comment, setComment] = useState('');
  const [ack, setAck] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const request = useActionMutation('account.requestClosure', {
    invalidate: [['account-closure']],
    onSuccess: () => {
      setOpen(false);
      setConfirmName('');
      setAck(false);
    },
  });
  const withdraw = useActionMutation('account.withdrawClosure', { invalidate: [['account-closure']] });

  return (
    <Card>
      <h2 className="card__title">
        <DoorClosed size={20} aria-hidden /> Konto schließen
      </h2>
      {q.isError ? <ErrorState message="Der Status konnte nicht geladen werden." onRetry={() => void q.refetch()} /> : null}
      {q.isLoading ? <Skeleton height={80} /> : null}
      {q.data ? (
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted small" style={{ maxWidth: 860, margin: 0 }}>
            Mit der Schließung endet der Zugang deines Teams zu OKUN Growth. OKUN prüft deinen Antrag (Vertragslaufzeit, offene Abrechnung) und führt die Schließung aus. {q.data.graceDays} Tage danach werden alle Daten endgültig gelöscht – bis dahin kann OKUN das Konto auf Wunsch wieder aktivieren. Rechnungen und Abrechnungsnachweise bewahrt OKUN im Rahmen der gesetzlichen Pflichten auf, ohne Personenbezug deiner Leads. Lade vorher deinen Komplettexport herunter.
          </p>
          {q.data.current ? (
            <Notice tone="info" title="Schließung beantragt">
              Am {formatDateTimeDe(q.data.current.requestedAt)}
              {q.data.current.requestedBy ? ` von ${q.data.current.requestedBy}` : ''} – Grund: {CLOSURE_REASON_LABEL[q.data.current.reason]}. OKUN prüft den Antrag und meldet sich bei dir. Bis zur Ausführung läuft dein Konto unverändert weiter.
            </Notice>
          ) : null}
          {q.data.lastDeclined ? (
            <Notice tone="warning" title="Antrag nicht ausgeführt">
              OKUN hat deinen Antrag vom {formatDateTimeDe(q.data.lastDeclined.requestedAt)} nicht ausgeführt: {q.data.lastDeclined.decisionNote}
            </Notice>
          ) : null}
          {q.data.blockers.length ? (
            <Notice tone="warning" title="Vor der Schließung erforderlich">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {q.data.blockers.map((b) => (
                  <li key={b.key}>{b.label}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {!isOwner ? (
              <span className="muted small">Die Schließung kann nur die Inhaberin bzw. der Inhaber des Kontos beantragen.</span>
            ) : q.data.current ? (
              <Button variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate({})}>
                Antrag zurückziehen
              </Button>
            ) : (
              <Button variant="danger" icon={<DoorClosed size={16} />} onClick={() => setOpen(true)}>
                Schließung beantragen …
              </Button>
            )}
          </div>
        </div>
      ) : null}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Schließung des Kontos beantragen"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button variant="danger" loading={request.isPending} disabled={!ack || !confirmName.trim()} onClick={() => request.mutate({ reason, comment, confirmName, acknowledge: true })}>
              Schließung beantragen
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 14 }}>
          <Notice tone="warning">
            Nach der Ausführung durch OKUN ist kein Zugriff mehr möglich, Verbindungen werden getrennt und API-Schlüssel widerrufen. {q.data?.graceDays ?? 30} Tage später werden alle Daten endgültig gelöscht.
          </Notice>
          <Field label="Grund">
            {(fp) => (
              <select {...fp} className="select" value={reason} onChange={(e) => setReason(e.target.value as ClosureReason)}>
                {CLOSURE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {CLOSURE_REASON_LABEL[r]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Nachricht an OKUN (optional)" hint="Zum Beispiel gewünschter Zeitpunkt oder Ansprechperson.">
            {(fp) => <Textarea {...fp} rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>Ich habe meine Daten exportiert oder benötige keinen Export.</span>
          </label>
          <Field label={`Zur Bestätigung den Unternehmensnamen „${tenantName ?? ''}“ eingeben`}>
            {(fp) => <Input {...fp} autoComplete="off" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />}
          </Field>
        </div>
      </Modal>
    </Card>
  );
}
