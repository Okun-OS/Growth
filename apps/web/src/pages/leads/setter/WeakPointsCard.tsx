/**
 * Proaktive Schwachstellenanalyse des Setters (WA36): Befunde aus echten Gesprächen mit Datengrundlage, Nutzen,
 * Vorschlägen und Risiken. Neue Vorlagenversionen entstehen nur als Entwurf (die genehmigte bleibt aktiv, bis WhatsApp
 * die neue genehmigt und im Ablauf umgestellt wird). Leitfaden-Änderungen bereitet die Growth AI als Entwurf vor –
 * Freigabe, Einreichung und Aktivierung bleiben beim Nutzer.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Lightbulb, Sparkles } from 'lucide-react';
import { formatNumber, roleHas, TEMPLATE_VARIABLES, validateTemplate } from '@okun/shared';
import { errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { useSession } from '../../../app/session';
import { Badge, Button, Field, Modal, Notice, SandboxBadge, Textarea, useToast } from '../../../components/ui';
import { startConversation } from '../../ai/startConversation';
import type { SetterFinding, SetterFindingAction, SetterOverview, TemplateRevisionProposal } from './types';

type TemplateAction = Extract<SetterFindingAction, { type: 'template_revision' }>;

const VARIABLES = Object.keys(TEMPLATE_VARIABLES)
  .map((v) => `{{${v}}}`)
  .join(', ');

export function WeakPointsCard({ overview }: { overview: SetterOverview }) {
  const wp = overview.weakPoints;
  const { role } = useSession();
  const canManage = Boolean(role && roleHas(role, 'setter:manage'));
  const [revising, setRevising] = useState<TemplateAction | null>(null);
  return (
    <section className="card setter-weak" aria-labelledby="setter-weak-title">
      <div className="setter-weak__head">
        <h2 className="setter-card-title" id="setter-weak-title">
          <Lightbulb size={20} className="accent" aria-hidden /> Verbesserungspotenzial
        </h2>
        <span className="muted small row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {formatNumber(wp.total)} echte Gespräche · {overview.period.days} Tage
          {wp.sandbox ? <SandboxBadge label="Testverbindung" title="Gespräche über eine WhatsApp-Testverbindung – keine echte Zustellung" /> : null}
        </span>
      </div>
      <p className="muted small" style={{ margin: '4px 0 12px' }}>
        Growth AI prüft echte Gespräche (ohne Simulationen) auf Schwachstellen und bereitet Verbesserungen als Entwurf vor. Genehmigte Vorlagen und freigegebene Versionen ändern sich nur mit deiner Freigabe.
      </p>
      {!wp.findings.length ? (
        <p className="setter-weak__note">{wp.note}</p>
      ) : (
        <ul className="setter-weak__list">
          {wp.findings.map((f, i) => (
            <FindingItem key={f.key} f={f} defaultOpen={i === 0} canManage={canManage} onRevise={setRevising} />
          ))}
        </ul>
      )}
      {revising ? <TemplateRevisionModal action={revising} onClose={() => setRevising(null)} /> : null}
    </section>
  );
}

function FindingItem({ f, defaultOpen, canManage, onRevise }: { f: SetterFinding; defaultOpen: boolean; canManage: boolean; onRevise: (a: TemplateAction) => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const askAi = async (prompt: string) => {
    setBusy(true);
    try {
      const id = await startConversation({ contextType: 'setter', message: prompt, focus: 'setter' });
      navigate(`/ai/${id}`);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Growth AI wurde nicht gestartet', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  const a = f.action;
  return (
    <li className={`setter-weak__item is-${f.severity}`}>
      <details open={defaultOpen}>
        <summary>
          <Badge tone={f.severity === 'high' ? 'warning' : 'neutral'}>{f.severity === 'high' ? 'Wichtig' : 'Hinweis'}</Badge>
          <span className="setter-weak__title">{f.title}</span>
        </summary>
        <div className="setter-weak__body">
          <p className="setter-weak__detail">
            {f.detail} <span className="muted small">Grundlage: {f.evidence}.</span>
          </p>
          <p className="small setter-weak__benefit">
            <strong>Nutzen:</strong> {f.benefit}
          </p>
          <div className="setter-weak__cols">
            <div>
              <h3 className="setter-weak__sub">Vorschläge</h3>
              <ul className="small">
                {f.suggestions.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="setter-weak__sub">Risiken</h3>
              <ul className="small muted">
                {f.risks.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </div>
          </div>
          {a ? (
            <div className="row setter-weak__actions">
              {a.type === 'template_revision' ? <TemplateActionRow a={a} canManage={canManage} onRevise={onRevise} /> : null}
              {a.type === 'guide_revision' ? (
                <>
                  {canManage ? (
                    <Button size="sm" variant="primary" icon={<Sparkles size={14} />} loading={busy} onClick={() => void askAi(a.prompt)}>
                      Mit Growth AI überarbeiten
                    </Button>
                  ) : null}
                  <Link className="btn btn--outline btn--sm" to={a.linkPath}>
                    {a.label} <ArrowRight size={14} aria-hidden />
                  </Link>
                </>
              ) : null}
              {a.type === 'link' ? (
                <Link className="btn btn--outline btn--sm" to={a.linkPath}>
                  {a.label} <ArrowRight size={14} aria-hidden />
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </li>
  );
}

function TemplateActionRow({ a, canManage, onRevise }: { a: TemplateAction; canManage: boolean; onRevise: (a: TemplateAction) => void }) {
  const r = a.revision;
  if (r?.status === 'submitted' || r?.status === 'approved') {
    return (
      <>
        <Badge tone={r.status === 'approved' ? 'success' : 'info'}>{r.status === 'approved' ? 'Neue Version genehmigt' : 'Neue Version in Prüfung'}</Badge>
        <span className="small setter-weak__name">
          „{r.name}“ {r.status === 'approved' ? '– wähle sie im Ablauf als Erstnachricht aus.' : 'wird von WhatsApp geprüft.'}
        </span>
        <Link className="btn btn--outline btn--sm" to="/leads/setter/automation">
          {r.status === 'approved' ? 'Ablauf öffnen' : 'Vorlagen öffnen'} <ArrowRight size={14} aria-hidden />
        </Link>
      </>
    );
  }
  if (!canManage) return <p className="muted small">Neue Versionen bereiten Personen mit Verwaltungsrecht für den Setter vor.</p>;
  return (
    <>
      <Button size="sm" variant="primary" icon={<Sparkles size={14} />} onClick={() => onRevise(a)}>
        {r ? 'Entwurf weiterbearbeiten' : 'Neue Version vorbereiten'}
      </Button>
      {r ? <span className="muted small setter-weak__name">Vorhandener Entwurf „{r.name}“{r.status === 'rejected' ? ' (von WhatsApp abgelehnt)' : ''}</span> : null}
    </>
  );
}

function TemplateRevisionModal({ action, onClose }: { action: TemplateAction; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const draft = action.revision && (action.revision.status === 'draft' || action.revision.status === 'rejected') ? action.revision : null;
  const start = draft?.body ?? action.body;
  const [body, setBody] = useState(start);
  const [proposal, setProposal] = useState<TemplateRevisionProposal | null>(null);
  const [busy, setBusy] = useState<'propose' | 'save' | null>(null);
  const issues = validateTemplate({ name: action.templateName, body });
  const unchanged = body.trim() === start.trim() || body.trim() === action.body.trim();

  const propose = async () => {
    setBusy('propose');
    try {
      const r = await runAction<TemplateRevisionProposal>('setter.proposeTemplateRevision', { templateId: action.templateId }, newIdempotencyKey());
      setProposal(r.data);
      if (r.data.changed) setBody(r.data.after);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Kein Vorschlag erstellt', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    try {
      const r = await runAction('setter.updateTemplate', { templateId: draft?.templateId ?? action.templateId, body: body.trim() }, newIdempotencyKey());
      toast.push({ tone: 'success', title: r.summary, text: 'Reiche den Entwurf unter „Abläufe & Automatisierung“ bei WhatsApp zur Prüfung ein.' });
      await qc.invalidateQueries({ queryKey: ['setter-overview'] });
      onClose();
    } catch (err) {
      toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={draft ? `Entwurf „${draft.name}“ bearbeiten` : `Neue Version von „${action.templateName}“ vorbereiten`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={busy === 'save'} disabled={Boolean(issues.length) || unchanged || busy !== null} onClick={() => void save()}>
            {draft ? 'Entwurf speichern' : 'Als Entwurf speichern'}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <p className="field__label" style={{ margin: '0 0 4px' }}>
            Aktuelle Version „{action.templateName}“ – bleibt aktiv
          </p>
          <p className="setter-weak__current small">{action.body}</p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" icon={<Sparkles size={14} />} loading={busy === 'propose'} disabled={busy !== null} onClick={() => void propose()}>
            Vorschlag von Growth AI
          </Button>
          <span className="muted small">Der Vorschlag stützt sich auf den Befund und ersetzt den Text erst nach deiner Prüfung.</span>
        </div>
        {proposal?.isSandbox ? (
          <Notice tone="sandbox" title="Testmodus">
            {proposal.note}
          </Notice>
        ) : proposal ? (
          <p className="small" style={{ margin: 0 }}>
            {proposal.changed ? (
              <>
                <strong>Begründung:</strong> {proposal.rationale || 'Keine Begründung angegeben.'}
              </>
            ) : (
              'Growth AI hat keinen abweichenden Text vorgeschlagen.'
            )}
          </p>
        ) : null}
        <Field label={draft ? 'Text des Entwurfs' : 'Text der neuen Version'} hint={`Erlaubte Variablen: ${VARIABLES} · ${body.trim().length}/1024 Zeichen`} error={issues[0]?.message ?? null}>
          {(fp) => <Textarea {...fp} rows={6} maxLength={1024} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
        <Notice tone="warning">
          Gespeichert wird nur ein Entwurf. Die genehmigte Vorlage bleibt aktiv, bis WhatsApp die neue Version genehmigt hat und du sie im Ablauf auswählst. Werbliche Formulierungen können dazu führen, dass WhatsApp die Vorlage als Marketing einstuft – das ändert die Kosten pro Nachricht.
        </Notice>
      </div>
    </Modal>
  );
}
