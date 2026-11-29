/**
 * Logik & Scoring (F12, F22–F24): Wenn/Dann-Regeln mit Pfadprüfung, Punkte je Antwort, Schwelle
 * „qualifiziert“ und alternative Endseiten. Keine sensiblen Kriterien (Prüfung blockiert die Veröffentlichung).
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { GitBranch, Plus, Trash2 } from 'lucide-react';
import { FORM_END_LABEL, type FormEndKey, type FormRule } from '@okun/shared';
import { Button, Field, Input, Notice, Textarea, Toggle } from '../../../components/ui';
import type { EditorApi } from './FormBuilderPage';
import { addRule, ensureEnding, maxScore } from './model';

export function LogicTab({ api }: { api: EditorApi }) {
  const { def } = api;
  const location = useLocation();
  useEffect(() => {
    if (location.hash === '#scoring') document.getElementById('scoring')?.scrollIntoView({ behavior: 'smooth' });
  }, [location.hash]);
  const choiceQuestions = def.steps.flatMap((s, si) => s.questions.filter((q) => q.type === 'single_choice' || q.type === 'multi_choice').map((q) => ({ q, si, step: s })));
  const ruleIssues = api.issues.filter((i) => i.ruleId || i.message.includes('erreichbar'));
  const max = maxScore(def);
  const setRule = (idx: number, patch: (r: FormRule) => FormRule, key?: string) => {
    const next = structuredClone(def);
    next.rules[idx] = patch(next.rules[idx]!);
    api.commit(next, key);
  };
  const setPoints = (si: number, qi: number, oi: number, value: number) => {
    const next = structuredClone(def);
    next.steps[si]!.questions[qi]!.options[oi]!.points = Math.max(-100, Math.min(100, Math.round(value || 0)));
    api.commit(next, `pts:${si}:${qi}:${oi}`);
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card">
        <div className="card__header">
          <h2 className="card__title">
            <GitBranch size={20} className="accent" aria-hidden /> Wenn/Dann-Regeln
          </h2>
          <Button size="sm" icon={<Plus size={14} />} disabled={!api.canEdit || !choiceQuestions.length} onClick={() => api.commit(addRule(def))}>
            Regel hinzufügen
          </Button>
        </div>
        <p className="muted small">Regeln gelten für Auswahlfragen: bedingte Sprünge nach vorne oder ein vorzeitiges Ende mit eigener Endseite. Schleifen, unerreichbare Schritte und übersprungene Kontaktdaten werden verhindert.</p>
        {!choiceQuestions.length ? <p className="muted">Lege zuerst eine Einfach- oder Mehrfachauswahl an.</p> : null}
        <div className="stack" style={{ gap: 10, marginTop: 10 }}>
          {def.rules.map((r, idx) => {
            const ref = choiceQuestions.find((c) => c.q.id === r.when.questionId);
            const issues = api.issues.filter((i) => i.ruleId === r.id);
            const laterSteps = ref ? def.steps.map((s, i) => ({ s, i })).filter(({ i }) => i > ref.si) : [];
            return (
              <article key={r.id} className="fb-rule" aria-label={`Regel ${idx + 1}`}>
                <div className="fb-rule__row">
                  <strong>Wenn</strong>
                  <select className="select select--auto" aria-label="Frage" value={r.when.questionId} disabled={!api.canEdit} onChange={(e) => {
                    const q = choiceQuestions.find((c) => c.q.id === e.target.value)!.q;
                    setRule(idx, (x) => ({ ...x, when: { questionId: q.id, optionIds: [q.options[0]!.id] } }));
                  }}>
                    {choiceQuestions.map(({ q }) => (
                      <option key={q.id} value={q.id}>
                        {q.label || 'Frage ohne Text'}
                      </option>
                    ))}
                  </select>
                  <span>beantwortet wird mit</span>
                </div>
                <div className="fb-opts" role="group" aria-label="Antworten, bei denen die Regel greift">
                  {ref?.q.options.map((o) => {
                    const on = r.when.optionIds.includes(o.id);
                    return (
                      <label key={o.id} className="chip" data-on={on}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!api.canEdit || (on && r.when.optionIds.length === 1)}
                          onChange={(e) => setRule(idx, (x) => ({ ...x, when: { ...x.when, optionIds: e.target.checked ? [...x.when.optionIds, o.id] : x.when.optionIds.filter((y) => y !== o.id) } }))}
                        />{' '}
                        {o.label}
                      </label>
                    );
                  })}
                </div>
                <div className="fb-rule__row">
                  <strong>dann</strong>
                  <select className="select select--auto" aria-label="Aktion" value={r.then.action === 'end' ? `end:${r.then.endKey ?? 'default'}` : `goto:${r.then.targetStepId ?? ''}`} disabled={!api.canEdit} onChange={(e) => {
                    const [kind, val] = e.target.value.split(':') as ['end' | 'goto', string];
                    setRule(idx, (x) => ({ ...x, then: kind === 'end' ? { action: 'end', endKey: val as FormEndKey } : { action: 'goto_step', targetStepId: val } }));
                  }}>
                    {laterSteps.filter(({ s }) => s.kind !== 'end').map(({ s, i }) => (
                      <option key={s.id} value={`goto:${s.id}`}>
                        weiter zu Schritt {i + 1}: {s.title || 'ohne Titel'}
                      </option>
                    ))}
                    {(['not_qualified', 'qualified', 'default'] as FormEndKey[]).map((k) => (
                      <option key={k} value={`end:${k}`}>
                        Formular beenden – Endseite „{FORM_END_LABEL[k]}“
                      </option>
                    ))}
                  </select>
                  <button type="button" className="icon-btn" aria-label={`Regel ${idx + 1} löschen`} disabled={!api.canEdit} onClick={() => { const next = structuredClone(def); next.rules.splice(idx, 1); api.commit(next); }}>
                    <Trash2 size={18} />
                  </button>
                </div>
                {issues.map((i) => (
                  <p key={i.message} className={`fb-issue ${i.severity === 'blocker' ? 'fb-issue--blocker' : 'fb-issue--warning'}`}>
                    {i.message}
                  </p>
                ))}
              </article>
            );
          })}
        </div>
        {ruleIssues.filter((i) => !i.ruleId).map((i) => (
          <p key={i.message} className={`fb-issue ${i.severity === 'blocker' ? 'fb-issue--blocker' : 'fb-issue--warning'}`}>
            {i.message}
          </p>
        ))}
      </section>

      <section className="card" id="scoring">
        <div className="card__header">
          <h2 className="card__title">Lead-Scoring</h2>
          <span className="muted small">Höchstmöglicher Score: {max} Punkte</span>
        </div>
        <p className="muted small">Punkte je Antwort; ab der Schwelle gilt ein Kontakt als qualifiziert (eigene Endseite, Übergabe an Vertrieb/Setter). Ohne Punkte ist das Scoring aus. Bewertet wird immer serverseitig – Punkte sind im öffentlichen Formular nicht sichtbar.</p>
        {choiceQuestions.length ? (
          <div className="stack" style={{ gap: 12, marginTop: 10 }}>
            {choiceQuestions.map(({ q, si }) => {
              const qi = def.steps[si]!.questions.findIndex((x) => x.id === q.id);
              return (
                <div key={q.id} className="fb-score">
                  <strong className="small">{q.label || 'Frage ohne Text'}</strong>
                  <div className="fb-score__opts">
                    {q.options.map((o, oi) => (
                      <label key={o.id} className="fb-score__opt">
                        <span>{o.label}</span>
                        <input className="input fb-score__input" type="number" min={-100} max={100} step={5} value={o.points} disabled={!api.canEdit} aria-label={`Punkte für „${o.label}“`} onChange={(e) => setPoints(si, qi, oi, Number(e.target.value))} />
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            <Field label="Schwelle „qualifiziert“ (Punkte)" hint={`Empfehlung: deutlich über 0 und erreichbar (max. ${max}).`}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  max={10000}
                  value={def.scoring.qualifiedThreshold}
                  disabled={!api.canEdit}
                  onChange={(e) => {
                    const next = structuredClone(def);
                    next.scoring = { qualifiedThreshold: Math.max(0, Math.round(Number(e.target.value) || 0)), maxScore: max };
                    api.commit(next, 'threshold');
                  }}
                  style={{ maxWidth: 160 }}
                />
              )}
            </Field>
            {def.scoring.qualifiedThreshold > max && max > 0 ? <Notice tone="warning">Die Schwelle ist höher als der höchstmögliche Score – niemand würde als qualifiziert gelten.</Notice> : null}
          </div>
        ) : (
          <p className="muted">Scoring braucht Auswahlfragen.</p>
        )}
      </section>

      <section className="card">
        <h2 className="card__title">Endseiten</h2>
        <p className="muted small">Qualifiziert: z. B. Terminbuchung oder schnelle Rückmeldung. Nicht qualifiziert: freundliche Alternative. Ein vorzeitiges Ende vor den Kontaktdaten erzeugt keinen Lead.</p>
        <div className="stack" style={{ gap: 14, marginTop: 10 }}>
          {(['default', 'qualified', 'not_qualified'] as FormEndKey[]).map((key) => {
            const idx = def.endings.findIndex((e) => e.key === key);
            const e = def.endings[idx];
            const set = (patch: Record<string, unknown>, k: string) => {
              const next = structuredClone(def);
              Object.assign(next.endings[idx]!, patch);
              api.commit(next, k);
            };
            return (
              <div key={key} className="fb-ending">
                <label className="row" style={{ gap: 10 }}>
                  <Toggle checked={Boolean(e)} label={`Endseite ${FORM_END_LABEL[key]}`} disabled={!api.canEdit || key === 'default'} onChange={(v) => api.commit(ensureEnding(def, key, v))} />
                  <strong>{FORM_END_LABEL[key]}</strong>
                  {key === 'default' ? <span className="muted small">(immer vorhanden)</span> : null}
                </label>
                {e ? (
                  <div className="grid grid--2" style={{ gap: 10 }}>
                    <Field label="Titel">{(p) => <Input {...p} value={e.title} maxLength={120} disabled={!api.canEdit} onChange={(ev) => set({ title: ev.target.value }, `et:${key}`)} />}</Field>
                    <Field label="Button (optional) und Ziel (https)">
                      {(p) => (
                        <div className="row" style={{ gap: 6 }}>
                          <Input {...p} value={e.ctaLabel ?? ''} placeholder="Beschriftung" maxLength={40} disabled={!api.canEdit} onChange={(ev) => set({ ctaLabel: ev.target.value || undefined }, `ec:${key}`)} />
                          <Input type="url" aria-label="Ziel des Buttons" value={e.ctaUrl ?? ''} placeholder="https://" maxLength={500} disabled={!api.canEdit} onChange={(ev) => set({ ctaUrl: ev.target.value || undefined }, `eu:${key}`)} />
                        </div>
                      )}
                    </Field>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <Field label="Text">{(p) => <Textarea {...p} rows={2} value={e.text} maxLength={600} disabled={!api.canEdit} onChange={(ev) => set({ text: ev.target.value }, `ex:${key}`)} />}</Field>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
