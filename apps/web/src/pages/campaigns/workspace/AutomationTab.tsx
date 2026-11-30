/**
 * Automatisierung (C14, E16, O-Funktionen): Modus, ausdrücklich bestätigte Regeln und Grenzen.
 * Die Moduswahl allein ist keine Freigabe; der Autopilot handelt nur innerhalb bestätigter Grenzen.
 */
import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AUTOMATION_MODE_HINT, AUTOMATION_MODE_LABEL, formatDateTimeDe, type AutomationMode } from '@okun/shared';
import { useActionMutation } from '../../../app/hooks';
import { Button, Card, Field, Input, Notice } from '../../../components/ui';
import type { WorkspaceData } from './types';
import { OptimizationPanel } from './OptimizationPanel';

const ACTIONS = [
  { key: 'pause_ad', label: 'Schwache Anzeigen pausieren', available: true },
  { key: 'resume_ad', label: 'Pausierte Anzeigen fortsetzen (auch Rücknahme bei negativer Wirkung)', available: true },
  { key: 'shift_budget', label: 'Budget zwischen Anzeigengruppen verschieben (ohne Erhöhung)', available: false },
  { key: 'prepare_creative_variants', label: 'Creative-Varianten vorbereiten (nicht veröffentlichen)', available: false },
  { key: 'pause_setter_followups', label: 'Setter-Follow-ups bei Problemen pausieren', available: false },
] as const;

export function AutomationTab({ d }: { d: WorkspaceData }) {
  const p = d.automationPolicy;
  const [mode, setMode] = useState<AutomationMode>(d.campaign.automationMode);
  const [allowed, setAllowed] = useState<string[]>(p?.allowedActions ?? []);
  const [shift, setShift] = useState(p?.maxBudgetShiftPercent ?? 10);
  const [maxDaily, setMaxDaily] = useState(p ? p.maxDailyChangeCents / 100 : 0);
  const [cooldown, setCooldown] = useState(p?.cooldownHours ?? 24);
  const [minClicks, setMinClicks] = useState(p?.minClicks ?? 100);
  const [minLeads, setMinLeads] = useState(p?.minLeads ?? 10);
  const [learning, setLearning] = useState(p?.learningPhaseDays ?? 7);
  const [perDay, setPerDay] = useState(p?.maxActionsPerDay ?? 3);
  const [confirm, setConfirm] = useState(false);
  const save = useActionMutation('campaign.setAutomation', { invalidate: [['campaign', d.campaign.id]] });
  const num = (v: string) => (v === '' ? 0 : Math.max(0, Math.floor(Number(v))));

  return (
    <div className="stack" style={{ gap: 16 }}>
      <OptimizationPanel campaignId={d.campaign.id} mode={d.campaign.automationMode} />
      <Card>
        <h2 className="card__title">Wie viel Verantwortung übernimmt deine KI?</h2>
        <div className="grid grid--3" style={{ marginTop: 12 }} role="radiogroup" aria-label="Automatisierungsmodus">
          {(['manual', 'copilot', 'autopilot'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className="choice" onClick={() => setMode(m)}>
              <span>
                <span className="choice__title">{AUTOMATION_MODE_LABEL[m]}</span>
                <span className="choice__text" style={{ display: 'block' }}>
                  {AUTOMATION_MODE_HINT[m]}
                </span>
              </span>
            </button>
          ))}
        </div>
        {p?.confirmedAt ? (
          <p className="small" style={{ marginTop: 10 }}>
            <ShieldCheck size={14} aria-hidden /> Regeln zuletzt bestätigt am {formatDateTimeDe(p.confirmedAt)}
          </p>
        ) : null}
      </Card>

      {mode !== 'manual' ? (
        <Card>
          <h2 className="card__title">Regeln und Grenzen</h2>
          <p className="muted small">Gilt für automatisierte Vorschläge ({mode === 'copilot' ? 'Copilot: Umsetzung erst nach deiner Freigabe' : 'Autopilot: Umsetzung nur innerhalb dieser Grenzen'}). Budgeterhöhungen erfordern immer eine gesonderte Freigabe.</p>
          <fieldset style={{ border: 0, padding: 0, marginTop: 12 }}>
            <legend style={{ fontWeight: 600, marginBottom: 8 }}>Erlaubte Aktionen</legend>
            <div className="stack" style={{ gap: 8 }}>
              {ACTIONS.map((a) => (
                <label key={a.key} className="check">
                  <input type="checkbox" disabled={!a.available} checked={a.available && allowed.includes(a.key)} onChange={(e) => setAllowed(e.target.checked ? [...allowed, a.key] : allowed.filter((x) => x !== a.key))} />
                  <span>
                    {a.label}
                    {a.available ? null : <span className="muted small"> – folgt (Plattform-Budgetsteuerung bzw. Modul noch nicht angebunden)</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid--3" style={{ marginTop: 14 }}>
            <Field label="Max. Budgetverschiebung (%)" hint="0–50 %">{(fp) => <Input {...fp} type="number" min={0} max={50} value={shift} onChange={(e) => setShift(Math.min(50, num(e.target.value)))} />}</Field>
            <Field label="Max. Änderung pro Tag (€)">{(fp) => <Input {...fp} type="number" min={0} value={maxDaily} onChange={(e) => setMaxDaily(num(e.target.value))} />}</Field>
            <Field label="Max. Aktionen pro Tag">{(fp) => <Input {...fp} type="number" min={0} max={50} value={perDay} onChange={(e) => setPerDay(Math.min(50, num(e.target.value)))} />}</Field>
            <Field label="Abkühlzeit (Stunden)">{(fp) => <Input {...fp} type="number" min={1} max={336} value={cooldown} onChange={(e) => setCooldown(Math.max(1, Math.min(336, num(e.target.value))))} />}</Field>
            <Field label="Mindestklicks">{(fp) => <Input {...fp} type="number" min={0} value={minClicks} onChange={(e) => setMinClicks(num(e.target.value))} />}</Field>
            <Field label="Mindestleads">{(fp) => <Input {...fp} type="number" min={0} value={minLeads} onChange={(e) => setMinLeads(num(e.target.value))} />}</Field>
            <Field label="Lernphase (Tage)">{(fp) => <Input {...fp} type="number" min={0} max={60} value={learning} onChange={(e) => setLearning(Math.min(60, num(e.target.value)))} />}</Field>
          </div>
          <label className="check" style={{ marginTop: 14 }}>
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            <span>Ich bestätige diese Regeln und Grenzen ausdrücklich für diese Kampagne.</span>
          </label>
        </Card>
      ) : (
        <Notice tone="info">Im manuellen Modus bereitet Growth AI nur Empfehlungen und Anleitungen vor; es werden keine Änderungen ausgeführt.</Notice>
      )}

      {mode === 'autopilot' && !confirm ? <Notice tone="warning">Der Autopilot benötigt ausdrücklich bestätigte Regeln und Grenzen.</Notice> : null}
      <div>
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={mode === 'autopilot' && !confirm}
          onClick={() =>
            save.mutate({
              campaignId: d.campaign.id,
              mode,
              allowedActions: mode === 'manual' ? [] : allowed.filter((k) => ACTIONS.some((a) => a.key === k && a.available)),
              maxBudgetShiftPercent: shift,
              maxDailyChangeCents: maxDaily * 100,
              cooldownHours: cooldown,
              minClicks,
              minLeads,
              learningPhaseDays: learning,
              maxActionsPerDay: perDay,
              confirmRules: mode !== 'manual' && confirm,
            })
          }
        >
          Automatisierung speichern
        </Button>
      </div>
    </div>
  );
}
