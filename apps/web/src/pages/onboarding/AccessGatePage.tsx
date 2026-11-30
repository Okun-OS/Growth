/**
 * Zugang freischalten (Vorgabe OKUN): Nach der Registrierung wählt das Unternehmen, ob es direkt einen Tarif bucht
 * (Zugang sofort) oder eine Demo anfragt (Freischaltung durch OKUN nach der Demo). Bis dahin ist der Kundenbereich
 * gesperrt – auch serverseitig.
 */
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, CreditCard, LogOut, Presentation } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiGet, apiPost, errorMessage } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { useSession } from '../../app/session';
import { BareShell } from '../../components/shell/AppShell';
import { Badge, Button, Card, Field, Input, Notice, Skeleton, Textarea } from '../../components/ui';
import { TARIFFS, TariffModal, type BillingDetails } from '../settings/BillingSettings';

interface AccessData {
  access: 'granted' | 'pending';
  companyName: string;
  demoRequests: { id: string; status: 'requested' | 'scheduled' | 'completed' | 'cancelled'; contactName: string; phone: string | null; preferredTimes: string; scheduledFor: string | null; createdAt: string }[];
  demoBookingUrl: string | null;
}

const DEMO_STATUS: Record<string, [string, 'info' | 'success' | 'neutral' | 'warning']> = {
  requested: ['Angefragt', 'info'],
  scheduled: ['Termin vereinbart', 'success'],
  completed: ['Durchgeführt', 'neutral'],
  cancelled: ['Abgesagt', 'warning'],
};

export default function AccessGatePage() {
  const { session, loading, refresh } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const active = session?.memberships.find((m) => m.tenantId === session.activeTenantId);
  const q = useQuery({ queryKey: ['access'], queryFn: () => apiGet<AccessData>('/api/access'), enabled: Boolean(active), refetchInterval: 60_000 });
  const billing = useQuery({ queryKey: ['billing'], queryFn: () => apiGet<{ billingDetails: BillingDetails | null }>('/api/billing'), enabled: Boolean(active) });
  const [tariff, setTariff] = useState<'subscription' | 'performance' | null>(null);

  // Freischaltung durch OKUN während die Seite offen ist → Sitzung aktualisieren und weiter
  useEffect(() => {
    if (q.data?.access === 'granted') void refresh().then(() => navigate('/onboarding', { replace: true }));
  }, [q.data?.access, refresh, navigate]);

  if (loading) return null;
  if (!session) return <Navigate to="/login" replace />;
  if (!session.emailVerified) return <Navigate to="/verify-pending" replace />;
  if (!session.activeTenantId || !active) return <Navigate to="/onboarding/workspace" replace />;
  if (active.tenantAccess === 'granted') return <Navigate to="/onboarding" replace />;

  const logout = async () => {
    await apiPost('/api/auth/logout', {});
    qc.clear();
    await refresh();
    navigate('/login', { replace: true });
  };
  const openDemo = q.data?.demoRequests.find((r) => r.status === 'requested' || r.status === 'scheduled') ?? null;

  return (
    <BareShell>
      <div className="page access" style={{ maxWidth: 1040 }}>
        <header className="access__head">
          <h1>Willkommen bei OKUN Growth</h1>
          <p className="muted">
            Dein Unternehmen „{active.tenantName || q.data?.companyName}“ ist angelegt. Bevor es losgeht, wähle deinen Start: direkt mit einem Tarif oder zuerst eine persönliche Demo.
          </p>
          {params.get('billing') === 'cancelled' ? <Notice tone="warning">Die Tarifbuchung wurde abgebrochen – es wurde nichts gebucht.</Notice> : null}
        </header>

        <div className="grid grid--2 access__options">
          <Card glow>
            <h2 className="card__title">
              <CreditCard size={20} aria-hidden className="cp-accent" /> Direkt starten
            </h2>
            <p className="small muted">Tarif buchen – dein Zugang ist sofort nach Bestätigung der Zahlungsmethode freigeschaltet. Werbebudget zahlst du separat direkt bei Meta bzw. Google.</p>
            <div className="stack" style={{ gap: 10, marginTop: 12 }}>
              {(Object.keys(TARIFFS) as ('subscription' | 'performance')[]).map((k) => (
                <div key={k} className="access__tariff">
                  <div>
                    <strong>{TARIFFS[k].name}</strong>
                    <div className="access__price">
                      {TARIFFS[k].price} <span className="muted small">{TARIFFS[k].unit}</span>
                    </div>
                    <p className="small muted" style={{ margin: 0 }}>
                      {TARIFFS[k].text}
                    </p>
                  </div>
                  <Button variant="primary" onClick={() => setTariff(k)} disabled={billing.isLoading}>
                    Auswählen
                  </Button>
                </div>
              ))}
              <p className="muted small" style={{ margin: 0 }}>
                Preise zzgl. Umsatzsteuer. Die beiden Tarife sind nicht kombinierbar.
              </p>
            </div>
          </Card>

          <Card>
            <h2 className="card__title">
              <Presentation size={20} aria-hidden className="cp-accent" /> Demo buchen
            </h2>
            <p className="small muted">OKUN zeigt dir OKUN Growth in einer persönlichen Demo. Danach schaltet OKUN deinen Zugang frei.</p>
            {q.isLoading ? <Skeleton height={160} /> : openDemo ? <DemoStatus demo={openDemo} /> : null}
            {q.data?.demoBookingUrl ? (
              <a className="btn btn--outline" href={q.data.demoBookingUrl} target="_blank" rel="noreferrer noopener" style={{ marginTop: 10 }}>
                <CalendarClock size={16} aria-hidden /> Termin direkt auswählen
              </a>
            ) : null}
            {!q.isLoading ? <DemoForm defaultName={session.displayName} existing={openDemo} /> : null}
          </Card>
        </div>

        <p className="muted small access__foot">
          Angemeldet als {session.email}.{' '}
          <button type="button" className="link-button" onClick={() => void logout()}>
            <LogOut size={14} aria-hidden /> Abmelden
          </button>
        </p>
      </div>
      <TariffModal tariff={tariff} details={billing.data?.billingDetails ?? null} onClose={() => setTariff(null)} returnPath="/access" />
    </BareShell>
  );
}

