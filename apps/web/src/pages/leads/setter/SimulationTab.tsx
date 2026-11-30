/**
 * Simulation & Training (WA31, WA32): isolierter Testdialog mit Szenarien, Bewertung, Korrekturen und
 * Übernahme von Erkenntnissen in den Entwurf. Keine echten Nachrichten, keine Kalenderbuchungen.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, FlaskConical, Play, Send, Star, UserRound } from 'lucide-react';
import { formatDateTimeDe, SIMULATION_SCENARIOS, type SimulationScenario } from '@okun/shared';
import { apiGet, runAction } from '../../../app/api';
import { useActionMutation } from '../../../app/hooks';
import { Badge, Button, Field, Input, Notice, Segmented, Textarea, useToast } from '../../../components/ui';
import { ConfigPicker, useCanManageSetter } from './SetterDraft';
import type { SetterOverview, SimulationRun } from './types';

type Turn = SimulationRun['transcript'][number];

function Transcript({ turns, onCorrect }: { turns: Turn[]; onCorrect?: (index: number) => void }) {
  return (
    <div className="chat-scroll sim-transcript">
      {turns.map((t, i) =>
        t.role === 'system' ? (
          <p key={i} className="chat-system">
            {t.text}
          </p>
        ) : (
          <div key={i} className={`chat-row ${t.role === 'setter' ? 'chat-row--out' : 'chat-row--in'}`}>
            <div className={`chat-bubble ${t.role === 'setter' ? 'chat-bubble--ai' : 'chat-bubble--in'}`}>
              <span className="chat-author">
                {t.role === 'setter' ? <Bot size={12} aria-hidden /> : <UserRound size={12} aria-hidden />} {t.role === 'setter' ? 'Setter (Simulation)' : 'Test-Lead'}
              </span>
              <p className="chat-text">{t.text}</p>
              {t.role === 'setter' && onCorrect ? (
                <button type="button" className="link-btn small" onClick={() => onCorrect(i)}>
                  Bessere Antwort hinterlegen
                </button>
              ) : null}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

export function SimulationTab({ overview, configId, onConfigChange }: { overview: SetterOverview; configId: string | null; onConfigChange: (id: string) => void }) {
  const canManage = useCanManageSetter();
  const qc = useQueryClient();
  const toast = useToast();
  const [scenario, setScenario] = useState<SimulationScenario>('interested');
  const [source, setSource] = useState<'draft' | 'published'>('draft');
  const [firstName, setFirstName] = useState('Alex');
  const [company, setCompany] = useState('');
  const [run, setRun] = useState<SimulationRun | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [correctIdx, setCorrectIdx] = useState<number | null>(null);
  const [better, setBetter] = useState('');
  const [rating, setRating] = useState(0);
  const cfg = overview.configs.find((c) => c.id === configId);
  const runs = useQuery({
    queryKey: ['setter-simulations', configId],
    queryFn: () =>
      apiGet<SimulationRun[]>('/api/setter/simulations', {
        configId: configId ?? undefined,
      }),
    enabled: Boolean(configId),
  });
  const rate = useActionMutation('setter.simulationRate', {
    invalidate: [['setter-simulations', configId ?? '']],
  });
  const learn = useActionMutation('setter.applyLearning', {
    invalidate: [['setter-config', configId ?? ''], ['setter-overview']],
  });

  const start = async () => {
    setBusy(true);
    try {
      const r = await runAction<{
        runId: string;
        transcript: Turn[];
        outcome: SimulationRun['outcome'];
      }>('setter.simulationStart', {
        configId,
        scenario,
        source,
        autoplay: scenario !== 'custom',
        lead: { firstName: firstName || 'Alex', company, answers: [] },
      });
      setRun({
        id: r.data.runId,
        scenario,
        transcript: r.data.transcript,
        outcome: r.data.outcome,
        rating: null,
        corrections: [],
        createdAt: new Date().toISOString(),
      });
      setRating(0);
      void qc.invalidateQueries({ queryKey: ['setter-simulations', configId] });
    } catch (err) {
      toast.push({
        tone: 'error',
        title: 'Simulation nicht gestartet',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };
  const step = async (own?: string) => {
    if (!run) return;
    setBusy(true);
    try {
      const r = await runAction<{
        transcript: Turn[];
        outcome: SimulationRun['outcome'];
      }>('setter.simulationStep', {
        runId: run.id,
        ...(own ? { text: own } : {}),
      });
      setRun({
        ...run,
        transcript: r.data.transcript,
        outcome: r.data.outcome,
      });
      setText('');
    } catch (err) {
      toast.push({
        tone: 'error',
        title: 'Nicht fortgesetzt',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };
  const stopped = Boolean(run?.outcome.state?.stopped);

  return (
    <div className="sim-grid">
      <section className="card stack" style={{ gap: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="setter-card-title row" style={{ gap: 8 }}>
            <FlaskConical size={18} className="accent" aria-hidden /> Testdialog
          </h2>
          <ConfigPicker overview={overview} value={configId} onChange={onConfigChange} />
        </div>
        <Notice tone="sandbox" title="Isolierte Testumgebung">
          Keine echten WhatsApp-Nachrichten, keine Kalenderabfragen oder Buchungen, keine Leads. Termine werden aus den Buchungsregeln simuliert.
        </Notice>
        <div className="sim-scenarios" role="radiogroup" aria-label="Szenario">
          {(Object.keys(SIMULATION_SCENARIOS) as SimulationScenario[]).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={scenario === k} className={`sim-scenario ${scenario === k ? 'is-active' : ''}`} onClick={() => setScenario(k)}>
              <strong>{SIMULATION_SCENARIOS[k].label}</strong>
              <span className="muted small">{SIMULATION_SCENARIOS[k].description}</span>
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Segmented
            label="Grundlage"
            value={source}
            onChange={setSource}
            options={[
              { value: 'draft', label: 'Entwurf' },
              {
                value: 'published',
                label: cfg?.publishedVersionNo ? `Version ${cfg.publishedVersionNo}` : 'Freigegebene Version',
              },
            ]}
          />
          <Field label="Vorname Test-Lead">{(p) => <Input {...p} value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={60} />}</Field>
          <Field label="Firma (optional)">{(p) => <Input {...p} value={company} onChange={(e) => setCompany(e.target.value)} maxLength={120} />}</Field>
          <Button variant="primary" icon={<Play size={16} />} loading={busy} disabled={!canManage || !configId || (source === 'published' && !cfg?.publishedVersionNo)} onClick={() => void start()}>
            Simulation starten
          </Button>
        </div>
        {run ? (
          <>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Badge tone="info">{SIMULATION_SCENARIOS[run.scenario as SimulationScenario]?.label ?? run.scenario}</Badge>
              {run.outcome.isSandbox ? <Badge tone="warning">Testmodus ohne Sprachmodell</Badge> : null}
              {run.outcome.booked ? <Badge tone="success">Buchung simuliert: {run.outcome.booked}</Badge> : null}
              {run.outcome.handover ? <Badge tone="warning">Übergabe: {run.outcome.handover}</Badge> : null}
              {run.outcome.optOut ? <Badge tone="error">Opt-out</Badge> : null}
            </div>
            <Transcript
              turns={run.transcript}
              onCorrect={
                canManage
                  ? (i) => {
                      setCorrectIdx(i);
                      setBetter('');
                    }
                  : undefined
              }
            />
            {!stopped ? (
              <form
                className="chat-input"
                onSubmit={(e) => {
                  e.preventDefault();
                  void step(text.trim() || undefined);
                }}
              >
                <Textarea
                  rows={2}
                  aria-label="Nachricht als Test-Lead"
                  placeholder="Als Test-Lead antworten … (leer = nächste Szenario-Nachricht)"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <Button type="submit" icon={<Send size={16} />} loading={busy}>
                  Weiter
                </Button>
              </form>
            ) : (
              <p className="muted small">Simulation beendet (Buchung, Übergabe oder Opt-out). Starte für einen neuen Dialog erneut.</p>
            )}
            {correctIdx !== null ? (
              <div className="card sim-correct">
                <Field label="Gewünschte Antwort des Setters">{(p) => <Textarea {...p} rows={3} value={better} onChange={(e) => setBetter(e.target.value)} />}</Field>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Button
                    size="sm"
                    disabled={!better.trim()}
                    onClick={() => {
                      rate.mutate({
                        runId: run.id,
                        rating: rating || 3,
                        corrections: [...run.corrections, { turn: correctIdx, better: better.trim() }],
                      });
                      setRun({
                        ...run,
                        corrections: [...run.corrections, { turn: correctIdx, better: better.trim() }],
                      });
                      setCorrectIdx(null);
                    }}
                  >
                    Als Korrektur speichern
                  </Button>
                  <Button
                    size="sm"
                    disabled={!better.trim()}
                    onClick={() => {
                      const leadTurn = [...run.transcript.slice(0, correctIdx)].reverse().find((t) => t.role === 'lead');
                      learn.mutate({
                        configId,
                        kind: 'objection',
                        objection: (leadTurn?.text ?? 'Einwand').slice(0, 200),
                        text: better.trim(),
                      });
                      setCorrectIdx(null);
                    }}
                  >
                    Als Einwandbehandlung in den Entwurf
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCorrectIdx(null)}>
                    Abbrechen
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label="Bewertung">
              <span className="small muted">Bewertung:</span>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={rating === n}
                  aria-label={`${n} von 5`}
                  className={`star ${rating >= n ? 'is-on' : ''}`}
                  disabled={!canManage}
                  onClick={() => {
                    setRating(n);
                    rate.mutate({
                      runId: run.id,
                      rating: n,
                      corrections: run.corrections,
                    });
                  }}
                >
                  <Star size={18} aria-hidden />
                </button>
              ))}
            </div>
          </>
        ) : null}
      </section>
      <section className="card">
        <h2 className="setter-card-title">Letzte Testdialoge</h2>
        {runs.data?.length ? (
          <ul className="sim-runs">
            {runs.data.map((r) => (
              <li key={r.id}>
                <button type="button" className="sim-run" onClick={() => setRun(r)}>
                  <strong>{SIMULATION_SCENARIOS[r.scenario as SimulationScenario]?.label ?? r.scenario}</strong>
                  <span className="muted small">{formatDateTimeDe(r.createdAt)}</span>
                  <span className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {r.outcome.booked ? <Badge tone="success">Termin</Badge> : null}
                    {r.outcome.handover ? <Badge tone="warning">Übergabe</Badge> : null}
                    {r.outcome.optOut ? <Badge tone="error">Opt-out</Badge> : null}
                    {r.rating ? <span>{'★'.repeat(r.rating)}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">Noch keine Testdialoge.</p>
        )}
      </section>
    </div>
  );
}
