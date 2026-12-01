/**
 * Kampagnenerstellung im geführten Assistenten (E02–E20, E22–E24).
 * Jede Änderung wird automatisch gespeichert (E08) – über dieselbe Aktion, die Growth AI nutzt.
 * Parallele Änderungen (z. B. durch Growth AI) werden über die Revision erkannt (E22).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CheckCircle2, CircleAlert, Cloud, CloudOff, Sparkles, X } from 'lucide-react';
import {
  AUTOMATION_MODE_HINT,
  AUTOMATION_MODE_LABEL,
  CAMPAIGN_GOAL_HINT,
  CAMPAIGN_GOAL_LABEL,
  CONVERSION_PATH_LABEL,
  formatCurrencyCents,
  type AutomationMode,
  type CampaignGoal,
  type ConversionPath,
  type Platform,
  type StepState,
  type WizardStep,
} from '@okun/shared';
import { apiGet, ApiError, errorMessage, runAction } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Card, ErrorState, Field, Input, Notice, SandboxBadge, Skeleton, Textarea, Toggle } from '../../components/ui';
import { startConversation } from '../ai/startConversation';
import { useUnsavedChanges } from '../../app/unsaved';

export interface CampaignDetail {
  campaign: {
    id: string;
    name: string;
    shortDescription: string;
    status: 'draft' | 'active' | 'paused' | 'archived';
    goalType: CampaignGoal | null;
    goalTargetValue: number | null;
    goalPeriodStart: string | null;
    goalPeriodEnd: string | null;
    offerId: string | null;
    personaIds: string[];
    audience: { regions: string[]; industries: string[]; decisionMakers: string[]; companySizes: string[]; problems: string[]; motives: string[]; notes: string } | null;
    platforms: Platform[];
    budgetType: 'daily' | 'total' | null;
    budgetAmountCents: number | null;
    budgetSplit: Partial<Record<Platform, number>>;
    hardSpendLimitCents: number | null;
    startDate: string | null;
    endDate: string | null;
    conversionPaths: Partial<Record<Platform, { path: ConversionPath; url?: string | null; recommended?: ConversionPath; reason?: string }>>;
    leadProcess: { crmConnectionId: string | null; setterEnabled: boolean; trackingChecked: boolean; consentChecked: boolean };
    retargeting: import('@okun/shared').RetargetingSettings | null;
    automationMode: AutomationMode;
    revision: number;
    wizardState: Partial<Record<WizardStep, StepState>>;
    everPublished: boolean;
  };
  offer: { id: string; name: string; status: string } | null;
  strategies: { id: string; version: number; status: string; source: string; aiModel: string | null; content: StrategyContent; createdAt: string }[];
  evaluation: { steps: Record<WizardStep, StepState>; issues: { step: WizardStep; severity: 'blocker' | 'warning'; message: string }[]; readyForReview: boolean; progressPercent: number };
}

/** Creative-Idee aus der Strategie: Motiv, Texte im Bild, Aufbau */
export interface CreativeIdea {
  title: string;
  angle: string;
  visual: string;
  headline: string;
  subline: string;
  cta: string;
  layout: string;
  formats: ('1:1' | '4:5' | '9:16' | '16:9' | '1.91:1')[];
  platforms: Platform[];
}

export interface StrategyContent {
  positioning: string;
  messages: { angle: string; headline: string; text: string; platforms: Platform[] }[];
  creativeIdeas?: CreativeIdea[];
  channelMix: { platform: Platform; share: number; rationale: string }[];
  testPlan: { hypothesis: string; variants: number; kpi: string }[];
  kpis: { name: string; target: string | null }[];
  assumptions: string[];
  leadOffer: string;
  conversionRecommendation: { platform: Platform; path: ConversionPath; reasons: string[]; risks: string[]; uncertainty: string }[];
}

const STEPS: { key: WizardStep; label: string }[] = [
  { key: 'goal', label: 'Ziel definieren' },
  { key: 'offer_audience', label: 'Angebot & Zielgruppe' },
  { key: 'budget', label: 'Plattformen & Budget' },
  { key: 'strategy_creatives', label: 'Strategie & Creatives' },
  { key: 'lead_process', label: 'Leadprozess' },
  { key: 'review', label: 'Prüfen & veröffentlichen' },
];

const PATHS: Record<Platform, ConversionPath[]> = {
  meta: ['meta_instant_form', 'okun_landing_page', 'external_website', 'okun_form'],
  google: ['google_lead_form', 'okun_landing_page', 'external_website', 'okun_form'],
};

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

/**
 * Gebündelte Autosave-Änderungen zusammenführen: Teilobjekte (Zielgruppe, Leadprozess) und Conversion-Wege
 * je Plattform werden zusammengeführt statt überschrieben – sonst ginge bei schneller Eingabe in mehreren
 * Feldern ein Teil der Angaben verloren.
 */
export function mergePatch(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    const before = out[k];
    if ((k === 'audience' || k === 'leadProcess') && before && typeof before === 'object' && v && typeof v === 'object') {
      out[k] = { ...(before as object), ...(v as object) };
    } else if (k === 'conversionPaths' && Array.isArray(before) && Array.isArray(v)) {
      const byPlatform = new Map<string, unknown>();
      for (const e of [...before, ...v] as { platform: string }[]) byPlatform.set(e.platform, e);
      out[k] = [...byPlatform.values()];
    } else out[k] = v;
  }
  return out;
}

