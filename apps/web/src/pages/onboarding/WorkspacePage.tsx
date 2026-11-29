/**
 * O07 Unternehmens-Workspace anlegen: eigener Mandant mit Administratorrolle.
 * Einladungen zu bestehenden Unternehmen werden über den Einladungslink angenommen.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Building2 } from 'lucide-react';
import { apiPost, errorMessage } from '../../app/api';
import { useSession } from '../../app/session';
import { BareShell } from '../../components/shell/AppShell';
import { Button, Card, Field, Input, Notice } from '../../components/ui';

export function WorkspacePage() {
  const navigate = useNavigate();
  const { refresh, session } = useSession();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session?.activeTenantId) {
    navigate('/overview', { replace: true });
  }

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
              try {
                await apiPost('/api/workspaces', { name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin' });
                await refresh();
                navigate('/onboarding', { replace: true });
              } catch (err) {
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
