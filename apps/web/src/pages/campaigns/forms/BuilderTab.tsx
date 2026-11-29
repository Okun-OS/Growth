/**
 * Builder (F10, F15–F21): Formulartyp, Schritte verwalten, Einstieg/Fragen/Kontakt/Abschluss bearbeiten,
 * Antwortoptionen, Fragen mit KI vorschlagen lassen. Regeln und Punkte liegen unter „Logik & Scoring“.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CalendarCheck,
  Copy,
  Eye,
  FileStack,
  GitBranch,
  ListChecks,
  MoreHorizontal,
  MoreVertical,
  Pencil,
  Plus,
  PowerOff,
  Redo2,
  Sparkles,
  Trash2,
  Undo2,
  BarChart3,
  X,
} from 'lucide-react';
import { FORM_CONTACT_FIELD_LABEL, FORM_QUESTION_TYPE_LABEL, type FormQuestion, type FormQuestionType, type FormType } from '@okun/shared';
import { errorMessage, newIdempotencyKey, runAction } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Field, Input, Modal, Notice, SandboxBadge, Select, Textarea, Toggle, usePopover, useToast } from '../../../components/ui';
import { startConversation } from '../../ai/startConversation';
import type { EditorApi } from './FormBuilderPage';
import {
  CONTACT_FIELDS,
  STEP_KIND_LABEL,
  addOption,
  addQuestion,
  addQuestionStep,
  canMoveStep,
  canRemoveStep,
  contactIndex,
  dependentRules,
  duplicateStep,
  moveOption,
  moveQuestion,
  moveStep,
  removeOption,
  removeQuestion,
  removeStep,
  toggleContactField,
  updateOption,
  updateQuestion,
  updateStep,
} from './model';
import { AssetPicker } from './AssetPicker';

const TYPES: { value: FormType; title: string; sub: string; icon: React.ReactNode }[] = [
  { value: 'contact', title: 'Leadformular', sub: 'Einstufig', icon: <ListChecks size={22} aria-hidden /> },
  { value: 'quiz', title: 'Quiz-Funnel', sub: 'Mehrstufig', icon: <GitBranch size={22} aria-hidden /> },
  { value: 'appointment', title: 'Terminformular', sub: 'Mit Buchung', icon: <CalendarCheck size={22} aria-hidden /> },
];

export function BuilderTab({ api, undo, redo, canUndo, canRedo }: { api: EditorApi; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { def, selected } = api;
  const step = def.steps[selected]!;
  const [aiBusy, setAiBusy] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);

  const startAi = async () => {
    setAiBusy(true);
    try {
      await api.flush();
      const id = await startConversation({
        contextType: 'forms',
        contextId: api.detail.form.id,
        message: `Erstelle für die Kampagne „${api.detail.campaign?.name ?? ''}“ einen Entwurf für dieses ${api.type === 'quiz' ? 'Quiz' : api.type === 'appointment' ? 'Terminformular' : 'Leadformular'} („${api.name}“, Formular-ID ${api.detail.form.id}): Einstieg mit Nutzen, wenige kurze Qualifizierungsfragen mit Antworten, Kontaktfelder und Abschluss. Speichere den Entwurf im Formular und zeig mir, was du angelegt hast.`,
      });
      navigate(`/ai/${id}`);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Growth AI konnte nicht gestartet werden', text: errorMessage(err) });
    } finally {
      setAiBusy(false);
    }
  };

  const setType = (t: FormType) => {
    let next = structuredClone(def);
    next.endings = next.endings.map((e) => (e.key === 'default' ? { ...e, bookingEnabled: t === 'appointment' } : e));
    if (t === 'quiz' && !next.steps.some((s) => s.kind === 'questions')) {
      const r = addQuestionStep(next);
      next = r.def;
      api.update({ def: next, type: t });
      api.select(r.index);
      return;
    }
    api.update({ def: next, type: t });
  };

  return (
    <div className="fb-builder">
      <aside className="fb-side" aria-label="Formular-Struktur">
        <section className="card fb-ai">
          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <Sparkles size={28} className="accent" aria-hidden />
            <div>
              <h2 className="card__title">Mit Growth AI erstellen</h2>
              <p className="muted small">Growth AI erstellt einen echten Entwurf mit Einstieg, Fragen, Antworten, Kontaktfeldern und Abschluss – du prüfst und veröffentlichst.</p>
            </div>
          </div>
          <Button variant="primary" block icon={<Sparkles size={16} />} loading={aiBusy} disabled={!api.canEdit} onClick={() => void startAi()}>
            Formular mit KI erstellen
          </Button>
        </section>

        <section className="card">
          <h2 className="card__title" id="fb-type-title">
            Formulartyp
          </h2>
          <div className="fb-types" role="radiogroup" aria-labelledby="fb-type-title">
            {TYPES.map((t) => (
              <button key={t.value} type="button" role="radio" aria-checked={api.type === t.value} className="fb-type" disabled={!api.canEdit} onClick={() => setType(t.value)}>
                {t.icon}
                <span className="fb-type__title">{t.title}</span>
                <span className="fb-type__sub">({t.sub})</span>
              </button>
            ))}
          </div>
          {api.type === 'appointment' ? <p className="muted small" style={{ marginTop: 10 }}>Die Terminbuchung erscheint auf der Abschlussseite, sobald ein Kalender im Integrationscenter verbunden ist.</p> : null}
        </section>

        <section className="card">
          <h2 className="card__title">Formular-Schritte</h2>
          <ol className="fb-steps">
            {def.steps.map((s, i) => (
              <StepItem key={s.id} api={api} index={i} />
            ))}
          </ol>
          <Button
            block
            icon={<Plus size={16} />}
            disabled={!api.canEdit || def.steps.length >= 15}
            onClick={() => {
              const r = addQuestionStep(def);
              api.commit(r.def);
              api.select(r.index);
            }}
          >
            Schritt hinzufügen
          </Button>
        </section>
      </aside>

      <section className="card fb-editor" aria-label="Formular bearbeiten">
        <div className="card__header">
          <h2 className="card__title">
            <Pencil size={20} className="accent" aria-hidden /> Formular bearbeiten
          </h2>
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" variant="outline" icon={<Eye size={14} />} onClick={() => document.querySelector('.fb-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              Vorschau
            </Button>
            <button type="button" className="icon-btn" aria-label="Rückgängig (Strg+Z)" title="Rückgängig (Strg+Z)" disabled={!canUndo} onClick={undo}>
              <Undo2 size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Wiederholen (Strg+Umschalt+Z)" title="Wiederholen" disabled={!canRedo} onClick={redo}>
              <Redo2 size={18} />
            </button>
            <FormMenu api={api} />
          </div>
        </div>

        <StepHeader api={api} />
        {step.kind === 'questions' ? <QuestionsEditor api={api} onSuggest={() => setSuggestOpen(true)} /> : null}
        {step.kind === 'contact' ? <ContactEditor api={api} /> : null}
        {step.kind === 'end' ? <EndEditor api={api} /> : null}
      </section>
      {suggestOpen ? <SuggestModal api={api} onClose={() => setSuggestOpen(false)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Schritte (F17)

function StepItem({ api, index }: { api: EditorApi; index: number }) {
  const pop = usePopover();
  const s = api.def.steps[index]!;
  const issues = api.issues.filter((i) => i.stepId === s.id || s.questions.some((q) => q.id === i.questionId));
  const blocker = issues.some((i) => i.severity === 'blocker');
  const close = () => pop.setOpen(false);
  return (
    <li className="fb-step" aria-current={api.selected === index ? 'step' : undefined}>
      <button type="button" className="fb-step__main" onClick={() => api.select(index)}>
        <span className="fb-step__num">{index + 1}</span>
        <span className="fb-step__label">
          {s.kind === 'questions' ? s.title || STEP_KIND_LABEL.questions : STEP_KIND_LABEL[s.kind]}
          {s.kind === 'questions' ? <span className="muted small"> · {s.questions.length} {s.questions.length === 1 ? 'Frage' : 'Fragen'}</span> : null}
        </span>
        {blocker ? <span className="fb-step__warn" aria-label="Offene Punkte" title={issues[0]?.message}>!</span> : null}
      </button>
      <div ref={pop.ref} style={{ position: 'relative' }}>
        <button type="button" className="icon-btn" aria-label={`Aktionen für Schritt ${index + 1}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle} disabled={!api.canEdit}>
          <MoreVertical size={16} />
        </button>
        {pop.open ? (
          <div className="popover" role="menu" style={{ width: 220, right: 0 }}>
            <button type="button" role="menuitem" className="menu__item" disabled={!canMoveStep(api.def, index, -1)} onClick={() => { close(); api.commit(moveStep(api.def, index, -1)); api.select(index - 1); }}>
              <ArrowUp size={16} /> Nach oben
            </button>
            <button type="button" role="menuitem" className="menu__item" disabled={!canMoveStep(api.def, index, 1)} onClick={() => { close(); api.commit(moveStep(api.def, index, 1)); api.select(index + 1); }}>
              <ArrowDown size={16} /> Nach unten
            </button>
            <button type="button" role="menuitem" className="menu__item" disabled={s.kind !== 'questions'} onClick={() => { close(); const r = duplicateStep(api.def, index); api.commit(r.def); api.select(r.index); }}>
              <Copy size={16} /> Duplizieren
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              style={{ color: canRemoveStep(api.def, index) ? '#f87171' : undefined }}
              disabled={!canRemoveStep(api.def, index)}
              onClick={() => {
                close();
                const deps = s.questions.reduce((n, q) => n + dependentRules(api.def, q.id), 0) + api.def.rules.filter((r) => r.then.targetStepId === s.id).length;
                if (deps && !window.confirm(`Mit dem Schritt werden auch ${deps} Regel(n) entfernt. Fortfahren?`)) return;
                api.commit(removeStep(api.def, index));
                api.select(Math.max(0, index - 1));
              }}
            >
              <Trash2 size={16} /> Löschen
            </button>
            {!canRemoveStep(api.def, index) ? <span className="menu__item muted small">Pflichtschritt – nicht löschbar</span> : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function StepHeader({ api }: { api: EditorApi }) {
  const { def, selected } = api;
  const s = def.steps[selected]!;
  const total = def.steps.filter((x) => x.kind !== 'end').length;
  const pos = def.steps.slice(0, selected + 1).filter((x) => x.kind !== 'end').length;
  if (s.kind === 'end') return null;
  return (
    <div className="fb-stephead">
      {s.kind === 'intro' ? <AssetPicker label="Bild (optional)" value={s.imageAssetId ?? null} campaignId={api.campaignId} disabled={!api.canEdit} onChange={(id) => api.commit(updateStep(def, selected, { imageAssetId: id ?? undefined }))} compact /> : null}
      <div className="fb-stephead__fields">
        <span className="muted small">
          {STEP_KIND_LABEL[s.kind]} (Schritt {pos} von {total})
        </span>
        <Field label={s.kind === 'intro' ? 'Überschrift (Nutzenversprechen)' : 'Titel des Schritts'}>
          {(p) => <Input {...p} value={s.title} maxLength={120} disabled={!api.canEdit} onChange={(e) => api.commit(updateStep(def, selected, { title: e.target.value }), `title:${s.id}`)} />}
        </Field>
        <Field label="Beschreibung (optional)" hint={s.kind === 'intro' ? 'Konkreter Nutzen ohne Versprechen, die du nicht belegen kannst.' : undefined}>
          {(p) => <Textarea {...p} rows={2} value={s.description ?? ''} maxLength={500} disabled={!api.canEdit} onChange={(e) => api.commit(updateStep(def, selected, { description: e.target.value }), `desc:${s.id}`)} />}
        </Field>
        <Field label="Beschriftung des Buttons" hint={s.kind === 'intro' ? 'Standard: „Los geht’s“' : 'Standard: „Weiter“ bzw. „Absenden“'}>
          {(p) => <Input {...p} value={s.ctaLabel ?? ''} maxLength={40} disabled={!api.canEdit} onChange={(e) => api.commit(updateStep(def, selected, { ctaLabel: e.target.value }), `cta:${s.id}`)} />}
        </Field>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Fragen (F19–F21)

const TYPE_OPTIONS: FormQuestionType[] = ['single_choice', 'multi_choice', 'short_text', 'long_text', 'number', 'date'];

function QuestionsEditor({ api, onSuggest }: { api: EditorApi; onSuggest: () => void }) {
  const { def, selected } = api;
  const s = def.steps[selected]!;
  const total = def.steps.filter((x) => x.kind !== 'end').length;
  const pos = def.steps.slice(0, selected + 1).filter((x) => x.kind !== 'end').length;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row row--between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ fontSize: 17 }}>
          Fragen <span className="muted">(Schritt {pos} von {total})</span>
        </h3>
        <Button size="sm" variant="outline" icon={<Sparkles size={14} />} disabled={!api.canEdit} onClick={onSuggest}>
          Fragen mit KI generieren
        </Button>
      </div>
      {s.questions.length === 0 ? <p className="muted">Noch keine Fragen in diesem Schritt. Wenige, kurze Fragen senken die Abbruchrate.</p> : null}
      {s.questions.map((q, qi) => (
        <QuestionRow key={q.id} api={api} q={q} qi={qi} />
      ))}
      <div className="fb-actions">
        <Button icon={<Plus size={16} />} disabled={!api.canEdit || s.questions.length >= 10} onClick={() => api.commit(addQuestion(def, selected))}>
          Frage hinzufügen
        </Button>
        <Link className="btn" to={`/campaigns/${api.campaignId}/forms/${api.detail.form.id}/logic`}>
          <GitBranch size={16} aria-hidden /> Logikregel (Wenn/Dann)
        </Link>
        <Link className="btn" to={`/campaigns/${api.campaignId}/forms/${api.detail.form.id}/logic#scoring`}>
          <BarChart3 size={16} aria-hidden /> Lead-Scoring
        </Link>
      </div>
    </div>
  );
}

function QuestionRow({ api, q, qi }: { api: EditorApi; q: FormQuestion; qi: number }) {
  const { def, selected } = api;
  const count = def.steps[selected]!.questions.length;
  const choice = q.type === 'single_choice' || q.type === 'multi_choice';
  const issues = api.issues.filter((i) => i.questionId === q.id);
  const [more, setMore] = useState(false);
  const edit = (patch: Partial<FormQuestion>, key?: string) => api.commit(updateQuestion(def, selected, qi, patch), key);
  return (
    <article className="fb-q" aria-label={`Frage ${qi + 1}`}>
      <div className="fb-q__row">
        <div className="fb-q__move">
          <button type="button" className="icon-btn icon-btn--xs" aria-label="Frage nach oben" disabled={!api.canEdit || qi === 0} onClick={() => api.commit(moveQuestion(def, selected, qi, -1))}>
            <ArrowUp size={14} />
          </button>
          <button type="button" className="icon-btn icon-btn--xs" aria-label="Frage nach unten" disabled={!api.canEdit || qi === count - 1} onClick={() => api.commit(moveQuestion(def, selected, qi, 1))}>
            <ArrowDown size={14} />
          </button>
        </div>
        <span className="fb-q__num" aria-hidden>
          {qi + 1}
        </span>
        <input className="input fb-q__label" aria-label={`Fragetext ${qi + 1}`} placeholder="Frage eingeben …" value={q.label} maxLength={200} disabled={!api.canEdit} onChange={(e) => edit({ label: e.target.value }, `q:${q.id}`)} />
        <select className="select select--auto" aria-label={`Fragetyp ${qi + 1}`} value={q.type} disabled={!api.canEdit} onChange={(e) => {
          const t = e.target.value as FormQuestionType;
          const n = dependentRules(def, q.id);
          if (choice && t !== 'single_choice' && t !== 'multi_choice' && n && !window.confirm(`Dabei werden ${n} Regel(n) zu dieser Frage entfernt. Fortfahren?`)) return;
          edit({ type: t });
        }}>
          {TYPE_OPTIONS.map((t) => (
            <option key={t} value={t}>
              {FORM_QUESTION_TYPE_LABEL[t]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Frage ${qi + 1} löschen`}
          disabled={!api.canEdit}
          onClick={() => {
            const n = dependentRules(def, q.id);
            if (n && !window.confirm(`Mit der Frage werden ${n} Regel(n) entfernt. Fortfahren?`)) return;
            api.commit(removeQuestion(def, selected, qi));
          }}
        >
          <Trash2 size={18} />
        </button>
      </div>
      {choice ? (
        <div className="fb-opts" role="list" aria-label="Antwortoptionen">
          {q.options.map((o, oi) => (
            <span key={o.id} className="fb-opt" role="listitem">
              <input className="fb-opt__input" aria-label={`Antwort ${oi + 1}`} value={o.label} maxLength={120} disabled={!api.canEdit} onChange={(e) => api.commit(updateOption(def, selected, qi, oi, { label: e.target.value }), `o:${o.id}`)} size={Math.max(4, Math.min(28, o.label.length + 1))} />
              {o.points ? <Badge tone="orange">{o.points > 0 ? `+${o.points}` : o.points}</Badge> : null}
              {more ? (
                <>
                  <button type="button" className="icon-btn icon-btn--xs" aria-label={`Antwort ${oi + 1} nach links`} disabled={oi === 0} onClick={() => api.commit(moveOption(def, selected, qi, oi, -1))}>
                    <ArrowUp size={12} style={{ transform: 'rotate(-90deg)' }} />
                  </button>
                  <button type="button" className="icon-btn icon-btn--xs" aria-label={`Antwort ${oi + 1} nach rechts`} disabled={oi === q.options.length - 1} onClick={() => api.commit(moveOption(def, selected, qi, oi, 1))}>
                    <ArrowDown size={12} style={{ transform: 'rotate(-90deg)' }} />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="icon-btn icon-btn--xs"
                aria-label={`Antwort ${oi + 1} entfernen`}
                disabled={!api.canEdit || q.options.length <= 2}
                onClick={() => {
                  const n = dependentRules(def, q.id, o.id);
                  if (n && !window.confirm(`Diese Antwort wird in ${n} Regel(n) verwendet – sie werden angepasst. Fortfahren?`)) return;
                  api.commit(removeOption(def, selected, qi, oi));
                }}
              >
                <X size={12} />
              </button>
            </span>
          ))}
          <button type="button" className="chip chip--dashed" disabled={!api.canEdit || q.options.length >= 12} onClick={() => api.commit(addOption(def, selected, qi))}>
            <Plus size={14} aria-hidden /> Antwort
          </button>
        </div>
      ) : null}
      <div className="fb-q__meta">
        <label className="row small" style={{ gap: 8 }}>
          <Toggle checked={q.required} label={`Pflichtfrage ${qi + 1}`} disabled={!api.canEdit} onChange={(v) => edit({ required: v })} /> Pflichtfeld
        </label>
        <button type="button" className="link-btn small" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          {more ? 'Weniger' : 'Beschreibung & Feldschlüssel'}
        </button>
      </div>
      {more ? (
        <div className="grid grid--2" style={{ gap: 10 }}>
          <Field label="Beschreibung (optional)">{(p) => <Input {...p} value={q.description ?? ''} maxLength={300} disabled={!api.canEdit} onChange={(e) => edit({ description: e.target.value || undefined }, `qd:${q.id}`)} />}</Field>
          <Field label="Feldschlüssel" hint="Unter diesem Namen landet die Antwort im Lead (CRM, Setter).">
            {(p) => <Input {...p} value={q.key} maxLength={40} disabled={!api.canEdit} onChange={(e) => edit({ key: e.target.value }, `qk:${q.id}`)} />}
          </Field>
        </div>
      ) : null}
      {issues.map((i) => (
        <p key={i.message} className={`fb-issue ${i.severity === 'blocker' ? 'fb-issue--blocker' : 'fb-issue--warning'}`}>
          {i.message}
        </p>
      ))}
    </article>
  );
}

// ---------------------------------------------------------------- Kontaktdaten (F02, F24)

function ContactEditor({ api }: { api: EditorApi }) {
  const { def } = api;
  const ci = contactIndex(def);
  const qs = ci >= 0 ? def.steps[ci]!.questions : [];
  const has = (f: string) => qs.some((q) => q.contactField === f);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <h3 style={{ fontSize: 17 }}>Kontaktfelder</h3>
      <p className="muted small">Nur abfragen, was du für die Kontaktaufnahme wirklich brauchst. Ohne E-Mail oder Telefon entsteht kein Lead.</p>
      <div className="fb-contact">
        {CONTACT_FIELDS.map((f) => {
          const qi = qs.findIndex((q) => q.contactField === f);
          const q = qi >= 0 ? qs[qi]! : null;
          return (
            <div key={f} className="fb-contact__row">
              <Toggle checked={has(f)} label={`${FORM_CONTACT_FIELD_LABEL[f]} abfragen`} disabled={!api.canEdit} onChange={(v) => api.commit(toggleContactField(def, f, v))} />
              <span className="fb-contact__name">{FORM_CONTACT_FIELD_LABEL[f]}</span>
              {q ? (
                <>
                  <input className="input" aria-label={`Beschriftung ${FORM_CONTACT_FIELD_LABEL[f]}`} value={q.label} maxLength={200} disabled={!api.canEdit} onChange={(e) => api.commit(updateQuestion(def, ci, qi, { label: e.target.value }), `cl:${q.id}`)} />
                  <label className="row small" style={{ gap: 6 }}>
                    <Toggle checked={q.required} label={`${FORM_CONTACT_FIELD_LABEL[f]} Pflicht`} disabled={!api.canEdit} onChange={(v) => api.commit(updateQuestion(def, ci, qi, { required: v }))} /> Pflicht
                  </label>
                </>
              ) : (
                <span className="muted small">nicht abgefragt</span>
              )}
            </div>
          );
        })}
      </div>
      <Notice tone="info">Einwilligung und Datenschutzhinweis erscheinen automatisch in diesem Schritt (Texte unter „Einstellungen“). Das WhatsApp-Opt-in ist separat und freiwillig.</Notice>
    </div>
  );
}

// ---------------------------------------------------------------- Abschluss (F25)

function EndEditor({ api }: { api: EditorApi }) {
  const { def } = api;
  const idx = def.endings.findIndex((e) => e.key === 'default');
  const e = def.endings[idx];
  const set = (patch: Partial<NonNullable<typeof e>>, key?: string) => {
    const next = structuredClone(def);
    Object.assign(next.endings[idx]!, patch);
    api.commit(next, key);
  };
  if (!e) return <Notice tone="warning">Es fehlt die Standard-Endseite. Lege sie unter „Logik & Scoring“ an.</Notice>;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <h3 style={{ fontSize: 17 }}>Abschlussseite</h3>
      <Field label="Titel">{(p) => <Input {...p} value={e.title} maxLength={120} disabled={!api.canEdit} onChange={(ev) => set({ title: ev.target.value }, 'end-title')} />}</Field>
      <Field label="Text">{(p) => <Textarea {...p} rows={3} value={e.text} maxLength={600} disabled={!api.canEdit} onChange={(ev) => set({ text: ev.target.value }, 'end-text')} />}</Field>
      <div className="grid grid--2" style={{ gap: 10 }}>
        <Field label="Button (optional)">{(p) => <Input {...p} value={e.ctaLabel ?? ''} maxLength={40} disabled={!api.canEdit} onChange={(ev) => set({ ctaLabel: ev.target.value || undefined }, 'end-cta')} />}</Field>
        <Field label="Ziel des Buttons (https)">{(p) => <Input {...p} type="url" value={e.ctaUrl ?? ''} maxLength={500} placeholder="https://" disabled={!api.canEdit} onChange={(ev) => set({ ctaUrl: ev.target.value || undefined }, 'end-url')} />}</Field>
      </div>
      {api.type === 'appointment' ? (
        <label className="row small" style={{ gap: 8 }}>
          <Toggle checked={Boolean(e.bookingEnabled)} label="Terminbuchung anbieten" disabled={!api.canEdit} onChange={(v) => set({ bookingEnabled: v })} /> Terminbuchung auf der Abschlussseite anbieten (nur mit verbundenem Kalender, sonst ausgeblendet)
        </label>
      ) : null}
      <p className="muted small">Eigene Endseiten für qualifizierte bzw. nicht qualifizierte Kontakte legst du unter „Logik & Scoring“ an.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Formular-Menü (F27)

function FormMenu({ api }: { api: EditorApi }) {
  const pop = usePopover();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const base = `/campaigns/${api.campaignId}/forms/${api.detail.form.id}`;
  const inv = { invalidate: [['form', api.detail.form.id], ['forms', api.campaignId]] };
  const duplicate = useActionMutation<{ formId: string }, { formId: string }>('form.duplicate', { ...inv, onSuccess: (r) => navigate(`/campaigns/${api.campaignId}/forms/${r.data.formId}`) });
  const unpublish = useActionMutation('form.unpublishWeb', inv);
  const archive = useActionMutation<unknown, { deleted: boolean }>('form.archive', {
    ...inv,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['publishing', api.campaignId] });
      navigate(`/campaigns/${api.campaignId}/ads`);
    },
  });
  const close = () => pop.setOpen(false);
  const unused = api.detail.form.latestVersionNo === 0;
  return (
    <div ref={pop.ref} style={{ position: 'relative' }}>
      <button type="button" className="icon-btn" aria-label="Weitere Aktionen" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <MoreHorizontal size={18} />
      </button>
      {pop.open ? (
        <div className="popover" role="menu" style={{ width: 260, right: 0 }}>
          <button type="button" role="menuitem" className="menu__item" disabled={!api.canEdit} onClick={() => { close(); void api.flush().then(() => duplicate.mutate({ formId: api.detail.form.id })); }}>
            <Copy size={16} /> Duplizieren
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); navigate(`${base}/settings`); }}>
            <Pencil size={16} /> Umbenennen
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { close(); navigate(`${base}/templates`); }}>
            <FileStack size={16} /> Als Vorlage speichern
          </button>
          {api.detail.live ? (
            <button type="button" role="menuitem" className="menu__item" disabled={!api.canEdit} onClick={() => { close(); if (window.confirm('Das Formular ist danach öffentlich nicht mehr erreichbar. Anzeigen, die darauf verweisen, führen ins Leere. Offline nehmen?')) unpublish.mutate({ formId: api.detail.form.id }); }}>
              <PowerOff size={16} /> Offline nehmen
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="menu__item"
            style={{ color: '#f87171' }}
            disabled={!api.canEdit}
            onClick={() => {
              close();
              const msg = unused ? 'Ungenutzten Entwurf endgültig löschen?' : 'Formular archivieren? Es wird offline genommen; Versionen und Leads bleiben erhalten.';
              if (window.confirm(msg)) archive.mutate({ formId: api.detail.form.id, deleteIfUnused: unused });
            }}
          >
            {unused ? <Trash2 size={16} /> : <Archive size={16} />} {unused ? 'Entwurf löschen' : 'Archivieren'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- KI-Vorschläge (F21)

interface Suggestion {
  label: string;
  type: 'single_choice' | 'multi_choice';
  options: string[];
  points: number[];
  reason: string;
}

function SuggestModal({ api, onClose }: { api: EditorApi; onClose: () => void }) {
  const toast = useToast();
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ questions: Suggestion[]; isSandbox: boolean } | null>(null);
  const [taken, setTaken] = useState<number[]>([]);
  const run = async () => {
    setBusy(true);
    try {
      await api.flush();
      const r = await runAction<{ questions: Suggestion[]; isSandbox: boolean }>('form.suggestQuestions', { formId: api.detail.form.id, guidance: guidance || undefined }, newIdempotencyKey());
      setResult(r.data);
      setTaken([]);
    } catch (err) {
      toast.push({ tone: 'error', title: 'Keine Vorschläge', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  const take = (s: Suggestion, i: number) => {
    let def = api.def;
    let stepIdx = api.selected;
    if (def.steps[stepIdx]?.kind !== 'questions') {
      const r = addQuestionStep(def);
      def = r.def;
      stepIdx = r.index;
    }
    def = addQuestion(def, stepIdx, s.type, s.label);
    const qi = def.steps[stepIdx]!.questions.length - 1;
    const q = def.steps[stepIdx]!.questions[qi]!;
    q.options = s.options.map((label, oi) => ({ id: `${q.id}o${oi + 1}`, label, points: s.points[oi] ?? 0 }));
    api.commit(def);
    api.select(stepIdx);
    setTaken((t) => [...t, i]);
  };
  return (
    <Modal open onClose={onClose} title="Fragen mit KI generieren" wide>
      <div className="stack" style={{ gap: 12 }}>
        <p className="muted">Growth AI schlägt kurze Qualifizierungsfragen auf Basis von Ziel, Angebot und Zielgruppe vor. Nichts wird automatisch übernommen; Punkte sind Vorschläge mit Begründung.</p>
        <Field label="Worauf sollen die Fragen achten? (optional)">{(p) => <Input {...p} value={guidance} maxLength={500} placeholder="z. B. Budget und Entscheidungsbefugnis klären" onChange={(e) => setGuidance(e.target.value)} />}</Field>
        <div>
          <Button variant="primary" icon={<Sparkles size={16} />} loading={busy} onClick={() => void run()}>
            {result ? 'Neue Vorschläge' : 'Vorschläge erzeugen'}
          </Button>
        </div>
        {result?.isSandbox ? (
          <Notice tone="sandbox" title="Testmodus">
            Es ist kein Sprachmodell verbunden – das sind feste Beispielvorschläge, keine KI-Ergebnisse. <SandboxBadge />
          </Notice>
        ) : null}
        {result?.questions.map((s, i) => (
          <article key={i} className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="row row--between" style={{ gap: 10, alignItems: 'flex-start' }}>
              <div className="stack" style={{ gap: 6 }}>
                <strong>{s.label}</strong>
                <span className="small muted">{FORM_QUESTION_TYPE_LABEL[s.type]}</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {s.options.map((o, oi) => (
                    <span key={oi} className="chip">
                      {o} {s.points[oi] ? <Badge tone="orange">{s.points[oi]! > 0 ? `+${s.points[oi]}` : s.points[oi]}</Badge> : null}
                    </span>
                  ))}
                </div>
                <span className="small muted">Begründung: {s.reason}</span>
              </div>
              <Button size="sm" disabled={!api.canEdit || taken.includes(i)} onClick={() => take(s, i)}>
                {taken.includes(i) ? 'Übernommen' : 'Übernehmen'}
              </Button>
            </div>
          </article>
        ))}
      </div>
    </Modal>
  );
}
