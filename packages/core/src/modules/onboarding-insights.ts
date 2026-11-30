/**
 * Onboarding-Analyse und Begleitung (O40, SA13, SA34).
 *
 *  - Datensparsam: gespeichert wird je Mandant nur, wann ein Einrichtungsschritt erstmals erledigt war
 *    (Schritt-Schlüssel + Zeitpunkt) – keine Inhalte, Freitexte oder Zugangsdaten.
 *  - Abbruchstelle: Einrichtung nicht abgeschlossen, Pflichtschritte offen und seit ONBOARDING_STALL_DAYS Tagen
 *    kein neuer Schritt erledigt → der erste offene Pflichtschritt.
 *  - Superadmin: Fortschritt je Kunde, fehlende Voraussetzungen, Abbruchstelle und ein Hinweis an den Kunden
 *    („nächsten Schritt vorbereiten“). Der Hinweis führt nichts aus und ersetzt keine Einwilligung.
 */
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog, memberships, onboardingProgress, tenants, users, withTenant, type Tx } from '@okun/db';
import { writeAudit } from '../audit.js';
import type { CoreDeps } from '../deps.js';
import { notFound, precondition } from '../errors.js';
import { requireStaffRole, STAFF_READ_ROLES, type StaffSession } from '../staff/staff-auth.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { ONBOARDING_STEP_META, ONBOARDING_STEPS, onboardingState, type OnboardingStep } from './onboarding.js';

export const ONBOARDING_STALL_DAYS = 7;
const DAY = 86400_000;

type OnboardingStateResult = Awaited<ReturnType<typeof onboardingState>>;

/** Hält erstmals erledigte Schritte fest. Idempotent; schreibt nur bei neuem Fortschritt. */
export async function recordOnboardingProgress(tx: Tx, tenantId: string, state: OnboardingStateResult) {
  const [p] = await tx.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, tenantId));
  const times = { ...(p?.stepTimes ?? {}) };
  const now = new Date();
  let changed = false;
  for (const s of state.steps) {
    if (s.done && !times[s.key]) {
      times[s.key] = now.toISOString();
      changed = true;
    }
  }
  if (!changed) return false;
  if (p) await tx.update(onboardingProgress).set({ stepTimes: times, lastProgressAt: now, updatedAt: now }).where(eq(onboardingProgress.id, p.id));
  else await tx.insert(onboardingProgress).values({ tenantId, stepTimes: times, lastProgressAt: now });
  return true;
}

/** Einrichtungsstand inkl. Fortschrittsaufzeichnung (für die Kunden-Route). */
export async function onboardingStateTracked(tx: Tx, tenantId: string) {
  const state = await onboardingState(tx, tenantId);
  await recordOnboardingProgress(tx, tenantId, state);
  return state;
}

export interface DropOff {
  step: OnboardingStep;
  label: string;
  since: string;
  daysInactive: number;
}

export function dropOffOf(state: Pick<OnboardingStateResult, 'steps' | 'completedAt'>, lastProgressAt: Date | null, tenantCreatedAt: Date, now = new Date()): DropOff | null {
  if (state.completedAt) return null;
  const open = state.steps.find((s) => s.required && !s.done);
  if (!open) return null;
  const since = lastProgressAt ?? tenantCreatedAt;
  const days = Math.floor((now.getTime() - since.getTime()) / DAY);
  if (days < ONBOARDING_STALL_DAYS) return null;
  return { step: open.key, label: open.label, since: since.toISOString(), daysInactive: days };
}

// ---------------------------------------------------------------- Superadmin je Kunde (SA13)

