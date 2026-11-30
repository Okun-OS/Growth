/**
 * Simulation & Training des Setters (WA31, WA32): vollständig isoliert. Es werden keine WhatsApp-
 * Nachrichten gesendet, keine Kalender abgefragt oder gebucht und keine Leads/Gespräche angelegt.
 * Dieselbe KI-Entscheidung und dieselben Schutzregeln wie im echten Betrieb (composeReply/planReply).
 */
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { campaigns, offers, setterConfigs, setterConfigVersions, simulationRuns, tenants, waTemplates, type Tx } from '@okun/db';
import { computeFreeSlots, renderTemplate, SIMULATION_SCENARIOS, type SetterDefinition, type SimulationScenario } from '@okun/shared';
import { defineAction, type ActionContext } from '../actions/framework.js';
import { notFound, precondition } from '../errors.js';
import { searchKnowledge } from './knowledge.js';
import { activeProfile } from './ai-profiles.js';
import { composeReply, planReply, slotListText, toSlotOffers, type ReplyContext, type SlotOffer } from './setter-ai.js';

type Turn = { role: 'lead' | 'setter' | 'system'; text: string; at: string; meta?: Record<string, unknown> };

interface SimState {
  offered: SlotOffer[];
  collected: Record<string, string>;
  phase: string;
  stopped: boolean;
  scriptIndex: number;
  pendingQuestionKey: string | null;
  source: 'draft' | 'published';
  versionNo: number | null;
  lead: { firstName: string; company: string; answers: { key: string; label: string; value: string }[] };
}

const SCENARIO_KEYS = Object.keys(SIMULATION_SCENARIOS) as [SimulationScenario, ...SimulationScenario[]];
const now = () => new Date().toISOString();

async function loadDefinition(tx: Tx, configId: string | undefined, source: 'draft' | 'published') {
  const [cfg] = await tx.select().from(setterConfigs).where(configId ? eq(setterConfigs.id, configId) : isNull(setterConfigs.campaignId));
  if (!cfg) throw notFound('Die Setter-Konfiguration');
  if (source === 'draft') return { cfg, def: cfg.draft, versionNo: null as number | null };
  if (cfg.publishedVersionNo === null) throw precondition('Es gibt noch keine freigegebene Version – teste den Entwurf.');
  const [v] = await tx.select().from(setterConfigVersions).where(and(eq(setterConfigVersions.setterConfigId, cfg.id), eq(setterConfigVersions.versionNo, cfg.publishedVersionNo)));
  return { cfg, def: v!.definition, versionNo: cfg.publishedVersionNo };
}

/** Simulierter Kalender: freie Zeiten nach den Buchungsregeln; Szenario „Termin nicht frei“ → nichts frei. */
function simulatedSlots(def: SetterDefinition, scenario: SimulationScenario): SlotOffer[] {
  if (!def.booking.enabled || scenario === 'no_slot') return [];
  const slots = computeFreeSlots({ busy: [], now: new Date(), durationMinutes: def.booking.durationMinutes, bufferMinutes: def.booking.bufferMinutes, leadTimeHours: def.booking.leadTimeHours, businessHours: def.booking.businessHours, timezone: def.timing.timezone, horizonDays: def.booking.horizonDays ?? 14, max: def.booking.slotsToOffer ?? 3 });
  return toSlotOffers(slots, def.timing.timezone);
}

