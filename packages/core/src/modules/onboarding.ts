/**
 * Kunden-Onboarding (O14–O16, O25–O37): Der Fortschritt wird ausschließlich aus bestätigten Daten
 * abgeleitet (dieselben Objekte wie in den Modulen – kein zweiter Erstellungsprozess). Gespeichert
 * werden nur Modus, bewusst übersprungene optionale Schritte und Abschluss/Ausblenden.
 */
import { and, eq, gt, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { campaigns, integrationConnections, onboardingProgress, tariffContracts, type Tx } from '@okun/db';
import { defineAction } from '../actions/framework.js';
import { precondition } from '../errors.js';
import { profileStatus } from './company.js';
import { setterReadiness } from './setter-readiness.js';

export const ONBOARDING_STEPS = [
  'company',
  'offers',
  'personas',
  'brand',
  'tariff',
  'ad_accounts',
  'crm_calendar',
  'whatsapp',
  'first_campaign',
  'publish',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

const STEP_META: Record<OnboardingStep, { label: string; description: string; required: boolean; linkPath: string }> = {
  company: { label: 'Unternehmensdaten', description: 'Name, Branche, Standort und Beschreibung – manuell, im Gespräch mit Growth AI oder per Website- und Dokument-Import (Vorschläge bestätigst du).', required: true, linkPath: '/settings/company' },
  offers: { label: 'Angebote & Leistungen', description: 'Was du bewirbst. Preise nur, wenn sie wirklich kommuniziert werden.', required: true, linkPath: '/settings/company/offers' },
  personas: { label: 'Zielgruppen', description: 'Entscheider, Branchen, Probleme und Kaufmotive.', required: false, linkPath: '/settings/company/personas' },
  brand: { label: 'Markenprofil', description: 'Logo, Farben, Schriften und Tonalität für Creatives und Landingpages.', required: false, linkPath: '/settings/company/brand' },
  tariff: { label: 'Preismodell', description: 'Growth Subscription (199 €/Monat) oder Growth Performance (50 € je gültigem Lead) – nie beides.', required: true, linkPath: '/settings/billing' },
  ad_accounts: { label: 'Werbekonten verbinden', description: 'Meta und/oder Google autorisieren – Voraussetzung für die Veröffentlichung.', required: true, linkPath: '/settings/integrations' },
  crm_calendar: { label: 'CRM & Kalender', description: 'Optional – ohne CRM ist das Lead Center voll nutzbar.', required: false, linkPath: '/settings/integrations' },
  whatsapp: { label: 'WhatsApp-Setter', description: 'Optional – vor dem Versand werden Verbindung, Opt-in, genehmigte Vorlagen, Erstnachricht, Gesprächsvorgaben und ein Simulationstest geprüft.', required: false, linkPath: '/leads/setter' },
  first_campaign: { label: 'Ersten Kampagnenentwurf anlegen', description: 'Gemeinsam mit Growth AI oder Schritt für Schritt.', required: true, linkPath: '/campaigns/new' },
  publish: { label: 'Erste Veröffentlichung', description: 'Nach Startprüfung und ausdrücklicher Freigabe. Plattformprüfungen können dauern.', required: false, linkPath: '/campaigns' },
};

export const ONBOARDING_STEP_META: Readonly<Record<OnboardingStep, { label: string; description: string; required: boolean; linkPath: string }>> = STEP_META;

export async function onboardingState(tx: Tx, tenantId: string) {
  const [progress] = await tx.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, tenantId));
  const profile = await profileStatus(tx, tenantId);
  const now = new Date();
  const [tariff] = await tx
    .select({ id: tariffContracts.id, tariff: tariffContracts.tariff })
    .from(tariffContracts)
    .where(and(eq(tariffContracts.status, 'active'), lte(tariffContracts.effectiveFrom, now), or(isNull(tariffContracts.effectiveTo), gt(tariffContracts.effectiveTo, now))))
    .limit(1);
  const conns = await tx
    .select({ provider: integrationConnections.provider, mode: integrationConnections.mode })
    .from(integrationConnections)
    .where(eq(integrationConnections.status, 'connected'));
  const [campaignCounts] = await tx
    .select({ total: sql<number>`count(*)::int`, published: sql<number>`count(*) filter (where ${campaigns.everPublished})::int` })
    .from(campaigns)
    .where(ne(campaigns.status, 'archived'));
  // WhatsApp-Setter: Einzelprüfungen vor dem Versand (O28)
  const readiness = await setterReadiness(tx);
  const has = (providers: string[]) => conns.some((c) => providers.includes(c.provider));
  const done: Record<OnboardingStep, boolean> = {
    company: profile.checks.find((c) => c.key === 'company')?.done ?? false,
    offers: profile.checks.find((c) => c.key === 'offers')?.done ?? false,
    personas: profile.checks.find((c) => c.key === 'personas')?.done ?? false,
    brand: profile.checks.find((c) => c.key === 'brand')?.done ?? false,
    tariff: Boolean(tariff),
    ad_accounts: has(['meta_ads', 'google_ads']),
    crm_calendar: has(['okun_crm', 'hubspot', 'pipedrive', 'salesforce', 'google_calendar', 'microsoft_calendar', 'calcom']),
    whatsapp: readiness.ready && readiness.active,
    first_campaign: (campaignCounts?.total ?? 0) > 0,
    publish: (campaignCounts?.published ?? 0) > 0,
  };
  const skipped = new Set(progress?.skippedSteps ?? []);
  const steps = ONBOARDING_STEPS.map((key) => ({
    key,
    ...STEP_META[key],
    done: done[key],
    skipped: !done[key] && skipped.has(key),
    sandbox: (key === 'ad_accounts' && done[key] && conns.filter((c) => ['meta_ads', 'google_ads'].includes(c.provider)).every((c) => c.mode === 'sandbox')) || (key === 'whatsapp' && done[key] && conns.some((c) => c.provider === 'whatsapp' && c.mode === 'sandbox')),
    ...(key === 'whatsapp' ? { checks: readiness.items } : {}),
  }));
  const required = steps.filter((s) => s.required);
  const percent = Math.round((required.filter((s) => s.done).length / required.length) * 100);
  const next = steps.find((s) => !s.done && !s.skipped) ?? null;
  return {
    mode: progress?.mode ?? 'guided',
    completedAt: progress?.completedAt?.toISOString() ?? null,
    dismissedAt: progress?.dismissedAt?.toISOString() ?? null,
    percent,
    steps,
    next: next ? { key: next.key, label: next.label, linkPath: next.linkPath } : null,
    tariff: tariff?.tariff ?? null,
  };
}