export default function CampaignSetupPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['campaign', id], queryFn: () => apiGet<CampaignDetail>(`/api/campaigns/${id}`) });
  const [step, setStep] = useState<WizardStep>('goal');
  const [save, setSave] = useState<SaveState>('idle');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const [queued, setQueued] = useState(false);
  useUnsavedChanges(`campaign-${id}`, save === 'saving' || queued);

  const c = q.data?.campaign;

  /** Patch sammeln und gebündelt speichern (Autosave, E08). */
  const patch = (p: Record<string, unknown>, immediate = false) => {
    pending.current = mergePatch(pending.current, p);
    setQueued(true);
    if (timer.current) clearTimeout(timer.current);
    const run = async () => {
      const body = pending.current;
      pending.current = {};
      setQueued(false);
      if (!Object.keys(body).length || !c) return;
      setSave('saving');
      try {
        const current = qc.getQueryData<CampaignDetail>(['campaign', id]);
        await runAction('campaign.updateDraft', { campaignId: id, expectedRevision: current?.campaign.revision, ...body });
        await qc.invalidateQueries({ queryKey: ['campaign', id] });
        setSave('saved');
        setSaveMsg(null);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'conflict') {
          setSave('conflict');
          setSaveMsg(err.message);
        } else {
          setSave('error');
          setSaveMsg(errorMessage(err));
        }
      }
    };
    // Speichervorgänge nacheinander ausführen: jeder nutzt die Revision nach dem vorherigen (keine Scheinkonflikte).
    const enqueue = () => {
      chain.current = chain.current.then(run, run);
    };
    if (immediate) enqueue();
    else timer.current = setTimeout(enqueue, 700);
  };

  // Beim Verlassen der Seite noch ausstehende Änderungen sofort speichern (keine verlorenen Eingaben).
  const flushOnLeave = useRef<() => void>(() => undefined);
  flushOnLeave.current = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const body = pending.current;
    pending.current = {};
    if (!Object.keys(body).length) return;
    const current = qc.getQueryData<CampaignDetail>(['campaign', id]);
    void chain.current
      .then(() => runAction('campaign.updateDraft', { campaignId: id, expectedRevision: qc.getQueryData<CampaignDetail>(['campaign', id])?.campaign.revision ?? current?.campaign.revision, ...body }))
      .then(() => qc.invalidateQueries({ queryKey: ['campaign', id] }))
      .catch(() => undefined);
  };
  useEffect(() => () => flushOnLeave.current(), []);

  const openAi = async () => {
    const convId = await startConversation({ contextType: 'campaign_creation', contextId: id, message: '' });
    navigate(`/ai/${convId}`);
  };

  if (q.isLoading) return <div className="page"><Skeleton height={420} /></div>;
  if (q.isError || !q.data || !c) return <div className="page"><ErrorState message="Der Kampagnenentwurf konnte nicht geladen werden." onRetry={() => void q.refetch()} /></div>;
  if (c.status !== 'draft') {
    return (
      <div className="page">
        <Notice tone="info">Diese Kampagne ist bereits gestartet. Änderungen erfolgen im Kampagnen-Workspace.</Notice>
        <Link className="btn btn--primary" to={`/campaigns/${c.id}`} style={{ marginTop: 12 }}>
          Zum Workspace
        </Link>
      </div>
    );
  }
  const states = q.data.evaluation.steps;
  const idx = STEPS.findIndex((s) => s.key === step);

  return (
    <div className="page">
      <div className="row row--between" style={{ margin: '8px 0 12px' }}>
        <Link to="/campaigns" className="btn btn--ghost">
          <ArrowLeft size={18} aria-hidden /> Alle Kampagnen
        </Link>
        <div className="row">
          <SaveIndicator state={save} message={saveMsg} onReload={() => { setSave('idle'); void q.refetch(); }} />
          <Button icon={<Sparkles size={16} />} variant="outline" onClick={() => void openAi()}>
            Mit Growth AI weiterarbeiten
          </Button>
          <Link to="/campaigns" className="btn btn--ghost" aria-label="Schließen – der Entwurf bleibt gespeichert">
            Schließen <X size={18} aria-hidden />
          </Link>
        </div>
      </div>

      <div className="wizard">
        <Card>
          <label className="field__label" htmlFor="campaign-name">
            Kampagnenname
          </label>
          <Input id="campaign-name" defaultValue={c.name} maxLength={120} onChange={(e) => e.target.value.trim().length >= 2 && patch({ name: e.target.value.trim() })} />
          <p className="muted small" style={{ margin: '14px 0 8px' }}>
            Fortschritt {q.data.evaluation.progressPercent} % · aus gespeicherten Angaben berechnet
          </p>
          <nav className="stepper" aria-label="Schritte">
            {STEPS.map((s, i) => (
              <button key={s.key} type="button" className="stepper__item" data-state={states[s.key]} aria-current={step === s.key ? 'step' : undefined} onClick={() => setStep(s.key)}>
                <span className="stepper__num">{states[s.key] === 'complete' ? <CheckCircle2 size={16} aria-hidden /> : i + 1}</span>
                <span style={{ flex: 1 }}>{s.label}</span>
                <span className="sr-only">{STATE_LABEL[states[s.key]]}</span>
                {states[s.key] === 'review_required' ? <CircleAlert size={16} color="var(--warning)" aria-hidden /> : null}
              </button>
            ))}
          </nav>
        </Card>

        <Card glow>
          <p className="eyebrow" style={{ fontSize: 12 }}>
            Schritt {idx + 1} von {STEPS.length}
          </p>
          {step === 'goal' ? <GoalStep c={c} patch={patch} /> : null}
          {step === 'offer_audience' ? <OfferAudienceStep d={q.data} patch={patch} /> : null}
          {step === 'budget' ? <BudgetStep c={c} patch={patch} /> : null}
          {step === 'strategy_creatives' ? <StrategyStep d={q.data} /> : null}
          {step === 'lead_process' ? <LeadProcessStep d={q.data} patch={patch} /> : null}
          {step === 'review' ? <ReviewStep d={q.data} onJump={setStep} /> : null}
          <IssuesFor d={q.data} step={step} />
          <div className="row row--between" style={{ marginTop: 24 }}>
            <Button icon={<ArrowLeft size={18} />} disabled={idx === 0} onClick={() => setStep(STEPS[idx - 1]!.key)}>
              Zurück
            </Button>
            {idx < STEPS.length - 1 ? (
              <Button variant="primary" onClick={() => { patch({}, true); setStep(STEPS[idx + 1]!.key); }}>
                Weiter <ArrowRight size={18} aria-hidden />
              </Button>
            ) : null}
          </div>
        </Card>
      </div>
    </div>
  );
}

