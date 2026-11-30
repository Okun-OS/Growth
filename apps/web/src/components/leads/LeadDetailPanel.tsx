/**
 * Leadprofil (LC21, LC26–LC32, LC39, LC40): ein gemeinsames Profil mit Herkunft, Kontaktdaten,
 * Qualifizierung, nächstem Schritt, Verlauf und Abrechnungsnachweis. Qualifizierung und Abrechnung
 * sind strikt getrennt (S. 99–101).
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Ban, CalendarClock, FileText, MessageCircle, ReceiptText, ShieldCheck, Star, UserRound } from 'lucide-react';
import {
  BILLABLE_STATUS_LABEL,
  CONVERSION_PATH_LABEL,
  EXCLUSION_REASON_LABEL,
  LEAD_SOURCE_LABEL,
  PIPELINE_STAGE_LABEL,
  PIPELINE_STAGES,
  QUALIFICATION_LABEL,
  QUALIFICATION_STATUSES,
  formatCurrencyCents,
  formatDateTimeDe,
  type ConversionPath,
  type LeadSource,
  type PipelineStage,
  type QualificationStatus,
} from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, ErrorState, Field, Input, Notice, Panel, Skeleton, Textarea } from '../ui';
import { LEAD_PLATFORM_LABEL, leadName } from './LeadList';

interface LeadDetail {
  lead: {
    id: string;
    platform: string;
    source: LeadSource;
    conversionPath: ConversionPath | null;
    campaignId: string | null;
    answers: { key: string; label: string; value: string | string[] | number | null; points?: number }[];
    consent: { privacy?: { accepted: boolean; textVersion: string; at: string }; whatsapp?: { granted: boolean; at: string; source: string; scope: string; text: string }; marketing?: { granted: boolean; at: string; source: string } };
    submittedAt: string;
    receivedAt: string;
    isTest: boolean;
    utm: Record<string, string>;
    pipelineStage: PipelineStage;
    qualificationStatus: QualificationStatus;
    score: number | null;
    scoreDetails: { criterion: string; points: number; source: 'form' | 'ai' | 'manual' | 'setter'; hypothesis?: boolean }[];
    assigneeUserId: string | null;
    favorite: boolean;
    nextStep: { title: string; dueAt?: string } | null;
    revenueCents: number | null;
    revenueSource: 'crm' | 'manual' | null;
    wonAt: string | null;
    lostReason: string | null;
    contactStop: boolean;
    crmSyncStatus: string;
    duplicateOfLeadId: string | null;
    externalLeadId: string | null;
    formVersionId: string | null;
    updatedAt: string;
  };
  contact: { id: string; firstName: string; lastName: string; company: string; jobTitle: string; email: string | null; phone: string | null; city: string; tags: string[]; updatedAt: string };
  campaign: { id: string; name: string } | null;
  events: { id: string; type: string; actorType: string; summary: string; occurredAt: string }[];
  notes: { id: string; body: string; authorType: string; createdAt: string }[];
  appointments: { id: string; startsAt: string; endsAt: string; status: string; qualified: boolean; provider: string; bookedBy: string }[];
  billing: { status: keyof typeof BILLABLE_STATUS_LABEL; exclusionReason: keyof typeof EXCLUSION_REASON_LABEL | null; priceCents: number; tariffAtEntry: string; validation: { check: string; result: 'pass' | 'fail' | 'review'; detail: string }[]; rulesVersion: string; enteredAt: string; reportedAt: string | null } | null;
  disputes: { id: string; reason: string; status: string; description: string; decisionReason: string | null; createdAt: string }[];
  consents: { id: string; channel: string; status: string; source: string; grantedAt: string | null; revokedAt: string | null }[];
  conversation: { id: string; status: string; updatedAt: string } | null;
  otherInquiries: { id: string; submittedAt: string; campaignId: string | null }[];
}

type Section = 'overview' | 'activity' | 'notes' | 'qualification' | 'appointments' | 'whatsapp' | 'billing';
const SECTIONS: { key: Section; label: string }[] = [
  { key: 'overview', label: 'Übersicht' },
  { key: 'activity', label: 'Aktivitäten' },
  { key: 'notes', label: 'Notizen' },
  { key: 'qualification', label: 'Qualifizierung' },
  { key: 'appointments', label: 'Termine' },
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'billing', label: 'Abrechnung' },
];

const ACTOR_LABEL: Record<string, string> = { user: 'Nutzer', ai: 'Growth AI', system: 'System', integration: 'Integration' };
const APPT_LABEL: Record<string, string> = { confirmed: 'Bestätigt', cancelled: 'Storniert', rescheduled: 'Umgebucht', no_show: 'Nicht erschienen', completed: 'Stattgefunden' };

export function LeadDetailPanel({ leadId, onClose, team }: { leadId: string | null; onClose: () => void; team: { userId: string; displayName: string | null; email: string }[] }) {
  const [section, setSection] = useState<Section>('overview');
  const q = useQuery({ queryKey: ['lead', leadId], queryFn: () => apiGet<LeadDetail>(`/api/leads/${leadId}`), enabled: Boolean(leadId) });
  useEffect(() => setSection('overview'), [leadId]);
  if (!leadId) return null;
  const d = q.data;
  return (
    <Panel open wide onClose={onClose} title={d ? leadName(d.contact) : 'Lead'} subtitle={d ? [d.contact.jobTitle, d.contact.company].filter(Boolean).join(' · ') || undefined : undefined}>
      {q.isLoading ? <Skeleton height={300} /> : null}
      {q.isError ? <ErrorState message="Der Lead konnte nicht geladen werden." onRetry={() => void q.refetch()} /> : null}
      {d ? (
        <div className="stack" style={{ gap: 14 }}>
          <LeadHeaderControls d={d} team={team} />
          <nav className="subnav subnav--compact" aria-label="Bereiche des Leads">
            {SECTIONS.map((s) => (
              <button key={s.key} type="button" className="subnav__item" aria-current={section === s.key ? 'page' : undefined} onClick={() => setSection(s.key)}>
                {s.label}
              </button>
            ))}
          </nav>
          {section === 'overview' ? <OverviewSection d={d} /> : null}
          {section === 'activity' ? <ActivitySection d={d} /> : null}
          {section === 'notes' ? <NotesSection d={d} /> : null}
          {section === 'qualification' ? <QualificationSection d={d} /> : null}
          {section === 'appointments' ? <AppointmentsSection d={d} /> : null}
          {section === 'whatsapp' ? <WhatsappSection d={d} /> : null}
          {section === 'billing' ? <BillingSection d={d} /> : null}
        </div>
      ) : null}
    </Panel>
  );
}

function LeadHeaderControls({ d, team }: { d: LeadDetail; team: { userId: string; displayName: string | null; email: string }[] }) {
  const l = d.lead;
  const inv = { invalidate: [['lead', l.id], ['leads']] };
  const setStage = useActionMutation('lead.setStage', inv);
  const assign = useActionMutation('lead.assign', inv);
  const fav = useActionMutation('lead.setFavorite', inv);
  const stop = useActionMutation('lead.setContactStop', inv);
  const [pendingStage, setPendingStage] = useState<PipelineStage | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [revenue, setRevenue] = useState('');
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {l.isTest ? <Badge tone="info">Testlead – nie abrechenbar</Badge> : null}
        {l.duplicateOfLeadId ? <Badge tone="warning">Dublette</Badge> : null}
        {l.contactStop ? <Badge tone="error">Kontaktstopp aktiv</Badge> : null}
        <Badge tone="neutral">{LEAD_PLATFORM_LABEL[l.platform] ?? l.platform}</Badge>
        {d.campaign ? (
          <Link to={`/campaigns/${d.campaign.id}`} className="badge badge--orange" style={{ textDecoration: 'none' }}>
            {d.campaign.name}
          </Link>
        ) : null}
      </div>
      <div className="grid grid--3">
        <Field label="Status">
          {(p) => (
            <select
              {...p}
              className="select"
              value={pendingStage ?? l.pipelineStage}
              onChange={(e) => {
                const s = e.target.value as PipelineStage;
                if (s === 'lost' || s === 'customer') setPendingStage(s);
                else setStage.mutate({ leadId: l.id, stage: s });
              }}
            >
              {PIPELINE_STAGES.map((s) => (
                <option key={s} value={s}>
                  {PIPELINE_STAGE_LABEL[s]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Zuständig">
          {(p) => (
            <select {...p} className="select" value={l.assigneeUserId ?? ''} onChange={(e) => assign.mutate({ leadId: l.id, userId: e.target.value || null })}>
              <option value="">Niemand</option>
              {team.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName || m.email}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
          <Button size="sm" icon={<Star size={16} fill={l.favorite ? 'currentColor' : 'none'} />} aria-pressed={l.favorite} onClick={() => fav.mutate({ leadId: l.id, favorite: !l.favorite })}>
            Favorit
          </Button>
          {!l.contactStop ? (
            <Button size="sm" icon={<Ban size={16} />} onClick={() => stop.mutate({ leadId: l.id })}>
              Kontaktstopp
            </Button>
          ) : null}
        </div>
      </div>
      {pendingStage ? (
        <div className="card" style={{ background: 'var(--surface-2)' }}>
          {pendingStage === 'lost' ? (
            <Field label="Grund für „Verloren“" hint="Pflichtangabe. Der Abrechnungsstatus bleibt unverändert.">
              {(p) => <Input {...p} value={lostReason} maxLength={300} onChange={(e) => setLostReason(e.target.value)} />}
            </Field>
          ) : (
            <Field label="Umsatz (€, optional)" hint="Nur tatsächlich erzielten Umsatz eintragen – wird als „manuell bestätigt“ gekennzeichnet.">
              {(p) => <Input {...p} inputMode="decimal" value={revenue} onChange={(e) => setRevenue(e.target.value)} />}
            </Field>
          )}
          <div className="row" style={{ marginTop: 10 }}>
            <Button
              size="sm"
              variant="primary"
              loading={setStage.isPending}
              disabled={pendingStage === 'lost' && lostReason.trim().length < 3}
              onClick={() =>
                setStage.mutate(
                  {
                    leadId: l.id,
                    stage: pendingStage,
                    ...(pendingStage === 'lost' ? { lostReason: lostReason.trim() } : {}),
                    ...(pendingStage === 'customer' && revenue ? { revenueCents: Math.round(Number(revenue.replace(',', '.')) * 100) } : {}),
                  },
                  { onSuccess: () => setPendingStage(null) },
                )
              }
            >
              Speichern
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPendingStage(null)}>
              Abbrechen
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OverviewSection({ d }: { d: LeadDetail }) {
  const [editing, setEditing] = useState(false);
  const c = d.contact;
  const [form, setForm] = useState({ firstName: c.firstName, lastName: c.lastName, company: c.company, jobTitle: c.jobTitle, email: c.email ?? '', phone: c.phone ?? '', city: c.city });
  const update = useActionMutation('lead.update', { invalidate: [['lead', d.lead.id], ['leads']], onSuccess: () => setEditing(false) });
  const l = d.lead;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <section className="card" style={{ background: 'var(--surface-2)' }}>
        <div className="card__header">
          <h3 className="card__title">
            <UserRound size={18} aria-hidden /> Kontaktdaten
          </h3>
          {!editing ? (
            <Button size="sm" onClick={() => setEditing(true)}>
              Bearbeiten
            </Button>
          ) : null}
        </div>
        {editing ? (
          <div className="stack">
            <div className="grid grid--2">
              {(
                [
                  ['firstName', 'Vorname'],
                  ['lastName', 'Nachname'],
                  ['company', 'Unternehmen'],
                  ['jobTitle', 'Rolle'],
                  ['email', 'E-Mail'],
                  ['phone', 'Telefon'],
                  ['city', 'Ort'],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label}>
                  {(p) => <Input {...p} type={k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text'} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
                </Field>
              ))}
            </div>
            <div className="row">
              <Button variant="primary" size="sm" loading={update.isPending} onClick={() => update.mutate({ leadId: l.id, ...form, email: form.email || null, phone: form.phone || null })}>
                Speichern
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Abbrechen
              </Button>
            </div>
            <p className="muted small">Die ursprüngliche Eintragung bleibt im Abrechnungsnachweis unverändert erhalten.</p>
          </div>
        ) : (
          <dl className="dl dl--2">
            <dt>E-Mail</dt>
            <dd>{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : '–'}</dd>
            <dt>Telefon</dt>
            <dd>{c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : '–'}</dd>
            <dt>Unternehmen</dt>
            <dd>{c.company || '–'}</dd>
            <dt>Rolle</dt>
            <dd>{c.jobTitle || '–'}</dd>
            <dt>Ort</dt>
            <dd>{c.city || '–'}</dd>
            <dt>Aktualisiert</dt>
            <dd>{formatDateTimeDe(c.updatedAt)}</dd>
          </dl>
        )}
      </section>

      <section className="card" style={{ background: 'var(--surface-2)' }}>
        <h3 className="card__title">
          <FileText size={18} aria-hidden /> Herkunft & Antworten
        </h3>
        <dl className="dl dl--2" style={{ marginTop: 8 }}>
          <dt>Eingang</dt>
          <dd>{formatDateTimeDe(l.submittedAt)}</dd>
          <dt>Quelle</dt>
          <dd>{LEAD_SOURCE_LABEL[l.source]}</dd>
          <dt>Conversion-Weg</dt>
          <dd>{l.conversionPath ? CONVERSION_PATH_LABEL[l.conversionPath] : '–'}</dd>
          <dt>Kampagne</dt>
          <dd>{d.campaign?.name ?? 'Keine Zuordnung'}</dd>
          <dt>Externe Lead-ID</dt>
          <dd>{l.externalLeadId ?? '–'}</dd>
          <dt>Formularversion</dt>
          <dd>{l.formVersionId ? l.formVersionId.slice(0, 8) : '–'}</dd>
          {Object.keys(l.utm).length ? (
            <>
              <dt>UTM</dt>
              <dd>{Object.entries(l.utm).map(([k, v]) => `${k}=${v}`).join(' · ')}</dd>
            </>
          ) : null}
        </dl>
        {l.answers.length ? (
          <table className="table" style={{ marginTop: 10 }}>
            <caption className="sr-only">Antworten</caption>
            <tbody>
              {l.answers.map((a) => (
                <tr key={a.key}>
                  <th scope="row" style={{ fontWeight: 400 }} className="muted">
                    {a.label}
                  </th>
                  <td>{Array.isArray(a.value) ? a.value.join(', ') : a.value === null ? '–' : String(a.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small" style={{ marginTop: 8 }}>
            Keine Formularantworten.
          </p>
        )}
        {d.otherInquiries.length ? <p className="small" style={{ marginTop: 8 }}>Weitere Anfragen dieses Kontakts: {d.otherInquiries.length} (werden getrennt geführt)</p> : null}
      </section>

      <section className="card" style={{ background: 'var(--surface-2)' }}>
        <h3 className="card__title">
          <ShieldCheck size={18} aria-hidden /> Einwilligungen & Kontaktregeln
        </h3>
        <ul style={{ paddingLeft: 18, marginTop: 8 }}>
          <li>Datenschutzhinweis: {l.consent.privacy?.accepted ? `bestätigt (${l.consent.privacy.textVersion}, ${formatDateTimeDe(l.consent.privacy.at)})` : 'kein Nachweis gespeichert'}</li>
          <li>WhatsApp-Opt-in: {l.consent.whatsapp?.granted ? `erteilt (${l.consent.whatsapp.source}, ${formatDateTimeDe(l.consent.whatsapp.at)})` : 'nicht erteilt – keine WhatsApp-Ansprache'}</li>
          {d.consents.map((c) => (
            <li key={c.id}>
              {c.channel}: {c.status === 'granted' ? 'erteilt' : 'widerrufen'} ({c.source})
            </li>
          ))}
        </ul>
        {l.contactStop ? <Notice tone="warning">Kontaktstopp aktiv: Es werden keine Nachrichten mehr an diesen Kontakt gesendet.</Notice> : null}
      </section>
    </div>
  );
}

function ActivitySection({ d }: { d: LeadDetail }) {
  if (!d.events.length) return <p className="muted">Noch keine Aktivitäten.</p>;
  return (
    <ol className="timeline">
      {d.events.map((e) => (
        <li key={e.id}>
          <span className="timeline__time">{formatDateTimeDe(e.occurredAt)}</span>
          <span>{e.summary}</span>
          <span className="muted small">{ACTOR_LABEL[e.actorType] ?? e.actorType}</span>
        </li>
      ))}
    </ol>
  );
}

function NotesSection({ d }: { d: LeadDetail }) {
  const [body, setBody] = useState('');
  const add = useActionMutation('lead.addNote', { invalidate: [['lead', d.lead.id]], onSuccess: () => setBody('') });
  return (
    <div className="stack">
      <Field label="Neue Notiz">{(p) => <Textarea {...p} rows={3} maxLength={8000} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
      <div>
        <Button size="sm" variant="primary" loading={add.isPending} disabled={!body.trim()} onClick={() => add.mutate({ leadId: d.lead.id, body: body.trim() })}>
          Notiz speichern
        </Button>
      </div>
      {d.notes.map((n) => (
        <article key={n.id} className="card" style={{ background: 'var(--surface-2)' }}>
          <p style={{ whiteSpace: 'pre-wrap' }}>{n.body}</p>
          <p className="muted small">
            {formatDateTimeDe(n.createdAt)} · {n.authorType === 'ai' ? 'Growth AI' : 'Nutzer'}
          </p>
        </article>
      ))}
    </div>
  );
}

function QualificationSection({ d }: { d: LeadDetail }) {
  const l = d.lead;
  const [status, setStatus] = useState<QualificationStatus>(l.qualificationStatus);
  const [reason, setReason] = useState('');
  const save = useActionMutation('lead.setQualification', { invalidate: [['lead', l.id], ['leads']], onSuccess: () => setReason('') });
  return (
    <div className="stack">
      <p>
        Aktuell: <strong>{QUALIFICATION_LABEL[l.qualificationStatus]}</strong>
        {l.score !== null ? ` · Score ${l.score}` : ' · kein Score'}
      </p>
      {l.scoreDetails.length ? (
        <table className="table">
          <caption className="sr-only">Bewertungskriterien</caption>
          <thead>
            <tr>
              <th scope="col">Kriterium</th>
              <th scope="col" className="num">
                Punkte
              </th>
              <th scope="col">Quelle</th>
            </tr>
          </thead>
          <tbody>
            {l.scoreDetails.map((s, i) => (
              <tr key={i}>
                <td>
                  {s.criterion} {s.hypothesis ? <Badge tone="warning">KI-Hypothese</Badge> : null}
                </td>
                <td className="num">{s.points}</td>
                <td>{s.source === 'ai' ? 'Growth AI' : s.source === 'form' ? 'Formular' : s.source === 'setter' ? 'Setter' : 'Manuell'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">Noch keine Bewertungskriterien angewendet.</p>
      )}
      <Notice tone="info">Die Qualifizierung beeinflusst nicht, ob ein Lead abrechenbar ist. Auch nicht erreichbare oder nicht passende Leads bleiben abrechenbar, wenn sie die vereinbarte Definition erfüllen.</Notice>
      <div className="grid grid--2">
        <Field label="Qualifizierung ändern">
          {(p) => (
            <select {...p} className="select" value={status} onChange={(e) => setStatus(e.target.value as QualificationStatus)}>
              {QUALIFICATION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {QUALIFICATION_LABEL[s]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Begründung" hint="Wird protokolliert.">
          {(p) => <Input {...p} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
      <div>
        <Button size="sm" variant="primary" loading={save.isPending} disabled={reason.trim().length < 3 || status === l.qualificationStatus} onClick={() => save.mutate({ leadId: l.id, status, reason: reason.trim() })}>
          Qualifizierung speichern
        </Button>
      </div>
    </div>
  );
}

function AppointmentsSection({ d }: { d: LeadDetail }) {
  return (
    <div className="stack">
      {d.lead.nextStep ? (
        <p>
          Nächster Schritt: <strong>{d.lead.nextStep.title}</strong>
          {d.lead.nextStep.dueAt ? ` bis ${formatDateTimeDe(d.lead.nextStep.dueAt)}` : ''}
        </p>
      ) : null}
      {d.appointments.length === 0 ? <p className="muted">Keine Termine.</p> : null}
      {d.appointments.map((a) => (
        <div key={a.id} className="card row row--between" style={{ background: 'var(--surface-2)' }}>
          <span>
            <CalendarClock size={16} aria-hidden /> {formatDateTimeDe(a.startsAt)}
            <span className="muted small" style={{ display: 'block' }}>
              {a.provider === 'sandbox' ? 'Testkalender' : a.provider} · gebucht durch {a.bookedBy === 'setter' ? 'Setter' : a.bookedBy === 'page' ? 'Landingpage' : a.bookedBy === 'import' ? 'Import' : 'Nutzer'}
            </span>
          </span>
          <span className="row">
            {a.qualified ? <Badge tone="success">Qualifiziert</Badge> : null}
            <Badge tone={a.status === 'cancelled' ? 'error' : 'neutral'}>{APPT_LABEL[a.status] ?? a.status}</Badge>
          </span>
        </div>
      ))}
      <ManualAppointment leadId={d.lead.id} isTest={d.lead.isTest} />
      <Notice tone="info">Automatische Buchungen (Setter, Landingpage) prüfen die echte Kalenderverfügbarkeit. Ein Statuswechsel bucht keinen Termin. Kalender verbindest du im <Link to="/settings/integrations">Integrationscenter</Link>; alle Termine siehst du unter <Link to="/leads/appointments">Termine & Kalender</Link>.</Notice>
    </div>
  );
}

/** Telefonisch o. ä. vereinbarten Termin erfassen (LC30) – manueller Termin ohne Kalendereintrag. */
function ManualAppointment({ leadId, isTest }: { leadId: string; isTest: boolean }) {
  const [when, setWhen] = useState('');
  const [duration, setDuration] = useState(30);
  const create = useActionMutation('appointment.create', { invalidate: [['lead', leadId], ['lead-appointments']], onSuccess: () => setWhen('') });
  if (isTest) return null;
  return (
    <form
      className="row"
      style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (when) create.mutate({ leadId, startsAt: new Date(when).toISOString(), durationMinutes: duration });
      }}
    >
      <Field label="Vereinbarten Termin erfassen">{(p) => <Input {...p} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />}</Field>
      <Field label="Dauer (Min.)">{(p) => <Input {...p} type="number" min={10} max={480} value={duration} onChange={(e) => setDuration(Math.max(10, Math.min(480, Number(e.target.value) || 30)))} style={{ width: 100 }} />}</Field>
      <Button type="submit" size="sm" loading={create.isPending} disabled={!when}>
        Termin erfassen
      </Button>
    </form>
  );
}

