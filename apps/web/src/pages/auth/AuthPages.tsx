/**
 * Registrierung, Anmeldung, E-Mail-Bestätigung, Passwort-Reset, MFA (O01–O08).
 * Meldungen bewusst generisch (Schutz vor Konto-Enumeration).
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { MailCheck, ShieldCheck } from 'lucide-react';
import { apiPost, ApiError, errorMessage } from '../../app/api';
import { useSession } from '../../app/session';
import { BareShell } from '../../components/shell/AppShell';
import { Button, Card, Field, Input, Notice } from '../../components/ui';
import { useEnvironment } from '../../components/EnvironmentBanner';

function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <BareShell>
      <div className="auth">
        <Card className="auth__card" glow>
          <h1>{title}</h1>
          {subtitle ? <p className="muted" style={{ marginBottom: 20 }}>{subtitle}</p> : null}
          {children}
        </Card>
      </div>
    </BareShell>
  );
}

function SocialLogin() {
  const { authProvider } = useSession();
  // O02/O03: Offizielle Google-/Microsoft-Anmeldung läuft über Supabase Auth.
  if (authProvider !== 'supabase') {
    return (
      <Notice tone="info">
        Anmeldung mit Google oder Microsoft ist verfügbar, sobald Supabase Auth mit den OAuth-Zugängen eingerichtet ist (siehe Zugangsliste).
      </Notice>
    );
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <a className="btn btn--block" href="/api/auth/oauth/google">
        Mit Google anmelden
      </a>
      <a className="btn btn--block" href="/api/auth/oauth/azure">
        Mit Microsoft anmelden
      </a>
    </div>
  );
}

/** Nur interne Ziele zulassen (kein Open Redirect über ?next=). */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiPost('/api/auth/login', { email, password });
      await refresh();
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Willkommen zurück" subtitle="Melde dich bei OKUN Growth an.">
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="E-Mail-Adresse">{(p) => <Input {...p} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Passwort">{(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!email || !password}>
          Anmelden
        </Button>
        <div className="row row--between small">
          <Link to="/forgot-password">Passwort vergessen?</Link>
          <Link to="/register">Konto erstellen</Link>
        </div>
        <SocialLogin />
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ displayName: '', email: '', password: '', acceptTerms: false, acceptPrivacy: false });
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      await apiPost('/api/auth/register', form);
      navigate(`/check-email?email=${encodeURIComponent(form.email)}`);
    } catch (err) {
      if (err instanceof ApiError) {
        const d = err.details as { problems?: string[] } | null;
        setProblems(d?.problems ?? []);
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Konto erstellen" subtitle="Starte mit OKUN Growth. Die Registrierung löst keine kostenpflichtige Buchung aus.">
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Dein Name">{(p) => <Input {...p} autoComplete="name" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />}</Field>
        <Field label="E-Mail-Adresse">{(p) => <Input {...p} type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
        <Field label="Passwort" hint="Mindestens 10 Zeichen. Eine längere Passphrase ist sicherer als Sonderzeichen-Regeln." error={problems.length ? problems.join(' · ') : null}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.acceptTerms} onChange={(e) => setForm({ ...form, acceptTerms: e.target.checked })} />
          <span>
            Ich akzeptiere die <Link to="/legal/agb" target="_blank">AGB</Link> (Entwurf, Version wird protokolliert).
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.acceptPrivacy} onChange={(e) => setForm({ ...form, acceptPrivacy: e.target.checked })} />
          <span>
            Ich habe die <Link to="/legal/datenschutz" target="_blank">Datenschutzinformationen</Link> gelesen.
          </span>
        </label>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!form.email || !form.password || !form.acceptTerms || !form.acceptPrivacy}>
          Konto erstellen
        </Button>
        <p className="small muted">
          Bereits registriert? <Link to="/login">Zur Anmeldung</Link>
        </p>
        <SocialLogin />
      </form>
    </AuthLayout>
  );
}

export function CheckEmailPage() {
  const [params] = useSearchParams();
  const email = params.get('email') ?? '';
  const [sent, setSent] = useState(false);
  return (
    <AuthLayout title="Prüfe dein Postfach">
      <div className="stack">
        <MailCheck size={40} color="var(--brand)" aria-hidden />
        <p>
          Wenn die Adresse <strong>{email}</strong> gültig ist, haben wir dir eine E-Mail geschickt. Bestätige den Link, um fortzufahren. Der Link ist 24 Stunden gültig.
        </p>
        <Button
          disabled={!email || sent}
          onClick={async () => {
            await apiPost('/api/auth/resend-verification', { email });
            setSent(true);
          }}
        >
          {sent ? 'Erneut gesendet' : 'Bestätigungs-E-Mail erneut senden'}
        </Button>
        <DevMailHint />
        <Link to="/login">Zur Anmeldung</Link>
      </div>
    </AuthLayout>
  );
}

