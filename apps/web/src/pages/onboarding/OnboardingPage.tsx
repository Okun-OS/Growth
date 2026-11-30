/**
 * Kunden-Onboarding (O14–O16, O37): Moduswahl (geführt mit Growth AI oder selbstständig), Fortschritt
 * aus bestätigten Daten, Pflicht- und optionale Schritte, jederzeit verlassen und fortsetzen.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, CircleDashed, ListChecks, Sparkles } from 'lucide-react';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, ErrorState, Notice, ProgressBar, SandboxBadge, Skeleton } from '../../components/ui';
import { startConversation } from '../ai/startConversation';
import { ReadinessList, type ReadinessItemView } from '../../components/setter/ReadinessList';

export interface OnboardingData {
  mode: 'guided' | 'self';
  completedAt: string | null;
  dismissedAt: string | null;
  percent: number;
  steps: { key: string; label: string; description: string; required: boolean; linkPath: string; done: boolean; skipped: boolean; sandbox: boolean; checks?: ReadinessItemView[] }[];
  next: { key: string; label: string; linkPath: string } | null;
  tariff: 'subscription' | 'performance' | null;
}

const KICKOFF =
  'Hallo Growth AI, lass uns mein Unternehmen in OKUN Growth einrichten. Frag mich bitte nacheinander nach Geschäftsmodell, Angeboten, Zielen und Zielgruppen und lege daraus Unternehmensprofil und Angebotsentwürfe an.';

export default function OnboardingPage() {
  const navigate = useNavigate();
  const { session, tenantName } = useSession();
  const q = useQuery({ queryKey: ['onboarding'], queryFn: () => apiGet<OnboardingData>('/api/onboarding') });
  const inv = { invalidate: [['onboarding']] };
  const setMode = useActionMutation<{ mode: 'guided' | 'self' }>('onboarding.setMode', { ...inv, successToast: false });
  const skip = useActionMutation<{ step: string; skip: boolean }>('onboarding.skipStep', inv);
  const finish = useActionMutation<{ action: 'complete' | 'dismiss' | 'reopen' }>('onboarding.finish', { ...inv, onSuccess: () => navigate('/overview') });
  const [starting, setStarting] = useState(false);
  const d = q.data;

  const startGuided = async () => {
    setStarting(true);
    try {
      await setMode.mutateAsync({ mode: 'guided' });
      const id = await startConversation({ contextType: 'onboarding', message: KICKOFF });
      navigate(`/ai/${id}`);
    } finally {
      setStarting(false);
    }
  };

  if (q.isError) return <div className="page"><ErrorState message="Der Einrichtungsstand konnte nicht geladen werden." onRetry={() => void q.refetch()} /></div>;

  const firstName = (session?.displayName ?? '').split(' ')[0];
  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <div className="page-header">
        <div className="page-header__title">
          <p className="eyebrow">Einrichtung</p>
          <h1>Willkommen{firstName ? `, ${firstName}` : ''}!</h1>
          <p>Vom ersten Login zur ersten Kampagne für {tenantName ?? 'dein Unternehmen'}. Du kannst jederzeit unterbrechen und später weitermachen.</p>
        </div>
      </div>

      {!d ? (
        <Skeleton height={320} />
      ) : (
        <div className="stack" style={{ gap: 18 }}>
          <Card glow>
            <div className="row row--between" style={{ flexWrap: 'wrap', gap: 12 }}>
              <div style={{ flex: '1 1 320px' }}>
                <h2 className="card__title">Pflichtschritte: {d.percent} % erledigt</h2>
                <div style={{ marginTop: 10 }}>
                  <ProgressBar value={d.percent} label="Fortschritt der Pflichtschritte" />
                </div>
                {d.next ? (
                  <p className="small" style={{ marginTop: 10 }}>
                    Nächster sinnvoller Schritt: <Link to={d.next.linkPath}>{d.next.label}</Link>
                  </p>
                ) : (
                  <p className="small" style={{ marginTop: 10 }}>
                    Alle Schritte erledigt oder bewusst übersprungen.
                  </p>
                )}
              </div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <Button onClick={() => navigate('/overview')}>Später fortsetzen</Button>
                <Button variant="primary" loading={finish.isPending} onClick={() => finish.mutate({ action: 'complete' })}>
                  Onboarding abschließen
                </Button>
              </div>
            </div>
            <p className="muted small" style={{ marginTop: 10 }}>
              Der Abschluss ist auch ohne laufende Kampagne möglich und bedeutet keine Plattformfreigabe. Offene Schritte bleiben in der Übersicht sichtbar.
            </p>
          </Card>

          <div className="grid grid--2">
            <button type="button" className="choice" style={{ padding: 22 }} aria-pressed={d.mode === 'guided'} onClick={() => void startGuided()} disabled={starting}>
              <Sparkles size={28} color="var(--brand)" aria-hidden />
              <span>
                <span className="choice__title" style={{ fontSize: 18 }}>
                  Geführt mit Growth AI
                </span>
                <span className="choice__text" style={{ display: 'block' }}>
                  Erzähl im Gespräch (Text oder Sprache) von deinem Unternehmen – Profil und Angebotsentwürfe entstehen direkt. Du bestätigst jede Angabe.
                </span>
              </span>
            </button>
            <button type="button" className="choice" style={{ padding: 22 }} aria-pressed={d.mode === 'self'} onClick={() => setMode.mutate({ mode: 'self' })}>
              <ListChecks size={28} color="var(--brand)" aria-hidden />
              <span>
                <span className="choice__title" style={{ fontSize: 18 }}>
                  Selbst einrichten
                </span>
                <span className="choice__text" style={{ display: 'block' }}>
                  Arbeite die Schritte unten in deinem Tempo ab. Beide Wege nutzen dieselben Daten und denselben Fortschritt.
                </span>
              </span>
            </button>
          </div>

          <Card>
            <h2 className="card__title">Schritte</h2>
            <ol className="onboarding-steps">
              {d.steps.map((s) => (
                <li key={s.key} className="onboarding-step" data-done={s.done}>
                  <span className="onboarding-step__icon" aria-hidden>
                    {s.done ? <CheckCircle2 size={22} color="#22c55e" /> : s.skipped ? <CircleDashed size={22} /> : <Circle size={22} />}
                  </span>
                  <span className="onboarding-step__body">
                    <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <strong>{s.label}</strong>
                      <Badge tone={s.required ? 'orange' : 'neutral'}>{s.required ? 'Pflicht' : 'Optional'}</Badge>
                      {s.done ? <Badge tone="success">Erledigt</Badge> : s.skipped ? <Badge tone="neutral">Übersprungen</Badge> : null}
                      {s.sandbox ? <SandboxBadge label="Testverbindung" /> : null}
                    </span>
                    <span className="muted small">{s.description}</span>
                    {s.checks && !s.done && !s.skipped ? <ReadinessList items={s.checks} compact /> : null}
                  </span>
                  <span className="row" style={{ gap: 8 }}>
                    {!s.done && !s.required ? (
                      <Button size="sm" variant="ghost" onClick={() => skip.mutate({ step: s.key, skip: !s.skipped })}>
                        {s.skipped ? 'Wieder aufnehmen' : 'Überspringen'}
                      </Button>
                    ) : null}
                    <Link className={`btn btn--sm ${s.done ? '' : 'btn--outline'}`} to={s.linkPath}>
                      {s.done ? 'Ansehen' : 'Öffnen'}
                    </Link>
                  </span>
                </li>
              ))}
            </ol>
          </Card>

          <Notice tone="info">
            Growth AI legt nur interne Entwürfe an. Vertragsabschluss, Werbeausgaben und Veröffentlichungen erfordern immer deine ausdrückliche Freigabe; Plattformprüfungen können die Veröffentlichung verzögern.
          </Notice>
        </div>
      )}
    </div>
  );
}
