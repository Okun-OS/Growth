/**
 * PUBLISHING-TESTADAPTER (Meta/Google) – keine echte Übermittlung, keine Werbeausgaben.
 * Bildet Plattformverhalten nach, um Teilfehler, Timeouts mit unklarem Ergebnis, Retry ohne
 * Duplikate und Statusübergänge testen zu können. Zustand liegt im Prozessspeicher.
 *
 * Fehlerszenarien werden über die Verbindungseinstellungen gesteuert (nur Testmodus):
 *   failStep: '<step-kind>'           → dieser Schritt schlägt (einmalig oder dauerhaft) fehl
 *   failMode: 'once' | 'always'
 *   failCode: z. B. 'payment_missing'  → nicht wiederholbarer Blocker
 *   ambiguousTimeoutStep: '<kind>'    → Schritt wird angelegt, aber die Antwort „geht verloren“
 *   reviewOutcome: 'approve' | 'reject'
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { retargetingSplit } from '@okun/shared';
import type { AdsConnectionContext, AdsPublisher, AudienceStatus, CampaignTarget, PlatformMetricRow, PlatformStatusSnapshot, PreflightIssue, PublishStepSpec } from './types.js';
import { ExternalServiceError } from '../types.js';

export interface SandboxAdsScenario {
  failStep?: string;
  failMode?: 'once' | 'always';
  failCode?: string;
  ambiguousTimeoutStep?: string;
  reviewOutcome?: 'approve' | 'reject';
  missingPayment?: boolean;
}

interface SandboxObject {
  id: string;
  kind: string;
  label: string;
  status: 'in_review' | 'active' | 'paused' | 'rejected';
  createdAt: number;
  /** Zuletzt übertragenes Budget bzw. Laufzeitende (nur Testmodus, für Prüfungen) */
  budget?: { type: 'daily' | 'total'; amountCents: number };
  endDate?: string | null;
}

/**
 * Gemeinsamer simulierter Plattformzustand – macht Duplikate in Tests sichtbar. Optional dateibasiert
 * (Entwicklung), damit der Testmodus Neustarts des Workers übersteht. Enthält nur Testobjekte.
 */
export class SandboxAdsWorld {
  readonly objects = new Map<string, SandboxObject>();
  readonly failuresTriggered = new Set<string>();
  readonly createCalls: { platform: string; kind: string; label: string }[] = [];

  constructor(private readonly persistPath?: string) {
    if (!persistPath) return;
    try {
      const data = JSON.parse(readFileSync(persistPath, 'utf8')) as { objects?: SandboxObject[]; failures?: string[] };
      for (const o of data.objects ?? []) this.objects.set(o.id, o);
      for (const f of data.failures ?? []) this.failuresTriggered.add(f);
    } catch {
      /* noch kein Zustand gespeichert */
    }
  }

  save() {
    if (!this.persistPath) return;
    mkdirSync(dirname(this.persistPath), { recursive: true });
    const tmp = `${this.persistPath}.tmp`;
    writeFileSync(tmp, JSON.stringify({ objects: [...this.objects.values()], failures: [...this.failuresTriggered] }));
    renameSync(tmp, this.persistPath);
  }

  countByLabel(label: string): number {
    return [...this.objects.values()].filter((o) => o.label === label).length;
  }

  reset() {
    this.objects.clear();
    this.failuresTriggered.clear();
    this.createCalls.length = 0;
    this.save();
  }
}

export const sandboxAdsWorld = new SandboxAdsWorld();

export class SandboxAdsPublisher implements AdsPublisher {
  readonly mode = 'sandbox' as const;

  constructor(
    readonly platform: 'meta' | 'google',
    private readonly scenarioOf: (ctx: AdsConnectionContext) => SandboxAdsScenario,
    private readonly world: SandboxAdsWorld = sandboxAdsWorld,
  ) {}

  async preflight(ctx: AdsConnectionContext, steps: PublishStepSpec[]): Promise<PreflightIssue[]> {
    const s = this.scenarioOf(ctx);
    const issues: PreflightIssue[] = [];
    if (s.missingPayment) {
      issues.push({ code: 'payment_missing', severity: 'blocker', message: `${this.platform === 'meta' ? 'Meta' : 'Google'}: Für das Werbekonto ist keine gültige Zahlungsmethode hinterlegt (Testmodus-Szenario).`, fixPath: '/settings/integrations' });
    }
    // Ohne Anzeigen nur zulässig, wenn andere Änderungen (z. B. Retargeting ein/aus) zu übertragen sind
    if (!steps.some((st) => ['ad', 'responsive_search_ad', 'adset_update', 'custom_audience'].includes(st.kind))) {
      issues.push({ code: 'no_ads', severity: 'blocker', message: 'Es ist keine Anzeige für diese Plattform vorbereitet.' });
    }
    return issues;
  }