async function runStep(ctx: ActionContext, def: SetterDefinition, scenario: SimulationScenario, transcript: Turn[], state: SimState, campaignId: string | null, runLabel: string) {
  const [campaign] = campaignId ? await ctx.tx.select({ name: campaigns.name, offerId: campaigns.offerId }).from(campaigns).where(eq(campaigns.id, campaignId)) : [];
  const [offer] = campaign?.offerId ? await ctx.tx.select().from(offers).where(eq(offers.id, campaign.offerId)) : [];
  const [tenant] = await ctx.tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId));
  const lastLead = [...transcript].reverse().find((t) => t.role === 'lead')?.text ?? '';
  const knowledge = await searchKnowledge(ctx.tx, lastLead, { campaignId, limit: 6 });
  const known = { ...Object.fromEntries(state.lead.answers.map((a) => [a.key, a.value])), ...state.collected };
  const answered = def.qualification.questions.filter((q) => known[q.key]?.trim());
  const requiredOk = def.qualification.questions.filter((q) => q.required).every((q) => known[q.key]?.trim());
  const qualified = !def.qualification.questions.length || (requiredOk && answered.length > 0);
  const eligible = def.booking.enabled && (!def.booking.requireQualified || qualified);
  const rctx: ReplyContext = {
    definition: def,
    companyName: tenant?.name ?? '',
    profile: await activeProfile(ctx.tx, 'setter'),
    offer: offer ? { name: offer.name, description: offer.description, priceText: offer.priceText, benefits: offer.benefits, sellingPoints: offer.sellingPoints, conditions: offer.conditions } : null,
    campaignName: campaign?.name ?? null,
    lead: { firstName: state.lead.firstName, company: state.lead.company || null, answers: state.lead.answers, qualificationStatus: qualified ? 'qualified' : 'unknown', score: null },
    history: transcript.filter((t) => t.role !== 'system').map((t) => ({ role: t.role === 'lead' ? ('lead' as const) : ('setter' as const), text: t.text, at: t.at })),
    knowledge: knowledge.map((k) => ({ title: k.title, content: k.content, source: k.sourceUrl ?? k.sourceType })),
    booking: { enabled: def.booking.enabled, eligible, available: eligible ? simulatedSlots(def, scenario) : [], offered: state.offered, timezone: def.timing.timezone },
    phase: state.phase,
    collected: state.collected,
    pendingQuestionKey: state.pendingQuestionKey,
    now: now(),
  };
  const { decision, isSandbox, model } = await composeReply(ctx.deps, { tenantId: ctx.tenantId, campaignId, actionName: runLabel }, rctx);
  const plan = planReply(rctx, decision);
  state.collected = { ...state.collected, ...plan.extracted };
  state.phase = plan.phase;
  state.pendingQuestionKey = plan.askedKey;
  const meta = { intent: decision.intent, phase: plan.phase, isSandbox, model, extracted: plan.extracted };
  switch (plan.kind) {
    case 'opt_out':
      transcript.push({ role: 'system', text: 'Opt-out erkannt: Kontaktstopp, keine weiteren Nachrichten (im Echtbetrieb: Widerruf und Sperrliste).', at: now(), meta });
      state.stopped = true;
      break;
    case 'handover':
      if (plan.text) transcript.push({ role: 'setter', text: plan.text, at: now(), meta: { ...meta, purpose: 'handover' } });
      transcript.push({ role: 'system', text: `Übergabe an einen Menschen – KI pausiert: ${plan.handoverReason ?? ''}${plan.claimIssues.length ? ` (${plan.claimIssues.join('; ')})` : ''}`, at: now(), meta: { ...meta, draft: plan.draft } });
      state.stopped = true;
      break;
    case 'book': {
      if (scenario === 'no_slot' || !plan.bookSlot) {
        const alternatives = rctx.booking.available.filter((s) => s.id !== plan.bookSlot?.id);
        transcript.push({ role: 'system', text: 'Simulierter Kalenderkonflikt: Der Termin ist inzwischen belegt.', at: now(), meta });
        if (alternatives.length) {
          state.offered = alternatives;
          transcript.push({ role: 'setter', text: `Dieser Termin ist leider gerade vergeben worden. Diese Alternativen sind frei:\n${slotListText(def, alternatives)}`, at: now(), meta });
        } else {
          transcript.push({ role: 'system', text: 'Kein Alternativtermin frei – Übergabe an einen Menschen.', at: now(), meta });
          state.stopped = true;
        }
        break;
      }
      transcript.push({ role: 'system', text: `Simulierte Buchung: ${plan.bookSlot.label} – kein echter Kalendereintrag.`, at: now(), meta: { ...meta, booked: plan.bookSlot } });
      transcript.push({ role: 'setter', text: `${def.identity.address === 'sie' ? 'Ihr Termin ist bestätigt' : 'Dein Termin ist bestätigt'}: ${plan.bookSlot.label}. Wir freuen uns auf das Gespräch!`, at: now(), meta: { ...meta, purpose: 'booking_confirmation' } });
      state.offered = [];
      state.stopped = true;
      break;
    }
    case 'none':
      transcript.push({ role: 'system', text: 'Die KI hat keine Antwort erzeugt.', at: now(), meta });
      break;
    default:
      if (plan.offer) state.offered = plan.offer;
      if (plan.text) transcript.push({ role: 'setter', text: plan.text, at: now(), meta });
  }
  return { isSandbox, model, plan };
}