export async function adminTenantOnboarding(deps: CoreDeps, staff: StaffSession | null, tenantId: string) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const [t] = await deps.db.system.select({ id: tenants.id, createdAt: tenants.createdAt, status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('Kunde');
  const { state, progress } = await withTenant(deps.db.app, { tenantId }, async (tx) => {
    const state = await onboardingState(tx, tenantId);
    await recordOnboardingProgress(tx, tenantId, state);
    const [progress] = await tx.select().from(onboardingProgress).where(eq(onboardingProgress.tenantId, tenantId));
    return { state, progress };
  });
  const [login] = await deps.db.system
    .select({ at: sql<Date | null>`max(${users.lastLoginAt})` })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')));
  const hints = await deps.db.system
    .select({ at: auditLog.createdAt, changes: auditLog.changes })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, 'onboarding.hint_sent')))
    .orderBy(desc(auditLog.createdAt))
    .limit(5);
  const times = progress?.stepTimes ?? {};
  return {
    percent: state.percent,
    mode: state.mode,
    completedAt: state.completedAt,
    dismissedAt: state.dismissedAt,
    steps: state.steps.map((s) => ({ key: s.key, label: s.label, required: s.required, done: s.done, skipped: s.skipped, sandbox: s.sandbox, doneAt: times[s.key] ?? null, linkPath: s.linkPath })),
    missingRequired: state.steps.filter((s) => s.required && !s.done).map((s) => ({ key: s.key, label: s.label })),
    dropOff: dropOffOf(state, progress?.lastProgressAt ?? null, t.createdAt),
    lastProgressAt: progress?.lastProgressAt?.toISOString() ?? null,
    lastLoginAt: login?.at ? new Date(login.at).toISOString() : null,
    hints: hints.map((h) => ({ at: h.at.toISOString(), step: String((h.changes as { step?: string }).step ?? ''), label: ONBOARDING_STEP_META[(h.changes as { step?: OnboardingStep }).step ?? 'company']?.label ?? '' })),
    stallDays: ONBOARDING_STALL_DAYS,
  };
}

const HINT_TEXT: Record<OnboardingStep, string> = {
  company: 'Ergänze Name, Branche und Beschreibung deines Unternehmens – Growth AI nutzt nur bestätigte Angaben.',
  offers: 'Lege mindestens ein Angebot an. Preise nur, wenn du sie wirklich kommunizierst.',
  personas: 'Beschreibe deine Zielgruppen – das verbessert Strategie und Anzeigentexte.',
  brand: 'Hinterlege Logo, Farben und Schrift, damit Creatives und Landingpages zu deiner Marke passen.',
  tariff: 'Wähle dein Preismodell: Growth Subscription (199 €/Monat) oder Growth Performance (50 € je gültigem Lead).',
  ad_accounts: 'Verbinde dein Meta- bzw. Google-Werbekonto – das ist die Voraussetzung für die Veröffentlichung.',
  crm_calendar: 'Optional: Verbinde CRM oder Kalender, damit Leads und Termine automatisch übertragen werden.',
  whatsapp: 'Optional: Richte den WhatsApp-Setter ein – Opt-in, genehmigte Vorlagen und ein Simulationstest werden vorher geprüft.',
  first_campaign: 'Lege deinen ersten Kampagnenentwurf an – gemeinsam mit Growth AI oder Schritt für Schritt.',
  publish: 'Prüfe deinen Kampagnenentwurf und gib die Veröffentlichung frei, wenn alles passt.',
};

export const onboardingHintInput = z.object({ tenantId: z.uuid(), step: z.enum(ONBOARDING_STEPS), note: z.string().trim().max(300).default('') });