  async executeStep(ctx: AdsConnectionContext, step: PublishStepSpec, refs: Record<string, string> = {}): Promise<{ externalId: string }> {
    const s = this.scenarioOf(ctx);
    const failKey = `${ctx.connectionId}:${step.kind}`;
    if (s.failStep === step.kind && (s.failMode === 'always' || !this.world.failuresTriggered.has(failKey))) {
      this.world.failuresTriggered.add(failKey);
      this.world.save();
      const code = s.failCode ?? 'temporarily_unavailable';
      const retryable = !['payment_missing', 'permission_denied', 'policy_violation'].includes(code);
      throw new ExternalServiceError(`sandbox_${this.platform}`, code, `Testmodus-Fehler bei Schritt „${step.kind}“ (${code}).`, retryable);
    }
    // Änderung einer bestehenden Anzeigengruppe (z. B. Budgetaufteilung beim Retargeting): kein neues Objekt
    if (step.kind === 'adset_update') {
      const target = this.world.objects.get(refs[String(step.payload.targetRef ?? 'adset')] ?? '');
      if (!target) throw new ExternalServiceError(`sandbox_${this.platform}`, 'not_found', 'Testmodus: Anzeigengruppe existiert nicht.', false);
      const budget = step.payload.budget as SandboxObject['budget'] | undefined;
      if (budget) target.budget = { type: budget.type, amountCents: budget.amountCents };
      if (step.payload.status) target.status = step.payload.status === 'paused' ? 'paused' : target.status === 'paused' ? 'active' : target.status;
      this.world.save();
      return { externalId: target.id };
    }
    // Bestehende Zielgruppe: Regel wird aktualisiert, keine neue Zielgruppe
    if (step.kind === 'custom_audience' && step.payload.existingId && this.world.objects.has(String(step.payload.existingId))) return { externalId: String(step.payload.existingId) };
    const existing = await this.findExisting(ctx, step);
    if (existing) return { externalId: existing };
    const id = `${this.platform === 'meta' ? 'sbx_meta' : 'sbx_gads'}_${step.kind}_${randomUUID().slice(0, 8)}`;
    const budget = step.kind === 'adset' ? (step.payload.budget as SandboxObject['budget'] | undefined) : undefined;
    this.world.objects.set(id, { id, kind: step.kind, label: step.idempotencyLabel, status: 'in_review', createdAt: Date.now(), ...(budget ? { budget: { type: budget.type, amountCents: budget.amountCents } } : {}) });
    this.world.createCalls.push({ platform: this.platform, kind: step.kind, label: step.idempotencyLabel });
    this.world.save();
    if (s.ambiguousTimeoutStep === step.kind && !this.world.failuresTriggered.has(`${failKey}:timeout`)) {
      this.world.failuresTriggered.add(`${failKey}:timeout`);
      this.world.save();
      throw new ExternalServiceError(`sandbox_${this.platform}`, 'timeout', 'Testmodus: Zeitüberschreitung nach dem Senden – Ergebnis unklar.', true, true);
    }
    return { externalId: id };
  }

  async findExisting(_ctx: AdsConnectionContext, step: PublishStepSpec): Promise<string | null> {
    for (const o of this.world.objects.values()) {
      if (o.label === step.idempotencyLabel && o.kind === step.kind) return o.id;
    }
    return null;
  }

  async setDelivery(_ctx: AdsConnectionContext, externalId: string, _level: 'campaign' | 'ad', state: 'active' | 'paused'): Promise<void> {
    const o = this.world.objects.get(externalId);
    if (!o) throw new ExternalServiceError(`sandbox_${this.platform}`, 'not_found', 'Testmodus: Objekt existiert nicht.', false);
    if (o.status === 'rejected') throw new ExternalServiceError(`sandbox_${this.platform}`, 'rejected', 'Testmodus: Abgelehnte Objekte können nicht aktiviert werden.', false);
    o.status = state === 'active' ? (o.status === 'in_review' ? 'in_review' : 'active') : 'paused';
    this.world.save();
  }