/** WhatsApp-Verlauf (LC31, LC32): letzte Nachrichten mit Status; Antworten und Übernahme im Setter-Chat. */
function WhatsappSection({ d }: { d: LeadDetail }) {
  const conv = useQuery({
    queryKey: ['setter-conversation', d.conversation?.id],
    queryFn: () => apiGet<{ conversation: { aiState: 'active' | 'paused' | 'stopped'; handoverReason: string | null }; window: { open: boolean; endsAt: string | null }; messages: { id: string; direction: 'in' | 'out'; author: string; body: string; status: string; blockReason: string | null; createdAt: string }[] }>(`/api/setter/conversations/${d.conversation!.id}`),
    enabled: Boolean(d.conversation),
  });
  const last = (conv.data?.messages ?? []).slice(-6);
  return (
    <div className="stack">
      <p>
        <MessageCircle size={16} aria-hidden /> Opt-in: {d.lead.consent.whatsapp?.granted ? `erteilt (${d.lead.consent.whatsapp.source}, ${formatDateTimeDe(d.lead.consent.whatsapp.at)})` : 'nicht erteilt'}
      </p>
      {d.conversation ? (
        <>
          <p className="small">
            {conv.data ? (conv.data.conversation.aiState === 'active' ? 'KI-Setter aktiv' : conv.data.conversation.aiState === 'paused' ? `Mensch übernimmt${conv.data.conversation.handoverReason ? ` – ${conv.data.conversation.handoverReason}` : ''}` : 'Gestoppt (Opt-out/Kontaktstopp)') : 'Lädt …'}
            {conv.data ? ` · 24-Stunden-Fenster ${conv.data.window.open ? 'offen' : 'geschlossen'}` : ''}
          </p>
          <div className="lead-wa">
            {last.length ? (
              last.map((m) => (
                <div key={m.id} className={`lead-wa__msg ${m.direction === 'in' ? 'is-in' : 'is-out'}`}>
                  <span className="muted small">
                    {m.direction === 'in' ? 'Lead' : m.author === 'ai' ? 'KI-Setter' : 'Team'} · {formatDateTimeDe(m.createdAt)}
                    {m.status === 'blocked' || m.status === 'cancelled' ? ' · nicht gesendet' : ''}
                  </span>
                  <p>{m.body}</p>
                </div>
              ))
            ) : (
              <p className="muted small">Noch keine Nachrichten.</p>
            )}
          </div>
          <Link to={`/leads/setter?c=${d.conversation.id}`} className="btn btn--outline btn--sm">
            Chat öffnen – antworten oder übernehmen
          </Link>
        </>
      ) : (
        <p className="muted">Kein WhatsApp-Verlauf vorhanden.</p>
      )}
      <Notice tone="info">Nachrichten werden nur mit gültigem Opt-in, genehmigten Vorlagen bzw. im 24-Stunden-Fenster gesendet. Im Chat kannst du die KI pausieren und selbst antworten.</Notice>
    </div>
  );
}

