/**
 * O07 Unternehmens-Workspace anlegen: eigener Mandant mit Administratorrolle.
 * Einladungen zu bestehenden Unternehmen werden über den Einladungslink angenommen.
 */
import { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Building2 } from 'lucide-react';
import { apiPost, errorMessage } from '../../app/api';
import { useSession } from '../../app/session';
import { BareShell } from '../../components/shell/AppShell';
import { Button, Card, Field, Input, Notice } from '../../components/ui';
import { pendingInvite } from '../auth/InviteAcceptPage';

export function WorkspacePage() {
  const navigate = useNavigate();
  const { refresh, session } = useSession();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);

  // Bereits mit Unternehmen angemeldet (z. B. Zurück-Taste) → direkt zur Übersicht
  if (session?.activeTenantId && !creating.current) return <Navigate to="/overview" replace />;

  return (
    <BareShell>
      <div className="auth">
        <Card className="auth__card" glow>
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="icon-tile" style={{ width: 52, height: 52 }}>
              <Building2 size={26} aria-hidden />
            </span>
            <div>
              <p className="eyebrow">Schritt 1 · Workspace</p>
            </div>
          </div>
          {pendingInvite() ? (
            <div style={{ marginBottom: 14 }}>
              <Notice tone="info" title="Offene Einladung">
                Du wurdest in ein bestehendes Unternehmen eingeladen. <a href="/auth/invite">Einladung jetzt annehmen</a> – oder lege unten ein eigenes Unternehmen an.
              </Notice>
            </div>
          ) : null}
          <h1>Lege dein Unternehmen an</h1>
          <p className="muted" style={{ margin: '6px 0 20px' }}>
            Dein Unternehmen erhält einen eigenen, strikt getrennten Arbeitsbereich. Du bist Inhaber:in und kannst später dein Team einladen.
          </p>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              creating.current = true;
              try {
                const created = await apiPost<{ tenantId: string; access?: 'granted' | 'pending' }>('/api/workspaces', { name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin' });
                await refresh();
                navigate(created.access === 'pending' ? '/access' : '/onboarding', { replace: true });
              } catch (err) {
                creating.current = false;
                setError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="Unternehmensname">{(p) => <Input {...p} required autoComplete="organization" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Muster GmbH" />}</Field>
            {error ? <Notice tone="error">{error}</Notice> : null}
            <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={name.trim().length < 2}>
              Workspace anlegen
            </Button>
            <p className="small muted">Das Anlegen ist kostenlos und schließt keinen Vertrag ab. Ein Tarif wird erst im nächsten Schritt ausdrücklich gewählt.</p>
          </form>
        </Card>
      </div>
    </BareShell>
  );
}