  async fetchStatus(ctx: AdsConnectionContext, externalCampaignId: string, externalAdIds: string[]): Promise<PlatformStatusSnapshot> {
    const s = this.scenarioOf(ctx);
    const campaign = this.world.objects.get(externalCampaignId);
    // Prüfung im Testmodus nach dem ersten Statusabruf abgeschlossen
    for (const id of [externalCampaignId, ...externalAdIds]) {
      const o = this.world.objects.get(id);
      if (o && o.status === 'in_review') o.status = s.reviewOutcome === 'reject' ? 'rejected' : 'active';
    }
    this.world.save();
    const ads: PlatformStatusSnapshot['ads'] = {};
    for (const id of externalAdIds) {
      const o = this.world.objects.get(id);
      ads[id] = { status: o?.status ?? 'unknown', reviewFeedback: o?.status === 'rejected' ? 'Testmodus: Anzeige verstößt gegen eine simulierte Richtlinie.' : null };
    }
    return {
      campaignStatus: campaign ? (Object.values(ads).every((a) => a.status === 'rejected') && externalAdIds.length ? 'rejected' : campaign.status) : 'unknown',
      detail: 'Testmodus – keine echte Auslieferung.',
      ads,
      checkedAt: new Date().toISOString(),
    };
  }

  /** Fehlerszenario wie bei Veröffentlichungsschritten: failStep 'budget' bzw. 'schedule'. */
  private failIfScenario(ctx: AdsConnectionContext, kind: 'budget' | 'schedule') {
    const s = this.scenarioOf(ctx);
    const failKey = `${ctx.connectionId}:${kind}`;
    if (s.failStep === kind && (s.failMode === 'always' || !this.world.failuresTriggered.has(failKey))) {
      this.world.failuresTriggered.add(failKey);
      this.world.save();
      const code = s.failCode ?? 'temporarily_unavailable';
      throw new ExternalServiceError(`sandbox_${this.platform}`, code, `Testmodus-Fehler beim Ändern (${kind === 'budget' ? 'Budget' : 'Laufzeit'}, ${code}).`, !['payment_missing', 'permission_denied', 'policy_violation'].includes(code));
    }
  }

  private campaignObject(target: CampaignTarget) {
    const o = this.world.objects.get(target.externalCampaignId);
    if (!o) throw new ExternalServiceError(`sandbox_${this.platform}`, 'not_found', 'Testmodus: Kampagne existiert bei der Plattform nicht.', false);
    return o;
  }

  async updateBudget(ctx: AdsConnectionContext, target: CampaignTarget, budget: { type: 'daily' | 'total'; amountCents: number }): Promise<void> {
    this.failIfScenario(ctx, 'budget');
    const o = this.campaignObject(target);
    if (budget.amountCents <= 0) throw new ExternalServiceError(`sandbox_${this.platform}`, 'invalid_budget', 'Testmodus: Budget muss größer als 0 sein.', false);
    o.budget = { ...budget };
    // Anzeigengruppen wie beim Live-Adapter: mit Retargeting im festen Verhältnis aufgeteilt
    const main = this.world.objects.get(target.externalIds.adset ?? '');
    const rt = this.world.objects.get(target.externalIds.adset_rt ?? '');
    if (rt && main && target.retargetingSharePercent) {
      const split = retargetingSplit(budget.amountCents, target.retargetingSharePercent);
      main.budget = { type: budget.type, amountCents: split.mainCents };
      rt.budget = { type: budget.type, amountCents: split.retargetingCents };
    } else if (main) main.budget = { ...budget };
    this.world.save();
  }

  /** Testmodus: keine echte Zielgruppe – Größe bewusst unbekannt (keine erfundenen Werte) */
  async audienceStatus(_ctx: AdsConnectionContext, audienceIds: string[]): Promise<Record<string, AudienceStatus>> {
    return Object.fromEntries(audienceIds.map((id) => [id, { sizeLower: null, sizeUpper: null, status: 'sandbox' as const, detail: 'Testmodus – keine echte Zielgruppe bei Meta, keine Auslieferung.' }]));
  }

  async updateSchedule(ctx: AdsConnectionContext, target: CampaignTarget, schedule: { endDate: string | null }): Promise<void> {
    this.failIfScenario(ctx, 'schedule');
    const o = this.campaignObject(target);
    o.endDate = schedule.endDate;
    this.world.save();
  }

  /** Nur für Tests: zuletzt übertragene Werte einer Kampagne bzw. Anzeigengruppe. */
  inspect(externalCampaignId: string) {
    const o = this.world.objects.get(externalCampaignId);
    return o ? { budget: o.budget ?? null, endDate: o.endDate ?? null, status: o.status } : null;
  }

  async fetchMetrics(): Promise<PlatformMetricRow[]> {
    // Bewusst keine erfundenen Kennzahlen: Der Testadapter liefert keine Performance-Daten.
    return [];
  }
}