const STATE_LABEL: Record<StepState, string> = { open: 'offen', in_progress: 'in Arbeit', complete: 'vollständig', review_required: 'Prüfung erforderlich' };

function SaveIndicator({ state, message, onReload }: { state: SaveState; message: string | null; onReload: () => void }) {
  if (state === 'saving') return <span className="save-status" role="status"><span className="spinner" aria-hidden /> Speichert …</span>;
  if (state === 'saved') return <span className="save-status" role="status"><Cloud size={16} aria-hidden /> Gespeichert</span>;
  if (state === 'conflict')
    return (
      <span className="save-status" role="alert" style={{ color: 'var(--warning)' }}>
        <CloudOff size={16} aria-hidden /> {message} <button type="button" className="btn btn--sm" onClick={onReload}>Aktuelle Fassung laden</button>
      </span>
    );
  if (state === 'error') return <span className="save-status" role="alert" style={{ color: '#f87171' }}><CloudOff size={16} aria-hidden /> Nicht gespeichert: {message}</span>;
  return <span className="save-status">Änderungen werden automatisch gespeichert</span>;
}

function IssuesFor({ d, step }: { d: CampaignDetail; step: WizardStep }) {
  const list = step === 'review' ? [] : d.evaluation.issues.filter((i) => i.step === step);
  if (!list.length) return null;
  return (
    <div className="stack" style={{ gap: 6, marginTop: 16 }}>
      {list.map((i) => (
        <Notice key={i.message} tone={i.severity === 'blocker' ? 'warning' : 'info'}>
          {i.message}
        </Notice>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ E02 Ziel

function GoalStep({ c, patch }: { c: CampaignDetail['campaign']; patch: (p: Record<string, unknown>, immediate?: boolean) => void }) {
  const [goal, setGoal] = useState<CampaignGoal | null>(c.goalType);
  return (
    <div className="stack">
      <h2>Was möchtest du erreichen?</h2>
      <p className="muted">Wir entwickeln die passende Kampagne für dein Ziel.</p>
      <div className="stack" role="radiogroup" aria-label="Kampagnenziel" style={{ gap: 10 }}>
        {(['leads', 'appointments', 'sales', 'awareness'] as const).map((g) => (
          <button key={g} type="button" role="radio" aria-checked={goal === g} className="choice" onClick={() => { setGoal(g); patch({ goalType: g }, true); }}>
            <span style={{ flex: 1 }}>
              <span className="choice__title">{CAMPAIGN_GOAL_LABEL[g]}</span>
              <span className="choice__text" style={{ display: 'block' }}>{CAMPAIGN_GOAL_HINT[g]}</span>
            </span>
            <span aria-hidden>{goal === g ? '●' : '○'}</span>
          </button>
        ))}
      </div>
      <details>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Optional: messbarer Zielwert</summary>
        <div className="grid grid--3" style={{ marginTop: 12 }}>
          <Field label="Zielwert" hint="z. B. 40 Leads">{(p) => <Input {...p} type="number" min={1} defaultValue={c.goalTargetValue ?? ''} onChange={(e) => patch({ goalTargetValue: e.target.value ? Number(e.target.value) : null })} />}</Field>
          <Field label="Zeitraum von">{(p) => <Input {...p} type="date" defaultValue={c.goalPeriodStart ?? ''} onChange={(e) => patch({ goalPeriodStart: e.target.value || null })} />}</Field>
          <Field label="bis">{(p) => <Input {...p} type="date" defaultValue={c.goalPeriodEnd ?? ''} onChange={(e) => patch({ goalPeriodEnd: e.target.value || null })} />}</Field>
        </div>
        {goal === 'awareness' ? <p className="muted small">Bekanntheit wird über Reichweite gemessen; Lead-basierte Zielwerte sind dafür nicht geeignet.</p> : null}
      </details>
    </div>
  );
}

// ------------------------------------------------------------------ E03/E04 Angebot & Zielgruppe

function TagField({ label, values, onChange, hint }: { label: string; values: string[]; onChange: (v: string[]) => void; hint?: string }) {
  const [text, setText] = useState(values.join(', '));
  return (
    <Field label={label} hint={hint ?? 'Mehrere Angaben mit Komma trennen'}>
      {(p) => (
        <Input
          {...p}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean));
          }}
        />
      )}
    </Field>
  );
}

function OfferAudienceStep({ d, patch }: { d: CampaignDetail; patch: (p: Record<string, unknown>, immediate?: boolean) => void }) {
  const qc = useQueryClient();
  const offersQ = useQuery({ queryKey: ['offers'], queryFn: () => apiGet<{ id: string; name: string; status: string; description: string; priceText: string }[]>('/api/offers') });
  const [creating, setCreating] = useState(false);
  const [newOffer, setNewOffer] = useState({ name: '', description: '', priceText: '' });
  const createOffer = useActionMutation<typeof newOffer & { activate: boolean }, { id: string }>('offer.create', {
    invalidate: [['offers']],
    onSuccess: (r) => {
      patch({ offerId: r.data.id }, true);
      setCreating(false);
      void qc.invalidateQueries({ queryKey: ['campaign', d.campaign.id] });
    },
  });
  const a = d.campaign.audience ?? { regions: [], industries: [], decisionMakers: [], companySizes: [], problems: [], motives: [], notes: '' };
  return (
    <div className="stack">
      <h2>Angebot & Zielgruppe</h2>
      <h3 style={{ fontSize: 17 }}>Welches Angebot bewirbst du?</h3>
      {offersQ.isLoading ? <Skeleton height={60} /> : null}
      <div className="stack" role="radiogroup" aria-label="Angebot" style={{ gap: 8 }}>
        {(offersQ.data ?? []).map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={d.campaign.offerId === o.id} className="choice" onClick={() => patch({ offerId: o.id }, true)}>
            <span style={{ flex: 1 }}>
              <span className="choice__title">{o.name}</span>
              <span className="choice__text" style={{ display: 'block' }}>{o.description.slice(0, 140) || 'Ohne Beschreibung'}</span>
            </span>
            {o.status === 'draft' ? <Badge tone="warning">Entwurf – bitte bestätigen</Badge> : <Badge tone="success">Aktiv</Badge>}
          </button>
        ))}
      </div>
      {d.offer?.status === 'draft' ? (
        <Notice tone="warning">
          Das gewählte Angebot ist ein unbestätigter Entwurf (z. B. aus dem Gespräch mit Growth AI). Prüfe und aktiviere es im <Link to="/settings/company/offers">Unternehmensprofil</Link>.
        </Notice>
      ) : null}
      {creating ? (
        <Card style={{ background: 'var(--surface-2)' }}>
          <div className="stack">
            <Field label="Name des Angebots">{(p) => <Input {...p} value={newOffer.name} onChange={(e) => setNewOffer({ ...newOffer, name: e.target.value })} />}</Field>
            <Field label="Beschreibung">{(p) => <Textarea {...p} value={newOffer.description} onChange={(e) => setNewOffer({ ...newOffer, description: e.target.value })} />}</Field>
            <Field label="Preis / Konditionen" hint="Nur tatsächliche Preise angeben – leer lassen, wenn nicht kommuniziert.">{(p) => <Input {...p} value={newOffer.priceText} onChange={(e) => setNewOffer({ ...newOffer, priceText: e.target.value })} />}</Field>
            <div className="row">
              <Button variant="primary" loading={createOffer.isPending} disabled={newOffer.name.trim().length < 2} onClick={() => createOffer.mutate({ ...newOffer, activate: true })}>
                Angebot speichern und übernehmen
              </Button>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                Abbrechen
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <div>
          <Button onClick={() => setCreating(true)}>Neues Angebot erfassen</Button>
        </div>
      )}

      <h3 style={{ fontSize: 17, marginTop: 8 }}>Wen möchtest du erreichen?</h3>
      <p className="muted small">Wunschzielgruppe – die technisch verfügbaren Targeting-Optionen je Plattform werden separat abgeleitet.</p>
      <div className="grid grid--2">
        <TagField label="Entscheider / Rollen" values={a.decisionMakers} onChange={(v) => patch({ audience: { decisionMakers: v } })} />
        <TagField label="Branchen" values={a.industries} onChange={(v) => patch({ audience: { industries: v } })} />
        <TagField label="Unternehmensgröße" values={a.companySizes} onChange={(v) => patch({ audience: { companySizes: v } })} hint="z. B. 11–50 Mitarbeitende" />
        <TagField label="Region" values={a.regions} onChange={(v) => patch({ audience: { regions: v } })} />
        <TagField label="Probleme" values={a.problems} onChange={(v) => patch({ audience: { problems: v } })} />
        <TagField label="Kaufmotive" values={a.motives} onChange={(v) => patch({ audience: { motives: v } })} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ E05–E07 Plattformen, Budget, Laufzeit

function BudgetStep({ c, patch }: { c: CampaignDetail['campaign']; patch: (p: Record<string, unknown>, immediate?: boolean) => void }) {
  const [platforms, setPlatforms] = useState<Platform[]>(c.platforms);
  const [budgetType, setBudgetType] = useState<'daily' | 'total'>(c.budgetType ?? 'daily');
  const [amount, setAmount] = useState(c.budgetAmountCents ? String(c.budgetAmountCents / 100) : '');
  const [split, setSplit] = useState<Partial<Record<Platform, string>>>(Object.fromEntries(Object.entries(c.budgetSplit).map(([k, v]) => [k, String((v ?? 0) / 100)])));
  const [start, setStart] = useState(c.startDate ?? '');
  const [end, setEnd] = useState(c.endDate ?? '');
  const [limit, setLimit] = useState(c.hardSpendLimitCents ? String(c.hardSpendLimitCents / 100) : '');
  const cents = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);

  const pushBudget = (over: Partial<{ amount: string; split: typeof split; start: string; end: string; limit: string; budgetType: 'daily' | 'total' }> = {}) => {
    const a = over.amount ?? amount;
    if (!a || Number.isNaN(cents(a)) || cents(a) <= 0) return;
    const sp = over.split ?? split;
    const splitCents = platforms.length > 1 && platforms.every((p) => sp[p]) ? Object.fromEntries(platforms.map((p) => [p, cents(sp[p]!)])) : undefined;
    const l = over.limit ?? limit;
    patch({ budget: { budgetType: over.budgetType ?? budgetType, amountCents: cents(a), split: splitCents, startDate: (over.start ?? start) || null, endDate: (over.end ?? end) || null, hardSpendLimitCents: l ? cents(l) : null } });
  };

  const togglePlatform = (p: Platform) => {
    const next = platforms.includes(p) ? platforms.filter((x) => x !== p) : [...platforms, p];
    setPlatforms(next);
    patch({ platforms: next }, true);
  };

  return (
    <div className="stack">
      <h2>Wo möchtest du werben?</h2>
      <div className="grid grid--2">
        {(['meta', 'google'] as const).map((p) => (
          <div key={p} className="choice" style={{ cursor: 'default' }}>
            <span style={{ flex: 1 }}>
              <span className="choice__title">{p === 'meta' ? 'Meta Ads' : 'Google Ads'}</span>
              <span className="choice__text" style={{ display: 'block' }}>{p === 'meta' ? 'Facebook und Instagram' : 'Suchanzeigen (weitere geeignete Typen nach Kontoprüfung)'}</span>
              <span className="small" style={{ display: 'block', marginTop: 4, color: 'var(--warning)' }}>Werbekonto nicht verbunden – Entwurf möglich, Veröffentlichung gesperrt</span>
            </span>
            <Toggle checked={platforms.includes(p)} onChange={() => togglePlatform(p)} label={`${p === 'meta' ? 'Meta Ads' : 'Google Ads'} verwenden`} />
          </div>
        ))}
      </div>
      <Link to="/settings/integrations" className="small">Werbekonten im Integrationscenter verbinden</Link>

      <h3 style={{ fontSize: 17 }}>Budget und Laufzeit</h3>
      <div className="grid grid--3">
        <Field label="Budgetart">
          {(p) => (
            <select {...p} className="select" value={budgetType} onChange={(e) => { const v = e.target.value as 'daily' | 'total'; setBudgetType(v); pushBudget({ budgetType: v }); }}>
              <option value="daily">Tagesbudget</option>
              <option value="total">Gesamtbudget</option>
            </select>
          )}
        </Field>
        <Field label={budgetType === 'daily' ? 'Geplantes Tagesbudget (€)' : 'Gesamtbudget (€)'}>{(p) => <Input {...p} inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); pushBudget({ amount: e.target.value }); }} />}</Field>
        <Field label="Harte Ausgabengrenze (€, optional)" hint="Interne Obergrenze – darüber wird nichts ohne neue Freigabe ausgegeben.">{(p) => <Input {...p} inputMode="decimal" value={limit} onChange={(e) => { setLimit(e.target.value); pushBudget({ limit: e.target.value }); }} />}</Field>
        <Field label="Start">{(p) => <Input {...p} type="date" value={start} onChange={(e) => { setStart(e.target.value); pushBudget({ start: e.target.value }); }} />}</Field>
        <Field label="Ende (optional)">{(p) => <Input {...p} type="date" value={end} onChange={(e) => { setEnd(e.target.value); pushBudget({ end: e.target.value }); }} />}</Field>
      </div>
      {platforms.length > 1 ? (
        <>
          <h3 style={{ fontSize: 15 }}>Verteilung je Plattform (€)</h3>
          <div className="grid grid--2">
            {platforms.map((p) => (
              <Field key={p} label={p === 'meta' ? 'Meta' : 'Google'}>{(fp) => <Input {...fp} inputMode="decimal" value={split[p] ?? ''} onChange={(e) => { const s = { ...split, [p]: e.target.value }; setSplit(s); pushBudget({ split: s }); }} />}</Field>
            ))}
          </div>
          <p className="muted small">Ohne Angabe wird das Budget gleichmäßig verteilt. Die Summe muss dem Gesamtbudget entsprechen.</p>
        </>
      ) : null}
      <Notice tone="info">
        Werbebudget wird direkt von der jeweiligen Plattform abgerechnet und ist getrennt von der OKUN-Softwaregebühr (199 € / Monat oder 50 € je abrechenbarem Lead). Plattformen können das Tagesbudget an einzelnen Tagen überschreiten; die harte Grenze gilt für automatische Änderungen durch OKUN.
      </Notice>
      {amount && budgetType === 'daily' ? <p className="small">Geplantes Tagesbudget: <strong>{formatCurrencyCents(cents(amount))}</strong></p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ E09–E12 Strategie & Creatives

function StrategyStep({ d }: { d: CampaignDetail }) {
  const gen = useActionMutation('campaign.generateStrategy', { invalidate: [['campaign', d.campaign.id]] });
  const accept = useActionMutation('campaign.acceptStrategy', { invalidate: [['campaign', d.campaign.id]] });
  const latest = d.strategies[0];
  return (
    <div className="stack">
      <h2>Deine Kampagnenstrategie</h2>
      <p className="muted">Growth AI kombiniert Ziel, Angebot, Zielgruppe, Budget und Markenprofil. Änderungen werden versioniert.</p>
      <div className="row">
        <Button variant="primary" icon={<Sparkles size={16} />} loading={gen.isPending} onClick={() => gen.mutate({ campaignId: d.campaign.id })}>
          {latest ? 'Neue Strategie-Version erstellen' : 'Strategie erstellen'}
        </Button>
        {latest ? (
          <Link className="btn" to={`/campaigns/${d.campaign.id}/strategy`}>
            Strategie bearbeiten
          </Link>
        ) : null}
      </div>
      {latest ? <StrategyView s={latest} onAccept={latest.status !== 'accepted' ? () => accept.mutate({ campaignId: d.campaign.id, strategyId: latest.id }) : undefined} accepting={accept.isPending} /> : null}
      <h3 style={{ fontSize: 17, marginTop: 8 }}>Creatives</h3>
      <p className="muted">Motive, Werbetexte und Formate entstehen im Creative Studio dieser Kampagne; ausgewählte Creatives werden zu Anzeigenentwürfen.</p>
      <div>
        <Link className="btn" to={`/campaigns/${d.campaign.id}/creatives`}>
          Creative Studio öffnen
        </Link>
      </div>
    </div>
  );
}

export function StrategyView({ s, onAccept, accepting, campaignId }: { s: CampaignDetail['strategies'][number]; onAccept?: () => void; accepting?: boolean; campaignId?: string }) {
  const content = s.content;
  const ideas = content.creativeIdeas ?? [];
  return (
    <Card style={{ background: 'var(--surface-2)' }}>
      <div className="row row--between">
        <strong>
          Version {s.version} · {s.source === 'ai' ? 'von Growth AI vorbereitet' : 'manuell bearbeitet'}
        </strong>
        <div className="row">
          {s.aiModel === 'okun-testmodus' ? <SandboxBadge label="Testmodus-Entwurf" /> : null}
          <Badge tone={s.status === 'accepted' ? 'success' : 'neutral'}>{s.status === 'accepted' ? 'Übernommen' : s.status === 'superseded' ? 'Ersetzt' : 'Entwurf'}</Badge>
        </div>
      </div>
      <dl className="stack" style={{ marginTop: 12, gap: 10 }}>
        <div>
          <dt className="muted small">Positionierung</dt>
          <dd style={{ margin: 0 }}>{content.positioning}</dd>
        </div>
        <div>
          <dt className="muted small">Werbebotschaften</dt>
          <dd style={{ margin: 0 }}>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {content.messages.map((m) => (
                <li key={m.headline}>
                  <strong>{m.angle}:</strong> {m.headline}
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt className="muted small">Creative-Ideen</dt>
          <dd style={{ margin: 0 }}>
            {ideas.length ? (
              <div className="idea-grid">
                {ideas.map((idea, i) => (
                  <CreativeIdeaCard key={`${idea.title}-${i}`} idea={idea} link={campaignId ? `/campaigns/${campaignId}/creatives?studio=generate&idea=${i}&strategy=${s.id}` : undefined} />
                ))}
              </div>
            ) : (
              <span className="muted small">Diese Version enthält noch keine Creative-Ideen. Eine neue Strategie-Version mit Growth AI ergänzt Motiv, Headline und Aufbau je Idee.</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="muted small">Lead-Angebot</dt>
          <dd style={{ margin: 0 }}>{content.leadOffer}</dd>
        </div>
        <div>
          <dt className="muted small">Testplan</dt>
          <dd style={{ margin: 0 }}>{content.testPlan.map((t) => `${t.hypothesis} (${t.variants} Varianten, KPI: ${t.kpi})`).join(' · ') || '–'}</dd>
        </div>
        <div>
          <dt className="muted small">Annahmen</dt>
          <dd style={{ margin: 0 }}>{content.assumptions.join(' · ') || '–'}</dd>
        </div>
      </dl>
      {onAccept ? (
        <div style={{ marginTop: 12 }}>
          <Button variant="primary" loading={accepting} onClick={onAccept}>
            Strategie übernehmen
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

/** Eine Creative-Idee kompakt: Motiv, Texte im Bild, Aufbau; optional Sprung ins Creative Studio */
export function CreativeIdeaCard({ idea, link, action }: { idea: CreativeIdea; link?: string; action?: ReactNode }) {
  return (
    <article className="idea-card">
      <header className="row row--between" style={{ gap: 8, alignItems: 'flex-start' }}>
        <strong>{idea.title || idea.angle}</strong>
        {idea.formats.length ? <span className="muted small">{idea.formats.join(' · ')}</span> : null}
      </header>
      {idea.angle && idea.title ? <span className="muted small">{idea.angle}</span> : null}
      <dl className="idea-card__dl small">
        <dt>Motiv</dt>
        <dd>{idea.visual || '–'}</dd>
        <dt>Headline</dt>
        <dd>„{idea.headline}“</dd>
        {idea.subline ? (
          <>
            <dt>Unterzeile</dt>
            <dd>„{idea.subline}“</dd>
          </>
        ) : null}
        {idea.cta ? (
          <>
            <dt>Button</dt>
            <dd>„{idea.cta}“</dd>
          </>
        ) : null}
        <dt>Aufbau</dt>
        <dd>{idea.layout || '–'}</dd>
      </dl>
      {link ? (
        <Link className="btn btn--sm btn--outline" to={link}>
          <Sparkles size={14} aria-hidden /> Im Creative Studio umsetzen
        </Link>
      ) : null}
      {action}
    </article>
  );
}

// ------------------------------------------------------------------ E13–E16 Leadprozess

function LeadProcessStep({ d, patch }: { d: CampaignDetail; patch: (p: Record<string, unknown>, immediate?: boolean) => void }) {
  const c = d.campaign;
  const [mode, setMode] = useState<AutomationMode>(c.automationMode);
  if (!c.platforms.length) return <Notice tone="warning">Wähle zuerst mindestens eine Plattform im Schritt „Plattformen & Budget“.</Notice>;
  return (
    <div className="stack">
      <h2>Was passiert mit neuen Leads?</h2>
      {c.platforms.map((p) => {
        const cp = c.conversionPaths[p];
        return (
          <fieldset key={p} className="card" style={{ background: 'var(--surface-2)' }}>
            <legend style={{ fontWeight: 700, padding: '0 6px' }}>Conversion-Weg {p === 'meta' ? 'Meta' : 'Google'}</legend>
            {cp?.recommended ? (
              <p className="small" style={{ marginBottom: 8 }}>
                <Sparkles size={14} color="var(--brand)" aria-hidden /> Empfehlung: <strong>{CONVERSION_PATH_LABEL[cp.recommended]}</strong>
                {cp.reason ? ` – ${cp.reason}` : ''}
              </p>
            ) : null}
            <div className="stack" role="radiogroup" style={{ gap: 8 }}>
              {PATHS[p].map((path) => (
                <button key={path} type="button" role="radio" aria-checked={cp?.path === path} className="choice" onClick={() => patch({ conversionPaths: [{ platform: p, path, url: cp?.url ?? null }] }, true)}>
                  <span style={{ flex: 1 }}>
                    <span className="choice__title">{CONVERSION_PATH_LABEL[path]}</span>
                  </span>
                  {cp?.recommended === path ? <Badge tone="orange">Empfohlen</Badge> : null}
                </button>
              ))}
            </div>
            {cp?.path === 'external_website' ? (
              <div style={{ marginTop: 10 }}>
                <Field label="Ziel-URL der bestehenden Website" hint="Mobil nutzbar und mit geprüftem Tracking.">
                  {(fp) => <Input {...fp} type="url" defaultValue={cp.url ?? ''} onBlur={(e) => e.target.value && patch({ conversionPaths: [{ platform: p, path: 'external_website', url: e.target.value }] }, true)} />}
                </Field>
              </div>
            ) : null}
            {p === 'google' && cp?.path === 'google_lead_form' ? <p className="muted small" style={{ marginTop: 8 }}>Google-Leadformulare sind je Konto und Kampagnentyp verfügbar (insbesondere Search/Performance Max) – die Verfügbarkeit wird bei der Startprüfung geprüft.</p> : null}
          </fieldset>
        );
      })}
      <div className="card" style={{ background: 'var(--surface-2)' }}>
        <h3 style={{ fontSize: 16 }}>CRM & Qualifizierung</h3>
        <p className="muted small">Leads landen zentral im OKUN Lead Center. Ein externes CRM kann optional verbunden werden.</p>
        <div className="row" style={{ marginTop: 8 }}>
          <Toggle checked={c.leadProcess.setterEnabled} onChange={(v) => patch({ leadProcess: { setterEnabled: v } }, true)} label="KI-WhatsApp-Setter verwenden" />
          <span>KI-WhatsApp-Setter (optional) – nur mit Einwilligung und genehmigten Vorlagen</span>
        </div>
        <label className="check" style={{ marginTop: 12 }}>
          <input type="checkbox" checked={c.leadProcess.consentChecked} onChange={(e) => patch({ leadProcess: { consentChecked: e.target.checked } }, true)} />
          <span>Datenschutzhinweis und erforderliche Einwilligungen (inkl. separatem WhatsApp-Opt-in) sind für alle Erfassungswege geprüft.</span>
        </label>
      </div>
      <div className="card" style={{ background: 'var(--surface-2)' }}>
        <h3 style={{ fontSize: 16 }}>Wie viel Verantwortung übernimmt deine KI?</h3>
        <div className="grid grid--3" style={{ marginTop: 8 }} role="radiogroup" aria-label="Automatisierungsmodus">
          {(['manual', 'copilot', 'autopilot'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className="choice" onClick={() => { setMode(m); patch({ automationMode: m }, true); }}>
              <span>
                <span className="choice__title">{AUTOMATION_MODE_LABEL[m]}</span>
                <span className="choice__text" style={{ display: 'block' }}>{AUTOMATION_MODE_HINT[m]}</span>
              </span>
            </button>
          ))}
        </div>
        {mode === 'autopilot' ? <p className="small" style={{ marginTop: 8, color: 'var(--warning)' }}>Der Autopilot handelt erst, wenn du im Bereich „Automatisierung“ der Kampagne Regeln, Budget- und Aktionsgrenzen ausdrücklich bestätigt hast.</p> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ E17–E20 Prüfen

function ReviewStep({ d, onJump }: { d: CampaignDetail; onJump: (s: WizardStep) => void }) {
  const c = d.campaign;
  const blockers = d.evaluation.issues.filter((i) => i.severity === 'blocker');
  const warnings = d.evaluation.issues.filter((i) => i.severity === 'warning');
  const rows = useMemo(
    () => [
      { step: 'goal' as const, label: 'Ziel', value: c.goalType ? CAMPAIGN_GOAL_LABEL[c.goalType] : '–' },
      { step: 'offer_audience' as const, label: 'Angebot & Zielgruppe', value: `${d.offer?.name ?? 'kein Angebot'} · ${c.audience?.decisionMakers.join(', ') || 'Zielgruppe offen'}` },
      { step: 'budget' as const, label: 'Plattformen & Budget', value: `${c.platforms.map((p) => (p === 'meta' ? 'Meta' : 'Google')).join(' + ') || '–'} · ${c.budgetAmountCents ? `${formatCurrencyCents(c.budgetAmountCents)} ${c.budgetType === 'daily' ? 'pro Tag' : 'gesamt'}` : 'Budget offen'}` },
      { step: 'strategy_creatives' as const, label: 'Strategie & Creatives', value: d.strategies.find((s) => s.status === 'accepted') ? `Strategie v${d.strategies.find((s) => s.status === 'accepted')!.version} übernommen` : 'Strategie offen' },
      { step: 'lead_process' as const, label: 'Leadprozess & Automatisierung', value: `${c.platforms.map((p) => (c.conversionPaths[p]?.path ? CONVERSION_PATH_LABEL[c.conversionPaths[p]!.path] : 'offen')).join(' / ') || '–'} · ${AUTOMATION_MODE_LABEL[c.automationMode]}` },
    ],
    [c, d],
  );
  return (
    <div className="stack">
      <h2>{blockers.length ? 'Fast geschafft – noch offene Punkte' : 'Deine Kampagne ist vorbereitet.'}</h2>
      <p className="muted">Noch nicht live. Veröffentlicht wird erst nach ausdrücklicher Freigabe mit Plattformvorschau und Kostenübersicht.</p>
      <div className="stack" style={{ gap: 8 }}>
        {rows.map((r) => (
          <button key={r.step} type="button" className="choice" onClick={() => onJump(r.step)}>
            <span style={{ flex: 1 }}>
              <span className="choice__title">{r.label}</span>
              <span className="choice__text" style={{ display: 'block' }}>{r.value}</span>
            </span>
            <span className="small">Bearbeiten</span>
          </button>
        ))}
      </div>
      <Notice tone="info">Softwarekosten laut gewähltem Tarif werden getrennt vom Werbebudget abgerechnet.</Notice>
      {blockers.length ? (
        <Notice tone="warning" title={`Startprüfung: ${blockers.length} blockierende Punkte`}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {blockers.map((b) => (
              <li key={b.message}>{b.message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {warnings.length ? (
        <Notice tone="info" title="Hinweise">
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {warnings.map((b) => (
              <li key={b.message}>{b.message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <div className="row">
        <Link className={`btn btn--primary btn--lg ${blockers.length ? 'is-disabled' : ''}`} aria-disabled={blockers.length > 0} to={blockers.length ? '#' : `/campaigns/${c.id}/ads`} onClick={(e) => blockers.length && e.preventDefault()}>
          Kampagne prüfen und freigeben
        </Link>
      </div>
      {blockers.length ? <p className="muted small">Die Freigabe ist möglich, sobald alle blockierenden Punkte behoben sind.</p> : null}
    </div>
  );
}