/** Ohne E-Mail-Versand (Entwicklung bzw. Testumgebung) landen E-Mails im Postausgang – Hinweis darauf. */
function DevMailHint() {
  const env = useEnvironment();
  if (import.meta.env.DEV) {
    return (
      <Notice tone="sandbox" title="Entwicklungsmodus">
        E-Mails werden lokal nicht versendet. Du findest sie unter <a href="/dev/mail">/dev/mail</a>.
      </Notice>
    );
  }
  if (env.data?.stage === 'staging' && env.data.emailDelivery === 'outbox') {
    return (
      <Notice tone="sandbox" title="Testumgebung">
        In dieser Testumgebung werden keine E-Mails versendet. Den Bestätigungslink erhältst du vom OKUN-Team (Superadmin, E-Mail-Postausgang).
      </Notice>
    );
  }
  return null;
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const { refresh, session } = useSession();
  const [state, setState] = useState<'pending' | 'ok' | 'error'>('pending');
  const started = useRef(false);
  useEffect(() => {
    // Den Einmal-Link nur einmal einlösen (StrictMode/Neuladen); ein Erfolg wird nie zum Fehler herabgestuft
    if (started.current) return;
    started.current = true;
    const token = params.get('token') ?? params.get('token_hash');
    if (!token) {
      setState('error');
      return;
    }
    apiPost<{ ok: boolean }>('/api/auth/verify', { token })
      .then(async (r) => {
        setState((s) => (s === 'ok' || r.ok ? 'ok' : 'error'));
        await refresh();
      })
      .catch(() => setState((s) => (s === 'ok' ? s : 'error')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <AuthLayout title="E-Mail-Bestätigung">
      {state === 'pending' ? <p>Wird geprüft …</p> : null}
      {state === 'ok' ? (
        <div className="stack">
          <Notice tone="info" title="Bestätigt">Deine E-Mail-Adresse ist bestätigt.</Notice>
          <Link className="btn btn--primary" to={session ? '/' : '/login'}>
            Weiter
          </Link>
        </div>
      ) : null}
      {state === 'error' ? (
        <div className="stack">
          <Notice tone="error" title="Link ungültig oder abgelaufen">Fordere auf der Anmeldeseite eine neue Bestätigungs-E-Mail an.</Notice>
          <Link to="/login">Zur Anmeldung</Link>
        </div>
      ) : null}
    </AuthLayout>
  );
}

export function VerifyPendingPage() {
  const { session } = useSession();
  return (
    <AuthLayout title="Bitte bestätige deine E-Mail" subtitle="Bevor du loslegen kannst, bestätige bitte deine E-Mail-Adresse.">
      <CheckEmailInner email={session?.email ?? ''} />
    </AuthLayout>
  );
}

/** Gesperrtes oder geschlossenes Unternehmenskonto (SA14, SA39): kein Zugriff auf den Kundenbereich. */
export function TenantInactivePage() {
  const { session, refresh } = useSession();
  const qc = useQueryClient();
  const current = session?.memberships.find((m) => m.tenantId === session.activeTenantId);
  const others = session?.memberships.filter((m) => m.tenantId !== session.activeTenantId && m.tenantStatus === 'active') ?? [];
  const closed = current?.tenantStatus === 'cancelled';
  return (
    <AuthLayout
      title={closed ? 'Dein Unternehmenskonto ist geschlossen' : 'Dein Unternehmenskonto ist gesperrt'}
      subtitle={current ? `Kein Zugriff auf „${current.tenantName}“.` : undefined}
    >
      <div className="stack">
        {closed ? (
          <p>
            Die Daten werden nach Ablauf der vereinbarten Frist endgültig gelöscht. Rechnungen und Abrechnungsnachweise bewahrt OKUN im Rahmen der gesetzlichen Pflichten auf. Bei Fragen wende dich an den OKUN-Support.
          </p>
        ) : (
          <p>Der Zugriff ist derzeit gesperrt, automatische Abläufe sind pausiert. Bitte wende dich an den OKUN-Support.</p>
        )}
        {others.map((m) => (
          <Button
            key={m.tenantId}
            variant="primary"
            onClick={async () => {
              await apiPost('/api/workspaces/switch', { tenantId: m.tenantId });
              qc.clear();
              await refresh();
            }}
          >
            Zu „{m.tenantName}“ wechseln
          </Button>
        ))}
        <Button
          variant="ghost"
          onClick={async () => {
            await apiPost('/api/auth/logout');
            window.location.assign('/login');
          }}
        >
          Abmelden
        </Button>
      </div>
    </AuthLayout>
  );
}

function CheckEmailInner({ email }: { email: string }) {
  const [sent, setSent] = useState(false);
  return (
    <div className="stack">
      <p>
        Wir haben eine E-Mail an <strong>{email}</strong> geschickt.
      </p>
      <Button
        disabled={sent}
        onClick={async () => {
          await apiPost('/api/auth/resend-verification', { email });
          setSent(true);
        }}
      >
        {sent ? 'Erneut gesendet' : 'Erneut senden'}
      </Button>
      <DevMailHint />
      <Button
        variant="ghost"
        onClick={async () => {
          await apiPost('/api/auth/logout');
          window.location.assign('/login');
        }}
      >
        Abmelden
      </Button>
    </div>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <AuthLayout title="Passwort zurücksetzen" subtitle="Wir senden dir einen sicheren Link (60 Minuten gültig).">
      {done ? (
        <div className="stack">
          <Notice tone="info">Falls ein Konto zu dieser Adresse existiert, haben wir dir eine E-Mail geschickt.</Notice>
          <DevMailHint />
          <Link to="/login">Zur Anmeldung</Link>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            await apiPost('/api/auth/password/forgot', { email }).catch(() => undefined);
            setBusy(false);
            setDone(true);
          }}
        >
          <Field label="E-Mail-Adresse">{(p) => <Input {...p} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Button type="submit" variant="primary" block loading={busy} disabled={!email}>
            Link anfordern
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? params.get('token_hash') ?? '';
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <AuthLayout title="Neues Passwort festlegen">
      {done ? (
        <div className="stack">
          <Notice tone="info">Dein Passwort wurde geändert. Alle Sitzungen wurden abgemeldet.</Notice>
          <Link className="btn btn--primary" to="/login">
            Zur Anmeldung
          </Link>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await apiPost('/api/auth/password/reset', { token, password });
              setDone(true);
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Neues Passwort" hint="Mindestens 10 Zeichen.">
            {(p) => <Input {...p} type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Button type="submit" variant="primary" block loading={busy} disabled={!password || !token}>
            Passwort speichern
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function MfaVerifyPage() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <AuthLayout title="Zweiter Faktor" subtitle="Gib den 6-stelligen Code aus deiner Authenticator-App oder einen Wiederherstellungscode ein.">
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await apiPost('/api/auth/mfa/verify', { code });
            await refresh();
            navigate('/', { replace: true });
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <ShieldCheck size={36} color="var(--brand)" aria-hidden />
        <Field label="Code">{(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.trim())} />}</Field>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" variant="primary" block disabled={code.length < 6}>
          Bestätigen
        </Button>
      </form>
    </AuthLayout>
  );
}

const LEGAL_DOCS = {
  agb: { title: 'Allgemeine Geschäftsbedingungen', key: 'agb' as const },
  datenschutz: { title: 'Datenschutzinformationen', key: 'datenschutz' as const },
};

/**
 * Rechtstexte (O06): Die verbindlichen Texte liefert OKUN. Bis dahin ehrlicher Platzhalter mit der Fassung, die bei der
 * Registrierung protokolliert wird – keine erfundenen Rechtstexte.
 */
export function LegalPage() {
  const { doc } = useParams();
  const env = useEnvironment();
  const [search] = useSearchParams();
  if (doc === 'datenloeschung') {
    // Status-Seite für Löschanfragen über Meta (Data Deletion Callback) und Hinweise zur Löschung
    const code = search.get('code');
    return (
      <AuthLayout title="Datenlöschung">
        <div className="stack">
          {code ? (
            <Notice tone="info" title="Deine Löschanfrage ist eingegangen">
              Bestätigungsnummer: <strong>{code.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)}</strong>
            </Notice>
          ) : null}
          <p>
            Wenn du OKUN Growth in deinen Facebook- bzw. Meta-Business-Einstellungen entfernst oder dort die Löschung deiner Daten anforderst, trennen wir die betroffene Meta-Verbindung sofort und
            löschen die gespeicherten Zugangsdaten. Das Unternehmen, für das die Verbindung bestand, wird darüber benachrichtigt.
          </p>
          <p>
            Weitere Daten (Unternehmenskonto, Kampagnen, Leads) verwaltet das jeweilige Unternehmen in OKUN Growth unter Einstellungen › Datenschutz &amp; Aufbewahrung – dort lassen sich Auskünfte, Löschungen
            und die Schließung des Kontos anstoßen.
          </p>
          <p className="small muted">
            <Link to="/legal/datenschutz">Datenschutzinformationen</Link> · <Link to="/login">Zur Anmeldung</Link>
          </p>
        </div>
      </AuthLayout>
    );
  }
  const entry = doc === 'agb' || doc === 'datenschutz' ? LEGAL_DOCS[doc] : null;
  if (!entry) {
    return (
      <AuthLayout title="Seite nicht gefunden">
        <Link to="/register">Zur Registrierung</Link>
      </AuthLayout>
    );
  }
  const version = env.data?.legalVersions[entry.key];
  return (
    <AuthLayout title={entry.title}>
      <div className="stack">
        <Notice tone="warning" title="Entwurf – verbindlicher Text folgt">
          Den verbindlichen Text stellt OKUN bereit; er wird hier veröffentlicht. Bis dahin gilt diese Seite als Platzhalter.
          {version ? ` Bei der Registrierung wird die Fassung „${version}“ protokolliert.` : null}
        </Notice>
        <p className="small muted">
          <Link to="/register">Zur Registrierung</Link> · <Link to="/login">Zur Anmeldung</Link>
        </p>
      </div>
    </AuthLayout>
  );
}