async function ensureProgress(tx: Tx, tenantId: string) {
  const [p] = await tx.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, tenantId));
  if (p) return p;
  const [created] = await tx.insert(onboardingProgress).values({ tenantId }).returning();
  return created!;
}

export const setOnboardingMode = defineAction({
  name: 'onboarding.setMode',
  title: 'Onboarding-Modus wählen',
  description: 'Geführtes KI-Gespräch oder selbstständige Einrichtung – beide nutzen dieselben Objekte und denselben Fortschritt.',
  input: z.object({ mode: z.enum(['guided', 'self']) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await ensureProgress(ctx.tx, ctx.tenantId);
    await ctx.tx.update(onboardingProgress).set({ mode: input.mode, updatedAt: new Date() }).where(eq(onboardingProgress.id, p.id));
    return { data: { mode: input.mode }, summary: input.mode === 'guided' ? 'Geführtes Onboarding gewählt' : 'Selbstständige Einrichtung gewählt' };
  },
});

export const skipOnboardingStep = defineAction({
  name: 'onboarding.skipStep',
  title: 'Onboarding-Schritt überspringen',
  description: 'Überspringt einen optionalen Schritt (Pflichtschritte können nicht übersprungen werden) oder nimmt ihn wieder auf.',
  input: z.object({ step: z.enum(ONBOARDING_STEPS), skip: z.boolean().default(true) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    if (input.skip && STEP_META[input.step].required) throw precondition('Pflichtschritte können nicht übersprungen werden – du kannst sie aber später erledigen.');
    const p = await ensureProgress(ctx.tx, ctx.tenantId);
    const set = new Set(p.skippedSteps);
    if (input.skip) set.add(input.step);
    else set.delete(input.step);
    await ctx.tx.update(onboardingProgress).set({ skippedSteps: [...set], updatedAt: new Date() }).where(eq(onboardingProgress.id, p.id));
    return { data: { step: input.step, skipped: input.skip }, summary: input.skip ? `„${STEP_META[input.step].label}“ übersprungen` : `„${STEP_META[input.step].label}“ wieder aufgenommen` };
  },
});

export const finishOnboarding = defineAction({
  name: 'onboarding.finish',
  title: 'Onboarding abschließen oder ausblenden',
  description: 'Schließt das Onboarding ab (auch ohne laufende Kampagne) oder blendet die Begleitung aus. Offene Aufgaben bleiben sichtbar; kein Bezug zur Plattformfreigabe.',
  input: z.object({ action: z.enum(['complete', 'dismiss', 'reopen']) }),
  permission: 'profile:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const p = await ensureProgress(ctx.tx, ctx.tenantId);
    const now = new Date();
    const set =
      input.action === 'complete' ? { completedAt: now, updatedAt: now } : input.action === 'dismiss' ? { dismissedAt: now, updatedAt: now } : { completedAt: null, dismissedAt: null, updatedAt: now };
    await ctx.tx.update(onboardingProgress).set(set).where(eq(onboardingProgress.id, p.id));
    return { data: input, summary: input.action === 'complete' ? 'Onboarding abgeschlossen' : input.action === 'dismiss' ? 'Onboarding-Hinweise ausgeblendet' : 'Onboarding wieder geöffnet' };
  },
});

export const onboardingActions = [setOnboardingMode, skipOnboardingStep, finishOnboarding];
