/**
 * Eigener Mitarbeiterzugang (SA37): Rollen, Zwei-Faktor-Status und Passwortwechsel – etwa direkt nach der ersten
 * Anmeldung mit dem Startpasswort aus dem Deployment. Beim Wechsel werden alle anderen Sitzungen beendet.
 */
import { useState, type FormEvent } from 'react';
import { KeyRound, UserRound } from 'lucide-react';
import { ApiError, apiPost, errorMessage } from '../../app/api';
import { Button, Field, Input, Notice } from '../../components/ui';
import { ROLE_LABEL, useStaff } from './AdminApp';
import { PageHead } from './AdminPages';

export function AdminAccountPage() {
  const staff = useStaff();
  const [form, setForm] = useState({ current: '', next: '', repeat: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const mismatch = form.repeat.length > 0 && form.next !== form.repeat;
  const tooShort = form.next.length > 0 && form.next.length < 14;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch || tooShort) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await apiPost<{ endedSessions: number }>('/api/admin/auth/password', { currentPassword: form.current, newPassword: form.next });
      setDone(r.endedSessions);
      setForm({ current: '', next: '', repeat: '' });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<UserRound size={28} />} title="Mein Zugang" subtitle="Dein Mitarbeiterkonto im Superadmin – getrennt von Kundenkonten." />
      <section className="card" aria-labelledby="acc-title">
        <h2 className="card__title" id="acc-title">
          Konto
        </h2>
        <dl className="kv">
          <dt>Name</dt>
          <dd>{staff.displayName}</dd>
          <dt>E-Mail-Adresse</dt>
          <dd>{staff.email}</dd>
          <dt>Rollen</dt>
          <dd>{staff.roles.map((r) => ROLE_LABEL[r]).join(', ')}</dd>
          <dt>Zwei-Faktor-Anmeldung</dt>
          <dd>{staff.mfaConfigured ? 'Eingerichtet' : 'Nicht eingerichtet'}</dd>
        </dl>
      </section>
      <section className="card" aria-labelledby="pw-title" style={{ maxWidth: 560 }}>
        <h2 className="card__title" id="pw-title">
          Passwort ändern
        </h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          Mindestens 14 Zeichen; eine lange Passphrase ist sicherer als Sonderzeichen-Regeln. Hast du dich mit einem Startpasswort aus dem Deployment angemeldet, ändere es jetzt und entferne danach die Variable STAFF_BOOTSTRAP_PASSWORD beim Hoster.
        </p>
        {done !== null ? (
          <Notice tone="info" title="Passwort geändert">
            {done === 0 ? 'Es waren keine weiteren Sitzungen aktiv.' : `${done} weitere ${done === 1 ? 'Sitzung wurde' : 'Sitzungen wurden'} beendet.`}
          </Notice>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
          <Field label="Aktuelles Passwort">{(p) => <Input {...p} type="password" autoComplete="current-password" required value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />}</Field>
          <Field label="Neues Passwort" error={tooShort ? 'Mindestens 14 Zeichen' : null}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" required value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />}
          </Field>
          <Field label="Neues Passwort wiederholen" error={mismatch ? 'Die Passwörter stimmen nicht überein' : null}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" required value={form.repeat} onChange={(e) => setForm({ ...form, repeat: e.target.value })} />}
          </Field>
          <div>
            <Button type="submit" variant="primary" icon={<KeyRound size={16} />} loading={busy} disabled={!form.current || !form.next || form.next !== form.repeat || tooShort}>
              Passwort ändern
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