function DemoStatus({ demo }: { demo: AccessData['demoRequests'][number] }) {
  const [label, tone] = DEMO_STATUS[demo.status] ?? ['Angefragt', 'info'];
  return (
    <Notice tone="info" title="Deine Demo-Anfrage">
      <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Badge tone={tone}>{label}</Badge>
        {demo.scheduledFor ? (
          <span>
            <CheckCircle2 size={14} aria-hidden /> Termin: {formatDateTimeDe(demo.scheduledFor)}
          </span>
        ) : (
          <span>gesendet am {formatDateTimeDe(demo.createdAt)} – OKUN meldet sich zur Terminabstimmung.</span>
        )}
      </span>
    </Notice>
  );
}

function DemoForm({ defaultName, existing }: { defaultName: string; existing: AccessData['demoRequests'][number] | null }) {
  const [f, setF] = useState({ contactName: existing?.contactName ?? defaultName ?? '', phone: existing?.phone ?? '', preferredTimes: existing?.preferredTimes ?? '', message: '' });
  const [sent, setSent] = useState(false);
  const send = useActionMutation<typeof f, { demoRequestId: string }>('access.requestDemo', { invalidate: [['access']], onSuccess: () => setSent(true) });
  const valid = f.contactName.trim().length >= 2;
  return (
    <form
      className="stack"
      style={{ gap: 10, marginTop: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) send.mutate(f);
      }}
    >
      <Field label="Ansprechpartner:in">{(p) => <Input {...p} autoComplete="name" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} />}</Field>
      <Field label="Telefon (optional)">{(p) => <Input {...p} type="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
      <Field label="Wunschtermine (optional)" hint="z. B. „Di oder Do vormittags“">
        {(p) => <Input {...p} value={f.preferredTimes} maxLength={500} onChange={(e) => setF({ ...f, preferredTimes: e.target.value })} />}
      </Field>
      <Field label="Worum geht es dir? (optional)">{(p) => <Textarea {...p} rows={3} maxLength={2000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />}</Field>
      {send.isError ? <Notice tone="error">{errorMessage(send.error)}</Notice> : null}
      {sent ? <Notice tone="info">Danke! Deine Anfrage ist bei OKUN eingegangen.</Notice> : null}
      <div>
        <Button type="submit" variant={existing ? 'outline' : 'primary'} loading={send.isPending} disabled={!valid}>
          {existing ? 'Anfrage aktualisieren' : 'Demo anfragen'}
        </Button>
      </div>
    </form>
  );
}
