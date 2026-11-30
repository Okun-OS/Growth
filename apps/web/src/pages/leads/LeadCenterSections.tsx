/**
 * Lead Center – Bereiche Qualifizierung, Termine & Kalender, CRM & Integrationen, Automatisierung und
 * Einstellungen (LC08, LC10–LC13, LC25, LC36). Nur echte Daten; fehlende Daten werden benannt.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, CalendarClock, CalendarX, Check, Download, Link2, OctagonX, Plus, RefreshCw, ShieldCheck, Trash2, UserCheck, Users } from 'lucide-react';
import { formatDateTimeDe, formatNumber, formatPercent, roleHas, ROLE_PERMISSIONS, type TenantRole } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation, usePeriod } from '../../app/hooks';
import { useSession } from '../../app/session';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Notice, Segmented, Select, Skeleton, Textarea, Toggle } from '../../components/ui';

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta Ads', google: 'Google Ads', okun: 'OKUN-Formulare & Seiten', external: 'Externe Website', manual: 'Manuell', import: 'Import' };
const ROLE_LABEL: Record<TenantRole, string> = { owner: 'Inhaber', admin: 'Admin', marketing: 'Marketing', sales: 'Vertrieb', viewer: 'Betrachter' };

// ---------------------------------------------------------------- Qualifizierung (LC08, U22)

interface Profile {
  id: string;
  name: string;
  offerId: string | null;
  offerName: string | null;
  minRequirements: { key: string; label: string }[];
  scoring: { criterion: string; points: number }[];
  exclusions: string[];
  qualifiedThreshold: number;
  handover: { to: 'crm' | 'setter' | 'booking' | 'sales'; note?: string };
}

const HANDOVER_LABEL = { sales: 'An den Vertrieb', setter: 'An den WhatsApp-Setter', booking: 'Direkt zur Terminbuchung', crm: 'Ins CRM' } as const;

function ProfileEditor({ initial, onClose }: { initial: Profile | null; onClose: () => void }) {
  const save = useActionMutation('qualification.saveProfile', { invalidate: [['lead-qualification']], onSuccess: onClose });
  const [name, setName] = useState(initial?.name ?? '');
  const [req, setReq] = useState((initial?.minRequirements ?? []).map((r) => r.label).join('\n'));
  const [scoring, setScoring] = useState((initial?.scoring ?? []).map((s) => `${s.criterion} = ${s.points}`).join('\n'));
  const [excl, setExcl] = useState((initial?.exclusions ?? []).join('\n'));
  const [thr, setThr] = useState(initial?.qualifiedThreshold ?? 50);
  const [handover, setHandover] = useState<Profile['handover']['to']>(initial?.handover.to ?? 'sales');
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  const parsedScoring = lines(scoring).map((l) => {
    const m = /^(.*?)\s*=\s*(-?\d+)$/.exec(l);
    return m ? { criterion: m[1]!.slice(0, 200), points: Math.max(-100, Math.min(100, Number(m[2]))) } : { criterion: l.slice(0, 200), points: 10 };
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? 'Qualifizierungsprofil bearbeiten' : 'Qualifizierungsprofil anlegen'}
      wide
      footer={
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={name.trim().length < 2}
          onClick={() =>
            save.mutate({
              ...(initial ? { profileId: initial.id } : {}),
              name,
              minRequirements: lines(req).map((label, i) => ({ key: `kriterium_${i + 1}`, label: label.slice(0, 200) })),
              scoring: parsedScoring,
              exclusions: lines(excl).map((x) => x.slice(0, 200)),
              qualifiedThreshold: thr,
              handover: { to: handover },
            })
          }
        >
          Speichern
        </Button>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Name">{(p) => <Input {...p} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="grid grid--2">
          <Field label="Mindestanforderungen (eine je Zeile)">{(p) => <Textarea {...p} rows={4} value={req} onChange={(e) => setReq(e.target.value)} placeholder="z. B. Mindestens 20 Mitarbeitende" />}</Field>
          <Field label="Punkte je Kriterium (Kriterium = Punkte)">{(p) => <Textarea {...p} rows={4} value={scoring} onChange={(e) => setScoring(e.target.value)} placeholder="Budget vorhanden = 30" />}</Field>
          <Field label="Ausschlüsse (eine je Zeile)">{(p) => <Textarea {...p} rows={3} value={excl} onChange={(e) => setExcl(e.target.value)} placeholder="z. B. Privatperson" />}</Field>
          <div className="stack" style={{ gap: 12 }}>
            <Field label="Qualifiziert ab (Punkte)">{(p) => <Input {...p} type="number" min={0} max={1000} value={thr} onChange={(e) => setThr(Math.max(0, Math.min(1000, Number(e.target.value) || 0)))} />}</Field>
            <Field label="Übergabe qualifizierter Leads">
              {(p) => (
                <Select {...p} value={handover} onChange={(e) => setHandover(e.target.value as Profile['handover']['to'])}>
                  {Object.entries(HANDOVER_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </div>
        <Notice tone="info">Die Vorgaben werden in Formularen (Punkte je Antwort) und im WhatsApp-Setter (Qualifizierungsfragen) wiederverwendet. Keine sensiblen Merkmale wie Gesundheit, Religion oder Herkunft verwenden.</Notice>
      </div>
    </Modal>
  );
}

export function QualificationSection() {
  const period = usePeriod();
  const { role } = useSession();
  const canEdit = Boolean(role && roleHas(role, 'profile:write'));
  const q = useQuery({
    queryKey: ['lead-qualification', period.query],
    queryFn: () =>
      apiGet<{ profiles: Profile[]; byStatus: { status: string; n: number }[]; bySource: { platform: string; total: number; qualified: number; unknown: number }[]; byCampaign: { campaignId: string | null; name: string | null; total: number; qualified: number }[]; openReviews: number }>('/api/leads/qualification', period.query),
  });
  const del = useActionMutation('qualification.deleteProfile', { invalidate: [['lead-qualification']] });
  const [editing, setEditing] = useState<Profile | null | 'new'>(null);
  if (!q.data) return <Skeleton height={300} />;
  const d = q.data;
  const total = d.byStatus.reduce((n, s) => n + s.n, 0);
  const count = (s: string) => d.byStatus.find((x) => x.status === s)?.n ?? 0;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid--4 lc-kpis">
        {[
          ['Qualifiziert', count('qualified'), 'success'],
          ['Nicht qualifiziert', count('not_qualified'), 'neutral'],
          ['Offen', count('unknown'), 'info'],
          ['Zur Prüfung', count('review'), 'warning'],
        ].map(([label, n]) => (
          <Card key={label as string} className="kpi">
            <span className="kpi__label">{label}</span>
            <span className="kpi__value num">{formatNumber(n as number)}</span>
            <span className="kpi__meta">{total ? formatPercent(((n as number) / total) * 100) : '–'} der Leads im Zeitraum</span>
          </Card>
        ))}
      </div>
      {d.openReviews ? (
        <Notice tone="warning" title={`${d.openReviews} Lead(s) warten auf manuelle Prüfung`}>
          <Link to="/leads?qualification=review">Zur Liste der zu prüfenden Leads</Link>
        </Notice>
      ) : null}
      <div className="grid grid--2">
        <Card>
          <CardHeader title="Qualifizierung nach Quelle" subtitle="Anteil qualifizierter Leads je Quelle (ohne Test- und Dublettenleads)" />
          {d.bySource.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Quelle</th>
                    <th className="num">Leads</th>
                    <th className="num">Qualifiziert</th>
                    <th className="num">Quote</th>
                  </tr>
                </thead>
                <tbody>
                  {d.bySource.map((s) => (
                    <tr key={s.platform}>
                      <td>{PLATFORM_LABEL[s.platform] ?? s.platform}</td>
                      <td className="num">{formatNumber(s.total)}</td>
                      <td className="num">{formatNumber(s.qualified)}</td>
                      <td className="num">{s.total ? formatPercent((s.qualified / s.total) * 100) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">Keine Leads im Zeitraum.</p>
          )}
        </Card>
        <Card>
          <CardHeader title="Qualifizierung nach Kampagne" subtitle="Top 10 nach Leadanzahl" />
          {d.byCampaign.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Kampagne</th>
                    <th className="num">Leads</th>
                    <th className="num">Quote</th>
                  </tr>
                </thead>
                <tbody>
                  {d.byCampaign.map((c) => (
                    <tr key={c.campaignId ?? 'none'}>
                      <td>{c.campaignId ? <Link to={`/campaigns/${c.campaignId}`}>{c.name}</Link> : 'Ohne Kampagne'}</td>
                      <td className="num">{formatNumber(c.total)}</td>
                      <td className="num">{c.total ? formatPercent((c.qualified / c.total) * 100) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">Keine Leads im Zeitraum.</p>
          )}
        </Card>
      </div>
      <Card>
        <CardHeader
          title="Qualifizierungsprofile"
          subtitle="Kriterien, Punkte, Ausschlüsse und Übergabe – wiederverwendet in Formular und Setter"
          actions={canEdit ? <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>Profil</Button> : null}
        />
        {d.profiles.length ? (
          <div className="grid grid--2">
            {d.profiles.map((p) => (
              <div key={p.id} className="lc-profile">
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <strong>{p.name}</strong>
                  {canEdit ? (
                    <span className="row" style={{ gap: 4 }}>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                        Bearbeiten
                      </Button>
                      <button type="button" className="icon-btn" aria-label={`Profil „${p.name}“ löschen`} onClick={() => del.mutate({ profileId: p.id })}>
                        <Trash2 size={14} />
                      </button>
                    </span>
                  ) : null}
                </div>
                {p.offerName ? <span className="muted small">Angebot: {p.offerName}</span> : null}
                <ul className="small">
                  {p.minRequirements.map((r) => (
                    <li key={r.key}>
                      <Check size={12} aria-hidden /> {r.label}
                    </li>
                  ))}
                  {p.scoring.map((s) => (
                    <li key={s.criterion}>
                      {s.criterion}: {s.points > 0 ? '+' : ''}
                      {s.points} Punkte
                    </li>
                  ))}
                </ul>
                {p.exclusions.length ? <span className="small muted">Ausschluss: {p.exclusions.join(', ')}</span> : null}
                <span className="small">
                  Qualifiziert ab {p.qualifiedThreshold} Punkten · {HANDOVER_LABEL[p.handover.to]}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState icon={<UserCheck size={26} />} title="Noch kein Qualifizierungsprofil" text="Lege fest, wann ein Lead als qualifiziert gilt. Formular-Scoring und Setter-Fragen bauen darauf auf." />
        )}
      </Card>
      {editing ? <ProfileEditor initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Termine & Kalender (LC10, LC36)

interface ApptRow {
  id: string;
  leadId: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  status: 'confirmed' | 'completed' | 'no_show' | 'cancelled' | 'rescheduled';
  provider: string;
  bookedBy: string;
  qualified: boolean;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  campaignName: string | null;
  assignee: string | null;
}

const APPT_STATUS: Record<ApptRow['status'], [string, 'success' | 'info' | 'warning' | 'neutral' | 'error']> = {
  confirmed: ['Bestätigt', 'info'],
  completed: ['Stattgefunden', 'success'],
  no_show: ['No-show', 'error'],
  cancelled: ['Abgesagt', 'neutral'],
  rescheduled: ['Umgebucht', 'neutral'],
};
const BOOKED_BY: Record<string, string> = { setter: 'WhatsApp-Setter', user: 'Team', page: 'Landingpage', import: 'Import' };

function AppointmentRow({ a }: { a: ApptRow }) {
  const { role } = useSession();
  const canEdit = Boolean(role && roleHas(role, 'lead:write'));
  const inv = [['lead-appointments'], ['leads-summary']];
  const status = useActionMutation('appointment.setStatus', { invalidate: inv });
  const reschedule = useActionMutation('appointment.reschedule', { invalidate: inv, onSuccess: () => setMoving(false) });
  const [moving, setMoving] = useState(false);
  const [when, setWhen] = useState('');
  const past = new Date(a.startsAt) < new Date();
  const [label, tone] = APPT_STATUS[a.status];
  return (
    <tr>
      <td className="small">
        {formatDateTimeDe(a.startsAt, a.timezone)}
        <br />
        <span className="muted">{Math.round((new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime()) / 60000)} Min.</span>
      </td>
      <td>
        <Link to={`/leads?lead=${a.leadId}`}>{[a.firstName, a.lastName].filter(Boolean).join(' ') || 'Lead'}</Link>
        {a.company ? <span className="muted small"> · {a.company}</span> : null}
        {a.campaignName ? <div className="muted small">{a.campaignName}</div> : null}
      </td>
      <td className="small">
        {BOOKED_BY[a.bookedBy] ?? a.bookedBy}
        <div className="muted">{a.provider === 'manual' ? 'manuell erfasst' : a.provider === 'sandbox' ? 'Testkalender' : a.provider}</div>
      </td>
      <td>
        <Badge tone={tone}>{label}</Badge> {a.qualified ? <Badge tone="success">qualifiziert</Badge> : null}
      </td>
      <td>
        {canEdit && a.status === 'confirmed' ? (
          moving ? (
            <span className="row" style={{ gap: 6 }}>
              <Input type="datetime-local" aria-label="Neuer Termin" value={when} onChange={(e) => setWhen(e.target.value)} />
              <Button size="sm" variant="primary" disabled={!when} loading={reschedule.isPending} onClick={() => reschedule.mutate({ appointmentId: a.id, startsAt: new Date(when).toISOString() })}>
                Umbuchen
              </Button>
            </span>
          ) : (
            <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {past ? (
                <>
                  <Button size="sm" icon={<CalendarCheck size={14} />} onClick={() => status.mutate({ appointmentId: a.id, status: 'completed' })}>
                    Stattgefunden
                  </Button>
                  <Button size="sm" icon={<CalendarX size={14} />} onClick={() => status.mutate({ appointmentId: a.id, status: 'no_show' })}>
                    No-show
                  </Button>
                </>
              ) : (
                <Button size="sm" icon={<CalendarClock size={14} />} onClick={() => setMoving(true)}>
                  Umbuchen
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => status.mutate({ appointmentId: a.id, status: 'cancelled' })}>
                Absagen
              </Button>
            </span>
          )
        ) : null}
      </td>
    </tr>
  );
}

function WeekView({ rows }: { rows: ApptRow[] }) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400_000));
  return (
    <div className="lc-week" role="table" aria-label="Termine der nächsten 7 Tage">
      {days.map((d) => {
        const items = rows.filter((r) => new Date(r.startsAt).toDateString() === d.toDateString() && r.status === 'confirmed');
        return (
          <div key={d.toISOString()} className="lc-week__day" role="row">
            <strong className="small" role="rowheader">
              {d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}
            </strong>
            {items.length ? (
              items.map((r) => (
                <Link key={r.id} to={`/leads?lead=${r.leadId}`} className="lc-week__item" role="cell">
                  <span className="num">{new Date(r.startsAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</span> {[r.firstName, r.lastName].filter(Boolean).join(' ')}
                </Link>
              ))
            ) : (
              <span className="muted small" role="cell">
                –
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AppointmentsSection() {
  const [range, setRange] = useState<'upcoming' | 'past' | 'all'>('upcoming');
  const q = useQuery({
    queryKey: ['lead-appointments', range],
    queryFn: () => apiGet<{ total: number; rows: ApptRow[]; calendars: { id: string; provider: string; mode: string; label: string }[]; stats: { upcoming: number; completed30: number; noShow30: number; open30: number } }>('/api/leads/appointments', { range }),
  });
  if (!q.data) return <Skeleton height={300} />;
  const d = q.data;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid--4 lc-kpis">
        <Card className="kpi">
          <span className="kpi__label">Anstehende Termine</span>
          <span className="kpi__value num">{formatNumber(d.stats.upcoming)}</span>
        </Card>
        <Card className="kpi">
          <span className="kpi__label">Stattgefunden (30 Tage)</span>
          <span className="kpi__value num">{formatNumber(d.stats.completed30)}</span>
        </Card>
        <Card className="kpi">
          <span className="kpi__label">No-shows (30 Tage)</span>
          <span className="kpi__value num">{formatNumber(d.stats.noShow30)}</span>
        </Card>
        <Card className="kpi">
          <span className="kpi__label">Ergebnis offen</span>
          <span className="kpi__value num">{formatNumber(d.stats.open30)}</span>
          <span className="kpi__meta">vergangene Termine ohne Status</span>
        </Card>
      </div>
      <Card>
        <CardHeader title="Kalender" subtitle="Termine der nächsten 7 Tage" actions={<Link to="/settings/integrations" className="btn btn--outline btn--sm">Kalender verbinden</Link>} />
        {d.calendars.length ? (
          <p className="small muted">
            Verbunden: {d.calendars.map((c) => `${c.label}${c.mode === 'sandbox' ? ' (Testkalender)' : ''}`).join(', ')} – Buchungen über den WhatsApp-Setter prüfen die echte Verfügbarkeit.
          </p>
        ) : (
          <Notice tone="info">Kein Kalender verbunden. Termine können manuell erfasst werden; automatische Buchungen über den Setter brauchen einen verbundenen Kalender.</Notice>
        )}
        <WeekView rows={range === 'upcoming' ? d.rows : []} />
      </Card>
      <Card>
        <CardHeader
          title="Termine"
          actions={
            <Segmented
              label="Zeitraum"
              value={range}
              onChange={setRange}
              options={[
                { value: 'upcoming', label: 'Anstehend' },
                { value: 'past', label: 'Vergangen' },
                { value: 'all', label: 'Alle' },
              ]}
            />
          }
        />
        {d.rows.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Zeitpunkt</th>
                  <th>Lead</th>
                  <th>Gebucht durch</th>
                  <th>Status</th>
                  <th aria-label="Aktionen" />
                </tr>
              </thead>
              <tbody>
                {d.rows.map((a) => (
                  <AppointmentRow key={a.id} a={a} />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={<CalendarCheck size={26} />} title="Keine Termine" text="Termine entstehen durch den WhatsApp-Setter, Landingpages mit Buchung oder manuelle Erfassung im Lead." />
        )}
        <p className="muted small" style={{ marginTop: 10 }}>
          Stattgefunden, No-show und Absagen werden ins CRM übertragen. Die Übermittlung von Conversion-Signalen an Werbeplattformen folgt nach Freigabe des Consent-Konzepts.
        </p>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- CRM & Integrationen (LC11)

const SYNC_LABEL: Record<string, string> = { synced: 'Synchronisiert', pending: 'Ausstehend', error: 'Fehler', not_connected: 'Kein CRM verbunden', conflict: 'Konflikt' };

export function CrmSection() {
  const q = useQuery({
    queryKey: ['lead-crm'],
    queryFn: () => apiGet<{ connections: { id: string; provider: string; mode: string; label: string; lastSuccessAt: string | null; lastError: { message: string; at: string } | null }[]; counts: { status: string; n: number }[]; errors: { id: string; firstName: string | null; lastName: string | null; company: string | null; updatedAt: string }[] }>('/api/leads/crm'),
  });
  const retry = useActionMutation('crm.retryFailed', { invalidate: [['lead-crm']] });
  if (!q.data) return <Skeleton height={240} />;
  const d = q.data;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <CardHeader title="Verbundene CRM-Systeme" actions={<Link to="/settings/integrations" className="btn btn--outline btn--sm">Integrationscenter</Link>} />
        {d.connections.length ? (
          <ul className="lc-list">
            {d.connections.map((c) => (
              <li key={c.id}>
                <Link2 size={16} aria-hidden /> <strong>{c.label}</strong> {c.mode === 'sandbox' ? <Badge tone="warning">Testverbindung</Badge> : <Badge tone="success">Live</Badge>}
                <span className="muted small">
                  {c.lastSuccessAt ? `letzte Übertragung ${formatDateTimeDe(c.lastSuccessAt)}` : 'noch keine Übertragung'}
                  {c.lastError ? ` · letzter Fehler: ${c.lastError.message}` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Link2 size={26} />} title="Kein CRM verbunden" text="Das Lead Center funktioniert vollständig ohne externes CRM. Verbinde HubSpot, Pipedrive oder das OKUN-CRM im Integrationscenter." />
        )}
      </Card>
      <Card>
        <CardHeader title="Synchronisierungsstatus der Leads" actions={<Button size="sm" icon={<RefreshCw size={14} />} loading={retry.isPending} onClick={() => retry.mutate({})}>Fehlgeschlagene wiederholen</Button>} />
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {d.counts.map((c) => (
            <Badge key={c.status} tone={c.status === 'error' ? 'error' : c.status === 'synced' ? 'success' : 'neutral'}>
              {SYNC_LABEL[c.status] ?? c.status}: {formatNumber(c.n)}
            </Badge>
          ))}
        </div>
        {d.errors.length ? (
          <ul className="lc-list" style={{ marginTop: 12 }}>
            {d.errors.map((e) => (
              <li key={e.id}>
                <Link to={`/leads?lead=${e.id}`}>{[e.firstName, e.lastName].filter(Boolean).join(' ') || 'Lead'}</Link>
                {e.company ? <span className="muted small"> · {e.company}</span> : null}
                <Button size="sm" variant="ghost" onClick={() => retry.mutate({ leadId: e.id })}>
                  Erneut übertragen
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="muted small" style={{ marginTop: 10 }}>
          Wiederholungen erzeugen keine Dubletten im CRM (Zuordnung über externe Referenzen).
        </p>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- Automatisierung (LC12)

interface CenterSettings {
  assignment: { enabled: boolean; userIds: string[]; onlyCampaignLeads: boolean };
  companyStop: boolean;
  team: { userId: string; name: string; email: string; role: TenantRole }[];
}

export function AutomationSection() {
  const { role } = useSession();
  const canManage = Boolean(role && roleHas(role, 'tenant:manage'));
  const canStop = Boolean(role && roleHas(role, 'automation:manage'));
  const q = useQuery({ queryKey: ['lead-center-settings'], queryFn: () => apiGet<CenterSettings>('/api/leads/center-settings') });
  const save = useActionMutation('leadCenter.saveAssignment', { invalidate: [['lead-center-settings']] });
  const stop = useActionMutation('automation.setCompanyStop', { invalidate: [['lead-center-settings']] });
  const [draft, setDraft] = useState<CenterSettings['assignment'] | null>(null);
  if (!q.data) return <Skeleton height={240} />;
  const a = draft ?? q.data.assignment;
  const team = q.data.team.filter((m) => m.role !== 'viewer');
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <CardHeader title="Automatische Zuweisung" subtitle="Neue Leads werden im Rundlauf verteilt – keine Test-, Dubletten- oder Importleads." />
        <div className="stack" style={{ gap: 10 }}>
          <label className="row" style={{ gap: 10 }}>
            <Toggle label="Automatische Zuweisung" checked={a.enabled} disabled={!canManage} onChange={(v) => setDraft({ ...a, enabled: v })} />
            <span>Automatische Zuweisung {a.enabled ? 'aktiv' : 'aus'}</span>
          </label>
          <fieldset className="lc-team" disabled={!canManage}>
            <legend className="field__label">Personen im Rundlauf</legend>
            {team.map((m) => (
              <label key={m.userId} className="check">
                <input type="checkbox" checked={a.userIds.includes(m.userId)} onChange={(e) => setDraft({ ...a, userIds: e.target.checked ? [...a.userIds, m.userId] : a.userIds.filter((x) => x !== m.userId) })} />
                <span>
                  {m.name || m.email} <span className="muted small">({ROLE_LABEL[m.role]})</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="check">
            <input type="checkbox" disabled={!canManage} checked={a.onlyCampaignLeads} onChange={(e) => setDraft({ ...a, onlyCampaignLeads: e.target.checked })} />
            <span>Nur Leads aus Kampagnen zuweisen</span>
          </label>
          {canManage ? (
            <div>
              <Button variant="primary" icon={<Users size={16} />} loading={save.isPending} disabled={!draft} onClick={() => save.mutate({ enabled: a.enabled, userIds: a.userIds, onlyCampaignLeads: a.onlyCampaignLeads }, { onSuccess: () => setDraft(null) })}>
                Zuweisung speichern
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
      <div className="grid grid--2">
        <Card>
          <CardHeader title="Automatische Abläufe" />
          <ul className="lc-list">
            <li>
              <Link to="/leads/setter">WhatsApp-Setter</Link> – Erstnachricht, Qualifizierung, Follow-ups und Terminbuchung nach Lead-Eingang
            </li>
            <li>
              <Link to="/leads/crm">CRM-Synchronisierung</Link> – automatisch nach Eingang und bei Statuswechseln
            </li>
            <li>
              <Link to="/settings/notifications">Benachrichtigungen</Link> – neue Leads, Termine, Übergaben
            </li>
            <li>Growth Optimization Engine – Leadqualität, Kontakt- und Terminquoten je Kampagne (Bereich „Automatisierung“ der Kampagne)</li>
          </ul>
        </Card>
        <Card>
          <CardHeader title="Not-Aus für Automatisierungen" subtitle="Stoppt unternehmensweit alle automatischen Änderungen des Autopiloten." />
          <p className="small">{q.data.companyStop ? 'Not-Aus ist aktiv: Der Autopilot führt in keiner Kampagne Änderungen aus.' : 'Der Autopilot handelt nur in Kampagnen mit bestätigten Regeln.'}</p>
          {canStop ? (
            <Button variant={q.data.companyStop ? 'primary' : 'danger'} icon={<OctagonX size={16} />} loading={stop.isPending} onClick={() => stop.mutate({ stopped: !q.data.companyStop })}>
              {q.data.companyStop ? 'Not-Aus aufheben' : 'Not-Aus aktivieren'}
            </Button>
          ) : null}
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Einstellungen (LC13)

const PERM_ROWS: [string, Parameters<typeof roleHas>[1]][] = [
  ['Leads ansehen', 'lead:read'],
  ['Leads bearbeiten, Status, Termine', 'lead:write'],
  ['Leads exportieren', 'lead:export'],
  ['WhatsApp-Setter steuern', 'setter:manage'],
  ['WhatsApp-Nachrichten senden', 'message:send'],
];

export function SettingsSection() {
  const { role } = useSession();
  const canExport = Boolean(role && roleHas(role, 'lead:export'));
  const period = usePeriod();
  const exportUrl = `/api/leads/export.csv?${new URLSearchParams(Object.entries(period.query).filter(([, v]) => v !== undefined && v !== null) as [string, string][]).toString()}`;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card>
        <CardHeader title="Rollen & Rechte im Lead Center" subtitle="Aus der Unternehmensrollenverwaltung übernommen (Einstellungen › Team)" actions={<Link to="/settings/team" className="btn btn--outline btn--sm">Team verwalten</Link>} />
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Recht</th>
                {(Object.keys(ROLE_PERMISSIONS) as TenantRole[]).map((r) => (
                  <th key={r} className="num">
                    {ROLE_LABEL[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERM_ROWS.map(([label, perm]) => (
                <tr key={perm}>
                  <td>{label}</td>
                  {(Object.keys(ROLE_PERMISSIONS) as TenantRole[]).map((r) => (
                    <td key={r} className="num">
                      {roleHas(r, perm) ? <Check size={16} aria-label="ja" className="setter-ok" /> : <span aria-label="nein">–</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="grid grid--2">
        <Card>
          <CardHeader title="Kontaktregeln & Datenschutz" />
          <ul className="lc-list small">
            <li>
              <ShieldCheck size={14} aria-hidden /> WhatsApp nur mit dokumentierter Einwilligung; Widerruf und „STOP“ wirken sofort (Sperrliste).
            </li>
            <li>
              <ShieldCheck size={14} aria-hidden /> Kontaktstopp je Lead stoppt alle geplanten Nachrichten.
            </li>
            <li>
              <ShieldCheck size={14} aria-hidden /> Abrechnungsregeln (Dubletten, Pflichtkontaktfelder) legt OKUN fest – sichtbar in der Abrechnung.
            </li>
            <li>
              <ShieldCheck size={14} aria-hidden /> Aufbewahrungsfristen, Datenauskünfte und Löschungen: <Link to="/settings/privacy">Datenschutz & Aufbewahrung</Link>.
            </li>
          </ul>
        </Card>
        <Card>
          <CardHeader title="Export" subtitle="CSV-Datei der Leads im gewählten Zeitraum (ohne Testleads). Jeder Export wird protokolliert." />
          {canExport ? (
            <a className="btn btn--primary" href={exportUrl} download>
              <Download size={16} aria-hidden /> Leads als CSV exportieren
            </a>
          ) : (
            <p className="muted small">Dir fehlt das Exportrecht.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
