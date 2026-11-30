/**
 * Onboarding-Status je Kunde (SA13) und Abbruchanalyse (O40) im Superadmin. Der Support kann einen Hinweis zum nächsten
 * Schritt senden – er führt nichts für den Kunden aus und ersetzt keine Einwilligung.
 */
import { useState } from 'react';
import { CheckCircle2, Circle, MinusCircle, Send } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { errorMessage } from '../../app/api';
import { Badge, Button, ErrorState, Field, Modal, Notice, ProgressBar, Select, Skeleton, Textarea } from '../../components/ui';
import { hasRole, useStaff } from './AdminApp';
import { useAdmin, useAdminPost } from './AdminPages';

interface TenantOnboarding {
  percent: number;
  completedAt: string | null;
  dismissedAt: string | null;
  steps: { key: string; label: string; required: boolean; done: boolean; skipped: boolean; sandbox: boolean; doneAt: string | null }[];
  missingRequired: { key: string; label: string }[];
  dropOff: { step: string; label: string; since: string; daysInactive: number } | null;
  lastProgressAt: string | null;
  lastLoginAt: string | null;
  hints: { at: string; step: string; label: string }[];
  stallDays: number;
}

export function TenantOnboardingCard({ tenantId, active }: { tenantId: string; active: boolean }) {
  const staff = useStaff();
  const q = useAdmin<TenantOnboarding>(['onboarding', tenantId], `/api/admin/tenants/${tenantId}/onboarding`);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState('');
  const [note, setNote] = useState('');
  const send = useAdminPost<{ step: string; note: string }>(`/api/admin/tenants/${tenantId}/onboarding-hint`, [['onboarding', tenantId]], 'Hinweis an den Kunden gesendet');
  if (q.isLoading) return <Skeleton height={160} />;
  if (q.isError || !q.data) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const target = step || d.dropOff?.step || d.missingRequired[0]?.key || d.steps.find((s) => !s.done)?.key || '';
  const canHint = active && hasRole(staff, 'management', 'support') && d.steps.some((s) => !s.done);

  return (
    <section className="card" aria-labelledby="ob-title">
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="card__title" id="ob-title" style={{ margin: 0 }}>
          Onboarding-Status
        </h2>
        {d.completedAt ? <Badge tone="success">Abgeschlossen {formatDateTimeDe(d.completedAt)}</Badge> : d.dismissedAt ? <Badge tone="neutral">Vom Kunden ausgeblendet</Badge> : null}
      </div>
      <div style={{ margin: '10px 0' }}>
        <ProgressBar value={d.percent} label={`Pflichtschritte: ${d.percent} %`} />
        <span className="small muted">
          {d.percent} % der Pflichtschritte · letzter Fortschritt {d.lastProgressAt ? formatDateTimeDe(d.lastProgressAt) : 'noch keiner'} · letzte Anmeldung {d.lastLoginAt ? formatDateTimeDe(d.lastLoginAt) : 'unbekannt'}
        </span>
      </div>
      {d.dropOff ? (
        <Notice tone="warning" title={`Abbruchstelle: ${d.dropOff.label}`}>
          Seit {d.dropOff.daysInactive} Tagen kein neuer Schritt (Schwelle {d.stallDays} Tage).
        </Notice>
      ) : null}
      <ul className="onboarding-steps small">
        {d.steps.map((s) => (
          <li key={s.key}>
            {s.done ? <CheckCircle2 size={16} aria-hidden className="text-success" /> : s.skipped ? <MinusCircle size={16} aria-hidden /> : <Circle size={16} aria-hidden />}
            <span>
              {s.label}
              {s.required ? '' : ' (optional)'}
              {s.sandbox ? ' · Testmodus' : ''}
            </span>
            <span className="muted">{s.done ? (s.doneAt ? formatDateTimeDe(s.doneAt) : 'erledigt') : s.skipped ? 'übersprungen' : 'offen'}</span>
          </li>
        ))}
      </ul>
      {d.hints.length ? (
        <p className="small muted" style={{ margin: '8px 0 0' }}>
          Gesendete Hinweise: {d.hints.map((h) => `${h.label} (${formatDateTimeDe(h.at)})`).join(' · ')}
        </p>
      ) : null}
      {canHint ? (
        <div style={{ marginTop: 10 }}>
          <Button size="sm" icon={<Send size={14} />} onClick={() => setOpen(true)}>
            Hinweis zum nächsten Schritt senden
          </Button>
        </div>
      ) : null}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Hinweis an den Kunden senden"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button variant="primary" loading={send.isPending} disabled={!target} onClick={() => send.mutate({ step: target, note }, { onSuccess: () => { setOpen(false); setNote(''); } })}>
              Senden
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Notice tone="info">Der Kunde erhält eine Benachrichtigung mit Erklärung und Link. Es wird nichts in seinem Namen ausgeführt; Einwilligungen und Freigaben bleiben beim Kunden.</Notice>
          <Field label="Schritt">
            {(fp) => (
              <Select {...fp} value={target} onChange={(e) => setStep(e.target.value)}>
                {d.steps
                  .filter((s) => !s.done)
                  .map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Persönliche Ergänzung (optional)" hint="Keine personenbezogenen Daten Dritter. Höchstens 300 Zeichen.">
            {(fp) => <Textarea {...fp} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </div>
      </Modal>
    </section>
  );
}

interface DropOffs {
  windowDays: number;
  cohortSize: number;
  stallDays: number;
  steps: { key: string; label: string; required: boolean; reached: number; medianDays: number | null; stalled: number }[];
  definition: string;
}

export function OnboardingDropOffTable({ days }: { days: number }) {
  const q = useAdmin<DropOffs>(['reports', 'dropoffs', days], '/api/admin/reports/onboarding-dropoffs', { days });
  if (!q.data) return <Skeleton height={160} />;
  const d = q.data;
  return (
    <>
      <h3 style={{ fontSize: 15, margin: '6px 0 0' }}>Abbruchstellen ({d.cohortSize} Unternehmen)</h3>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Schritt</th>
              <th scope="col">Erreicht</th>
              <th scope="col">Median ab Anlage</th>
              <th scope="col">Abgebrochen</th>
            </tr>
          </thead>
          <tbody>
            {d.steps.map((s) => (
              <tr key={s.key}>
                <th scope="row">
                  {s.label}
                  {s.required ? '' : <span className="muted"> (optional)</span>}
                </th>
                <td className="num">{s.reached}</td>
                <td className="num">{s.medianDays === null ? '–' : `${s.medianDays.toLocaleString('de-DE')} Tage`}</td>
                <td className="num">{s.required ? s.stalled : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {d.definition}
      </p>
    </>
  );
}