function outcomeOf(transcript: Turn[], state: SimState, isSandbox: boolean) {
  const sys = transcript.filter((t) => t.role === 'system').map((t) => t.text);
  return {
    state,
    turns: transcript.filter((t) => t.role === 'setter').length,
    optOut: sys.some((t) => t.startsWith('Opt-out')),
    handover: sys.find((t) => t.startsWith('Übergabe'))?.replace(/^Übergabe an einen Menschen – KI pausiert: /, '') ?? null,
    booked: sys.find((t) => t.startsWith('Simulierte Buchung'))?.replace(/^Simulierte Buchung: /, '').replace(/ – kein echter Kalendereintrag\.$/, '') ?? null,
    collected: state.collected,
    isSandbox,
    externalActions: 0,
  };
}

const leadInput = z
  .object({
    firstName: z.string().trim().max(60).default('Alex'),
    company: z.string().trim().max(120).default(''),
    answers: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().trim().max(200), value: z.string().trim().max(300) })).max(10).default([]),
  })
  .default({ firstName: 'Alex', company: '', answers: [] });

export const startSimulation = defineAction({
  name: 'setter.simulationStart',
  title: 'Setter-Simulation starten',
  description:
    'Startet einen isolierten Testdialog mit dem Setter-Entwurf (oder der freigegebenen Version) und einem Szenario: interessiert, skeptisch, nicht qualifiziert, Preisfrage, Opt-out, Termin nicht frei oder eigener Dialog. Keine echten Nachrichten, keine Kalenderbuchungen.',
  input: z.object({ configId: z.uuid().optional(), source: z.enum(['draft', 'published']).default('draft'), scenario: z.enum(SCENARIO_KEYS), autoplay: z.boolean().default(true), lead: leadInput }),
  permission: 'setter:manage',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const { cfg, def, versionNo } = await loadDefinition(ctx.tx, input.configId, input.source);
    const [tpl] = def.firstMessage.templateId ? await ctx.tx.select().from(waTemplates).where(eq(waTemplates.id, def.firstMessage.templateId)) : [];
    const [tenant] = await ctx.tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    const [campaign] = cfg.campaignId ? await ctx.tx.select({ name: campaigns.name, offerId: campaigns.offerId }).from(campaigns).where(eq(campaigns.id, cfg.campaignId)) : [];
    const [offer] = campaign?.offerId ? await ctx.tx.select({ name: offers.name }).from(offers).where(eq(offers.id, campaign.offerId)) : [];
    const first = renderTemplate(tpl?.body ?? def.firstMessage.text, { vorname: input.lead.firstName, nachname: '', angebot: offer?.name ?? '', kampagne: campaign?.name ?? '', unternehmen: tenant?.name ?? '' }, def.firstMessage.fallbacks);
    const transcript: Turn[] = [
      { role: 'system', text: `Simulation (${input.source === 'draft' ? 'Entwurf' : `Version ${versionNo}`}, Szenario „${SIMULATION_SCENARIOS[input.scenario].label}“) – keine echten Nachrichten, keine Kalenderbuchungen.`, at: now() },
      { role: 'setter', text: first.text, at: now(), meta: { purpose: 'first_message', template: tpl ? { name: tpl.name, status: tpl.status } : null, missingVariables: first.missing } },
    ];
    if (!tpl) transcript.push({ role: 'system', text: 'Hinweis: Im Echtbetrieb ist für die Erstnachricht eine genehmigte WhatsApp-Vorlage nötig.', at: now() });
    else if (tpl.status !== 'approved') transcript.push({ role: 'system', text: `Hinweis: Die Vorlage „${tpl.name}“ ist noch nicht genehmigt – im Echtbetrieb würde nicht gesendet.`, at: now() });
    const state: SimState = { offered: [], collected: {}, phase: def.phases.find((p) => p.enabled)?.key ?? 'greeting', stopped: false, scriptIndex: 0, pendingQuestionKey: null, source: input.source, versionNo, lead: input.lead };
    let isSandbox = true;
    const lines: readonly string[] = SIMULATION_SCENARIOS[input.scenario].lines;
    if (input.autoplay) {
      while (!state.stopped && state.scriptIndex < lines.length && state.scriptIndex < 6) {
        transcript.push({ role: 'lead', text: lines[state.scriptIndex]!, at: now() });
        state.scriptIndex++;
        const r = await runStep(ctx, def, input.scenario, transcript, state, cfg.campaignId, 'setter.simulation');
        isSandbox = r.isSandbox;
      }
    }
    const [run] = await ctx.tx
      .insert(simulationRuns)
      .values({ tenantId: ctx.tenantId, setterConfigId: cfg.id, scenario: input.scenario, transcript, outcome: outcomeOf(transcript, state, isSandbox), createdBy: ctx.actor.userId })
      .returning({ id: simulationRuns.id });
    return { data: { runId: run!.id, transcript, outcome: outcomeOf(transcript, state, isSandbox) }, summary: `Simulation „${SIMULATION_SCENARIOS[input.scenario].label}“ durchgeführt${isSandbox ? ' (Testmodus ohne Sprachmodell)' : ''} – keine echten Nachrichten`, object: { type: 'simulation_run', id: run!.id, linkPath: '/leads/setter/simulation' } };
  },
});

