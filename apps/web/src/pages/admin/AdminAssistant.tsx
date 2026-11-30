/**
 * Interner Growth AI Assistant (SA36): regelbasierter Lagebericht aus Live-Daten mit Maßnahmenentwürfen. Analysiert
 * nur Aggregate, erstellt einen Bericht (kopieren/herunterladen) und verweist auf die bestehenden Vorgänge – führt
 * selbst nichts aus (keine Vertrags-, Zahlungs- oder Rechteänderungen).
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, ClipboardCopy, Download, Mail, RefreshCw, Sparkles } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { errorMessage } from '../../app/api';
import { Badge, Button, EmptyState, ErrorState, Notice, Skeleton, useToast } from '../../components/ui';
import { PageHead, useAdmin } from './AdminPages';

type Severity = 'high' | 'medium' | 'info';
interface Finding {
  key: string;
  severity: Severity;
  title: string;
  detail: string;
  measure: string | null;
  link: { label: string; path: string } | null;
}
interface Report {
  generatedAt: string;
  sections: { key: string; title: string; findings: Finding[] }[];
  measures: { section: string; key: string; severity: Severity; title: string; measure: string; link: { label: string; path: string } | null }[];
  text: string;
  llm: boolean;
}

const SEV: Record<Severity, [string, 'error' | 'warning' | 'neutral']> = { high: ['Wichtig', 'error'], medium: ['Beobachten', 'warning'], info: ['Info', 'neutral'] };

export function AdminAssistantPage() {
  const q = useAdmin<Report>(['assistant-report'], '/api/admin/assistant/report');
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const r = q.data;
  const copy = async () => {
    if (!r) return;
    try {
      await navigator.clipboard.writeText(r.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.push({ tone: 'error', title: 'Kopieren nicht möglich', text: 'Bitte nutze „Als Textdatei“.' });
    }
  };
  const download = () => {
    if (!r) return;
    const url = URL.createObjectURL(new Blob([r.text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `lagebericht-${r.generatedAt.slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead
        icon={<Sparkles size={28} />}
        title="Interner Assistent"
        subtitle="Lagebericht aus Live-Daten mit Maßnahmenentwürfen – nur Aggregate, ausgeführt wird ausschließlich über die bestehenden Vorgänge."
        actions={
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" icon={<RefreshCw size={14} />} loading={q.isFetching} onClick={() => void q.refetch()}>
              Neu erstellen
            </Button>
            <Button size="sm" icon={<ClipboardCopy size={14} />} disabled={!r} onClick={() => void copy()}>
              {copied ? 'Kopiert' : 'Bericht kopieren'}
            </Button>
            <Button size="sm" icon={<Download size={14} />} disabled={!r} onClick={download}>
              Als Textdatei
            </Button>
          </div>
        }
      />
      {q.isLoading ? <Skeleton height={300} /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {r ? (
        <>
          <Notice tone="info" title={r.llm ? 'Mit Sprachmodell formuliert' : 'Regelbasiert – ohne Sprachmodell'}>
            Stand {formatDateTimeDe(r.generatedAt)}. Werte stammen direkt aus der Datenbank; Vergleiche beziehen sich auf den gleich langen Vorzeitraum. Es werden keine Kundennamen oder personenbezogenen Daten ausgewertet.
          </Notice>
          <section className="card" aria-labelledby="measures-title">
            <h2 className="card__title" id="measures-title">
              Maßnahmenentwürfe
            </h2>
            {!r.measures.length ? (
              <p className="muted" style={{ margin: 0 }}>
                Derzeit keine Maßnahmen nötig.
              </p>
            ) : (
              <ol className="assistant-measures">
                {r.measures.map((m) => (
                  <li key={`${m.section}-${m.key}`}>
                    <Badge tone={SEV[m.severity][1]}>{SEV[m.severity][0]}</Badge>
                    <span className="assistant-measures__text">
                      <strong>{m.measure}</strong>
                      <span className="muted small">
                        {m.section} · {m.title}
                      </span>
                    </span>
                    {m.link ? (
                      <Link className="btn btn--outline btn--sm" to={m.link.path}>
                        {m.link.label} <ArrowRight size={14} aria-hidden />
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
          <div className="admin-grid">
            {r.sections.map((s) => (
              <section key={s.key} className="card" aria-labelledby={`sec-${s.key}`}>
                <h2 className="card__title" id={`sec-${s.key}`}>
                  {s.title}
                </h2>
                <ul className="assistant-findings">
                  {s.findings.map((f) => (
                    <li key={f.key}>
                      <div className="row" style={{ gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <Badge tone={SEV[f.severity][1]}>{SEV[f.severity][0]}</Badge>
                        <strong>{f.title}</strong>
                      </div>
                      <p className="small" style={{ margin: '4px 0 0' }}>
                        {f.detail}
                      </p>
                      {f.link && !f.measure ? (
                        <Link className="small" to={f.link.path}>
                          {f.link.label}
                        </Link>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Testumgebung ohne E-Mail-Versand (SA31): Bestätigungs-, Einladungs- und Benachrichtigungs-E-Mails liegen nur hier.
 * Nur für angemeldete Mitarbeitende; jede Einsicht wird protokolliert. Links nur an die jeweilige Person weitergeben.
 */
export function AdminOutboxPage() {
  const q = useAdmin<{ notice: string; mails: { id: string; to: string; subject: string; template: string; text: string; createdAt: string }[] }>(['outbox'], '/api/admin/outbox');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<Mail size={28} />} title="E-Mail-Postausgang" subtitle="Testumgebung: E-Mails werden nicht versendet, sondern hier abgelegt – die letzten 50, neueste zuerst." />
      {q.isLoading ? <Skeleton height={200} /> : null}
      {q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.data ? <Notice tone="sandbox" title="Testumgebung">{q.data.notice}</Notice> : null}
      {q.data && !q.data.mails.length ? <EmptyState title="Noch keine E-Mails" text="Registrierungen, Einladungen und Benachrichtigungen erscheinen hier." /> : null}
      {q.data?.mails.map((m) => (
        <article key={m.id} className="card outbox-mail">
          <div className="row row--between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{m.subject}</strong>
            <span className="muted small">{formatDateTimeDe(m.createdAt)}</span>
          </div>
          <p className="small muted" style={{ margin: '2px 0 8px' }}>
            An: {m.to} · Vorlage: {m.template}
          </p>
          <pre className="outbox-mail__text">{m.text}</pre>
        </article>
      ))}
    </div>
  );
}
