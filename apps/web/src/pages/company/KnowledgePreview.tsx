/**
 * Vorschau (KI-Wissen) / KI-Wissen prüfen (U29): Frage an die Wissensbasis, Antwort mit Quellen und Unsicherheiten.
 * Nur bestätigtes, gültiges Wissen. Test ohne externe Aktion – es wird nichts gesendet oder geändert.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, BookOpen, ChevronDown, ChevronUp, Search } from 'lucide-react';
import { AI_PROFILE_ROLE_LABEL, AI_PROFILE_ROLES, formatDateTimeDe, KNOWLEDGE_SOURCE_LABEL, type AiProfileRole, type KnowledgeSourceType } from '@okun/shared';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Field, Input, Modal, Notice, SandboxBadge, Select } from '../../components/ui';
import type { PreviewResult } from './types';

export function PreviewResultView({ r }: { r: PreviewResult }) {
  const [ctxOpen, setCtxOpen] = useState(false);
  return (
    <div className="stack cp-preview" style={{ gap: 12 }}>
      {r.mode === 'testmodus' ? (
        <Notice tone="sandbox" title="Testmodus – ohne Sprachmodell">
          Es wird keine Antwort formuliert. Angezeigt werden die Quellen und Regeln, die die KI erhalten würde. Mit verbundenem Sprachmodell erscheint hier die Antwort mit Quellenangabe.
        </Notice>
      ) : r.answer ? (
        <div className="cp-answer">
          <span className="muted small">Antwort der KI (Testlauf, nicht gesendet)</span>
          <p>{r.answer}</p>
        </div>
      ) : null}
      {r.claimIssues.length ? (
        <Notice tone="warning" title="Nicht belegte Aussagen">
          Diese Angaben sind durch kein bestätigtes Wissen oder aktives Angebot gedeckt: {r.claimIssues.join(', ')}. Im Echtbetrieb würde der Setter an einen Menschen übergeben.
        </Notice>
      ) : null}
      {r.escalate ? (
        <p className="row small" style={{ gap: 6 }}>
          <AlertTriangle size={14} aria-hidden className="text-warning" /> Übergabe an einen Menschen{r.escalateReason ? `: ${r.escalateReason}` : ''}
        </p>
      ) : null}
      <div>
        <strong className="small">Bestätigte Quellen ({r.sources.length})</strong>
        {!r.sources.length ? (
          <p className="muted small">Kein bestätigtes Wissen zu dieser Frage gefunden.</p>
        ) : (
          <ul className="cp-sources">
            {r.sources.map((s) => (
              <li key={s.id}>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <BookOpen size={14} aria-hidden />
                  <Link to={`/settings/company/knowledge?entry=${s.id}`}>{s.title}</Link>
                  <span className="muted small">
                    v{s.version} · {KNOWLEDGE_SOURCE_LABEL[s.sourceType as KnowledgeSourceType] ?? s.sourceType}
                    {s.lastReviewedAt ? ` · geprüft ${formatDateTimeDe(s.lastReviewedAt)}` : ''}
                  </span>
                  {s.used ? <Badge tone="success">genutzt</Badge> : null}
                </span>
                <span className="small muted">{s.excerpt}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {r.uncertainties.length ? (
        <div>
          <strong className="small">Unsicherheiten & Hinweise</strong>
          <ul className="cp-hints">
            {r.uncertainties.map((u) => (
              <li key={u} className="small">
                {u}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <button type="button" className="link-btn small" onClick={() => setCtxOpen(!ctxOpen)} aria-expanded={ctxOpen}>
        {ctxOpen ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />} Regeln und Kontextpriorität anzeigen
      </button>
      {ctxOpen ? <pre className="cp-context">{r.contextPreview}</pre> : null}
    </div>
  );
}

export function KnowledgePreviewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [role, setRole] = useState<AiProfileRole>('setter');
  const ask = useActionMutation<{ question: string; role: AiProfileRole }, PreviewResult>('knowledge.ask', { successToast: false });
  const r = ask.data?.data;
  return (
    <Modal open={open} onClose={onClose} wide title="Vorschau: KI-Wissen prüfen">
      <div className="stack" style={{ gap: 12 }}>
        <p className="muted small" style={{ margin: 0 }}>
          Stelle eine Frage, wie sie ein Interessent oder dein Team stellen würde. Genutzt wird nur bestätigtes, gültiges Wissen – es wird nichts gesendet oder geändert. <SandboxBadge label="Testlauf" title="Keine externen Aktionen" />
        </p>
        <form
          className="row cp-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (question.trim().length >= 3) ask.mutate({ question: question.trim(), role });
          }}
        >
          <Field label="Frage">{(p) => <Input {...p} value={question} placeholder="z. B. Was kostet das Paket Basis?" onChange={(e) => setQuestion(e.target.value)} autoFocus />}</Field>
          <Field label="KI-Rolle">
            {(p) => (
              <Select {...p} value={role} onChange={(e) => setRole(e.target.value as AiProfileRole)}>
                {AI_PROFILE_ROLES.map((x) => (
                  <option key={x} value={x}>
                    {AI_PROFILE_ROLE_LABEL[x]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button type="submit" variant="primary" icon={<Search size={16} />} loading={ask.isPending} disabled={question.trim().length < 3}>
            Prüfen
          </Button>
        </form>
        {r ? <PreviewResultView r={r} /> : null}
      </div>
    </Modal>
  );
}
