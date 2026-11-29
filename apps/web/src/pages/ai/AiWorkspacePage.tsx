/**
 * Growth AI Workspace (D08, D08.1–D08.4): größerer KI-Arbeitsbereich mit sichtbarer Hauptnavigation,
 * Rückkehr zur Übersicht und Verlauf. Antworten als Text, Rückfrage oder echte Aktion mit Link
 * zum realen Objekt; Fehler und Teilerfolge offen angezeigt.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, History, MessageSquarePlus, ShieldAlert, Sparkles, XCircle, RefreshCw } from 'lucide-react';
import { formatRelative } from '@okun/shared';
import { apiGet, apiPost, errorMessage } from '../../app/api';
import { Button, Card, ErrorState, Notice, SandboxBadge, Skeleton, usePopover } from '../../components/ui';
import { GrowthAiInput } from '../../components/GrowthAiInput';
import { takePending, startConversation } from './startConversation';

interface ActionRef {
  executionId: string | null;
  action: string;
  status: 'succeeded' | 'failed' | 'pending_approval' | 'rejected';
  summary: string;
  objectType?: string;
  objectId?: string;
  linkPath?: string;
}

interface Msg {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  actionRefs: ActionRef[];
  attachments: { assetId: string; name: string }[];
  transcribed: boolean;
  status: 'complete' | 'error' | 'cancelled';
  provider: string | null;
  createdAt: string;
}

interface ConversationData {
  conversation: { id: string; title: string; contextType: string; contextId: string | null };
  messages: Msg[];
  adapterMode: 'live' | 'sandbox';
}

export default function AiWorkspacePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastSent = useRef<{ text: string; focus?: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['ai-conversation', id], queryFn: () => apiGet<ConversationData>(`/api/ai/conversations/${id}`), enabled: Boolean(id) });

  const send = async (text: string, opts: { focus?: string; attachments?: { assetId: string; name: string; mimeType: string }[]; transcribed?: boolean } = {}) => {
    if (!id) return;
    setSending(true);
    setError(null);
    setOptimistic(text);
    lastSent.current = { text, focus: opts.focus };
    try {
      await apiPost(`/api/ai/conversations/${id}/messages`, { text, focus: opts.focus, attachments: opts.attachments ?? [], transcribed: opts.transcribed ?? false });
      await qc.invalidateQueries({ queryKey: ['ai-conversation', id] });
      // Objekte könnten sich geändert haben (Kampagnen, Leads …)
      await qc.invalidateQueries({ queryKey: ['campaigns'] });
      await qc.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
      setOptimistic(null);
    }
  };

  useEffect(() => {
    if (!id) return;
    const pending = takePending(id);
    if (pending) void send(pending.text, { focus: pending.focus, attachments: pending.attachments, transcribed: pending.transcribed });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [q.data?.messages.length, optimistic]);

  const conv = q.data?.conversation;
  const visible = (q.data?.messages ?? []).filter((m) => m.role !== 'tool' && !(m.role === 'assistant' && !m.content && !m.actionRefs.length));
  const contextLink = conv?.contextId && (conv.contextType === 'campaign' || conv.contextType === 'campaign_creation') ? `/campaigns/${conv.contextId}` : null;

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <nav className="breadcrumb" aria-label="Brotkrumen">
        <Link to="/overview">
          <ArrowLeft size={18} aria-hidden style={{ verticalAlign: 'middle' }} /> Übersicht
        </Link>
        <span aria-hidden>›</span>
        <span aria-current="page">Growth AI</span>
      </nav>
      <div className="page-header">
        <div className="page-header__main">
          <span className="icon-tile">
            <Sparkles size={30} aria-hidden />
          </span>
          <div className="page-header__title">
            <h1>Growth AI</h1>
            <p>{conv?.title && conv.title !== 'Neues Gespräch' ? conv.title : 'Dein handelnder Assistent – Entwürfe entstehen direkt im Gespräch.'}</p>
          </div>
        </div>
        <div className="row">
          {q.data?.adapterMode === 'sandbox' ? <SandboxBadge label="Testmodus – kein Sprachmodell verbunden" /> : null}
          {contextLink ? (
            <Link className="btn btn--outline btn--sm" to={contextLink}>
              Kampagne öffnen
            </Link>
          ) : null}
          <HistoryMenu currentId={id} />
          <Button
            size="sm"
            icon={<MessageSquarePlus size={16} />}
            onClick={async () => {
              const { id: newId } = await apiPost<{ id: string }>('/api/ai/conversations', { contextType: 'global' });
              navigate(`/ai/${newId}`);
            }}
          >
            Neues Gespräch
          </Button>
        </div>
      </div>

      {q.data?.adapterMode === 'sandbox' ? (
        <div style={{ marginBottom: 16 }}>
          <Notice tone="sandbox" title="Testmodus">
            Ohne OpenAI- oder Anthropic-Zugang versteht Growth AI nur einfache Aufträge (z. B. „Neue Kampagne starten“, „Performance analysieren“). Aktionen werden trotzdem echt gespeichert – Texte und Strategien sind gekennzeichnete Platzhalter.
          </Notice>
        </div>
      ) : null}

      <Card style={{ minHeight: 380 }}>
        {q.isLoading ? (
          <div className="stack">
            <Skeleton height={48} width="60%" />
            <Skeleton height={80} width="80%" />
          </div>
        ) : q.isError ? (
          <ErrorState message="Das Gespräch konnte nicht geladen werden." onRetry={() => void q.refetch()} />
        ) : (
          <div className="chat" aria-live="polite">
            {visible.length === 0 && !optimistic ? (
              <div className="state">
                <Sparkles size={28} aria-hidden />
                <h3>Womit soll ich anfangen?</h3>
                <p>Zum Beispiel: „Ich möchte eine neue Kampagne für unser Beratungsangebot starten.“</p>
              </div>
            ) : null}
            {visible.map((m) => (
              <div key={m.id} className={`msg ${m.role === 'user' ? 'msg--user' : 'msg--assistant'}`}>
                {m.role === 'assistant' && m.provider === 'sandbox' ? (
                  <div style={{ marginBottom: 6 }}>
                    <SandboxBadge />
                  </div>
                ) : null}
                {m.content}
                {m.transcribed ? <span className="muted small" style={{ display: 'block', marginTop: 4 }}>Sprache aufgenommen und transkribiert</span> : null}
                {m.status === 'error' ? (
                  <span className="muted small" style={{ display: 'block', marginTop: 6 }}>
                    Fehler – {lastSent.current ? (
                      <button type="button" className="chart__table-toggle" onClick={() => void send(lastSent.current!.text, { focus: lastSent.current!.focus })}>
                        erneut versuchen
                      </button>
                    ) : null}
                  </span>
                ) : null}
                {m.actionRefs.map((a, i) => (
                  <div key={`${m.id}-${i}`} className="action-card">
                    {a.status === 'succeeded' ? <CheckCircle2 size={18} color="#22C55E" aria-hidden /> : a.status === 'pending_approval' ? <ShieldAlert size={18} color="#F59E0B" aria-hidden /> : <XCircle size={18} color="#EF4444" aria-hidden />}
                    <span style={{ flex: 1 }}>
                      <span className="sr-only">{a.status === 'succeeded' ? 'Erledigt: ' : a.status === 'pending_approval' ? 'Freigabe erforderlich: ' : 'Fehlgeschlagen: '}</span>
                      {a.summary}
                    </span>
                    {a.linkPath && a.status === 'succeeded' ? (
                      <Link className="btn btn--sm btn--outline" to={a.linkPath}>
                        Öffnen
                      </Link>
                    ) : null}
                  </div>
                ))}
              </div>
            ))}
            {optimistic ? (
              <>
                <div className="msg msg--user">{optimistic}</div>
                <div className="msg msg--assistant row" role="status">
                  <span className="spinner" aria-hidden /> Growth AI arbeitet …
                </div>
              </>
            ) : null}
            <div ref={endRef} />
          </div>
        )}
      </Card>

      {error ? (
        <div style={{ marginTop: 12 }}>
          <Notice tone="error" title="Nachricht nicht verarbeitet">
            {error}{' '}
            {lastSent.current ? (
              <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void send(lastSent.current!.text, { focus: lastSent.current!.focus })}>
                Erneut versuchen
              </Button>
            ) : null}
          </Notice>
        </div>
      ) : null}

      <div style={{ marginTop: 18, position: 'sticky', bottom: 16 }}>
        <GrowthAiInput draftKey={`conv-${id}`} compact busy={sending} placeholder="Antworte oder gib einen neuen Auftrag …" onSend={(text, att, tr) => void send(text, { attachments: att, transcribed: tr })} />
      </div>
    </div>
  );
}

function HistoryMenu({ currentId }: { currentId?: string }) {
  const pop = usePopover();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['ai-conversations'], queryFn: () => apiGet<{ id: string; title: string; updatedAt: string; contextType: string }[]>('/api/ai/conversations'), enabled: pop.open });
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <Button size="sm" icon={<History size={16} />} aria-expanded={pop.open} onClick={pop.toggle}>
        Verlauf
      </Button>
      {pop.open ? (
        <div className="popover" role="dialog" aria-label="Gesprächsverlauf">
          {q.isLoading ? <Skeleton height={60} /> : null}
          {q.data?.length === 0 ? <p className="muted" style={{ padding: 12 }}>Noch keine Gespräche.</p> : null}
          {q.data?.map((c) => (
            <button key={c.id} type="button" className="menu__item" aria-current={c.id === currentId ? 'true' : undefined} onClick={() => { pop.setOpen(false); navigate(`/ai/${c.id}`); }}>
              <span style={{ flex: 1 }}>
                <span style={{ display: 'block', fontWeight: c.id === currentId ? 600 : 400 }}>{c.title}</span>
                <span className="muted small">{formatRelative(c.updatedAt)}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Einstieg /ai ohne ID: neues Gespräch anlegen. */
export function AiEntryPage() {
  const navigate = useNavigate();
  useEffect(() => {
    void startConversation({ contextType: 'global', message: '' }).then((id) => navigate(`/ai/${id}`, { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="page">
      <Skeleton height={300} />
    </div>
  );
}
