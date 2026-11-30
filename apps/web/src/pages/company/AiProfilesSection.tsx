/**
 * KI-Profile & Tonalität (U06, U30–U34, U37): getrennte Rollen mit gemeinsamen bestätigten Fakten. Verbindliche
 * Systemregeln (Ebene 1) sind fest; Tonalität, Anweisungen, Grenzen und Beispiele (Ebene 2) werden als Entwurf
 * bearbeitet, isoliert getestet und erst nach Freigabe wirksam. Versionen mit Vergleich und Wiederherstellung.
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FlaskConical, History, Lock, MessageCircle, PenLine, Plus, Send, Sparkles, Trash2, Undo2, Workflow } from 'lucide-react';
import { AI_PROFILE_ROLE_HINT, AI_PROFILE_ROLE_LABEL, AI_PROFILE_ROLES, describeTone, diffLines, formatDateTimeDe, type AiProfileContent, type AiProfileRole } from '@okun/shared';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Notice, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { PreviewResultView } from './KnowledgePreview';
import { useCanEditProfile } from './KnowledgeSection';
import type { AiProfilesData, PreviewResult } from './types';

export const ROLE_ICON: Record<AiProfileRole, typeof Sparkles> = { strategy: Workflow, creative: PenLine, setter: MessageCircle };
const INVALIDATE = [['ai-profiles'], ['company-overview'], ['ai-profile-versions']];

function ListInput({ label, values, onChange, placeholder, disabled }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string; disabled: boolean }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim();
    if (v.length >= 1 && !values.includes(v)) onChange([...values, v]);
    setDraft('');
  };
  return (
    <div className="cp-listinput">
      <span className="field__label">{label}</span>
      <div className="cp-chips">
        {values.map((v) => (
          <span key={v} className="cp-chip">
            {v}
            {!disabled ? (
              <button type="button" aria-label={`${v} entfernen`} onClick={() => onChange(values.filter((x) => x !== v))}>
                ×
              </button>
            ) : null}
          </span>
        ))}
        {!disabled ? (
          <input
            value={draft}
            placeholder={placeholder}
            aria-label={label}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
        ) : null}
      </div>
    </div>
  );
}

export function AiProfilesSection() {
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['ai-profiles'], queryFn: () => apiGet<AiProfilesData>('/api/ai-profiles') });
  const role = (AI_PROFILE_ROLES as readonly string[]).includes(params.get('role') ?? '') ? (params.get('role') as AiProfileRole) : 'setter';
  if (!q.data) return <Skeleton height={420} />;
  const profile = q.data.profiles.find((p) => p.role === role);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <Card className="cp-rules">
        <CardHeader title="Ebene 1: Verbindliche System- und Sicherheitsregeln" icon={<Lock size={18} aria-hidden />} subtitle="Gelten für alle KI-Rollen und haben immer Vorrang vor Unternehmens-, Angebots- und Kampagnenvorgaben (Kontextpriorität)." />
        <ul className="cp-rulelist">
          {q.data.systemRules.map((r) => (
            <li key={r}>
              <CheckCircle2 size={14} aria-hidden /> {r}
            </li>
          ))}
        </ul>
      </Card>
      <div className="cp-roles" role="tablist" aria-label="KI-Rollen">
        {q.data.profiles.map((p) => {
          const Icon = ROLE_ICON[p.role];
          const conflicts = p.issues.filter((i) => i.level === 'conflict').length;
          return (
            <button
              key={p.role}
              type="button"
              role="tab"
              aria-selected={p.role === role}
              className="cp-role"
              onClick={() => {
                const n = new URLSearchParams(params);
                n.set('role', p.role);
                setParams(n, { replace: true });
              }}
            >
              <Icon size={22} aria-hidden className="cp-role__icon" />
              <span className="cp-role__text">
                <strong>{p.active.name}</strong>
                <span className="muted small">{AI_PROFILE_ROLE_HINT[p.role]}</span>
              </span>
              <span className="cp-role__badges">
                {p.status === 'active' ? <Badge tone="success">Aktiv · v{p.version}</Badge> : <Badge tone="neutral">Inaktiv</Badge>}
                {p.draft ? <Badge tone="warning">Entwurf</Badge> : null}
                {conflicts ? <Badge tone="error">{conflicts} Konflikt{conflicts === 1 ? '' : 'e'}</Badge> : null}
              </span>
            </button>
          );
        })}
      </div>
      {profile ? <ProfileEditor key={`${profile.role}-${profile.version}-${profile.draftUpdatedAt ?? ''}`} profile={profile} /> : null}
    </div>
  );
}

type ProfileData = AiProfilesData['profiles'][number];

function ProfileEditor({ profile }: { profile: ProfileData }) {
  const canEdit = useCanEditProfile();
  const initial = profile.draft ?? profile.active;
  // Lokale Bearbeitung; neu initialisiert über den key (Version/Entwurfsstand), nicht bei jedem Hintergrundabruf
  const [c, setC] = useState<AiProfileContent>({ ...initial, tone: { avoidTerms: [], ...initial.tone } });
  const dirty = JSON.stringify(c) !== JSON.stringify({ ...initial, tone: { avoidTerms: [], ...initial.tone } });
  const save = useActionMutation<{ role: AiProfileRole; content: AiProfileContent }>('aiProfile.saveDraft', { invalidate: INVALIDATE });
  const publish = useActionMutation('aiProfile.publish', { invalidate: INVALIDATE });
  const discard = useActionMutation('aiProfile.discardDraft', { invalidate: INVALIDATE });
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const conflicts = profile.issues.filter((i) => i.level === 'conflict');
  const hints = profile.issues.filter((i) => i.level === 'hint');
  const ro = !canEdit;
  const tone = c.tone;
  const setTone = (patch: Partial<AiProfileContent['tone']>) => setC({ ...c, tone: { ...tone, ...patch } });
  return (
    <div className="cp-profile">
      <div className="stack" style={{ gap: 16, minWidth: 0 }}>
        <Card>
          <CardHeader
            title={`Ebene 2: ${AI_PROFILE_ROLE_LABEL[profile.role]}`}
            subtitle={
              profile.draft
                ? `Entwurf vom ${profile.draftUpdatedAt ? formatDateTimeDe(profile.draftUpdatedAt) : '–'} – wirkt erst nach Freigabe. Aktiv ist Version ${profile.version}.`
                : `Aktive Version ${profile.version}${profile.publishedAt ? ` · freigegeben ${formatDateTimeDe(profile.publishedAt)}${profile.publishedByName ? ` von ${profile.publishedByName}` : ''}` : ''}`
            }
            actions={
              <Button size="sm" variant="ghost" icon={<History size={14} />} onClick={() => setHistoryOpen(true)}>
                Versionen
              </Button>
            }
          />
          <div className="stack" style={{ gap: 12 }}>
            <Field label="Name der Rolle">{(p) => <Input {...p} value={c.name} maxLength={80} readOnly={ro} onChange={(e) => setC({ ...c, name: e.target.value })} />}</Field>
            <div className="grid grid--2">
              <div>
                <span className="field__label">Ansprache</span>
                <Segmented label="Ansprache" value={tone.address} options={[{ value: 'du', label: 'Du' }, { value: 'sie', label: 'Sie' }]} onChange={(v) => !ro && setTone({ address: v })} />
              </div>
              <Field label="Sprache">
                {(p) => (
                  <Select {...p} value={tone.language} disabled={ro} onChange={(e) => setTone({ language: e.target.value })}>
                    <option value="de">Deutsch</option>
                    <option value="en">Englisch</option>
                    <option value="de-CH">Deutsch (Schweiz)</option>
                    <option value="de-AT">Deutsch (Österreich)</option>
                  </Select>
                )}
              </Field>
              <Field label="Stil" hint="z. B. sachlich, freundlich, lösungsorientiert">
                {(p) => <Input {...p} value={tone.style} maxLength={200} readOnly={ro} onChange={(e) => setTone({ style: e.target.value })} />}
              </Field>
              <div className="grid grid--2" style={{ gap: 8 }}>
                <Field label="Textlänge">
                  {(p) => (
                    <Select {...p} value={tone.length} disabled={ro} onChange={(e) => setTone({ length: e.target.value as typeof tone.length })}>
                      <option value="short">kurz</option>
                      <option value="medium">mittel</option>
                      <option value="long">ausführlich</option>
                    </Select>
                  )}
                </Field>
                <Field label="Emojis">
                  {(p) => (
                    <Select {...p} value={tone.emoji} disabled={ro} onChange={(e) => setTone({ emoji: e.target.value as typeof tone.emoji })}>
                      <option value="none">keine</option>
                      <option value="sparse">sparsam</option>
                      <option value="normal">normal</option>
                    </Select>
                  )}
                </Field>
              </div>
            </div>
            <div className="grid grid--2">
              <ListInput label="Bevorzugte Begriffe" values={tone.terms} onChange={(terms) => setTone({ terms })} placeholder="Begriff + Enter" disabled={ro} />
              <ListInput label="Zu vermeidende Begriffe" values={tone.avoidTerms ?? []} onChange={(avoidTerms) => setTone({ avoidTerms })} placeholder="Begriff + Enter" disabled={ro} />
            </div>
            <Field label="Individuelle Anweisungen" hint="Wie soll diese Rolle arbeiten? Keine Preise, Rabatte oder Garantien – diese gehören in die Angebote.">
              {(p) => <Textarea {...p} rows={4} maxLength={4000} value={c.instructions} readOnly={ro} onChange={(e) => setC({ ...c, instructions: e.target.value })} />}
            </Field>
            <ListInput label="Eigene verbindliche Grenzen" values={c.boundaries} onChange={(boundaries) => setC({ ...c, boundaries })} placeholder="z. B. Keine Rechtsberatung + Enter" disabled={ro} />
            <div>
              <span className="field__label">Gewünschte Beispiele</span>
              <div className="stack" style={{ gap: 8 }}>
                {c.examples.map((ex, i) => (
                  <div key={i} className="cp-example">
                    <Input aria-label={`Situation ${i + 1}`} value={ex.situation} maxLength={500} readOnly={ro} placeholder="Situation, z. B. „Was kostet das?“" onChange={(e) => setC({ ...c, examples: c.examples.map((x, j) => (j === i ? { ...x, situation: e.target.value } : x)) })} />
                    <Textarea aria-label={`Gewünschte Antwort ${i + 1}`} rows={2} value={ex.answer} maxLength={1500} readOnly={ro} placeholder="Gewünschte Antwort" onChange={(e) => setC({ ...c, examples: c.examples.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />
                    {!ro ? (
                      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label="Beispiel entfernen" onClick={() => setC({ ...c, examples: c.examples.filter((_, j) => j !== i) })} />
                    ) : null}
                  </div>
                ))}
                {!ro && c.examples.length < 20 ? (
                  <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setC({ ...c, examples: [...c.examples, { situation: '', answer: '' }] })}>
                    Beispiel hinzufügen
                  </Button>
                ) : null}
              </div>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Vorschau: {describeTone(tone)}
            </p>
          </div>
        </Card>
        {conflicts.length || hints.length ? (
          <Card>
            <CardHeader title="Prüfung der Kontextpriorität" subtitle="Konflikte werden angezeigt, nicht still aufgelöst." />
            <ul className="cp-issues">
              {conflicts.map((i) => (
                <li key={i.text} className="cp-issue cp-issue--conflict">
                  <AlertTriangle size={14} aria-hidden /> {i.text}
                </li>
              ))}
              {hints.map((i) => (
                <li key={i.text} className="cp-issue">
                  {i.text}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {canEdit ? (
          <div className="row save-bar" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button
              variant={dirty ? 'primary' : 'secondary'}
              loading={save.isPending}
              disabled={!dirty || c.name.trim().length < 2 || c.examples.some((e) => e.situation.trim().length < 3 || e.answer.trim().length < 3)}
              onClick={() => save.mutate({ role: profile.role, content: { ...c, examples: c.examples.map((e) => ({ situation: e.situation.trim(), answer: e.answer.trim() })) } })}
            >
              Als Entwurf speichern
            </Button>
            <Button variant={!dirty && profile.draft ? 'primary' : 'secondary'} icon={<Send size={16} />} disabled={dirty || !profile.draft} onClick={() => setConfirmPublish(true)}>
              Entwurf freigeben
            </Button>
            {profile.draft ? (
              <Button variant="ghost" icon={<Undo2 size={16} />} loading={discard.isPending} onClick={() => discard.mutate({ role: profile.role })}>
                Entwurf verwerfen
              </Button>
            ) : null}
            {dirty ? <span className="muted small">Ungespeicherte Änderungen – vor dem Test bzw. der Freigabe als Entwurf speichern.</span> : null}
          </div>
        ) : null}
      </div>
      {canEdit ? <TestPanel profile={profile} onAdoptExample={(situation, answer) => setC({ ...c, examples: [...c.examples, { situation, answer }].slice(0, 20) })} canAdopt={canEdit} /> : null}
      <Modal
        open={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        title="Entwurf freigeben?"
        footer={
          <Button
            variant="primary"
            loading={publish.isPending}
            onClick={() => publish.mutate({ role: profile.role, acknowledgeConflicts: conflicts.length > 0 }, { onSuccess: () => setConfirmPublish(false) })}
          >
            {conflicts.length ? 'Trotz Konflikten freigeben' : 'Freigeben'}
          </Button>
        }
      >
        <p>
          Ab der Freigabe nutzen neue KI-Aufgaben der Rolle „{AI_PROFILE_ROLE_LABEL[profile.role]}“ diese Fassung. Bereits veröffentlichte Anzeigen, gesendete Nachrichten und freigegebene Setter-Konfigurationen bleiben
          unverändert.
        </p>
        {conflicts.length ? (
          <Notice tone="warning" title={`${conflicts.length} offene Konflikte`}>
            {conflicts.map((i) => (
              <div key={i.text}>{i.text}</div>
            ))}
            Systemregeln gelten trotzdem vorrangig.
          </Notice>
        ) : null}
      </Modal>
      {historyOpen ? <VersionsModal role={profile.role} current={profile.version} onClose={() => setHistoryOpen(false)} /> : null}
    </div>
  );
}

function TestPanel({ profile, onAdoptExample, canAdopt }: { profile: ProfileData; onAdoptExample: (situation: string, answer: string) => void; canAdopt: boolean }) {
  const [situation, setSituation] = useState(profile.scenarios[0] ?? '');
  const [useDraft, setUseDraft] = useState(Boolean(profile.draft));
  const test = useActionMutation<{ role: AiProfileRole; situation: string; useDraft: boolean }, PreviewResult>('aiProfile.test', { successToast: false });
  const r = test.data?.data;
  return (
    <Card className="cp-test">
      <CardHeader title="KI-Profil testen" icon={<FlaskConical size={18} aria-hidden />} subtitle="Isoliert: keine Nachrichten, keine externen Aktionen. Quellen und Unsicherheiten werden angezeigt." />
      <div className="stack" style={{ gap: 10 }}>
        <div className="cp-scenarios">
          {profile.scenarios.map((s) => (
            <button key={s} type="button" className="cp-scenario" aria-pressed={situation === s} onClick={() => setSituation(s)}>
              {s}
            </button>
          ))}
        </div>
        <Field label="Situation oder Frage">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={situation} onChange={(e) => setSituation(e.target.value)} />}</Field>
        {profile.draft ? (
          <Segmented label="Getestete Fassung" value={useDraft ? 'draft' : 'active'} options={[{ value: 'draft', label: 'Entwurf' }, { value: 'active', label: `Freigegeben (v${profile.version})` }]} onChange={(v) => setUseDraft(v === 'draft')} />
        ) : null}
        <Button variant="primary" icon={<FlaskConical size={16} />} loading={test.isPending} disabled={situation.trim().length < 3} onClick={() => test.mutate({ role: profile.role, situation: situation.trim(), useDraft })}>
          Testlauf starten
        </Button>
        {r ? (
          <>
            <PreviewResultView r={r} />
            {r.answer && canAdopt ? (
              <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => onAdoptExample(situation.trim(), r.answer!)}>
                Als Beispiel übernehmen (danach anpassen und speichern)
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </Card>
  );
}

interface VersionsData {
  current: number;
  versions: { version: number; content: AiProfileContent; createdAt: string; publishedByName: string | null }[];
}

function profileText(c: AiProfileContent) {
  return [`Name: ${c.name}`, `Tonalität: ${describeTone({ avoidTerms: [], ...c.tone })}`, `Anweisungen: ${c.instructions}`, ...c.boundaries.map((b) => `Grenze: ${b}`), ...c.examples.map((e) => `Beispiel: ${e.situation} → ${e.answer}`)].join('\n');
}

function VersionsModal({ role, current, onClose }: { role: AiProfileRole; current: number; onClose: () => void }) {
  const canEdit = useCanEditProfile();
  const q = useQuery({ queryKey: ['ai-profile-versions', role], queryFn: () => apiGet<VersionsData>(`/api/ai-profiles/${role}/versions`) });
  const restore = useActionMutation('aiProfile.restoreVersion', { invalidate: INVALIDATE, onSuccess: onClose });
  const [compare, setCompare] = useState<number | null>(null);
  const cur = q.data?.versions.find((v) => v.version === current);
  const other = q.data?.versions.find((v) => v.version === compare);
  const lines = useMemo(() => (cur && other ? diffLines(profileText(other.content), profileText(cur.content)) : []), [cur, other]);
  return (
    <Modal open onClose={onClose} wide title={`Versionen: ${AI_PROFILE_ROLE_LABEL[role]}`}>
      {!q.data ? (
        <Skeleton height={200} />
      ) : !q.data.versions.length ? (
        <p className="muted">Noch keine weiteren Versionen. Mit jeder Freigabe entsteht eine neue Version.</p>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <ul className="cp-versions">
            {q.data.versions.map((v) => (
              <li key={v.version}>
                <span>
                  <strong>Version {v.version}</strong> {v.version === current ? <Badge tone="success">aktiv</Badge> : null}
                  <span className="muted small" style={{ display: 'block' }}>
                    {formatDateTimeDe(v.createdAt)}
                    {v.publishedByName ? ` · ${v.publishedByName}` : ''}
                  </span>
                </span>
                {v.version !== current ? (
                  <span className="row" style={{ gap: 6 }}>
                    <Button size="sm" variant="ghost" onClick={() => setCompare(compare === v.version ? null : v.version)}>
                      {compare === v.version ? 'Vergleich ausblenden' : 'Mit aktiver vergleichen'}
                    </Button>
                    {canEdit ? (
                      <Button size="sm" onClick={() => restore.mutate({ role, version: v.version })} loading={restore.isPending}>
                        Als Entwurf laden
                      </Button>
                    ) : null}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {lines.length ? (
            <pre className="cp-diff">
              {lines.map((l, i) => (
                <span key={i} className={`cp-diff__${l.type}`}>
                  {l.type === 'added' ? '+ ' : l.type === 'removed' ? '− ' : '  '}
                  {l.text}
                  {'\n'}
                </span>
              ))}
            </pre>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
