/**
 * Notfall-Pausierung externer Kampagnen (SA40): getrennt vom globalen Stopp eigener Jobs. Pausiert die Auslieferung
 * bei den Werbeplattformen für einen Kunden oder alle Kunden und zeigt je Kampagne, ob die Plattform bestätigt hat.
 */
import { useState } from 'react';
import { CircleStop } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { Badge, Button, EmptyState, Field, Input, Modal, Notice, Skeleton, Textarea } from '../../components/ui';
import { hasRole, useStaff } from './AdminApp';
import { useAdmin, useAdminPost } from './AdminPages';

interface EmergencyStatus {
  id: string;
  scope: 'tenant' | 'all';
  tenantId: string | null;
  reason: string;
  createdAt: string;
  counts: { total: number; confirmed: number; pending: number; failed: number };
  items: { campaignPlatformId: string; tenantName: string; campaignName: string; platform: 'meta' | 'google'; state: 'confirmed' | 'pending' | 'failed'; status: string; detail: string | null }[];
}

const STATE: Record<EmergencyStatus['items'][number]['state'], [string, 'success' | 'warning' | 'error']> = { confirmed: ['pausiert (bestätigt)', 'success'], pending: ['ausstehend', 'warning'], failed: ['fehlgeschlagen', 'error'] };

/** Auslöser: „all“ in der Systemübersicht, „tenant“ im Kundendetail. */
export function EmergencyPauseButton({ scope, tenantId, tenantName }: { scope: 'all' | 'tenant'; tenantId?: string; tenantName?: string }) {
  const staff = useStaff();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const run = useAdminPost<{ scope: string; tenantId?: string; reason: string; confirm: string }>('/api/admin/system/emergency-pause', [['emergency'], ['tenant', tenantId], ['system-status']], 'Notfall-Pausierung beauftragt – Bestätigungen der Plattformen folgen');
  if (!hasRole(staff, 'management', 'tech')) return null;
  return (
    <>
      <Button size="sm" variant="danger" icon={<CircleStop size={14} />} onClick={() => setOpen(true)}>
        {scope === 'all' ? 'Externe Kampagnen pausieren (Notfall)' : 'Kampagnen dieses Kunden pausieren (Notfall)'}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={scope === 'all' ? 'Alle externen Kampagnen pausieren?' : `Kampagnen von „${tenantName ?? ''}“ pausieren?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button
              variant="danger"
              loading={run.isPending}
              disabled={reason.trim().length < 10 || confirm.trim().toUpperCase() !== 'PAUSIEREN'}
              onClick={() =>
                run.mutate(
                  { scope, ...(tenantId ? { tenantId } : {}), reason, confirm },
                  {
                    onSuccess: () => {
                      setOpen(false);
                      setReason('');
                      setConfirm('');
                    },
                  },
                )
              }
            >
              Jetzt pausieren
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Notice tone="warning">
            Die Auslieferung aller laufenden Plattformkampagnen {scope === 'all' ? 'aller Kunden' : 'dieses Kunden'} wird bei Meta bzw. Google pausiert – auch wenn der globale Stopp aktiv ist. Zusätzlich wird der Autopilot der betroffenen Kunden angehalten. Wieder gestartet wird nur bewusst durch den Kunden bzw. nach Rücksprache.
          </Notice>
          <Field label="Begründung (Audit-Log)">{(fp) => <Textarea {...fp} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <Field label="Zur Bestätigung „PAUSIEREN“ eingeben">{(fp) => <Input {...fp} autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}</Field>
        </div>
      </Modal>
    </>
  );
}

/** Verlauf und Bestätigungsstand der letzten Notfallaktionen. */
export function EmergencyStopsCard() {
  const q = useAdmin<EmergencyStatus[]>(['emergency'], '/api/admin/system/emergency');
  if (q.isLoading) return <Skeleton height={120} />;
  const list = q.data ?? [];
  return (
    <section className="card" aria-labelledby="emergency-title">
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="card__title" id="emergency-title" style={{ margin: 0 }}>
          <CircleStop size={20} aria-hidden /> Externe Kampagnen – Notfall
        </h2>
        <EmergencyPauseButton scope="all" />
      </div>
      <p className="muted small" style={{ margin: '6px 0 10px' }}>
        Getrennt vom globalen Stopp: Der globale Stopp hält nur eigene Hintergrundjobs an, die Auslieferung bei den Werbeplattformen läuft weiter. „Pausiert“ gilt erst nach Bestätigung durch die Plattform.
      </p>
      {!list.length ? <EmptyState title="Keine Notfallaktionen" text="Hier erscheinen Notfall-Pausierungen mit dem Bestätigungsstand je Kampagne." /> : null}
      {list.map((e) => (
        <details key={e.id} className="emergency-run" open={e.counts.pending > 0 || e.counts.failed > 0}>
          <summary>
            <strong>{formatDateTimeDe(e.createdAt)}</strong> · {e.scope === 'all' ? 'alle Kunden' : e.items[0]?.tenantName ?? 'ein Kunde'} · {e.counts.total} Plattformkampagne(n): <Badge tone="success">{e.counts.confirmed} bestätigt</Badge>{' '}
            {e.counts.pending ? <Badge tone="warning">{e.counts.pending} ausstehend</Badge> : null} {e.counts.failed ? <Badge tone="error">{e.counts.failed} fehlgeschlagen</Badge> : null}
          </summary>
          <p className="small muted" style={{ margin: '6px 0' }}>
            Begründung: {e.reason}
          </p>
          {e.items.length ? (
            <ul className="list small">
              {e.items.map((i) => (
                <li key={i.campaignPlatformId} className="list__item">
                  <Badge tone={STATE[i.state][1]}>{STATE[i.state][0]}</Badge> {i.tenantName} · {i.campaignName} · {i.platform === 'meta' ? 'Meta' : 'Google'}
                  {i.state !== 'confirmed' && i.detail ? <span className="muted" style={{ display: 'block' }}>{i.detail}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">Es liefen keine Plattformkampagnen.</p>
          )}
        </details>
      ))}
    </section>
  );
}
