/**
 * Rückkehr vom Zahlungsdienstleister (O12/O13). Der Tarif wird erst nach bestätigter Zahlungsmethode aktiv;
 * bei Fehlern wird keine Aktivierung angezeigt. Im Testmodus simuliert diese Seite die gehostete Zahlungsseite.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { CheckCircle2, FlaskConical } from 'lucide-react';
import { apiPost, errorMessage, newIdempotencyKey, runAction } from '../../app/api';
import { Button, Card, Notice } from '../../components/ui';
import { useSession } from '../../app/session';

export default function BillingConfirmPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const tariff = params.get('tariff') === 'performance' ? 'performance' : 'subscription';
  const sandboxSession = params.get('sandbox_session');
  const stripeSession = params.get('session_id');
  const back = (params.get('return') ?? '/settings/billing').startsWith('/') ? (params.get('return') ?? '/settings/billing') : '/settings/billing';
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const idem = useRef(newIdempotencyKey());
  const { refresh } = useSession();

  const confirm = async (sessionId: string) => {
    setState('working');
    setMessage(null);
    try {
      const r = await runAction('billing.confirmTariff', { tariff, sessionId }, idem.current);
      setMessage(r.summary);
      setState('done');
    } catch (err) {
      setMessage(errorMessage(err));
      setState('error');
    }
  };

  useEffect(() => {
    if (stripeSession && state === 'idle') void confirm(stripeSession);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripeSession]);

  const name = tariff === 'performance' ? 'Growth Performance (50 € je gültigem Lead)' : 'Growth Subscription (199 € / Monat)';
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <Card glow style={{ marginTop: 24 }}>
        <h1 style={{ fontSize: 28 }}>Tarif bestätigen</h1>
        <p className="muted" style={{ margin: '6px 0 16px' }}>
          {name}
        </p>
        {sandboxSession && state !== 'done' ? (
          <div className="stack">
            <Notice tone="sandbox" title="Testmodus – kein echter Zahlungsdienstleister verbunden">
              Hier würde die sichere Zahlungsseite des Zahlungsdienstleisters erscheinen. Im Testmodus wird eine Test-Zahlungsmethode (SEPA •••• 0000) bestätigt. Es wird nichts abgebucht.
            </Notice>
            <div className="row">
              <Button
                variant="primary"
                icon={<FlaskConical size={16} />}
                loading={state === 'working'}
                onClick={async () => {
                  setState('working');
                  try {
                    await apiPost('/api/sandbox/payments/complete', { sessionId: sandboxSession });
                    await confirm(sandboxSession);
                  } catch (err) {
                    setMessage(errorMessage(err));
                    setState('error');
                  }
                }}
              >
                Test-Zahlungsmethode bestätigen
              </Button>
              <Link className="btn btn--ghost" to={back}>
                Abbrechen
              </Link>
            </div>
          </div>
        ) : null}
        {!sandboxSession && !stripeSession ? <Notice tone="error">Es fehlt die Rückmeldung des Zahlungsdienstleisters. Bitte starte die Tarifwahl erneut.</Notice> : null}
        {state === 'working' && stripeSession ? <p role="status">Bestätigung des Zahlungsdienstleisters wird geprüft …</p> : null}
        {state === 'done' ? (
          <div className="stack">
            <p className="row" role="status">
              <CheckCircle2 size={22} color="#22c55e" aria-hidden /> {message}
            </p>
            <div>
              <Button
                variant="primary"
                onClick={async () => {
                  // Gebuchter Tarif schaltet den Zugang frei – Sitzung erst jetzt neu laden (sonst wechselt der Seitenrahmen)
                  await refresh();
                  navigate(back);
                }}
              >
                Weiter
              </Button>
            </div>
          </div>
        ) : null}
        {state === 'error' ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <Notice tone="error" title="Tarif nicht aktiviert">
              {message}
            </Notice>
            <div className="row">
              {stripeSession ? <Button onClick={() => void confirm(stripeSession)}>Erneut prüfen</Button> : null}
              <Link className="btn btn--ghost" to={back}>
                Zurück zur Abrechnung
              </Link>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
