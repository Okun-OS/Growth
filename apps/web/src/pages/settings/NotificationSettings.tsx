/**
 * Benachrichtigungseinstellungen (D05, D06): je Ereignis E-Mail und In-App. Freigaben bleiben in der App sichtbar.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { NotificationType } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Button, Card, Skeleton } from '../../components/ui';

interface Pref {
  type: NotificationType;
  email: boolean;
  inApp: boolean;
  isDefault: boolean;
}

const LABEL: Record<NotificationType, { title: string; text: string }> = {
  lead_new: { title: 'Neue Leads', text: 'Jede neue Anfrage aus Kampagnen, Formularen oder Importen' },
  appointment_booked: { title: 'Gebuchte Termine', text: 'Bestätigte Termine aus Setter, Landingpage oder manueller Buchung' },
  approval_required: { title: 'Freigaben', text: 'Entscheidungen, die auf dich warten (immer in der App sichtbar)' },
  ai_activity: { title: 'Growth AI Aktivitäten', text: 'Von Growth AI ausgeführte Aktionen und Vorschläge' },
  ad_rejected: { title: 'Abgelehnte Anzeigen', text: 'Ablehnungen und Prüfhinweise der Werbeplattformen' },
  budget_alert: { title: 'Budgetwarnungen', text: 'Ausgabengrenzen, ungewöhnliche Ausgaben' },
  integration_error: { title: 'Integrationsfehler', text: 'Abgelaufene Anmeldungen, Synchronisierungsfehler' },
  billing: { title: 'Abrechnung', text: 'Rechnungen, Zahlungsstatus, Reklamationsentscheidungen' },
  publish_status: { title: 'Veröffentlichungsstatus', text: 'Übermittlung, Prüfung und Aktivierung je Plattform' },
  system: { title: 'Systemhinweise', text: 'Wartung, wichtige Änderungen' },
  hot_lead: { title: 'Hot Leads', text: 'Vom KI-Setter qualifizierte Leads ohne Termin – priorisiert nachfassen' },
  setter_report: { title: 'Wochenbericht KI-Setter', text: 'Bearbeitete Leads, Termine, Setting- und Show-Rate der letzten Woche' },
};

export default function NotificationSettings() {
  const q = useQuery({ queryKey: ['notification-settings'], queryFn: () => apiGet<Pref[]>('/api/me/notification-settings') });
  const [prefs, setPrefs] = useState<Pref[]>([]);
  const save = useActionMutation<{ preferences: { type: NotificationType; email: boolean; inApp: boolean }[] }>('notification.setPreferences', { invalidate: [['notification-settings']] });
  useEffect(() => {
    if (q.data) setPrefs(q.data);
  }, [q.data]);
  const changed = JSON.stringify(prefs) !== JSON.stringify(q.data ?? []);
  const set = (type: NotificationType, key: 'email' | 'inApp', v: boolean) => setPrefs((p) => p.map((x) => (x.type === type ? { ...x, [key]: v } : x)));

  return (
    <Card>
      <h2 className="card__title">Worüber möchtest du informiert werden?</h2>
      <p className="muted small">Persönliche Einstellung für dieses Unternehmen.</p>
      {q.isLoading ? <Skeleton height={300} /> : null}
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Ereignis</th>
              <th scope="col">In der App</th>
              <th scope="col">E-Mail</th>
            </tr>
          </thead>
          <tbody>
            {prefs.map((p) => (
              <tr key={p.type}>
                <th scope="row">
                  {LABEL[p.type].title}
                  <span className="muted small" style={{ display: 'block', fontWeight: 400 }}>
                    {LABEL[p.type].text}
                  </span>
                </th>
                <td>
                  <input type="checkbox" aria-label={`${LABEL[p.type].title} in der App`} checked={p.inApp} disabled={p.type === 'approval_required'} onChange={(e) => set(p.type, 'inApp', e.target.checked)} />
                </td>
                <td>
                  <input type="checkbox" aria-label={`${LABEL[p.type].title} per E-Mail`} checked={p.email} onChange={(e) => set(p.type, 'email', e.target.checked)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: 12 }}>
        <Button variant="primary" loading={save.isPending} disabled={!changed} onClick={() => save.mutate({ preferences: prefs.map(({ type, email, inApp }) => ({ type, email, inApp })) })}>
          Speichern
        </Button>
      </div>
    </Card>
  );
}