function BillingSection({ d }: { d: LeadDetail }) {
  const b = d.billing;
  const [reason, setReason] = useState<'duplicate' | 'incomplete_contact' | 'invalid_data' | 'spam' | 'bot' | 'test'>('duplicate');
  const [desc, setDesc] = useState('');
  const dispute = useActionMutation('lead.dispute', { invalidate: [['lead', d.lead.id], ['leads']], onSuccess: () => setDesc('') });
  if (!b) return <p className="muted">Kein Abrechnungsnachweis (z. B. Testlead oder vor Tarifwahl ohne Bewertung).</p>;
  const openDispute = d.disputes.find((x) => x.status === 'open' || x.status === 'in_review');
  return (
    <div className="stack">
      <p>
        <ReceiptText size={16} aria-hidden /> Abrechnungsstatus: <strong>{BILLABLE_STATUS_LABEL[b.status]}</strong>
        {b.exclusionReason ? ` – ${EXCLUSION_REASON_LABEL[b.exclusionReason]}` : ''}
      </p>
      <p className="small">
        Tarif bei Eingang: {b.tariffAtEntry === 'performance' ? 'Growth Performance' : b.tariffAtEntry === 'subscription' ? 'Growth Subscription (keine Leadgebühr)' : 'kein Tarif aktiv'} · Betrag {formatCurrencyCents(b.priceCents)} · Regelstand {b.rulesVersion}
      </p>
      <table className="table">
        <caption className="sr-only">Prüfschritte</caption>
        <thead>
          <tr>
            <th scope="col">Prüfung</th>
            <th scope="col">Ergebnis</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {b.validation.map((v) => (
            <tr key={v.check}>
              <td>{v.check}</td>
              <td>
                <Badge tone={v.result === 'pass' ? 'success' : v.result === 'fail' ? 'error' : 'warning'}>{v.result === 'pass' ? 'erfüllt' : v.result === 'fail' ? 'nicht erfüllt' : 'Prüfung'}</Badge>
              </td>
              <td className="small">{v.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.disputes.map((x) => (
        <Notice key={x.id} tone={x.status === 'accepted' ? 'info' : x.status === 'rejected' ? 'warning' : 'info'} title={`Reklamation: ${x.status === 'open' ? 'eingereicht' : x.status === 'in_review' ? 'in Prüfung' : x.status === 'accepted' ? 'anerkannt' : 'abgelehnt'}`}>
          {x.description}
          {x.decisionReason ? ` – Entscheidung: ${x.decisionReason}` : ''}
        </Notice>
      ))}
      {b.status === 'billable' && !openDispute && b.tariffAtEntry === 'performance' ? (
        <div className="card" style={{ background: 'var(--surface-2)' }}>
          <h3 style={{ fontSize: 15 }}>Lead reklamieren</h3>
          <p className="muted small">Nur bei Dublette, unvollständigen Pflichtkontaktdaten, nachweislich falschen Daten, Spam/Bot oder Testeintrag – nicht wegen fehlenden Vertriebserfolgs.</p>
          <div className="grid grid--2" style={{ marginTop: 8 }}>
            <Field label="Grund">
              {(p) => (
                <select {...p} className="select" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
                  <option value="duplicate">Dublette</option>
                  <option value="incomplete_contact">Unvollständige Pflichtkontaktdaten</option>
                  <option value="invalid_data">Nachweislich falsche Daten</option>
                  <option value="spam">Spam</option>
                  <option value="bot">Bot</option>
                  <option value="test">Testeintrag</option>
                </select>
              )}
            </Field>
            <Field label="Beschreibung (mind. 10 Zeichen)">{(p) => <Textarea {...p} rows={2} maxLength={2000} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
          </div>
          <div style={{ marginTop: 8 }}>
            <Button size="sm" loading={dispute.isPending} disabled={desc.trim().length < 10} onClick={() => dispute.mutate({ leadId: d.lead.id, reason, description: desc.trim() })}>
              Reklamation einreichen
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
