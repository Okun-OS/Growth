/**
 * Einladung annehmen (O07): Nur angemeldete Nutzer mit passender E-Mail-Adresse werden Mitglied.
 * Der Token wird bis zur Anmeldung bzw. Registrierung lokal vorgemerkt.
 */
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { MailCheck } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { apiPost, errorMessage } from '../../app/api';
import { useSession } from '../../app/session';
import { BareShell } from '../../components/shell/AppShell';
import { Button, Card, Notice } from '../../components/ui';

export const PENDING_INVITE_KEY = 'okun.pendingInvite';

export function pendingInvite(): string | null {
  try {
    return localStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

export default function InviteAcceptPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { session, refresh } = useSession();
  const token = params.get('token') ?? pendingInvite();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (token) {
    try {
      localStorage.setItem(PENDING_INVITE_KEY, token);
    } catch {
      /* ohne Speicher: Einladung muss direkt angenommen werden */
    }
  }
  const next = `/auth/invite?token=${encodeURIComponent(token ?? '')}`;

  return (
    <BareShell>
      <div className="auth">
        <Card className="auth__card" glow>
          <span className="icon-tile" style={{ width: 52, height: 52, marginBottom: 12 }}>
            <MailCheck size={26} aria-hidden />
          </span>
          <h1>Einladung annehmen</h1>
          {!token ? <Notice tone="error">Der Einladungslink ist unvollständig.</Notice> : null}
          {token && !session ? (
            <div className="stack" style={{ marginTop: 12 }}>
              <p className="muted">Melde dich mit der eingeladenen E-Mail-Adresse an oder erstelle ein Konto. Danach wirst du automatisch hierher zurückgeleitet.</p>
              <Link className="btn btn--primary btn--block" to={`/login?next=${encodeURIComponent(next)}`}>
                Anmelden
              </Link>
              <Link className="btn btn--block" to="/register">
                Konto erstellen
              </Link>
            </div>
          ) : null}
          {token && session ? (
            <div className="stack" style={{ marginTop: 12 }}>
              <p className="muted">Angemeldet als {session.email}. Die Einladung gilt nur für die eingeladene Adresse.</p>
              {error ? <Notice tone="error">{error}</Notice> : null}
              <Button
                variant="primary"
                block
                loading={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await apiPost('/api/invitations/accept', { token });
                    try {
                      localStorage.removeItem(PENDING_INVITE_KEY);
                    } catch {
                      /* egal */
                    }
                    await refresh();
                    qc.clear();
                    navigate('/overview', { replace: true });
                  } catch (err) {
                    setError(errorMessage(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Einladung annehmen
              </Button>
            </div>
          ) : null}
        </Card>
      </div>
    </BareShell>
  );
}
