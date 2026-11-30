/**
 * Hilfe & Support (D06): Antworten auf häufige Fragen zu Preisen, Lead-Definition, Testmodus und Datenschutz sowie
 * „Neuigkeiten“ aus dem Änderungsprotokoll (SA32, nur veröffentlichte Kundeneinträge).
 */
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Megaphone, Sparkles } from 'lucide-react';
import { formatDateDe } from '@okun/shared';
import { apiGet } from '../../app/api';
import { Button, Card, Skeleton } from '../../components/ui';
import { startConversation } from '../ai/startConversation';

const FAQ: { q: string; a: string }[] = [
  {
    q: 'Welche Preismodelle gibt es?',
    a: 'Growth Subscription: 199 € pro Monat ohne Leadgebühr. Growth Performance: 50 € je gültigem, abrechenbarem Lead ohne Grundgebühr. Die Modelle sind Alternativen und gelten nie gleichzeitig. Das Werbebudget zahlst du direkt an Meta bzw. Google.',
  },
  {
    q: 'Wann ist ein Lead abrechenbar?',
    a: 'Wenn es eine reale Eintragung ist, die einer über OKUN Growth verwalteten Anzeige zugeordnet werden kann und vollständige, gültige Pflichtkontaktdaten enthält – auch wenn die Person später nicht erreichbar ist oder keinen Bedarf hat. Dubletten, unvollständige oder nachweislich falsche Daten, Spam, Bots und Testeinträge sind ausgeschlossen.',
  },
  {
    q: 'Was bedeutet „Testmodus“?',
    a: 'Solange keine echten Zugänge (z. B. Werbekonten, Sprachmodelle, Zahlungsdienstleister) verbunden sind, laufen Abläufe mit gekennzeichneten Testadaptern. Dabei wird nichts veröffentlicht, keine Nachricht versendet und nichts abgerechnet. Testergebnisse sind nie Produktiverfolge.',
  },
  {
    q: 'Kann Growth AI selbstständig Geld ausgeben?',
    a: 'Nein. Growth AI legt interne Entwürfe an und führt freigegebene interne Aktionen aus. Veröffentlichungen, Budgeterhöhungen, Vertragsabschlüsse und externe Nachrichten erfordern immer deine ausdrückliche Freigabe bzw. die von dir bestätigten Autopilot-Grenzen.',
  },
  {
    q: 'Wie werden meine Daten geschützt?',
    a: 'Alle Unternehmensdaten sind strikt pro Unternehmen getrennt. Zugangsdaten zu Integrationen werden verschlüsselt gespeichert und nie im Chat ausgegeben. Rollen legen fest, wer welche Daten sehen und ändern darf.',
  },
];

export default function HelpPage() {
  const navigate = useNavigate();
  return (
    <div className="stack" style={{ gap: 16, maxWidth: 900 }}>
      <Card accent>
        <div className="row row--between" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2 className="card__title" style={{ color: 'var(--brand)' }}>
              <Sparkles size={20} aria-hidden /> Frag Growth AI
            </h2>
            <p className="muted">Growth AI kennt deine Kampagnen, Leads und Einstellungen und erklärt Funktionen direkt im Kontext.</p>
          </div>
          <Button
            variant="primary"
            onClick={async () => {
              const id = await startConversation({ contextType: 'global', message: '' });
              navigate(`/ai/${id}`);
            }}
          >
            Gespräch starten
          </Button>
        </div>
      </Card>
      <ReleaseNotes />
      <Card>
        <h2 className="card__title">Häufige Fragen</h2>
        <div className="stack" style={{ gap: 6, marginTop: 10 }}>
          {FAQ.map((f) => (
            <details key={f.q} className="faq">
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </Card>
    </div>
  );
}

function ReleaseNotes() {
  const q = useQuery({ queryKey: ['release-notes'], queryFn: () => apiGet<{ id: string; version: string; title: string; notes: string; releasedAt: string | null }[]>('/api/release-notes') });
  if (q.isLoading) return <Skeleton height={80} />;
  const notes = q.data ?? [];
  if (!notes.length) return null;
  return (
    <Card>
      <h2 className="card__title">
        <Megaphone size={20} aria-hidden /> Neuigkeiten
      </h2>
      <ul className="release-notes">
        {notes.map((n) => (
          <li key={n.id}>
            <p className="release-notes__head">
              <strong>{n.title}</strong>{' '}
              <span className="muted small">
                Version {n.version}
                {n.releasedAt ? ` · ${formatDateDe(n.releasedAt.slice(0, 10))}` : ''}
              </span>
            </p>
            {n.notes ? <p className="release-notes__body">{n.notes}</p> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