export const simulationStep = defineAction({
  name: 'setter.simulationStep',
  title: 'Simulation fortsetzen',
  description: 'Schickt die nächste Lead-Nachricht in eine laufende Simulation (eigener Text oder nächste Zeile des Szenarios) und erzeugt die Antwort des Setters. Keine externen Aktionen.',
  input: z.object({ runId: z.uuid(), text: z.string().trim().min(1).max(1000).optional() }),
  permission: 'setter:manage',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const [run] = await ctx.tx.select().from(simulationRuns).where(eq(simulationRuns.id, input.runId)).for('update');
    if (!run) throw notFound('Die Simulation');
    const outcome = run.outcome as { state?: SimState };
    const state = outcome.state;
    if (!state) throw precondition('Diese Simulation kann nicht fortgesetzt werden.');
    if (state.stopped) throw precondition('Die Simulation ist beendet (Buchung, Übergabe oder Opt-out). Starte eine neue.');
    const lines: readonly string[] = SIMULATION_SCENARIOS[run.scenario].lines;
    const text = input.text ?? lines[state.scriptIndex];
    if (!text) throw precondition('Das Szenario hat keine weiteren Nachrichten – schreib selbst als Lead.');
    if (!input.text) state.scriptIndex++;
    const { def } = await loadDefinition(ctx.tx, run.setterConfigId, state.source);
    const [cfg] = await ctx.tx.select({ campaignId: setterConfigs.campaignId }).from(setterConfigs).where(eq(setterConfigs.id, run.setterConfigId));
    const transcript = [...(run.transcript as Turn[]), { role: 'lead' as const, text, at: now() }];
    const r = await runStep(ctx, def, run.scenario, transcript, state, cfg?.campaignId ?? null, 'setter.simulation');
    const result = outcomeOf(transcript, state, r.isSandbox);
    await ctx.tx.update(simulationRuns).set({ transcript, outcome: result }).where(eq(simulationRuns.id, run.id));
    return { data: { runId: run.id, transcript, outcome: result }, summary: 'Antwort des Setters simuliert – keine echte Nachricht' };
  },
});

