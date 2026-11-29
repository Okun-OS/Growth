/**
 * Mein Profil (D06, O05, O08): Name, Passwort ändern, Zwei-Faktor-Anmeldung (TOTP), aktive Sitzungen.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { apiGet, apiPost, errorMessage } from '../../app/api';
import { useSession } from '../../app/session';
import { Badge, Button, Card, Field, Input, Notice, useToast } from '../../components/ui';

interface Security {
  mfaEnabled: boolean;
  activeSessions: number;
  authProvider: 'local' | 'supabase';
}

export default function AccountSettings() {
  const { session, refresh } = useSession();
  const toast = useToast();
  const sec = useQuery({ queryKey: ['me-security'], queryFn: () => apiGet<Security>('/api/me/security') });
  const [name, setName] = useState(session?.displayName ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [pwError, setPwError] = useState<string | null>(null);
  const [mfa, setMfa] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [mfaError, setMfaError] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack" style={{ gap: 18, maxWidth: 860 }}>
      <Card>
        <h2 className="card__title">Persönliche Angaben</h2>
        <div className="grid grid--2" style={{ marginTop: 12 }}>
          <Field label="Name">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="E-Mail-Adresse" hint="Die Anmeldeadresse kann derzeit nicht geändert werden.">
            {(p) => <Input {...p} value={session?.email ?? ''} readOnly />}
          </Field>
        </div>
        <div style={{ marginTop: 12 }}>
          <Button
            variant="primary"
            loading={busy === 'name'}
            disabled={name.trim().length < 2 || name.trim() === session?.displayName}
            onClick={() =>
              run('name', async () => {
                try {
                  await apiPost('/api/me/profile', { displayName: name.trim() });
                  await refresh();
                  toast.push({ tone: 'success', title: 'Name gespeichert' });
                } catch (err) {
                  toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
                }
              })
            }
          >
            Speichern
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="card__title">
          <KeyRound size={20} aria-hidden /> Passwort ändern
        </h2>
        <form
          className="stack"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            setPwError(null);
            if (pw.next !== pw.repeat) {
              setPwError('Die neuen Passwörter stimmen nicht überein.');
              return;
            }
            void run('pw', async () => {
              try {
                await apiPost('/api/auth/password/change', { currentPassword: pw.current, newPassword: pw.next });
                setPw({ current: '', next: '', repeat: '' });
                toast.push({ tone: 'success', title: 'Passwort geändert', text: 'Andere Sitzungen wurden abgemeldet.' });
                void sec.refetch();
              } catch (err) {
                setPwError(errorMessage(err));
              }
            });
          }}
        >
          <Field label="Aktuelles Passwort">{(p) => <Input {...p} type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />}</Field>
          <div className="grid grid--2">
            <Field label="Neues Passwort" hint="Mindestens 10 Zeichen, nicht die E-Mail-Adresse.">
              {(p) => <Input {...p} type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />}
            </Field>
            <Field label="Neues Passwort wiederholen">{(p) => <Input {...p} type="password" autoComplete="new-password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} />}</Field>
          </div>
          {pwError ? <Notice tone="error">{pwError}</Notice> : null}
          <div>
            <Button type="submit" variant="primary" loading={busy === 'pw'} disabled={!pw.current || pw.next.length < 10}>
              Passwort ändern
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div className="card__header">
          <h2 className="card__title">
            <ShieldCheck size={20} aria-hidden /> Zwei-Faktor-Anmeldung
          </h2>
          {sec.data ? <Badge tone={sec.data.mfaEnabled ? 'success' : 'neutral'}>{sec.data.mfaEnabled ? 'Aktiv' : 'Nicht aktiv'}</Badge> : null}
        </div>
        {recovery ? (
          <Notice tone="warning" title="Wiederherstellungscodes – jetzt sicher aufbewahren">
            Jeder Code kann einmal statt des App-Codes verwendet werden. Sie werden nicht erneut angezeigt.
            <code className="recovery-codes">{recovery.join('  ')}</code>
            <div style={{ marginTop: 8 }}>
              <Button size="sm" onClick={() => setRecovery(null)}>
                Ich habe die Codes gesichert
              </Button>
            </div>
          </Notice>
        ) : null}
        {sec.data && !sec.data.mfaEnabled && !mfa ? (
          <div className="stack">
            <p className="muted">Schütze dein Konto zusätzlich mit einer Authenticator-App (TOTP).</p>
            <div>
              <Button
                loading={busy === 'mfa-start'}
                onClick={() =>
                  run('mfa-start', async () => {
                    try {
                      setMfa(await apiPost<{ secret: string; uri: string }>('/api/auth/mfa/setup'));
                    } catch (err) {
                      setMfaError(errorMessage(err));
                    }
                  })
                }
              >
                Einrichten
              </Button>
            </div>
          </div>
        ) : null}
        {mfa ? (
          <div className="stack">
            <p>
              Füge in deiner Authenticator-App ein neues Konto hinzu und gib diesen Schlüssel ein (oder öffne den Link auf dem Smartphone):
            </p>
            <code className="secret">{mfa.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            <a href={mfa.uri} className="small">
              In Authenticator-App öffnen
            </a>
            <Field label="6-stelliger Code aus der App">{(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />}</Field>
            <div className="row">
              <Button
                variant="primary"
                loading={busy === 'mfa-confirm'}
                disabled={code.length !== 6}
                onClick={() =>
                  run('mfa-confirm', async () => {
                    try {
                      const r = await apiPost<{ recoveryCodes: string[] }>('/api/auth/mfa/confirm', { code });
                      setRecovery(r.recoveryCodes);
                      setMfa(null);
                      setCode('');
                      await refresh();
                      void sec.refetch();
                    } catch (err) {
                      setMfaError(errorMessage(err));
                    }
                  })
                }
              >
                Bestätigen und aktivieren
              </Button>
              <Button variant="ghost" onClick={() => setMfa(null)}>
                Abbrechen
              </Button>
            </div>
          </div>
        ) : null}
        {sec.data?.mfaEnabled && !recovery ? (
          <div className="stack">
            <p className="muted">Zum Deaktivieren ist ein aktueller Code aus der App oder ein Wiederherstellungscode nötig.</p>
            <div className="row">
              <Input aria-label="Code zum Deaktivieren" placeholder="Code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value.trim())} style={{ maxWidth: 200 }} />
              <Button
                loading={busy === 'mfa-disable'}
                disabled={code.length < 6}
                onClick={() =>
                  run('mfa-disable', async () => {
                    try {
                      await apiPost('/api/auth/mfa/disable', { code });
                      setCode('');
                      await refresh();
                      void sec.refetch();
                      toast.push({ tone: 'success', title: 'Zwei-Faktor-Anmeldung deaktiviert' });
                    } catch (err) {
                      setMfaError(errorMessage(err));
                    }
                  })
                }
              >
                Deaktivieren
              </Button>
            </div>
          </div>
        ) : null}
        {mfaError ? <Notice tone="error">{mfaError}</Notice> : null}
      </Card>

      <Card>
        <div className="card__header">
          <h2 className="card__title">Sitzungen</h2>
          {sec.data ? <span className="muted small">{sec.data.activeSessions} aktive Sitzung{sec.data.activeSessions === 1 ? '' : 'en'}</span> : null}
        </div>
        <p className="muted">Melde alle anderen Geräte ab, z. B. nach Geräteverlust.</p>
        <div style={{ marginTop: 10 }}>
          <Button
            icon={<LogOut size={16} />}
            loading={busy === 'sessions'}
            disabled={(sec.data?.activeSessions ?? 0) <= 1}
            onClick={() =>
              run('sessions', async () => {
                const r = await apiPost<{ revoked: number }>('/api/auth/sessions/revoke-others');
                toast.push({ tone: 'success', title: `${r.revoked} Sitzung${r.revoked === 1 ? '' : 'en'} abgemeldet` });
                void sec.refetch();
              })
            }
          >
            Andere Sitzungen abmelden
          </Button>
        </div>
      </Card>
    </div>
  );
}
