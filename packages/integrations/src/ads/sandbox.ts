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
import type { AdsConnectionContext, AdsPublisher, PlatformMetricRow, PlatformStatusSnapshot, PreflightIssue, PublishStepSpec } from './types.js';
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
}

/** Gemeinsamer Plattformzustand (pro Prozess) – macht Duplikate in Tests sichtbar. */
export class SandboxAdsWorld {
  readonly objects = new Map<string, SandboxObject>();
  readonly failuresTriggered = new Set<string>();
  readonly createCalls: { platform: string; kind: string; label: string }[] = [];

  countByLabel(label: string): number {
    return [...this.objects.values()].filter((o) => o.label === label).length;
  }

  reset() {
    this.objects.clear();
    this.failuresTriggered.clear();
    this.createCalls.length = 0;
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
    if (!steps.some((st) => st.kind === 'ad' || st.kind === 'responsive_search_ad')) {
      issues.push({ code: 'no_ads', severity: 'blocker', message: 'Es ist keine Anzeige für diese Plattform vorbereitet.' });
    }
    return issues;
  }

  async executeStep(ctx: AdsConnectionContext, step: PublishStepSpec): Promise<{ externalId: string }> {
    const s = this.scenarioOf(ctx);
    const failKey = `${ctx.connectionId}:${step.kind}`;
    if (s.failStep === step.kind && (s.failMode === 'always' || !this.world.failuresTriggered.has(failKey))) {
      this.world.failuresTriggered.add(failKey);
      const code = s.failCode ?? 'temporarily_unavailable';
      const retryable = !['payment_missing', 'permission_denied', 'policy_violation'].includes(code);
      throw new ExternalServiceError(`sandbox_${this.platform}`, code, `Testmodus-Fehler bei Schritt „${step.kind}“ (${code}).`, retryable);
    }
    const existing = await this.findExisting(ctx, step);
    if (existing) return { externalId: existing };
    const id = `${this.platform === 'meta' ? 'sbx_meta' : 'sbx_gads'}_${step.kind}_${randomUUID().slice(0, 8)}`;
    this.world.objects.set(id, { id, kind: step.kind, label: step.idempotencyLabel, status: 'in_review', createdAt: Date.now() });
    this.world.createCalls.push({ platform: this.platform, kind: step.kind, label: step.idempotencyLabel });
    if (s.ambiguousTimeoutStep === step.kind && !this.world.failuresTriggered.has(`${failKey}:timeout`)) {
      this.world.failuresTriggered.add(`${failKey}:timeout`);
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
  }

  async fetchStatus(ctx: AdsConnectionContext, externalCampaignId: string, externalAdIds: string[]): Promise<PlatformStatusSnapshot> {
    const s = this.scenarioOf(ctx);
    const campaign = this.world.objects.get(externalCampaignId);
    // Prüfung im Testmodus nach dem ersten Statusabruf abgeschlossen
    for (const id of [externalCampaignId, ...externalAdIds]) {
      const o = this.world.objects.get(id);
      if (o && o.status === 'in_review') o.status = s.reviewOutcome === 'reject' ? 'rejected' : 'active';
    }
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

  async fetchMetrics(): Promise<PlatformMetricRow[]> {
    // Bewusst keine erfundenen Kennzahlen: Der Testadapter liefert keine Performance-Daten.
    return [];
  }
}
