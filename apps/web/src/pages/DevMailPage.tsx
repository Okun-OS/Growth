/** Nur Entwicklung: E-Mail-Outbox (es werden keine echten E-Mails versendet). */
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../app/api';
import { BareShell } from '../components/shell/AppShell';
import { Card, ErrorState, Notice } from '../components/ui';

interface Mail {
  id: string;
  to: string;
  subject: string;
  template: string;
  text: string;
  createdAt: string;
}

function linkify(text: string) {
  return text.split(/(https?:\/\/\S+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a key={i} href={part.replace(/^https?:\/\/[^/]+/, '')}>
        {part}
      </a>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

export default function DevMailPage() {
  const q = useQuery({ queryKey: ['devmail'], queryFn: () => apiGet<{ notice: string; mails: Mail[] }>('/api/dev/mail'), refetchInterval: 3000 });
  return (
    <BareShell>
      <div className="page stack">
        <h1>E-Mail-Outbox (Entwicklung)</h1>
        <Notice tone="sandbox">{q.data?.notice ?? 'E-Mails werden im Entwicklungsmodus nicht versendet.'}</Notice>
        {q.isError ? <ErrorState message="Outbox nicht verfügbar (nur im Entwicklungsmodus)." /> : null}
        {q.data?.mails.map((m) => (
          <Card key={m.id}>
            <div className="row row--between">
              <strong>{m.subject}</strong>
              <span className="muted small">{new Date(m.createdAt).toLocaleString('de-DE')}</span>
            </div>
            <p className="muted small">An: {m.to} · Vorlage: {m.template}</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', marginTop: 10 }}>{linkify(m.text)}</pre>
          </Card>
        ))}
      </div>
    </BareShell>
  );
}