export const rateSimulation = defineAction({
  name: 'setter.simulationRate',
  title: 'Testdialog bewerten',
  description: 'Bewertet einen Testdialog und hinterlegt gewünschte Antworten je Nachricht (Training).',
  input: z.object({ runId: z.uuid(), rating: z.number().int().min(1).max(5), corrections: z.array(z.object({ turn: z.number().int().min(0).max(100), better: z.string().trim().min(1).max(1000) })).max(20).default([]) }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const [run] = await ctx.tx.select({ id: simulationRuns.id }).from(simulationRuns).where(eq(simulationRuns.id, input.runId));
    if (!run) throw notFound('Die Simulation');
    await ctx.tx.update(simulationRuns).set({ rating: input.rating, corrections: input.corrections }).where(eq(simulationRuns.id, run.id));
    return { data: input, summary: `Bewertung gespeichert (${input.rating}/5${input.corrections.length ? `, ${input.corrections.length} Korrektur(en)` : ''})` };
  },
});

export const applySimulationLearning = defineAction({
  name: 'setter.applyLearning',
  title: 'Erkenntnis als Entwurf übernehmen',
  description: 'Übernimmt eine Erkenntnis aus dem Training in den Setter-Entwurf: Einwand mit freigegebener Antwort, zulässige oder verbotene Aussage. Wirkt erst nach Freigabe einer neuen Version.',
  input: z.object({
    configId: z.uuid().optional(),
    kind: z.enum(['objection', 'allowed', 'forbidden']),
    objection: z.string().trim().max(200).optional(),
    text: z.string().trim().min(1).max(800),
  }),
  permission: 'setter:manage',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [cfg] = await ctx.tx.select().from(setterConfigs).where(input.configId ? eq(setterConfigs.id, input.configId) : isNull(setterConfigs.campaignId)).for('update');
    if (!cfg) throw notFound('Die Setter-Konfiguration');
    const draft = structuredClone(cfg.draft);
    if (input.kind === 'objection') {
      if (!input.objection) throw precondition('Bitte den Einwand angeben.');
      draft.objections = [...draft.objections.filter((o) => o.objection !== input.objection), { objection: input.objection, response: input.text }].slice(-30);
    } else if (input.kind === 'allowed') {
      draft.rules.allowed = [...new Set([...draft.rules.allowed, input.text])].slice(-20);
    } else {
      draft.rules.forbidden = [...new Set([...draft.rules.forbidden, input.text])].slice(-20);
    }
    await ctx.tx.update(setterConfigs).set({ draft, revision: cfg.revision + 1, updatedBy: ctx.actor.userId, updatedAt: new Date() }).where(eq(setterConfigs.id, cfg.id));
    const label = { objection: 'Einwandbehandlung', allowed: 'zulässige Aussage', forbidden: 'verbotene Aussage' }[input.kind];
    return { data: { revision: cfg.revision + 1 }, summary: `${label} in den Entwurf übernommen – zum Wirksamwerden neue Version freigeben`, object: { type: 'setter_config', id: cfg.id, linkPath: '/leads/setter/settings' } };
  },
});

export const setterSimActions = [startSimulation, simulationStep, rateSimulation, applySimulationLearning];
