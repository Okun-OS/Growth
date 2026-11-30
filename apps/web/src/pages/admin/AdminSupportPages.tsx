/**
 * Superadmin – Support-Zugriff (SA16), Kunden anlegen (SA10), Berichte und Exporte (SA06, SA33–SA35).
 * Support: befristet, begründet, protokolliert, standardmäßig lesend; Schreibzugriff nur mit Freigabe einer
 * zweiten Person. Berichte ausschließlich aus Datenbankwerten mit Definition, Zeitraum und Datenstand.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, BarChart3, Download, Eye, KeyRound, LifeBuoy, Lock, MailPlus, ShieldCheck, Timer, UserPlus, XCircle } from 'lucide-react';
import { formatDateTimeDe } from '@okun/shared';
import { apiPost, errorMessage } from '../../app/api';
import { Badge, Button, EmptyState, Field, Input, Modal, Notice, Select, Skeleton, Textarea, useToast } from '../../components/ui';
import { eur, hasRole, useStaff } from './AdminApp';
import { PageHead, useAdmin, useAdminPost } from './AdminPages';
import { OnboardingDropOffTable } from './AdminOnboarding';

interface SupportSessionRow {
  id: string;
  staffId: string;
  targetTenantId: string;
  reason: string;
  mode: 'read' | 'write';
  startsAt: string;
  expiresAt: string;
  endedAt: string | null;
  approvedByStaffId: string | null;
  state: 'pending' | 'active' | 'expired' | 'ended';
  staffName: string;
  tenantName: string;
  approvedByName: string | null;
  own: boolean;
}

const STATE: Record<SupportSessionRow['state'], [string, 'success' | 'warning' | 'neutral' | 'error']> = { active: ['aktiv', 'success'], pending: ['wartet auf Freigabe', 'warning'], expired: ['abgelaufen', 'neutral'], ended: ['beendet', 'neutral'] };

function minutesLeft(iso: string) {
  return Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
}

// ---------------------------------------------------------------- Kunden anlegen (SA10)

export function CreateCustomerButton() {
  const staff = useStaff();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', ownerEmail: '', timezone: 'Europe/Berlin' });
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!hasRole(staff, 'management', 'support')) return null;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await apiPost<{ tenantId: string }>('/api/admin/tenants', f);
      toast.push({ tone: 'success', title: 'Kunde angelegt', text: 'Die Einladung an die Inhaberin bzw. den Inhaber wurde versendet.' });
      setOpen(false);
      navigate(`/admin/tenants/${r.tenantId}`);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht angelegt', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="primary" icon={<UserPlus size={16} />} onClick={() => setOpen(true)}>
        Kunde anlegen
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Kunde anlegen"
        footer={
          <Button variant="primary" loading={busy} disabled={f.name.trim().length < 2 || !/^\S+@\S+\.\S+$/.test(f.ownerEmail)} onClick={() => void submit()}>
            Anlegen und einladen
          </Button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          <Field label="Unternehmensname">{(p) => <Input {...p} value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />}</Field>
          <Field label="E-Mail der Inhaberin bzw. des Inhabers">{(p) => <Input {...p} type="email" value={f.ownerEmail} onChange={(e) => setF({ ...f, ownerEmail: e.target.value })} />}</Field>
          <Field label="Zeitzone">{(p) => <Input {...p} value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} />}</Field>
          <Notice tone="info">Es wird nur der Workspace mit einer Einladung angelegt – kein Vertrag, keine Kosten und keine Werbeschaltung. Tarif, Profil und Freigaben erledigt der Kunde selbst.</Notice>
        </div>
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------- Support-Karte in der Kundendetailansicht

export function TenantSupportCard({ tenantId, tickets }: { tenantId: string; tickets: { id: string; subject: string }[] }) {
  const staff = useStaff();
  const navigate = useNavigate();
  const sessions = useAdmin<SupportSessionRow[]>(['support-sessions', tenantId], '/api/admin/support/sessions', { tenantId });
  const invite = useAdmin<{ hasOwner: boolean; invitation: { email: string; createdAt: string; expiresAt: string; acceptedAt: string | null; revokedAt: string | null } | null }>(['owner-invite', tenantId], `/api/admin/tenants/${tenantId}/owner-invite`);
  const resend = useAdminPost<object>(`/api/admin/tenants/${tenantId}/resend-invite`, [['owner-invite', tenantId]], 'Einladung erneut gesendet');
  const start = useAdminPost<{ tenantId: string; reason: string; minutes: number; mode: 'read' | 'write'; ticketId: string | null }>('/api/admin/support/sessions', [['support-sessions']], 'Supportsitzung gestartet');
  const [f, setF] = useState({ reason: '', minutes: '60', mode: 'read' as 'read' | 'write', ticketId: '' });
  const can = hasRole(staff, 'support', 'management', 'tech');
  const mine = (sessions.data ?? []).find((s) => s.own && (s.state === 'active' || s.state === 'pending'));
  return (
    <section className="card stack" style={{ gap: 12 }}>
      <h2 className="card__title">
        <Lock size={18} aria-hidden /> Kontrollierter Support-Zugriff
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        Befristet, begründet und protokolliert; standardmäßig lesend. Schreibzugriff nur für ausgewählte unterstützende Aktionen und erst nach Freigabe durch eine zweite Person aus der Geschäftsführung. Der Kunde wird informiert –
        keine Passwortübernahme, keine versteckten Aktionen.
      </p>
      {invite.data && !invite.data.hasOwner ? (
        <Notice tone="warning" title="Noch keine Inhaberin bzw. kein Inhaber">
          {invite.data.invitation ? `Einladung an ${invite.data.invitation.email} vom ${formatDateTimeDe(invite.data.invitation.createdAt)}${invite.data.invitation.revokedAt ? ' (ersetzt)' : ''}.` : 'Keine Einladung vorhanden.'}{' '}
          {hasRole(staff, 'management', 'support') && invite.data.invitation ? (
            <Button size="sm" icon={<MailPlus size={14} />} loading={resend.isPending} onClick={() => resend.mutate({})}>
              Einladung erneut senden
            </Button>
          ) : null}
        </Notice>
      ) : null}
      {mine ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Badge tone={STATE[mine.state][1]}>{STATE[mine.state][0]}</Badge>
          <span className="small">
            Deine Sitzung ({mine.mode === 'write' ? 'Schreibzugriff' : 'lesend'}) · noch {minutesLeft(mine.expiresAt)} Min.
          </span>
          {mine.state === 'active' ? (
            <Button size="sm" variant="primary" icon={<Eye size={14} />} onClick={() => navigate(`/admin/support/sessions/${mine.id}`)}>
              Kundensicht öffnen
            </Button>
          ) : null}
        </div>
      ) : can ? (
        <div className="stack" style={{ gap: 10 }}>
          <Field label="Begründung (wird protokolliert und dem Kunden angezeigt)">{(p) => <Textarea {...p} rows={2} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />}</Field>
          <div className="grid grid--3">
            <Field label="Dauer">
              {(p) => (
                <Select {...p} value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })}>
                  <option value="15">15 Minuten</option>
                  <option value="30">30 Minuten</option>
                  <option value="60">60 Minuten</option>
                  <option value="120">2 Stunden</option>
                  <option value="240">4 Stunden</option>
                </Select>
              )}
            </Field>
            <Field label="Zugriff">
              {(p) => (
                <Select {...p} value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as 'read' | 'write' })}>
                  <option value="read">Lesend</option>
                  <option value="write">Schreibzugriff (Freigabe nötig)</option>
                </Select>
              )}
            </Field>
            <Field label="Supportfall (optional)">
              {(p) => (
                <Select {...p} value={f.ticketId} onChange={(e) => setF({ ...f, ticketId: e.target.value })}>
                  <option value="">Ohne Supportfall</option>
                  {tickets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.subject}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div>
            <Button variant="primary" icon={<KeyRound size={16} />} loading={start.isPending} disabled={f.reason.trim().length < 10} onClick={() => start.mutate({ tenantId, reason: f.reason.trim(), minutes: Number(f.minutes), mode: f.mode, ticketId: f.ticketId || null })}>
              {f.mode === 'write' ? 'Schreibzugriff beantragen' : 'Lesesitzung starten'}
            </Button>
          </div>
        </div>
      ) : (
        <p className="muted small">Deine Rolle erlaubt keinen Support-Zugriff.</p>
      )}
      {sessions.data?.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Beginn</th>
                <th scope="col">Mitarbeiter:in</th>
                <th scope="col">Zugriff</th>
                <th scope="col">Grund</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {sessions.data.slice(0, 10).map((s) => (
                <tr key={s.id}>
                  <td className="small">{formatDateTimeDe(s.startsAt)}</td>
                  <td className="small">{s.staffName}</td>
                  <td className="small">
                    {s.mode === 'write' ? `Schreibzugriff${s.approvedByName ? ` (freigegeben von ${s.approvedByName})` : ''}` : 'lesend'}
                  </td>
                  <td className="small">{s.reason}</td>
                  <td>
                    <Badge tone={STATE[s.state][1]}>{STATE[s.state][0]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- Freigaben und offene Sitzungen (Supportseite)

export function SupportSessionsPanel() {
  const staff = useStaff();
  const q = useAdmin<SupportSessionRow[]>(['support-sessions', 'open'], '/api/admin/support/sessions', { scope: 'open' });
  const decide = useAdminPost<{ id: string; approve: boolean; note: string }>((b) => `/api/admin/support/sessions/${b.id}/decide`, [['support-sessions']], 'Entscheidung gespeichert');
  const end = useAdminPost<{ id: string }>((b) => `/api/admin/support/sessions/${b.id}/end`, [['support-sessions']], 'Sitzung beendet');
  const rows = q.data ?? [];
  const pending = rows.filter((r) => r.state === 'pending');
  const active = rows.filter((r) => r.state === 'active');
  return (
    <section className="card stack" style={{ gap: 12 }}>
      <h2 className="card__title">
        <ShieldCheck size={18} aria-hidden /> Support-Zugriffe
      </h2>
      {!rows.length ? <p className="muted small">Keine offenen Supportsitzungen.</p> : null}
      {pending.map((s) => (
        <div key={s.id} className="admin-alert admin-alert--warning" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span className="small">
            <strong>{s.staffName}</strong> beantragt Schreibzugriff für <strong>{s.tenantName}</strong>: {s.reason}
          </span>
          {hasRole(staff, 'management') && !s.own ? (
            <span className="row" style={{ gap: 6 }}>
              <Button size="sm" variant="primary" loading={decide.isPending} onClick={() => decide.mutate({ id: s.id, approve: true, note: '' })}>
                Freigeben
              </Button>
              <Button size="sm" variant="ghost" icon={<XCircle size={14} />} onClick={() => decide.mutate({ id: s.id, approve: false, note: '' })}>
                Ablehnen
              </Button>
            </span>
          ) : (
            <span className="muted small">{s.own ? 'Freigabe durch eine zweite Person ausstehend' : 'Freigabe durch die Geschäftsführung'}</span>
          )}
        </div>
      ))}
      {active.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Kunde</th>
                <th scope="col">Mitarbeiter:in</th>
                <th scope="col">Zugriff</th>
                <th scope="col">Restzeit</th>
                <th scope="col" aria-label="Aktionen" />
              </tr>
            </thead>
            <tbody>
              {active.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link to={`/admin/tenants/${s.targetTenantId}`}>{s.tenantName}</Link>
                  </td>
                  <td className="small">{s.staffName}</td>
                  <td className="small">{s.mode === 'write' ? 'Schreibzugriff' : 'lesend'}</td>
                  <td className="small">
                    <Timer size={12} aria-hidden /> {minutesLeft(s.expiresAt)} Min.
                  </td>
                  <td>
                    <span className="row" style={{ gap: 6 }}>
                      {s.own ? <Link className="btn btn--sm" to={`/admin/support/sessions/${s.id}`}>Kundensicht</Link> : null}
                      {s.own || hasRole(staff, 'management') ? (
                        <Button size="sm" variant="ghost" onClick={() => end.mutate({ id: s.id })}>
                          Beenden
                        </Button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- Kundensicht während einer Supportsitzung

const SECTIONS = [
  { key: 'overview', label: 'Übersicht' },
  { key: 'campaigns', label: 'Kampagnen' },
  { key: 'integrations', label: 'Integrationen' },
  { key: 'leads', label: 'Leads (minimiert)' },
  { key: 'setter', label: 'Setter' },
  { key: 'errors', label: 'Fehler' },
] as const;

interface ViewResult {
  section: string;
  session: { id: string; mode: 'read' | 'write'; expiresAt: string; approved: boolean };
  data: Record<string, unknown>;
  failedJobs: { id: number; queue: string; status: string; lastError: string | null; createdAt: string }[];
}

export function AdminSupportSessionPage() {
  const { id = '' } = useParams();
  const [section, setSection] = useState<(typeof SECTIONS)[number]['key']>('overview');
  const view = useAdmin<ViewResult>(['support-view', id, section], `/api/admin/support/sessions/${id}/view/${section}`);
  const end = useAdminPost<object>(`/api/admin/support/sessions/${id}/end`, [['support-sessions']], 'Sitzung beendet');
  const act = useAdminPost<{ name: string; input: Record<string, unknown> }>(`/api/admin/support/sessions/${id}/action`, [['support-view', id]], 'Aktion ausgeführt – Kunde wurde informiert');
  const navigate = useNavigate();
  const v = view.data;
  const writable = v?.session.mode === 'write' && v.session.approved;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Link to="/admin/support" className="small">
        <ArrowLeft size={14} aria-hidden /> Zurück zum Support
      </Link>
      <PageHead
        icon={<LifeBuoy size={28} />}
        title="Kundensicht (Supportsitzung)"
        subtitle="Jeder Abruf wird protokolliert. Personenbezogene Daten sind minimiert."
        actions={
          <Button
            variant="danger"
            onClick={() =>
              end.mutate(
                {},
                {
                  onSuccess: () => navigate('/admin/support'),
                },
              )
            }
          >
            Sitzung beenden
          </Button>
        }
      />
      {view.isError ? <Notice tone="error">{errorMessage(view.error)}</Notice> : null}
      {v ? (
        <Notice tone={writable ? 'warning' : 'info'}>
          {writable ? 'Schreibzugriff freigegeben' : 'Lesender Zugriff'} · endet {formatDateTimeDe(v.session.expiresAt)} (noch {minutesLeft(v.session.expiresAt)} Min.)
        </Notice>
      ) : null}
      <div className="segmented" role="group" aria-label="Bereiche der Kundensicht">
        {SECTIONS.map((s) => (
          <button key={s.key} type="button" className="segmented__item" aria-pressed={section === s.key} onClick={() => setSection(s.key)}>
            {s.label}
          </button>
        ))}
      </div>
      {!v ? (
        view.isLoading ? <Skeleton height={240} /> : null
      ) : (
        <section className="card">
          <SectionView v={v} writable={writable} onAction={(name, input) => act.mutate({ name, input })} busy={act.isPending} />
        </section>
      )}
    </div>
  );
}

function SectionView({ v, writable, onAction, busy }: { v: ViewResult; writable: boolean; onAction: (name: string, input: Record<string, unknown>) => void; busy: boolean }) {
  const d = v.data as Record<string, any>;
  if (v.section === 'overview') {
    const c = d.counts ?? {};
    return (
      <dl className="dl dl--2">
        <dt>Unternehmen</dt>
        <dd>
          {d.tenant?.name} ({d.tenant?.statusLabel})
        </dd>
        <dt>Branche</dt>
        <dd>{d.profile?.industry || '–'}</dd>
        <dt>Kampagnen</dt>
        <dd>
          {c.campaigns} (aktiv: {c.activeCampaigns})
        </dd>
        <dt>Leads</dt>
        <dd>
          {c.leads} gesamt · {c.leads30} in 30 Tagen · {c.testLeads} Testleads
        </dd>
        <dt>Mitglieder</dt>
        <dd>{c.members}</dd>
        <dt>Verbindungen</dt>
        <dd>
          {c.integrations} ({c.brokenIntegrations} gestört)
        </dd>
      </dl>
    );
  }
  if (v.section === 'campaigns') {
    const rows = (d.rows ?? []) as { id: string; name: string; statusLabel: string; platforms: { platformLabel: string; statusLabel: string; lastError: unknown }[] }[];
    if (!rows.length) return <EmptyState title="Keine Kampagnen" />;
    return (
      <div className="table-wrap">
        <table className="table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <th scope="row">{r.name}</th>
                <td className="small">{r.statusLabel}</td>
                <td className="small">{r.platforms.map((p) => `${p.platformLabel}: ${p.statusLabel}`).join(', ') || '–'}</td>
                <td>{writable && r.platforms.length ? <Button size="sm" loading={busy} onClick={() => onAction('campaign.syncStatus', { campaignId: r.id })}>Status abgleichen</Button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (v.section === 'integrations') {
    const rows = (d.rows ?? []) as { id: string; providerName: string; mode: string; statusLabel: string; lastSuccessAt: string | null; lastError: { message: string } | null }[];
    if (!rows.length) return <EmptyState title="Keine Verbindungen" />;
    return (
      <div className="table-wrap">
        <table className="table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <th scope="row">
                  {r.providerName} <span className="muted small">({r.mode === 'sandbox' ? 'Testmodus' : 'Live'})</span>
                </th>
                <td className="small">{r.statusLabel}</td>
                <td className="small">{r.lastSuccessAt ? `zuletzt erfolgreich ${formatDateTimeDe(r.lastSuccessAt)}` : '–'}</td>
                <td className="small">{r.lastError?.message ?? ''}</td>
                <td>{writable ? <Button size="sm" loading={busy} onClick={() => onAction('integration.test', { connectionId: r.id })}>Verbindung testen</Button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (v.section === 'leads') {
    const rows = (d.rows ?? []) as { id: string; receivedAt: string; sourceLabel: string; stageLabel: string; qualificationLabel: string; isTest: boolean; crmLabel: string; email: string }[];
    return (
      <div className="stack" style={{ gap: 10 }}>
        {writable ? (
          <div>
            <Button size="sm" loading={busy} onClick={() => onAction('crm.retryFailed', {})}>
              Fehlgeschlagene CRM-Übertragungen wiederholen
            </Button>
          </div>
        ) : null}
        {!rows.length ? (
          <EmptyState title="Keine Leads" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Eingang</th>
                  <th scope="col">Quelle</th>
                  <th scope="col">Phase</th>
                  <th scope="col">Qualifizierung</th>
                  <th scope="col">CRM</th>
                  <th scope="col">E-Mail (maskiert)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="small">
                      {formatDateTimeDe(r.receivedAt)} {r.isTest ? <Badge tone="warning">Test</Badge> : null}
                    </td>
                    <td className="small">{r.sourceLabel}</td>
                    <td className="small">{r.stageLabel}</td>
                    <td className="small">{r.qualificationLabel}</td>
                    <td className="small">{r.crmLabel}</td>
                    <td className="small">{r.email}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }
  if (v.section === 'setter') {
    const cfgs = (d.configs ?? []) as { id: string; campaignId: string | null; status: string; statusLabel: string; publishedVersionNo: number | null }[];
    return (
      <div className="stack" style={{ gap: 10 }}>
        <p className="small">
          Gespräche: {d.conversations?.open ?? 0} offen · {d.conversations?.total ?? 0} gesamt
        </p>
        <div className="table-wrap">
          <table className="table">
            <tbody>
              {cfgs.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{c.campaignId ? 'Kampagnen-Setter' : 'Standard-Setter'}</th>
                  <td className="small">{c.statusLabel}</td>
                  <td className="small">Version {c.publishedVersionNo ?? '–'}</td>
                  <td>{writable && c.status === 'active' ? <Button size="sm" variant="danger" loading={busy} onClick={() => onAction('setter.pause', { configId: c.id })}>Setter pausieren</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  const errs = (d.integrationErrors ?? []) as { createdAt: string; providerName: string; action: string; message: string }[];
  return (
    <div className="stack" style={{ gap: 12 }}>
      <h3 style={{ fontSize: 15 }}>Integrationsfehler</h3>
      {!errs.length ? <p className="muted small">Keine.</p> : null}
      {errs.map((e, i) => (
        <p key={i} className="small" style={{ margin: 0 }}>
          {formatDateTimeDe(e.createdAt)} · {e.providerName} · {e.action}: {e.message}
        </p>
      ))}
      <h3 style={{ fontSize: 15 }}>Fehlgeschlagene Hintergrundjobs</h3>
      {!v.failedJobs.length ? <p className="muted small">Keine.</p> : null}
      {v.failedJobs.map((j) => (
        <p key={j.id} className="small" style={{ margin: 0 }}>
          #{j.id} {j.queue} ({j.status === 'dead' ? 'endgültig fehlgeschlagen' : 'fehlgeschlagen'}) · {formatDateTimeDe(j.createdAt)} · {j.lastError ?? ''}
        </p>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Berichte und Exporte (SA06, SA33–SA35)

interface Business {
  generatedAt: string;
  currency: string;
  definitions: Record<string, string>;
  rows: { month: string; newCustomers: number; activeCustomers: number; subscriptionCustomers: number; performanceCustomers: number; churned: number; subscriptionMrrCents: number; performanceRevenueCents: number; subscriptionInvoicedCents: number; creditsCents: number }[];
  cohorts: { month: string; size: number; activeAfter: (number | null)[] }[];
}

interface Funnel {
  windowDays: number;
  since: string;
  definition: string;
  steps: { key: string; label: string; n: number }[];
}

export function AdminReportsPage() {
  const staff = useStaff();
  const canBusiness = hasRole(staff, 'management', 'finance');
  const [days, setDays] = useState(30);
  const business = useAdmin<Business>(['reports', 'business'], '/api/admin/reports/business', { months: 12 }, { enabled: canBusiness });
  const funnel = useAdmin<Funnel>(['reports', 'funnel', days], '/api/admin/reports/funnel', { days });
  const catalog = useAdmin<{ key: string; label: string; allowed: boolean }[]>(['reports', 'catalog'], '/api/admin/reports/catalog');
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const [exp, setExp] = useState({ report: '', from: yearStart, to: today });
  const allowed = (catalog.data ?? []).filter((c) => c.allowed);
  const report = exp.report || allowed[0]?.key || '';
  const maxStep = Math.max(1, ...(funnel.data?.steps.map((s) => s.n) ?? [1]));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <PageHead icon={<BarChart3 size={28} />} title="Berichte & Exporte" subtitle="Geschäftsentwicklung, Onboarding-Funnel und protokollierte Exporte – Werte nur aus der Datenbank, mit Definition und Datenstand." />
      {canBusiness ? (
        <section className="card stack" style={{ gap: 12 }}>
          <h2 className="card__title">Geschäftsentwicklung</h2>
          {business.isLoading ? (
            <Skeleton height={200} />
          ) : business.data ? (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Monat</th>
                      <th scope="col">Neu</th>
                      <th scope="col">Aktiv</th>
                      <th scope="col">davon Abo / Performance</th>
                      <th scope="col">Abgänge</th>
                      <th scope="col">Abo-MRR</th>
                      <th scope="col">Performance-Umsatz</th>
                      <th scope="col">Gutschriften</th>
                    </tr>
                  </thead>
                  <tbody>
                    {business.data.rows.map((r) => (
                      <tr key={r.month}>
                        <th scope="row">{r.month}</th>
                        <td>{r.newCustomers}</td>
                        <td>{r.activeCustomers}</td>
                        <td>
                          {r.subscriptionCustomers} / {r.performanceCustomers}
                        </td>
                        <td>{r.churned}</td>
                        <td>{eur(r.subscriptionMrrCents)}</td>
                        <td>{eur(r.performanceRevenueCents)}</td>
                        <td>{eur(r.creditsCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h3 style={{ fontSize: 15, margin: 0 }}>Kohorten (Anlagemonat → Unternehmen mit gültigem Vertrag nach k Monaten)</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Kohorte</th>
                      <th scope="col">Größe</th>
                      {[0, 1, 2, 3, 4, 5].map((k) => (
                        <th key={k} scope="col">
                          +{k}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {business.data.cohorts.map((c) => (
                      <tr key={c.month}>
                        <th scope="row">{c.month}</th>
                        <td>{c.size}</td>
                        {c.activeAfter.map((n, k) => (
                          <td key={k}>{n === null ? '–' : c.size ? `${n} (${Math.round((n / c.size) * 100)} %)` : '0'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="muted small" style={{ margin: 0, paddingLeft: 18 }}>
                {Object.values(business.data.definitions).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
              <p className="muted small" style={{ margin: 0 }}>
                Datenstand: {formatDateTimeDe(business.data.generatedAt)} · Währung {business.data.currency}, netto
              </p>
            </>
          ) : null}
        </section>
      ) : null}
      <section className="card stack" style={{ gap: 12 }}>
        <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h2 className="card__title" style={{ margin: 0 }}>
            Onboarding-Funnel
          </h2>
          <div className="segmented segmented--sm" role="group" aria-label="Zeitfenster">
            {[7, 30, 90].map((d) => (
              <button key={d} type="button" className="segmented__item" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d} Tage
              </button>
            ))}
          </div>
        </div>
        {funnel.data ? (
          <>
            <div className="fb-bars fb-bars--wide">
              {funnel.data.steps.map((s) => (
                <div key={s.key} className="fb-bar">
                  <span className="fb-bar__label">{s.label}</span>
                  <span className="fb-bar__track" aria-hidden>
                    <span className="fb-bar__fill" style={{ width: `${(s.n / maxStep) * 100}%` }} />
                  </span>
                  <span className="fb-bar__value num">{s.n}</span>
                </div>
              ))}
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              {funnel.data.definition}
            </p>
            <OnboardingDropOffTable days={days} />
          </>
        ) : (
          <Skeleton height={160} />
        )}
      </section>
      <section className="card stack" style={{ gap: 12 }}>
        <h2 className="card__title">
          <Download size={18} aria-hidden /> Exporte
        </h2>
        {!allowed.length ? (
          <p className="muted small">Deine Rolle erlaubt keine Exporte.</p>
        ) : (
          <>
            <div className="grid grid--3">
              <Field label="Bericht">
                {(p) => (
                  <Select {...p} value={report} onChange={(e) => setExp({ ...exp, report: e.target.value })}>
                    {allowed.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Von">{(p) => <Input {...p} type="date" value={exp.from} onChange={(e) => setExp({ ...exp, from: e.target.value })} />}</Field>
              <Field label="Bis">{(p) => <Input {...p} type="date" value={exp.to} onChange={(e) => setExp({ ...exp, to: e.target.value })} />}</Field>
            </div>
            <div>
              <a className="btn btn--primary" href={`/api/admin/reports/export?report=${encodeURIComponent(report)}&from=${exp.from}&to=${exp.to}`} download>
                <Download size={16} aria-hidden /> CSV herunterladen
              </a>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Exporte enthalten keine Namen, E-Mail-Adressen oder Telefonnummern von Leads. Jeder Export wird mit Bericht, Zeitraum und Zeilenzahl im Audit-Log protokolliert. Beträge netto in EUR, KI-Kosten in USD.
            </p>
          </>
        )}
      </section>
    </div>
  );
}