/** Hinweis an den Kunden (In-App-Benachrichtigung an alle Mitglieder). Führt nichts aus, ersetzt keine Einwilligung. */
export async function sendOnboardingHint(deps: CoreDeps, staff: StaffSession | null, raw: unknown) {
  const s = requireStaffRole(staff, ['management', 'support']);
  const input = onboardingHintInput.parse(raw);
  const [t] = await deps.db.system.select({ id: tenants.id, status: tenants.status }).from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Kunde');
  if (t.status !== 'active') throw precondition('Hinweise gehen nur an aktive Kunden.');
  const [recent] = await deps.db.system
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, t.id), eq(auditLog.action, 'onboarding.hint_sent'), gte(auditLog.createdAt, new Date(Date.now() - DAY)), sql`${auditLog.changes}->>'step' = ${input.step}`))
    .limit(1);
  if (recent) throw precondition('Zu diesem Schritt wurde in den letzten 24 Stunden bereits ein Hinweis gesendet.');
  const meta = ONBOARDING_STEP_META[input.step];
  await withTenant(deps.db.app, { tenantId: t.id }, async (tx) => {
    await notify(tx, {
      tenantId: t.id,
      type: 'system',
      title: `Tipp vom OKUN-Support: ${meta.label}`,
      body: [HINT_TEXT[input.step], input.note].filter(Boolean).join(' '),
      linkPath: meta.linkPath,
      dedupeKey: `onboarding-hint:${input.step}:${new Date().toISOString().slice(0, 10)}`,
      email: false,
    });
    await writeAudit(tx, { tenantId: t.id, actorType: 'staff', actorId: s.staffId, action: 'onboarding.hint_sent', targetType: 'tenant', targetId: t.id, changes: { step: input.step, withNote: Boolean(input.note) } });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- Aggregierte Abbruchanalyse (O40, SA34)

function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : Math.round(((v[m - 1]! + v[m]!) / 2) * 10) / 10;
}

export async function onboardingDropOffReport(deps: CoreDeps, staff: StaffSession | null, days: number) {
  requireStaffRole(staff, STAFF_READ_ROLES);
  const window = [7, 30, 90].includes(days) ? days : 30;
  const since = new Date(Date.now() - window * DAY);
  const cohort = await deps.db.system
    .select({ id: tenants.id, createdAt: tenants.createdAt, stepTimes: onboardingProgress.stepTimes, lastProgressAt: onboardingProgress.lastProgressAt, completedAt: onboardingProgress.completedAt })
    .from(tenants)
    .leftJoin(onboardingProgress, eq(onboardingProgress.tenantId, tenants.id))
    .where(and(gte(tenants.createdAt, since), inArray(tenants.status, ['active', 'suspended'])));
  const now = Date.now();
  const steps = ONBOARDING_STEPS.map((key) => {
    const durations: number[] = [];
    let reached = 0;
    for (const t of cohort) {
      const at = t.stepTimes?.[key];
      if (!at) continue;
      reached++;
      durations.push(Math.max(0, (new Date(at).getTime() - t.createdAt.getTime()) / DAY));
    }
    return { key, label: ONBOARDING_STEP_META[key].label, required: ONBOARDING_STEP_META[key].required, reached, medianDays: median(durations.map((d) => Math.round(d * 10) / 10)) };
  });
  // Abbruchstelle je Unternehmen: erster offener Pflichtschritt (nach Reihenfolge) bei Stillstand
  const stalled: Partial<Record<OnboardingStep, number>> = {};
  for (const t of cohort) {
    if (t.completedAt) continue;
    const lastAt = t.lastProgressAt ?? t.createdAt;
    if (now - lastAt.getTime() < ONBOARDING_STALL_DAYS * DAY) continue;
    const open = ONBOARDING_STEPS.find((k) => ONBOARDING_STEP_META[k].required && !t.stepTimes?.[k]);
    if (open) stalled[open] = (stalled[open] ?? 0) + 1;
  }
  return {
    windowDays: window,
    cohortSize: cohort.length,
    stallDays: ONBOARDING_STALL_DAYS,
    steps: steps.map((s) => ({ ...s, stalled: stalled[s.key] ?? 0 })),
    definition: `Kohorte: Unternehmen, die in den letzten ${window} Tagen angelegt wurden. „Erreicht“ zählt erstmals erledigte Schritte (Zeitpunkt der ersten Erfassung, stündlich aktualisiert), „Median“ die Tage ab Anlage. „Abgebrochen“: seit mindestens ${ONBOARDING_STALL_DAYS} Tagen kein neuer Schritt, gezählt beim ersten offenen Pflichtschritt. Es werden nur Schritt-Schlüssel und Zeitpunkte ausgewertet.`,
  };
}

registerJobHandlers((deps) => ({
  /** Fan-out: Fortschritt für Unternehmen mit laufender Einrichtung erfassen (auch ohne Besuch der Einrichtung). */
  'onboarding.track': async () => {
    const list = await deps.db.system
      .select({ id: tenants.id })
      .from(tenants)
      .leftJoin(onboardingProgress, eq(onboardingProgress.tenantId, tenants.id))
      .where(and(eq(tenants.status, 'active'), isNull(onboardingProgress.completedAt), gte(tenants.createdAt, new Date(Date.now() - 180 * DAY))))
      .limit(500);
    let updated = 0;
    for (const t of list) {
      const changed = await withTenant(deps.db.app, { tenantId: t.id }, async (tx) => recordOnboardingProgress(tx, t.id, await onboardingState(tx, t.id)));
      if (changed) updated++;
    }
    return { tenants: list.length, updated };
  },
}));
