/**
 * Chat & Lead-Details (WA28, WA29): Nachrichten mit Zustell-/Lesestatus, Sperrgründe, Buchungen,
 * manuelle Übernahme (KI pausiert atomar), Nachrichten unter denselben Plattformregeln.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Bot, CalendarCheck, Check, CheckCheck, Clock, Flame, FlaskConical, Hand, MoreHorizontal, Send, ShieldOff, UserRound, XCircle } from 'lucide-react';
import { formatDateTimeDe, MESSAGE_PURPOSE_LABEL, MESSAGE_STATUS_LABEL, roleHas, SEND_BLOCK_REASONS, SETTER_AI_STATE_LABEL, type MessagePurpose, type SendBlockReason } from '@okun/shared';
import { apiGet, runAction } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { useSession } from '../../../app/session';
import { Badge, Button, EmptyState, Notice, Select, Skeleton, Textarea, usePopover } from '../../../components/ui';
import { initials } from './ConversationsTab';
import type { ConversationDetail, HandoverSummary, MessageRow, SetterOverview } from './types';

const TABS = [
  ['chat', 'Chat'],
  ['lead', 'Lead-Details'],
  ['qualification', 'Qualifizierung'],
  ['activity', 'Aktivitäten'],
  ['notes', 'Notizen'],
] as const;

function StatusTick({ m }: { m: MessageRow }) {
  if (m.direction === 'in') return null;
  const label = MESSAGE_STATUS_LABEL[m.status];
  if (m.status === 'read') return <CheckCheck size={14} className="tick tick--read" aria-label={label} />;
  if (m.status === 'delivered') return <CheckCheck size={14} className="tick" aria-label={label} />;
  if (m.status === 'sent') return <Check size={14} className="tick" aria-label={label} />;
  if (m.status === 'queued' || m.status === 'sending') return <Clock size={13} className="tick" aria-label={label} />;
  if (m.status === 'failed') return <AlertCircle size={14} className="tick tick--error" aria-label={label} />;
  return <XCircle size={14} className="tick tick--muted" aria-label={label} />;
}

function Bubble({ m, tz }: { m: MessageRow; tz: string }) {
  const out = m.direction === 'out';
  const time = new Intl.DateTimeFormat('de-DE', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(m.sentAt ?? m.createdAt));
  const dimmed = m.status === 'cancelled' || m.status === 'blocked';
  const reason = m.blockReason ? (SEND_BLOCK_REASONS[m.blockReason as SendBlockReason] ?? m.blockReason) : null;
  const draft = typeof m.meta.draft === 'string' ? m.meta.draft : null;
  const sandbox = m.meta.isSandbox === true;
  if (m.kind === 'booking') {
    return (
      <div className={`chat-row chat-row--out`}>
        <div className="chat-booking">
          <CalendarCheck size={22} aria-hidden />
          <div>
            <strong>
              <Check size={14} aria-hidden /> Termin erfolgreich gebucht
            </strong>
            <p>{m.body}</p>
          </div>
          <span className="chat-meta">
            {time} <StatusTick m={m} />
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className={`chat-row ${out ? 'chat-row--out' : 'chat-row--in'}`}>
      {out ? null : null}
      <div className={`chat-bubble ${out ? (m.author === 'ai' ? 'chat-bubble--ai' : 'chat-bubble--user') : 'chat-bubble--in'} ${dimmed ? 'is-dimmed' : ''}`}>
        {out ? (
          <span className="chat-author">
            {m.author === 'ai' ? <Bot size={12} aria-hidden /> : <UserRound size={12} aria-hidden />} {m.author === 'ai' ? 'KI-Setter' : 'Team'} ·{' '}
            {MESSAGE_PURPOSE_LABEL[m.purpose as MessagePurpose] ?? m.purpose}
            {m.kind === 'template' ? ' · Vorlage' : ''}
            {sandbox ? ' · Testmodus' : ''}
          </span>
        ) : null}
        <p className="chat-text">{m.body}</p>
        {dimmed && reason ? (
          <p className="chat-note">
            <ShieldOff size={12} aria-hidden /> Nicht gesendet: {reason}
          </p>
        ) : null}
        {m.status === 'failed' ? <p className="chat-note chat-note--error">{m.error ?? 'Versand fehlgeschlagen'}</p> : null}
        {m.status === 'queued' && m.scheduledFor ? <p className="chat-note">Geplant für {formatDateTimeDe(m.scheduledFor, tz)}</p> : null}
        {draft ? (
          <details className="chat-draft">
            <summary>Nicht gesendeter KI-Entwurf (nur für dein Team sichtbar)</summary>
            <p>{draft}</p>
          </details>
        ) : null}
        <span className="chat-meta">
          {time} <StatusTick m={m} />
        </span>
      </div>
    </div>
  );
}

function Composer({ d, sandboxConnection }: { d: ConversationDetail; sandboxConnection: boolean }) {
  const qc = useQueryClient();
  const { role } = useSession();
  const canSend = Boolean(role && roleHas(role, 'message:send'));
  const canManage = Boolean(role && roleHas(role, 'setter:manage'));
  const [text, setText] = useState('');
  const [tpl, setTpl] = useState('');
  const [testText, setTestText] = useState('');
  const inv = [['setter-conversation', d.conversation.id], ['setter-conversations'], ['setter-overview']];
  const send = useActionMutation('setter.sendManual', {
    invalidate: inv,
    onSuccess: () => setText(''),
  });
  const inbound = useActionMutation('setter.sandboxInbound', {
    invalidate: inv,
    successToast: false,
    onSuccess: () => setTestText(''),
  });
  useEffect(() => {
    const t = window.setTimeout(
      () =>
        void qc.invalidateQueries({
          queryKey: ['setter-conversation', d.conversation.id],
        }),
      2500,
    );
    return () => window.clearTimeout(t);
  }, [inbound.isSuccess, send.isSuccess, qc, d.conversation.id]);
  const stopped = d.conversation.aiState === 'stopped' || Boolean(d.conversation.optOutAt) || Boolean(d.lead?.contactStop);
  if (stopped) {
    return (
      <div className="chat-composer">
        <Notice tone="warning">Opt-out bzw. Kontaktstopp: Es dürfen keine Nachrichten mehr an diesen Kontakt gesendet werden.</Notice>
      </div>
    );
  }
  return (
    <div className="chat-composer">
      {!canSend ? (
        <p className="muted small">Dir fehlt die Berechtigung, Nachrichten zu senden.</p>
      ) : d.window.open ? (
        <form
          className="chat-input"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim())
              send.mutate({
                conversationId: d.conversation.id,
                text: text.trim(),
              });
          }}
        >
          <Textarea rows={2} placeholder="Nachricht schreiben …" aria-label="Nachricht" value={text} onChange={(e) => setText(e.target.value)} maxLength={4096} />
          <Button type="submit" variant="primary" icon={<Send size={16} />} loading={send.isPending} disabled={!text.trim()} aria-label="Senden">
            Senden
          </Button>
        </form>
      ) : (
        <form
          className="chat-input"
          onSubmit={(e) => {
            e.preventDefault();
            if (tpl)
              send.mutate({
                conversationId: d.conversation.id,
                templateId: tpl,
              });
          }}
        >
          <Select aria-label="Genehmigte Vorlage wählen" value={tpl} onChange={(e) => setTpl(e.target.value)}>
            <option value="">{d.templates.length ? 'Genehmigte Vorlage wählen …' : 'Keine genehmigte Vorlage vorhanden'}</option>
            {d.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="primary" icon={<Send size={16} />} loading={send.isPending} disabled={!tpl}>
            Vorlage senden
          </Button>
        </form>
      )}
      <p className="muted small">
        {d.window.open
          ? `Freier Text bis ${d.window.endsAt ? formatDateTimeDe(d.window.endsAt) : '–'} möglich (24-Stunden-Fenster). Mit dem Senden übernimmst du den Chat – die KI pausiert.`
          : '24-Stunden-Fenster geschlossen: nur genehmigte Vorlagen zulässig (WhatsApp-Regel). Mit dem Senden übernimmst du den Chat.'}
      </p>
      {sandboxConnection && canManage ? (
        <form
          className="chat-test"
          onSubmit={(e) => {
            e.preventDefault();
            if (testText.trim())
              inbound.mutate({
                conversationId: d.conversation.id,
                text: testText.trim(),
              });
          }}
        >
          <FlaskConical size={16} aria-hidden />
          <input aria-label="Testnachricht als Kontakt" placeholder="Testmodus: als Kontakt antworten …" value={testText} onChange={(e) => setTestText(e.target.value)} maxLength={1000} />
          <Button type="submit" size="sm" loading={inbound.isPending} disabled={!testText.trim()}>
            Empfangen
          </Button>
        </form>
      ) : null}
    </div>
  );
}

function HeaderMenu({ d }: { d: ConversationDetail }) {
  const pop = usePopover();
  const { role } = useSession();
  const canManage = Boolean(role && roleHas(role, 'setter:manage'));
  const inv = [['setter-conversation', d.conversation.id], ['setter-conversations'], ['setter-overview']];
  const take = useActionMutation('setter.takeOver', { invalidate: inv });
  const resume = useActionMutation('setter.resumeAi', { invalidate: inv });
  const close = useActionMutation('setter.close', { invalidate: inv });
  const assign = useActionMutation('setter.assign', { invalidate: inv });
  const team = useQuery({
    queryKey: ['setter-team'],
    queryFn: () => apiGet<{ userId: string; name: string; email: string }[]>('/api/setter/team'),
    enabled: pop.open,
  });
  if (!canManage) return null;
  return (
    <div ref={pop.ref} className="setter-menu-anchor">
      <button type="button" className="icon-btn" aria-label="Weitere Aktionen" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <MoreHorizontal size={18} />
      </button>
      {pop.open ? (
        <div className="popover setter-menu" role="menu">
          {d.conversation.aiState === 'active' ? (
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              onClick={() => {
                take.mutate({ conversationId: d.conversation.id });
                pop.setOpen(false);
              }}
            >
              <Hand size={16} aria-hidden /> Chat übernehmen (KI pausieren)
            </button>
          ) : d.conversation.aiState === 'paused' ? (
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              onClick={() => {
                resume.mutate({ conversationId: d.conversation.id });
                pop.setOpen(false);
              }}
            >
              <Bot size={16} aria-hidden /> An KI zurückgeben
            </button>
          ) : null}
          <label className="setter-menu__assign">
            <span className="small muted">Zuweisen an</span>
            <Select
              aria-label="Zuweisen an"
              value={d.conversation.humanOwnerUserId ?? ''}
              onChange={(e) =>
                assign.mutate({
                  conversationId: d.conversation.id,
                  userId: e.target.value || null,
                })
              }
            >
              <option value="">Niemand</option>
              {(team.data ?? []).map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                </option>
              ))}
            </Select>
          </label>
          {d.lead ? (
            <Link role="menuitem" className="menu__item" to={`/leads?lead=${d.lead.id}`} onClick={() => pop.setOpen(false)}>
              <UserRound size={16} aria-hidden /> Lead öffnen
            </Link>
          ) : null}
          {d.conversation.status === 'open' ? (
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              onClick={() => {
                close.mutate({ conversationId: d.conversation.id });
                pop.setOpen(false);
              }}
            >
              <XCircle size={16} aria-hidden /> Gespräch schließen
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function answerText(v: unknown) {
  return Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '–' : String(v);
}

export function ChatPanel({ id, overview }: { id: string; overview: SetterOverview }) {
  const q = useQuery({
    queryKey: ['setter-conversation', id],
    queryFn: () => apiGet<ConversationDetail>(`/api/setter/conversations/${id}`),
    refetchInterval: 4000,
  });
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('chat');
  const [note, setNote] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const d = q.data;
  const markRead = useRef(false);
  const qc = useQueryClient();
  const addNote = useActionMutation('lead.addNote', {
    invalidate: [['setter-conversation', id]],
    onSuccess: () => setNote(''),
  });
  useEffect(() => {
    if (!markRead.current && d && overview) {
      markRead.current = true;
      void runAction('setter.markRead', { conversationId: id })
        .then(() => qc.invalidateQueries({ queryKey: ['setter-conversations'] }))
        .catch(() => undefined);
    }
  }, [d, id, overview, qc]);
  useEffect(() => {
    if (tab === 'chat' && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [d?.messages.length, tab]);
  if (q.isError) return <EmptyState title="Gespräch nicht verfügbar" text="Das Gespräch existiert nicht oder du hast keinen Zugriff." />;
  if (!d) return <Skeleton height={420} />;
  const name = [d.contact?.firstName, d.contact?.lastName].filter(Boolean).join(' ') || d.contact?.phone || 'Unbekannt';
  const tz = overview.period.timezone;
  const c = d.conversation;
  return (
    <div className="chat">
      <header className="chat-head">
        <span className="setter-conv__avatar setter-conv__avatar--lg" aria-hidden>
          {initials(d.contact?.firstName, d.contact?.lastName)}
        </span>
        <div className="chat-head__title">
          <strong>{name}</strong>
          <span className="muted small">{d.contact?.company || d.campaign?.name || '—'}</span>
        </div>
        <span className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {c.hotSince ? (
            <span title={c.hotReason ?? 'Qualifiziert, aber noch kein Termin'}>
              <Badge tone="orange">
                <Flame size={11} aria-hidden /> Hot Lead
              </Badge>
            </span>
          ) : d.lead?.qualificationStatus === 'qualified' ? (
            <Badge tone="success">Qualifiziert</Badge>
          ) : d.lead?.qualificationStatus === 'not_qualified' ? (
            <Badge tone="neutral">Nicht qualifiziert</Badge>
          ) : null}
          <Badge tone={c.aiState === 'active' ? 'info' : c.aiState === 'paused' ? 'warning' : 'error'}>{SETTER_AI_STATE_LABEL[c.aiState]}</Badge>
          {d.lead?.isTest ? <Badge tone="warning">Testlead</Badge> : null}
        </span>
        <HeaderMenu d={d} />
      </header>
      {c.aiState === 'paused' && c.handoverReason ? (
        <Notice tone="warning" title="Übergabe an Mensch">
          {c.handoverReason}
          {d.owner ? ` · zuständig: ${d.owner.name || d.owner.email}` : ''}
          {c.handoverSummary ? <HandoverSummaryView s={c.handoverSummary} /> : null}
        </Notice>
      ) : null}
      {c.rescheduleAppointmentId && c.aiState === 'active' ? (
        <Notice tone="info" title="Umbuchung läuft">
          Der Lead möchte seinen Termin verschieben. Neue Zeiten sind angeboten; der bisherige Termin bleibt bestehen, bis ein neuer gebucht ist.
        </Notice>
      ) : null}
      <div className="chat-tabs" role="tablist" aria-label="Ansicht">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`chat-tab ${tab === k ? 'is-active' : ''}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'chat' ? (
        <>
          <div className="chat-scroll" ref={scroller} aria-live="polite">
            {d.messages.length ? d.messages.map((m) => <Bubble key={m.id} m={m} tz={tz} />) : <p className="muted small">Noch keine Nachrichten.</p>}
            {c.offeredSlots.length ? <p className="chat-system">Angebotene Termine (geprüft): {c.offeredSlots.map((s) => s.label ?? formatDateTimeDe(s.start, tz)).join(' · ')}</p> : null}
          </div>
          <Composer d={d} sandboxConnection={overview.whatsapp?.mode === 'sandbox'} />
        </>
      ) : tab === 'lead' ? (
        <div className="chat-pane">
          <dl className="kv">
            <dt>Name</dt>
            <dd>{name}</dd>
            <dt>Unternehmen</dt>
            <dd>{d.contact?.company || '–'}</dd>
            <dt>Telefon</dt>
            <dd>{d.contact?.phone || '–'}</dd>
            <dt>E-Mail</dt>
            <dd>{d.contact?.email || '–'}</dd>
            <dt>Kampagne</dt>
            <dd>{d.campaign ? <Link to={`/campaigns/${d.campaign.id}`}>{d.campaign.name}</Link> : '–'}</dd>
            <dt>WhatsApp-Einwilligung</dt>
            <dd>
              {d.lead?.consent.whatsapp?.granted
                ? `erteilt (${d.lead.consent.whatsapp.source}, ${formatDateTimeDe(d.lead.consent.whatsapp.at, tz)}) – Umfang: ${d.lead.consent.whatsapp.scope}`
                : 'keine dokumentierte Einwilligung'}
            </dd>
            <dt>Termine</dt>
            <dd>
              {d.appointments.length
                ? d.appointments
                    .map((a) => `${formatDateTimeDe(a.startsAt, a.timezone)} (${a.status === 'confirmed' ? 'bestätigt' : a.status}${a.provider === 'sandbox' ? ', Testkalender' : ''})`)
                    .join(' · ')
                : '–'}
            </dd>
          </dl>
          {d.lead ? (
            <Link to={`/leads?lead=${d.lead.id}`} className="btn btn--outline btn--sm">
              Im Lead Center öffnen
            </Link>
          ) : (
            <p className="muted small">Kein Lead verknüpft (Kontakt hat zuerst geschrieben).</p>
          )}
        </div>
      ) : tab === 'qualification' ? (
        <div className="chat-pane">
          <p>
            Status: <strong>{d.lead?.qualificationStatus === 'qualified' ? 'Qualifiziert' : d.lead?.qualificationStatus === 'not_qualified' ? 'Nicht qualifiziert' : 'Offen'}</strong> · Score:{' '}
            <strong>{d.lead?.score ?? '–'}</strong>
          </p>
          <h3 className="small">Im Chat erfasst</h3>
          {Object.keys(c.collected).length ? (
            <dl className="kv">
              {Object.entries(c.collected).map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="muted small">Noch keine Antworten aus dem Chat.</p>
          )}
          <h3 className="small">Aus Formular / Import</h3>
          {d.lead?.answers.length ? (
            <dl className="kv">
              {d.lead.answers.map((a) => (
                <div key={a.key} style={{ display: 'contents' }}>
                  <dt>{a.label}</dt>
                  <dd>{answerText(a.value)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="muted small">Keine Formularantworten.</p>
          )}
        </div>
      ) : tab === 'activity' ? (
        <ul className="chat-pane chat-events">
          {d.events.length ? (
            d.events.map((e) => (
              <li key={e.id}>
                <span className="muted small">{formatDateTimeDe(e.occurredAt, tz)}</span> {e.summary}
              </li>
            ))
          ) : (
            <li className="muted small">Keine Aktivitäten.</li>
          )}
        </ul>
      ) : (
        <div className="chat-pane">
          {d.lead ? (
            <form
              className="stack"
              style={{ gap: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (note.trim()) addNote.mutate({ leadId: d.lead!.id, body: note.trim() });
              }}
            >
              <Textarea rows={3} aria-label="Notiz" placeholder="Interne Notiz zum Lead …" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" size="sm" loading={addNote.isPending} disabled={!note.trim()}>
                Notiz speichern
              </Button>
            </form>
          ) : null}
          <ul className="chat-events">
            {d.notes.map((n) => (
              <li key={n.id}>
                <span className="muted small">{formatDateTimeDe(n.createdAt, tz)}</span> {n.body}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const QUAL_LABEL: Record<string, string> = { qualified: 'Qualifiziert', not_qualified: 'Nicht qualifiziert', review: 'In Prüfung', unknown: 'Noch nicht bewertet' };
const APPT_LABEL: Record<string, string> = { confirmed: 'bestätigt', cancelled: 'abgesagt', rescheduled: 'umgebucht', no_show: 'nicht erschienen', completed: 'stattgefunden' };

/** Strukturierte Übergabe-Zusammenfassung (WA26) – aus den gespeicherten Gesprächsdaten, ohne KI-Interpretation. */
function HandoverSummaryView({ s }: { s: HandoverSummary }) {
  return (
    <details className="handover-summary">
      <summary>Zusammenfassung für die Übernahme</summary>
      <dl className="dl dl--2 small">
        <dt>Qualifizierung</dt>
        <dd>
          {QUAL_LABEL[s.qualification.status] ?? s.qualification.status}
          {s.qualification.score !== null ? ` · Score ${s.qualification.score}` : ''}
        </dd>
        <dt>Erfasste Angaben</dt>
        <dd>{s.collected.length ? s.collected.map((c) => `${c.label}: ${c.value}`).join(' · ') : 'keine'}</dd>
        <dt>Offene Kriterien</dt>
        <dd>{s.open.length ? s.open.map((o) => `${o.label}${o.required ? ' (Pflicht)' : ''}`).join(' · ') : 'keine'}</dd>
        <dt>Termin</dt>
        <dd>{s.appointment ? `${formatDateTimeDe(s.appointment.startsAt)} (${APPT_LABEL[s.appointment.status] ?? s.appointment.status})` : 'kein Termin'}</dd>
      </dl>
      <p className="muted small" style={{ margin: '6px 0 0' }}>
        Erstellt {formatDateTimeDe(s.createdAt)} · auch als Notiz im Lead gespeichert
      </p>
    </details>
  );
}
