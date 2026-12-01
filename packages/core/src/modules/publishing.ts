/**
 * Publishing Engine (P01–P03, P24–P34, O33–O35, E17–E20).
 *
 *  1. Startprüfung je Plattform (Konto, Zahlung, Tarif, Anzeigen, Formular, Budget, Adapter-Prüfung).
 *  2. Freigabe an Rolle und unveränderte Entwurfsversion gebunden (Snapshot-Hash).
 *  3. Ein Klick → ein Publish-Request → je Plattform ein dauerhafter Auftrag im Worker.
 *  4. Auftrag = idempotente Einzelschritte mit stabilen Labels; erledigte Schritte werden bei Wiederholung
 *     übersprungen, unklare Ergebnisse (Zeitüberschreitung) vor erneutem Senden abgeglichen (P31).
 *  5. Status nur aus Plattformbestätigung (P30); Pausieren/Fortsetzen ebenfalls über den Worker.
 *
 * Alle externen Aufrufe laufen im Worker; im Testmodus ausschließlich über den Sandbox-Adapter.
 */
import { and, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  approvals,
  assets,
  companyProfiles,
  campaignPlatforms,
  campaignTasks,
  campaigns,
  creativeVersions,
  formPublications,
  formVersions,
  forms,
  integrationConnections,
  integrationResources,
  platformMetricsDaily,
  tenants,
  landingPages,
  publishJobs,
  publishRequests,
  tariffContracts,
  withTenant,
  type PublishStep,
  type Tx,
} from '@okun/db';
import { ExternalServiceError, type AdsConnectionContext, type AdsPublisher, type PreflightIssue, type PublishStepSpec, type SandboxAdsScenario } from '@okun/integrations';
import { PLATFORMS, RETARGETING_MIN_DAILY_CENTS, retargetingOf, retargetingSplit, runDays, type Platform, type PlatformStatus, type RetargetingAppliedState, type RetargetingSettings } from '@okun/shared';
import { defineAction } from '../actions/framework.js';
import { conflict, notFound, precondition } from '../errors.js';
import { sha256Hex, stableStringify } from '../crypto.js';
import { enqueueJob } from '../jobs.js';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';
import { isFeatureEnabled } from './feature-flags.js';
import { evaluateCampaign } from './campaigns.js';
import { nativeFormFor, validateAd, type AdIssue } from './ads.js';
import { trackingCampaignTag } from './leads.js';
import { connectionUsageAllowed } from './integrations.js';
import { markLiveConnectionExpired } from './live-connect.js';
import { googleLeadWebhookKey, googleLeadWebhookUrl } from './lead-webhooks.js';
import { trackingRow } from './tracking.js';
import { metaExclusionAudience } from './customer-lists.js';

const NAME: Record<Platform, string> = { meta: 'Meta', google: 'Google' };

// ---------------------------------------------------------------- Startprüfung (P25, O33)

export interface PlatformPreflight {
  platform: Platform;
  mode: 'live' | 'sandbox' | null;
  account: { connectionId: string; resourceId: string; name: string; externalId: string; currency: string | null; timezone: string | null; paymentStatus: string; pageExternalId: string | null } | null;
  budgetCents: number | null;
  ads: { id: string; name: string; revision: number; publishedRevision: number | null; status: string; issues: AdIssue[] }[];
  /** Retargeting (nur Meta): Aufteilung und ausstehende Übertragung */
  retargeting: { active: boolean; pending: boolean; sharePercent: number; split: { mainCents: number; retargetingCents: number } | null; missingRtAds: number } | null;
  issues: PreflightIssue[];
  ready: boolean;
}

async function accountFor(tx: Tx, platform: Platform) {
  const provider = platform === 'meta' ? 'meta_ads' : 'google_ads';
  const type = platform === 'meta' ? 'meta_ad_account' : 'google_customer';
  const rows = await tx
    .select({ conn: integrationConnections, res: integrationResources })
    .from(integrationResources)
    .innerJoin(integrationConnections, eq(integrationConnections.id, integrationResources.connectionId))
    .where(and(eq(integrationConnections.provider, provider), eq(integrationConnections.status, 'connected'), eq(integrationResources.resourceType, type)))
    .orderBy(desc(integrationResources.selected));
  const first = rows.find((r) => connectionUsageAllowed(r.conn, 'publishing'));
  if (!first) return null;
  // Meta: ausgewählte Seite als Anzeigenidentität; Instagram-Konto nur, wenn es zu dieser Seite gehört
  const identities =
    platform === 'meta'
      ? await tx
          .select({ externalId: integrationResources.externalId, type: integrationResources.resourceType, capabilities: integrationResources.capabilities })
          .from(integrationResources)
          .where(and(eq(integrationResources.connectionId, first.conn.id), inArray(integrationResources.resourceType, ['meta_page', 'instagram_account'])))
          .orderBy(desc(integrationResources.selected))
      : [];
  const page = identities.find((r) => r.type === 'meta_page');
  const instagram = identities.find((r) => r.type === 'instagram_account' && (!r.capabilities.pageId || r.capabilities.pageId === page?.externalId));
  return { conn: first.conn, res: first.res, pageExternalId: page?.externalId ?? null, instagramExternalId: page && instagram ? instagram.externalId : null };
}

export function publisherFor(deps: CoreDeps, platform: Platform, mode: 'live' | 'sandbox'): AdsPublisher | null {
  return mode === 'sandbox' ? deps.external.ads[platform].sandbox : (deps.external.ads[platform].live ?? null);
}

export function adsContext(acc: { conn: typeof integrationConnections.$inferSelect; res: typeof integrationResources.$inferSelect; pageExternalId: string | null; instagramExternalId?: string | null }, deps: CoreDeps, tenantId?: string): AdsConnectionContext {
  let accessToken: string | null = null;
  let refreshToken: string | null = null;
  if (acc.conn.credentialsEncrypted) {
    try {
      const creds = JSON.parse(deps.crypto.decrypt(acc.conn.credentialsEncrypted)) as { accessToken?: string; refreshToken?: string };
      accessToken = creds.accessToken ?? null;
      refreshToken = creds.refreshToken ?? null;
    } catch {
      accessToken = null;
    }
  }
  const caps = acc.res.capabilities as { loginCustomerId?: string };
  const leadKey = acc.conn.provider === 'google_ads' ? googleLeadWebhookKey(deps, acc.conn.id) : null;
  if (acc.conn.mode === 'sandbox') {
    const scenario = (acc.conn.settings as { sandboxScenario?: SandboxAdsScenario }).sandboxScenario;
    if (scenario) deps.external.sandboxScenarios.set(acc.conn.id, scenario);
    else deps.external.sandboxScenarios.delete(acc.conn.id);
  }
  return {
    connectionId: acc.conn.id,
    mode: acc.conn.mode,
    accessToken,
    refreshToken,
    adAccountId: acc.res.externalId,
    pageId: acc.pageExternalId,
    instagramActorId: acc.instagramExternalId ?? null,
    loginCustomerId: caps.loginCustomerId ?? null,
    leadWebhook: leadKey ? { url: googleLeadWebhookUrl(deps, acc.conn.id), secret: leadKey } : null,
    currency: acc.res.currency ?? 'EUR',
    timezone: acc.res.timezone ?? 'Europe/Berlin',
    // Bilddaten für den Upload zur Plattform (nur eigene, nicht als Schadsoftware erkannte Dateien des Mandanten)
    ...(tenantId
      ? {
          loadAsset: async (assetId: string) => {
            const row = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => (await tx.select().from(assets).where(eq(assets.id, assetId)))[0] ?? null);
            if (!row || row.scanStatus === 'rejected' || row.scanStatus === 'pending') return null;
            return { data: await deps.storage.get(row.storageKey), mimeType: row.mimeType, filename: row.originalFilename || `${row.id}.${row.mimeType.split('/')[1] ?? 'bin'}` };
          },
        }
      : {}),
  };
}

function platformBudget(c: typeof campaigns.$inferSelect, platform: Platform): number | null {
  if (!c.budgetAmountCents) return null;
  if (c.platforms.length <= 1) return c.budgetAmountCents;
  return c.budgetSplit[platform] ?? null;
}

/** Ads, die in dieser Veröffentlichung übertragen werden: Entwürfe und geänderte Revisionen. */
async function adsToPublish(tx: Tx, campaignId: string, platform: Platform) {
  const rows = await tx.select().from(ads).where(and(eq(ads.campaignId, campaignId), eq(ads.platform, platform), ne(ads.status, 'archived')));
  return rows.filter((a) => a.publishedRevision === null || a.publishedRevision !== a.revision);
}

/** Bereits veröffentlichte, laufende Anzeigen, die noch keine Retargeting-Variante haben */
async function liveAdsWithoutRetargeting(tx: Tx, campaignId: string, exclude: string[]) {
  const rows = await tx.select().from(ads).where(and(eq(ads.campaignId, campaignId), eq(ads.platform, 'meta'), isNotNull(ads.publishedRevision), inArray(ads.status, ['active', 'in_review'])));
  return rows.filter((a) => !exclude.includes(a.id) && a.externalIds.ad && !a.externalIds.ad_rt);
}

export interface RetargetingPlan {
  /** Gewünschte Einstellung (Kampagne) */
  settings: RetargetingSettings;
  /** Retargeting soll bei Meta laufen */
  active: boolean;
  split: { mainCents: number; retargetingCents: number } | null;
  /** Bei Meta umgesetzter Stand */
  applied: RetargetingAppliedState | null;
  existing: Record<string, string>;
  missingRtAds: (typeof ads.$inferSelect)[];
  /** Website-Besucher (Meta-Pixel) als Quelle: Pixel und Pfade der veröffentlichten OKUN-Seiten der Kampagne */
  website: { pixelId: string; paths: string[] } | null;
  /** Es gibt Retargeting-Änderungen zu übertragen, auch ohne neue Anzeigen */
  pending: boolean;
}

/** Pixel und Seitenpfade für die Quelle „Website-Besucher“ (nur mit eingerichtetem Tracking) */
async function retargetingWebsite(tx: Tx, c: CampaignRow): Promise<RetargetingPlan['website']> {
  if (!c.retargeting?.enabled || !c.retargeting.sources.includes('website')) return null;
  const t = await trackingRow(tx);
  if (!t?.enabled || !t.metaPixelId) return null;
  const [tenant] = await tx.select({ slug: tenants.slug }).from(tenants).limit(1);
  const pages = await tx.select({ slug: landingPages.slug }).from(landingPages).where(and(eq(landingPages.campaignId, c.id), eq(landingPages.status, 'published')));
  const webForms = await tx.select({ id: forms.id }).from(forms).where(and(eq(forms.campaignId, c.id), eq(forms.channel, 'web'), eq(forms.status, 'ready')));
  const paths = [...pages.map((p) => `/p/${tenant?.slug}/${p.slug}`), ...webForms.map((f) => `/p/f/${f.id}`)];
  return paths.length && tenant ? { pixelId: t.metaPixelId, paths } : null;
}

/**
 * Retargeting-Plan einer Meta-Kampagne: Was soll laufen, was läuft bereits bei Meta, was ist zu übertragen
 * (Zielgruppe, Anzeigengruppe, Budgetaufteilung, Retargeting-Varianten bereits laufender Anzeigen)?
 */
export function retargetingPlan(c: CampaignRow, row: { externalIds: Record<string, string>; retargetingState: RetargetingAppliedState | null } | null, budgetCents: number, missingRtAds: AdRow[], website: RetargetingPlan['website'] = null): RetargetingPlan | null {
  if (!c.platforms.includes('meta')) return null;
  const settings = retargetingOf(c.retargeting);
  const applied = row?.retargetingState ?? null;
  if (!c.retargeting?.enabled && !applied?.enabled) return null;
  const active = Boolean(c.retargeting?.enabled);
  const split = active && budgetCents > 0 ? retargetingSplit(budgetCents, settings.sharePercent) : null;
  const sameSources = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const pending = active
    ? !applied?.enabled ||
      applied.sharePercent !== settings.sharePercent ||
      applied.windowDays !== settings.windowDays ||
      !sameSources(applied.sources, settings.sources) ||
      applied.mainCents !== split?.mainCents ||
      applied.retargetingCents !== split?.retargetingCents ||
      missingRtAds.length > 0
    : Boolean(applied?.enabled);
  return { settings, active, split, applied, existing: row?.externalIds ?? {}, missingRtAds: active ? missingRtAds : [], website: active ? website : null, pending };
}

export async function preflightCampaign(deps: CoreDeps, tx: Tx, campaignId: string, onlyPlatforms?: Platform[]) {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) throw notFound('Kampagne');
  const evaluation = await evaluateCampaign(tx, c);
  const now = new Date();
  const [tariff] = await tx.select({ id: tariffContracts.id, tariff: tariffContracts.tariff }).from(tariffContracts).where(eq(tariffContracts.status, 'active')).limit(1);
  const selected = (onlyPlatforms ?? c.platforms).filter((p) => c.platforms.includes(p));
  const campaignIssues: PreflightIssue[] = evaluation.issues
    .filter((i) => i.severity === 'blocker' && (!i.platform || selected.includes(i.platform)))
    .map((i) => ({ code: `draft_${i.step}`, severity: 'blocker' as const, message: i.message, fixPath: c.status === 'draft' ? `/campaigns/${c.id}/setup` : `/campaigns/${c.id}/settings` }));
  if (!tariff) campaignIssues.push({ code: 'no_tariff', severity: 'blocker', message: 'Es ist noch kein Preismodell gebucht (Growth Subscription oder Growth Performance).', fixPath: '/settings/billing' });
  if (c.endDate && c.endDate < now.toISOString().slice(0, 10)) campaignIssues.push({ code: 'ended', severity: 'blocker', message: 'Das Enddatum der Kampagne liegt in der Vergangenheit.', fixPath: `/campaigns/${c.id}/settings` });
  if (c.startDate && c.startDate < now.toISOString().slice(0, 10)) campaignIssues.push({ code: 'start_past', severity: 'warning', message: 'Das Startdatum liegt in der Vergangenheit – die Auslieferung beginnt nach Freigabe und Plattformprüfung.' });

  const platforms: PlatformPreflight[] = [];
  for (const platform of selected) {
    const issues: PreflightIssue[] = [];
    const acc = await accountFor(tx, platform);
    if (!acc) issues.push({ code: 'no_account', severity: 'blocker', message: `Kein ${NAME[platform]}-Werbekonto verbunden.`, fixPath: '/settings/integrations' });
    else {
      // Fehlende bzw. gescheiterte Zahlung blockiert; nicht prüfbarer Status (z. B. eingeschränkter API-Zugang) ist ein Hinweis
      if (acc.res.paymentStatus === 'missing' || acc.res.paymentStatus === 'failed') issues.push({ code: 'payment', severity: 'blocker', message: `${NAME[platform]}: Für das Werbekonto ist keine gültige Zahlungsmethode bestätigt.`, fixPath: '/settings/integrations' });
      else if (acc.res.paymentStatus !== 'ok') issues.push({ code: 'payment_unknown', severity: 'warning', message: `${NAME[platform]}: Der Zahlungsstatus des Werbekontos ließ sich nicht prüfen – bitte sicherstellen, dass im Werbekonto eine Zahlungsmethode hinterlegt ist. Ohne Zahlungsmethode liefert die Plattform nicht aus.` });
      if (!acc.res.permissionsOk) issues.push({ code: 'permissions', severity: 'blocker', message: `${NAME[platform]}: Die Berechtigungen für das Werbekonto reichen nicht aus.`, fixPath: '/settings/integrations' });
      if (platform === 'meta' && !acc.pageExternalId) issues.push({ code: 'page', severity: 'blocker', message: 'Meta: Keine Facebook-Seite für die Anzeigenidentität verbunden.', fixPath: '/settings/integrations' });
      if (!publisherFor(deps, platform, acc.conn.mode)) issues.push({ code: 'live_unavailable', severity: 'blocker', message: `Die Live-Veröffentlichung für ${NAME[platform]} ist in diesem Entwicklungsstand noch nicht freigeschaltet.`, fixPath: '/settings/integrations' });
      // SA29: stufenweise Freischaltung echter Veröffentlichungen je Kunde (Feature Flag, Zuweisung vor Standard)
      if (acc.conn.mode === 'live' && !(await isFeatureEnabled(tx, `live_publishing_${platform}`))) {
        issues.push({ code: 'live_not_enabled', severity: 'blocker', message: `Die Live-Veröffentlichung für ${NAME[platform]} schaltet OKUN schrittweise frei – für dein Konto ist sie noch nicht aktiv.` });
      }
      if (acc.conn.mode === 'sandbox') issues.push({ code: 'sandbox', severity: 'warning', message: `Testverbindung: ${NAME[platform]} wird nur simuliert – keine echte Veröffentlichung, keine Kosten.` });
    }
    const budgetCents = platformBudget(c, platform);
    if (!budgetCents) issues.push({ code: 'budget', severity: 'blocker', message: `Kein Budget für ${NAME[platform]} festgelegt.`, fixPath: `/campaigns/${c.id}/setup` });
    const list = await adsToPublish(tx, c.id, platform);
    const adRows = list.map((a) => ({ id: a.id, name: a.name, revision: a.revision, publishedRevision: a.publishedRevision, status: a.status, issues: validateAd(a) }));
    const [platformRow] = platform === 'meta' ? await tx.select({ externalIds: campaignPlatforms.externalIds, retargetingState: campaignPlatforms.retargetingState }).from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, c.id), eq(campaignPlatforms.platform, 'meta'))) : [];
    const rt = platform === 'meta' ? retargetingPlan(c, platformRow ?? null, budgetCents ?? 0, await liveAdsWithoutRetargeting(tx, c.id, list.map((a) => a.id)), await retargetingWebsite(tx, c)) : null;
    if (rt?.active) issues.push(...retargetingIssues(c, rt));
    if (!adRows.length && !rt?.pending) {
      const anyLive = (await tx.select({ id: ads.id }).from(ads).where(and(eq(ads.campaignId, c.id), eq(ads.platform, platform), isNotNull(ads.publishedRevision))).limit(1)).length > 0;
      issues.push(anyLive ? { code: 'nothing_new', severity: 'blocker', message: `${NAME[platform]}: Keine neuen oder geänderten Anzeigen zu übertragen.` } : { code: 'no_ads', severity: 'blocker', message: `Für ${NAME[platform]} ist noch keine Anzeige vorbereitet.`, fixPath: `/campaigns/${c.id}/ads` });
    }
    for (const a of adRows) for (const i of a.issues.filter((x) => x.severity === 'blocker')) issues.push({ code: `ad_${i.field}`, severity: 'blocker', message: `Anzeige „${a.name}“: ${i.message}`, fixPath: `/campaigns/${c.id}/ads?ad=${a.id}` });
    const path = c.conversionPaths[platform]?.path;
    if (path === 'meta_instant_form' || path === 'google_lead_form') {
      const f = await nativeFormFor(tx, c.id);
      if (!f) issues.push({ code: 'form_missing', severity: 'blocker', message: `${NAME[platform]}: Das Leadformular ist noch nicht eingerichtet.`, fixPath: `/campaigns/${c.id}/ads#leadformular` });
      else if (!f.draft.settings.privacyUrl) issues.push({ code: 'privacy_url', severity: 'blocker', message: 'Für das Leadformular fehlt die Datenschutz-URL.', fixPath: `/campaigns/${c.id}/ads#leadformular` });
    }
    if (acc && (adRows.length || rt?.pending) && publisherFor(deps, platform, acc.conn.mode)) {
      const exclude = platform === 'meta' ? await metaExclusionAudience(tx) : null;
      if (exclude) issues.push({ code: 'customer_list_exclusion', severity: 'warning', message: 'Kundenliste: Leads mit Werbe-Einwilligung werden von neuen Anzeigengruppen ausgeschlossen (keine Werbung mehr für bereits gewonnene Interessenten).' });
      const steps = buildSteps(platform, c, list, await nativeFormFor(tx, c.id), budgetCents ?? 0, null, { pagesBaseUrl: deps.config.PAGES_BASE_URL, advertiserName: await advertiserNameOf(tx), retargeting: rt, excludeAudienceId: exclude });
      const adapterIssues = await publisherFor(deps, platform, acc.conn.mode)!.preflight(adsContext(acc, deps), steps);
      issues.push(...adapterIssues);
    }
    platforms.push({
      platform,
      mode: acc?.conn.mode ?? null,
      account: acc ? { connectionId: acc.conn.id, resourceId: acc.res.id, name: acc.res.name, externalId: acc.res.externalId, currency: acc.res.currency, timezone: acc.res.timezone, paymentStatus: acc.res.paymentStatus, pageExternalId: acc.pageExternalId } : null,
      budgetCents,
      ads: adRows,
      retargeting: rt ? { active: rt.active, pending: rt.pending, sharePercent: rt.settings.sharePercent, split: rt.split, missingRtAds: rt.missingRtAds.length } : null,
      issues,
      ready: !issues.some((i) => i.severity === 'blocker') && !campaignIssues.some((i) => i.severity === 'blocker'),
    });
  }
  return { campaign: c, campaignIssues, platforms, tariff: tariff?.tariff ?? null };
}

const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Startprüfung Retargeting: Mindestbudget je Anzeigengruppe und ehrlicher Hinweis zur Auslieferung */
function retargetingIssues(c: CampaignRow, rt: RetargetingPlan): PreflightIssue[] {
  if (!rt.split) return [];
  const issues: PreflightIssue[] = [];
  const days = c.budgetType === 'total' ? runDays(c.startDate, c.endDate) : 1;
  const perDay = (cents: number) => (days ? cents / days : cents);
  const unit = c.budgetType === 'total' ? 'im Schnitt pro Tag' : 'pro Tag';
  if (perDay(rt.split.retargetingCents) < RETARGETING_MIN_DAILY_CENTS) {
    issues.push({ code: 'rt_budget', severity: 'blocker', message: `Retargeting: ${rt.settings.sharePercent} % des Meta-Budgets ergeben ${euro(Math.floor(perDay(rt.split.retargetingCents)))} ${unit} – Meta braucht mindestens ${euro(RETARGETING_MIN_DAILY_CENTS)} je Anzeigengruppe. Bitte Anteil oder Budget erhöhen.`, fixPath: `/campaigns/${c.id}/settings` });
  }
  if (perDay(rt.split.mainCents) < RETARGETING_MIN_DAILY_CENTS) {
    issues.push({ code: 'rt_budget_main', severity: 'blocker', message: `Retargeting: Für die Neukunden-Anzeigengruppe blieben ${euro(Math.floor(perDay(rt.split.mainCents)))} ${unit} – zu wenig. Bitte Anteil senken oder Budget erhöhen.`, fixPath: `/campaigns/${c.id}/settings` });
  }
  if (rt.settings.sources.includes('website') && !rt.website) {
    issues.push({ code: 'rt_website', severity: 'warning', message: 'Retargeting: Für Website-Besucher fehlt der Meta-Pixel (Einstellungen → Tracking & Einwilligung) oder eine veröffentlichte OKUN-Landingpage dieser Kampagne – diese Quelle bleibt vorerst leer.', fixPath: '/settings/tracking' });
  }
  issues.push({
    code: 'rt_info',
    severity: 'warning',
    message: `Retargeting: ${rt.settings.sharePercent} % des Meta-Budgets (${euro(rt.split.retargetingCents)}${c.budgetType === 'total' ? ' gesamt' : ' pro Tag'}) gehen an Menschen, die in den letzten ${rt.settings.windowDays} Tagen interagiert, aber noch keine Anfrage abgeschickt haben. Meta liefert erst aus, wenn diese Zielgruppe groß genug ist – bis dahin wird dieser Anteil nicht ausgegeben.`,
  });
  return issues;
}

/** Begünstigter und Zahler der Werbung (EU-DSA-Angabe bei Meta): rechtlicher Name des Unternehmens, sonst Kontoname */
async function advertiserNameOf(tx: Tx): Promise<string> {
  const [p] = await tx.select({ legalName: companyProfiles.legalName }).from(companyProfiles).limit(1);
  if (p?.legalName.trim()) return p.legalName.trim();
  const [t] = await tx.select({ name: tenants.name }).from(tenants).limit(1);
  return t?.name ?? '';
}

// ---------------------------------------------------------------- Schritte je Plattform

type CampaignRow = typeof campaigns.$inferSelect;
type AdRow = typeof ads.$inferSelect;
type FormRow = typeof forms.$inferSelect;

function label(c: CampaignRow, platform: Platform, key: string) {
  return `okun-${c.id.slice(0, 8)}-${platform}-${key}`;
}

/**
 * Ziel-URL mit Zuordnungsparametern (F04): Bei von OKUN gehosteten Formularen/Seiten werden Anzeigen-ID (oa)
 * und UTM-Kennung angehängt – Grundlage des Herkunftsnachweises für die Abrechnung (S. 99–101).
 * Externe Websites bleiben unverändert (deren Tracking verantwortet der Kunde; Klick-IDs setzt die Plattform).
 */
export function trackedDestination(url: string | null, opts: { pagesBaseUrl?: string; platform: Platform; campaignId: string; adId: string }): string | null {
  if (!url || !opts.pagesBaseUrl) return url;
  let parsed: URL;
  let pages: URL;
  try {
    parsed = new URL(url);
    pages = new URL(opts.pagesBaseUrl);
  } catch {
    return url;
  }
  if (parsed.origin !== pages.origin || !parsed.pathname.startsWith(pages.pathname.replace(/\/$/, ''))) return url;
  const set = (k: string, v: string) => {
    if (!parsed.searchParams.has(k)) parsed.searchParams.set(k, v);
  };
  set('utm_source', opts.platform === 'meta' ? 'meta' : 'google');
  set('utm_medium', 'paid');
  set('utm_campaign', `${trackingCampaignTag(opts.campaignId)}-${opts.platform}`);
  set('utm_content', opts.adId.slice(0, 8));
  parsed.searchParams.set('oa', opts.adId);
  return parsed.toString();
}

/**
 * Retargeting-Schritte (Meta): Interaktionszielgruppe anlegen bzw. Regel aktualisieren, Retargeting-Anzeigengruppe
 * anlegen bzw. Budget/Status setzen, Budget der Neukunden-Anzeigengruppe anpassen, je Anzeige eine Retargeting-Variante
 * mit demselben Creative. Ausschalten pausiert die Retargeting-Anzeigengruppe und gibt das volle Budget zurück.
 */
function retargetingSteps(c: CampaignRow, rt: RetargetingPlan, list: AdRow[], budget: { type: 'daily' | 'total'; amountCents: number; start: string | null; end: string | null }, adsetPayload: Record<string, unknown>, formStep: string | null): PublishStepSpec[] {
  const steps: PublishStepSpec[] = [];
  const L = (key: string) => label(c, 'meta', key);
  const ex = rt.existing;
  if (!rt.active || !rt.split) {
    // Retargeting ausgeschaltet: Retargeting-Anzeigengruppe pausieren, Neukunden-Anzeigengruppe wieder mit vollem Budget
    if (ex.adset_rt) steps.push({ key: 'adset_rt:off', kind: 'adset_update', idempotencyLabel: L('adset-rt-off'), payload: { targetRef: 'adset_rt', status: 'paused' }, dependsOn: [] });
    if (ex.adset) steps.push({ key: `adset:budget:${budget.type}:${budget.amountCents}`, kind: 'adset_update', idempotencyLabel: L('adset-budget'), payload: { targetRef: 'adset', budget: { type: budget.type, amountCents: budget.amountCents } }, dependsOn: [] });
    return steps;
  }
  const s = rt.settings;
  const sourcesKey = [...s.sources].sort().join('+');
  // Website-Pfade (neue Landingpages) ändern die Regel ebenfalls
  const websiteKey = rt.website ? `${rt.website.pixelId}:${rt.website.paths.join(',')}` : '';
  const audienceChanged = !rt.applied?.enabled || rt.applied.windowDays !== s.windowDays || [...rt.applied.sources].sort().join('+') !== sourcesKey || (rt.applied.websiteKey ?? '') !== websiteKey;
  // Zielgruppe nur anlegen bzw. ihre Regel aktualisieren, wenn sie fehlt oder sich Quellen/Zeitfenster geändert haben
  let audienceKey = 'audience_rt';
  if (!ex.audience_rt || audienceChanged) {
    audienceKey = `audience:rt:${s.windowDays}d:${sourcesKey}`;
    steps.push({
      key: audienceKey,
      kind: 'custom_audience',
      idempotencyLabel: L('aud-rt'),
      payload: { name: `${c.name} – Retargeting`, sources: s.sources, windowDays: s.windowDays, formStep, website: rt.website, existingId: ex.audience_rt ?? null },
      dependsOn: formStep ? [formStep] : [],
    });
  }
  const rtBudget = { type: budget.type, amountCents: rt.split.retargetingCents };
  if (!ex.adset_rt) {
    steps.push({ key: 'adset_rt', kind: 'adset', idempotencyLabel: L('adset-rt'), payload: { ...adsetPayload, name: `${c.name} – Retargeting`, budget: { ...budget, amountCents: rt.split.retargetingCents }, audienceStep: audienceKey, role: 'retargeting' }, dependsOn: ['campaign', audienceKey] });
  } else if (!rt.applied?.enabled || rt.applied.retargetingCents !== rt.split.retargetingCents) {
    steps.push({ key: `adset_rt:on:${rtBudget.type}:${rtBudget.amountCents}`, kind: 'adset_update', idempotencyLabel: L('adset-rt-on'), payload: { targetRef: 'adset_rt', budget: rtBudget, status: 'active' }, dependsOn: [] });
  }
  // Bestehende Neukunden-Anzeigengruppe auf ihren Anteil setzen (neu angelegte erhält ihn bereits beim Anlegen)
  if (ex.adset && (!rt.applied?.enabled || rt.applied.mainCents !== rt.split.mainCents)) {
    steps.push({ key: `adset:budget:${budget.type}:${rt.split.mainCents}`, kind: 'adset_update', idempotencyLabel: L('adset-budget'), payload: { targetRef: 'adset', budget: { type: budget.type, amountCents: rt.split.mainCents } }, dependsOn: [] });
  }
  for (const a of list) {
    steps.push({ key: `ad_rt:${a.id}:r${a.revision}`, kind: 'ad', idempotencyLabel: L(`adrt-${a.id.slice(0, 8)}-r${a.revision}`), payload: { name: `${a.name} · Retargeting`, adsetStep: 'adset_rt', creativeStep: `creative:${a.id}:r${a.revision}` }, dependsOn: ['adset_rt', `creative:${a.id}:r${a.revision}`] });
  }
  for (const a of rt.missingRtAds) {
    steps.push({ key: `ad_rt:${a.id}:r${a.publishedRevision}`, kind: 'ad', idempotencyLabel: L(`adrt-${a.id.slice(0, 8)}-r${a.publishedRevision}`), payload: { name: `${a.name} · Retargeting`, adsetStep: 'adset_rt', sourceAdId: a.externalIds.ad }, dependsOn: ['adset_rt'] });
  }
  return steps;
}

/** Zerlegt die Veröffentlichung in idempotente Schritte (P02/P31). */
export function buildSteps(platform: Platform, c: CampaignRow, list: AdRow[], form: FormRow | null, budgetCents: number, creativeAssets: Record<string, string> | null, opts: { pagesBaseUrl?: string; advertiserName?: string; retargeting?: RetargetingPlan | null; excludeAudienceId?: string | null } = {}): PublishStepSpec[] {
  const dest = (a: AdRow) => trackedDestination(a.destinationUrl, { pagesBaseUrl: opts.pagesBaseUrl, platform, campaignId: c.id, adId: a.id });
  const steps: PublishStepSpec[] = [];
  const budget = { type: c.budgetType ?? 'daily', amountCents: budgetCents, start: c.startDate, end: c.endDate };
  const geo = c.audience?.regions ?? [];
  const native = platform === 'meta' ? c.conversionPaths.meta?.path === 'meta_instant_form' : c.conversionPaths.google?.path === 'google_lead_form';
  if (platform === 'meta') {
    const rt = opts.retargeting ?? null;
    const rtOn = Boolean(rt?.active && rt.split);
    // Mit Retargeting erhält die Neukunden-Anzeigengruppe nur ihren Anteil – zusammen nie mehr als das Meta-Budget
    const mainBudget = rtOn ? { ...budget, amountCents: rt!.split!.mainCents } : budget;
    // Kundenliste (nur Leads mit Werbe-Einwilligung) von neuen Anzeigengruppen ausschließen
    const adsetPayload = { name: `${c.name} – Zielgruppe`, budget: mainBudget, optimizationGoal: native ? 'LEAD_GENERATION' : 'LINK_CLICKS', destination: native ? 'instant_form' : 'website', billingEvent: 'IMPRESSIONS', geo, audience: c.audience, advertiserName: opts.advertiserName ?? null, ...(opts.excludeAudienceId ? { excludedAudiences: [opts.excludeAudienceId] } : {}) };
    steps.push({ key: 'campaign', kind: 'campaign', idempotencyLabel: label(c, platform, 'campaign'), payload: { name: c.name, objective: native ? 'OUTCOME_LEADS' : 'OUTCOME_TRAFFIC', specialAdCategories: [], status: 'PAUSED' }, dependsOn: [] });
    steps.push({ key: 'adset', kind: 'adset', idempotencyLabel: label(c, platform, 'adset'), payload: adsetPayload, dependsOn: ['campaign'] });
    if (native && form) steps.push({ key: 'lead_form', kind: 'lead_form', idempotencyLabel: label(c, platform, `form-r${form.revision}`), payload: { name: form.name, definition: form.draft }, dependsOn: [] });
    for (const a of list) {
      const r = `${a.id.slice(0, 8)}-r${a.revision}`;
      const versionId = a.creativeVersionIds[0];
      steps.push({ key: `image_asset:${a.id}:r${a.revision}`, kind: 'image_asset', idempotencyLabel: label(c, platform, `img-${r}`), payload: { creativeVersionId: versionId ?? null, assetId: versionId ? (creativeAssets?.[versionId] ?? null) : null }, dependsOn: [] });
      steps.push({ key: `creative:${a.id}:r${a.revision}`, kind: 'creative', idempotencyLabel: label(c, platform, `cr-${r}`), payload: { name: a.name, content: a.content, destination: a.destination, destinationUrl: dest(a), imageStep: `image_asset:${a.id}:r${a.revision}` }, dependsOn: [`image_asset:${a.id}:r${a.revision}`, ...(native && form ? ['lead_form'] : [])] });
      steps.push({ key: `ad:${a.id}:r${a.revision}`, kind: 'ad', idempotencyLabel: label(c, platform, `ad-${r}`), payload: { name: a.name, status: 'ACTIVE', imageStep: `image_asset:${a.id}:r${a.revision}`, creativeStep: `creative:${a.id}:r${a.revision}` }, dependsOn: ['adset', `creative:${a.id}:r${a.revision}`] });
    }
    if (rt) steps.push(...retargetingSteps(c, rt, list, budget, adsetPayload, native && form ? 'lead_form' : null));
  } else {
    steps.push({ key: 'campaign', kind: 'campaign', idempotencyLabel: label(c, platform, 'campaign'), payload: { name: c.name, channel: 'SEARCH', destination: native ? 'lead_form' : 'website', budget, geo, status: 'PAUSED' }, dependsOn: [] });
    steps.push({ key: 'ad_group', kind: 'ad_group', idempotencyLabel: label(c, platform, 'adgroup'), payload: { name: `${c.name} – Anzeigengruppe` }, dependsOn: ['campaign'] });
    if (native && form) steps.push({ key: 'lead_form', kind: 'lead_form_asset', idempotencyLabel: label(c, platform, `form-r${form.revision}`), payload: { name: form.name, definition: form.draft, advertiserName: opts.advertiserName ?? null, cta: list[0]?.content.cta ?? 'SIGN_UP' }, dependsOn: ['campaign'] });
    for (const a of list) {
      const r = `${a.id.slice(0, 8)}-r${a.revision}`;
      steps.push({ key: `keywords:${a.id}:r${a.revision}`, kind: 'keywords', idempotencyLabel: label(c, platform, `kw-${r}`), payload: { keywords: a.content.keywords, negativeKeywords: a.content.negativeKeywords }, dependsOn: ['ad_group'] });
      steps.push({ key: `ad:${a.id}:r${a.revision}`, kind: 'responsive_search_ad', idempotencyLabel: label(c, platform, `rsa-${r}`), payload: { headlines: a.content.headlines, descriptions: a.content.descriptions, finalUrl: dest(a) }, dependsOn: ['ad_group'] });
    }
  }
  // Nur Retargeting ausschalten schaltet eine (ggf. pausierte) Kampagne nicht wieder ein
  const onlyRetargetingOff = platform === 'meta' && !list.length && opts.retargeting && !opts.retargeting.active;
  if (!onlyRetargetingOff) steps.push({ key: 'activate', kind: 'activate', idempotencyLabel: label(c, platform, `activate-${list.map((a) => `${a.id.slice(0, 4)}r${a.revision}`).join('')}${opts.retargeting?.active ? `-rt${opts.retargeting.settings.sharePercent}` : ''}`), payload: {}, dependsOn: ['campaign'] });
  return steps;
}

// ---------------------------------------------------------------- Freigabe & Veröffentlichung (P28, P29)

function snapshotOf(pre: Awaited<ReturnType<typeof preflightCampaign>>) {
  const c = pre.campaign;
  return {
    campaignId: c.id,
    campaignRevision: c.revision,
    budgetType: c.budgetType,
    startDate: c.startDate,
    endDate: c.endDate,
    hardSpendLimitCents: c.hardSpendLimitCents,
    tariff: pre.tariff,
    platforms: pre.platforms.map((p) => ({ platform: p.platform, accountResourceId: p.account?.resourceId ?? null, mode: p.mode, budgetCents: p.budgetCents, ads: p.ads.map((a) => ({ id: a.id, revision: a.revision })), ...(p.retargeting ? { retargeting: p.retargeting } : {}) })),
    // Freigabe gilt nur für genau diese Retargeting-Einstellung
    ...(c.retargeting && c.platforms.includes('meta') ? { retargeting: retargetingOf(c.retargeting) } : {}),
  };
}

export const requestPublish = defineAction({
  name: 'campaign.requestPublish',
  title: 'Veröffentlichung vorbereiten',
  description: 'Führt die Startprüfung aus und erstellt eine Freigabeübersicht (Plattformen, Konten, Budgets, Anzeigen). Veröffentlicht nichts.',
  input: z.object({ campaignId: z.uuid(), platforms: z.array(z.enum(PLATFORMS)).min(1).max(2) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const pre = await preflightCampaign(ctx.deps, ctx.tx, input.campaignId, input.platforms);
    const blockers = [...pre.campaignIssues, ...pre.platforms.flatMap((p) => p.issues)].filter((i) => i.severity === 'blocker');
    if (blockers.length) throw precondition(`Startprüfung nicht bestanden: ${blockers.map((b) => b.message).join(' · ')}`, { issues: blockers });
    const snapshot = snapshotOf(pre);
    const snapshotHash = sha256Hex(stableStringify(snapshot));
    // Offene, ältere Freigabeanfragen dieser Kampagne verfallen
    await ctx.tx.update(approvals).set({ decision: 'expired' }).where(and(eq(approvals.subjectId, input.campaignId), eq(approvals.kind, 'publish'), eq(approvals.decision, 'pending')));
    const [a] = await ctx.tx
      .insert(approvals)
      .values({ tenantId: ctx.tenantId, kind: 'publish', subjectType: 'campaign', subjectId: input.campaignId, snapshot, snapshotHash, requestedBy: ctx.actor.userId, requestedByType: ctx.actor.type, expiresAt: new Date(Date.now() + 24 * 3600_000) })
      .returning({ id: approvals.id });
    if (ctx.actor.type === 'ai') {
      await notify(ctx.tx, { tenantId: ctx.tenantId, type: 'approval_required', title: `Freigabe erforderlich: Veröffentlichung „${pre.campaign.name}“`, body: 'Growth AI hat die Veröffentlichung vorbereitet. Bitte prüfen und freigeben.', linkPath: `/campaigns/${input.campaignId}/ads`, isApproval: true, dedupeKey: `approval:${a!.id}` });
    }
    return {
      data: { approvalId: a!.id, snapshotHash, snapshot, warnings: [...pre.campaignIssues, ...pre.platforms.flatMap((p) => p.issues)].filter((i) => i.severity === 'warning') },
      summary: `Veröffentlichung für ${input.platforms.map((p) => NAME[p]).join(' und ')} vorbereitet – Freigabe ausstehend`,
      object: { type: 'approval', id: a!.id, linkPath: `/campaigns/${input.campaignId}/ads` },
    };
  },
});

export const publishCampaign = defineAction({
  name: 'campaign.publish',
  title: 'Kampagne veröffentlichen',
  description: 'Gibt die vorbereitete Veröffentlichung frei und startet je Plattform einen getrennten Publishing-Auftrag. Nur durch berechtigte Nutzer, nie durch Growth AI.',
  input: z.object({ approvalId: z.uuid(), snapshotHash: z.string().length(64), confirm: z.literal(true) }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const [ap] = await ctx.tx.select().from(approvals).where(eq(approvals.id, input.approvalId));
    if (!ap || ap.kind !== 'publish') throw notFound('Freigabeanfrage');
    if (ap.decision !== 'pending') throw precondition('Diese Freigabeanfrage ist nicht mehr offen. Bitte die Veröffentlichung erneut vorbereiten.');
    if (ap.expiresAt && ap.expiresAt < new Date()) throw precondition('Die Freigabeanfrage ist abgelaufen. Bitte erneut prüfen.');
    if (ap.snapshotHash !== input.snapshotHash) throw conflict('Die Freigabe bezieht sich auf eine andere Fassung.');
    const snap = ap.snapshot as ReturnType<typeof snapshotOf>;
    const platformsRequested = snap.platforms.map((p) => p.platform);
    const pre = await preflightCampaign(ctx.deps, ctx.tx, snap.campaignId, platformsRequested);
    const now = snapshotOf(pre);
    if (sha256Hex(stableStringify(now)) !== ap.snapshotHash) throw conflict('Der Entwurf wurde seit der Prüfung geändert. Bitte die Freigabeübersicht erneut prüfen.');
    const blockers = [...pre.campaignIssues, ...pre.platforms.flatMap((p) => p.issues)].filter((i) => i.severity === 'blocker');
    if (blockers.length) throw precondition(`Startprüfung nicht bestanden: ${blockers.map((b) => b.message).join(' · ')}`, { issues: blockers });

    await ctx.tx.update(approvals).set({ decision: 'approved', decidedBy: ctx.actor.userId, decidedAt: new Date() }).where(eq(approvals.id, ap.id));
    const [req] = await ctx.tx
      .insert(publishRequests)
      .values({ tenantId: ctx.tenantId, campaignId: snap.campaignId, approvalId: ap.id, idempotencyKey: `approval:${ap.id}`, platforms: platformsRequested, status: 'queued', requestedBy: ctx.actor.userId })
      .returning();
    const jobIds: string[] = [];
    for (const p of pre.platforms) {
      const [row] = await ctx.tx.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, snap.campaignId), eq(campaignPlatforms.platform, p.platform)));
      const values = {
        connectionId: p.account!.connectionId,
        adAccountResourceId: p.account!.resourceId,
        campaignType: p.platform === 'meta' ? ('meta_leads' as const) : ('google_search' as const),
        budgetCents: p.budgetCents,
        status: 'submitting' as PlatformStatus,
        statusDetail: 'Übermittlung beauftragt',
        lastError: null,
        updatedAt: new Date(),
      };
      if (row) await ctx.tx.update(campaignPlatforms).set(values).where(eq(campaignPlatforms.id, row.id));
      else await ctx.tx.insert(campaignPlatforms).values({ tenantId: ctx.tenantId, campaignId: snap.campaignId, platform: p.platform, ...values });
      const [job] = await ctx.tx.insert(publishJobs).values({ tenantId: ctx.tenantId, publishRequestId: req!.id, campaignId: snap.campaignId, platform: p.platform, mode: p.mode ?? 'sandbox', status: 'queued' }).returning({ id: publishJobs.id });
      jobIds.push(job!.id);
      if (p.ads.length) await ctx.tx.update(ads).set({ status: 'submitting', updatedAt: new Date() }).where(inArray(ads.id, p.ads.map((a) => a.id)));
      await enqueueJob(ctx.tx, 'publishing.run', { tenantId: ctx.tenantId, payload: { publishJobId: job!.id }, singletonKey: `publish:${job!.id}` });
    }
    await ctx.tx.update(campaigns).set({ status: pre.campaign.status === 'draft' ? 'active' : pre.campaign.status, everPublished: true, updatedAt: new Date() }).where(eq(campaigns.id, snap.campaignId));
    const sandbox = pre.platforms.every((p) => p.mode === 'sandbox');
    return {
      data: { publishRequestId: req!.id, jobIds, sandbox },
      summary: `Veröffentlichung beauftragt: ${platformsRequested.map((p) => NAME[p]).join(' und ')} werden getrennt übermittelt. Aktiv erst nach Bestätigung der Plattform${sandbox ? ' (Testmodus – keine echte Veröffentlichung)' : ''}.`,
      object: { type: 'publish_request', id: req!.id, linkPath: `/campaigns/${snap.campaignId}/ads` },
    };
  },
});

export const retryPublishJob = defineAction({
  name: 'publishing.retry',
  title: 'Veröffentlichung wiederholen',
  description: 'Wiederholt einen fehlgeschlagenen Plattform-Auftrag. Bereits angelegte Objekte werden nicht erneut erstellt.',
  input: z.object({ publishJobId: z.uuid() }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, input) {
    const [job] = await ctx.tx.select().from(publishJobs).where(eq(publishJobs.id, input.publishJobId));
    if (!job) throw notFound('Publishing-Auftrag');
    if (!['error', 'blocked'].includes(job.status)) throw precondition('Nur fehlgeschlagene Aufträge können wiederholt werden.');
    const pre = await preflightCampaign(ctx.deps, ctx.tx, job.campaignId, [job.platform]);
    const blockers = pre.platforms.flatMap((p) => p.issues).filter((i) => i.severity === 'blocker' && i.code !== 'nothing_new' && i.code !== 'no_ads');
    if (blockers.length) throw precondition(`Startprüfung nicht bestanden: ${blockers.map((b) => b.message).join(' · ')}`, { issues: blockers });
    await ctx.tx.update(publishJobs).set({ status: 'queued', lastError: null, blockers: [], updatedAt: new Date() }).where(eq(publishJobs.id, job.id));
    await ctx.tx.update(campaignPlatforms).set({ status: 'submitting', statusDetail: 'Wiederholung beauftragt', lastError: null, updatedAt: new Date() }).where(and(eq(campaignPlatforms.campaignId, job.campaignId), eq(campaignPlatforms.platform, job.platform)));
    await enqueueJob(ctx.tx, 'publishing.run', { tenantId: ctx.tenantId, payload: { publishJobId: job.id }, singletonKey: `publish:${job.id}:retry:${job.attempt}` });
    return { data: { publishJobId: job.id }, summary: `${NAME[job.platform]}: Wiederholung beauftragt – bereits angelegte Objekte werden nicht dupliziert`, object: { type: 'publish_job', id: job.id, linkPath: `/campaigns/${job.campaignId}/ads` } };
  },
});

/** Pausieren/Fortsetzen (C03, P33) – Ausführung im Worker, Status erst nach Plattformbestätigung. */
export const setCampaignDelivery = defineAction({
  name: 'campaign.setDelivery',
  title: 'Kampagne pausieren oder fortsetzen',
  description: 'Pausiert oder setzt die Auslieferung je Plattform fort. Der neue Status gilt erst nach Bestätigung der Plattform.',
  input: z.object({ campaignId: z.uuid(), platform: z.enum(PLATFORMS).optional(), state: z.enum(['active', 'paused']) }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: true,
  async handler(ctx, input) {
    const rows = await ctx.tx
      .select()
      .from(campaignPlatforms)
      .where(and(eq(campaignPlatforms.campaignId, input.campaignId), isNotNull(campaignPlatforms.externalCampaignId), input.platform ? eq(campaignPlatforms.platform, input.platform) : undefined));
    const eligible = rows.filter((r) => (input.state === 'paused' ? ['active', 'in_review'].includes(r.status) : r.status === 'paused'));
    if (!eligible.length) throw precondition(input.state === 'paused' ? 'Keine laufende Plattformkampagne zum Pausieren.' : 'Keine pausierte Plattformkampagne zum Fortsetzen.');
    for (const r of eligible) {
      await ctx.tx.update(campaignPlatforms).set({ statusDetail: input.state === 'paused' ? 'Pausierung beauftragt – Bestätigung ausstehend' : 'Fortsetzung beauftragt – Bestätigung ausstehend', updatedAt: new Date() }).where(eq(campaignPlatforms.id, r.id));
      await enqueueJob(ctx.tx, 'publishing.setDelivery', { tenantId: ctx.tenantId, payload: { campaignPlatformId: r.id, state: input.state }, singletonKey: `delivery:${r.id}:${input.state}:${Date.now()}` });
    }
    return {
      data: { platforms: eligible.map((r) => r.platform) },
      summary: `${input.state === 'paused' ? 'Pausierung' : 'Fortsetzung'} an ${eligible.map((r) => NAME[r.platform]).join(' und ')} übermittelt – Bestätigung der Plattform ausstehend`,
      object: { type: 'campaign', id: input.campaignId, linkPath: `/campaigns/${input.campaignId}/ads` },
    };
  },
});

/** Einzelne Anzeige pausieren/fortsetzen (P33, A03) – Ausführung im Worker, Status erst nach Plattformbestätigung. */
export const setAdDelivery = defineAction({
  name: 'ad.setDelivery',
  title: 'Anzeige pausieren oder fortsetzen',
  description: 'Pausiert oder setzt eine einzelne veröffentlichte Anzeige fort. Der neue Status gilt erst nach Bestätigung der Plattform.',
  input: z.object({ adId: z.uuid(), state: z.enum(['active', 'paused']) }),
  permission: 'campaign:publish',
  effect: 'external',
  aiExposed: true,
  async handler(ctx, input) {
    const [ad] = await ctx.tx.select().from(ads).where(eq(ads.id, input.adId));
    if (!ad) throw notFound('Die Anzeige');
    if (!ad.externalIds.ad) throw precondition('Diese Anzeige ist nicht veröffentlicht.');
    if (input.state === 'paused' && !['active', 'in_review'].includes(ad.status)) throw precondition('Die Anzeige läuft nicht.');
    if (input.state === 'active' && ad.status !== 'paused') throw precondition('Die Anzeige ist nicht pausiert.');
    await enqueueJob(ctx.tx, 'publishing.setAdDelivery', { tenantId: ctx.tenantId, payload: { adId: ad.id, state: input.state }, singletonKey: `ad-delivery:${ad.id}:${input.state}` });
    return {
      data: { adId: ad.id, before: ad.status, requested: input.state },
      summary: `${input.state === 'paused' ? 'Pausierung' : 'Fortsetzung'} der Anzeige „${ad.name}“ an ${NAME[ad.platform]} übermittelt – Bestätigung ausstehend`,
      object: { type: 'ad', id: ad.id, linkPath: `/campaigns/${ad.campaignId}/ads?ad=${ad.id}` },
    };
  },
});

async function applyAdDelivery(deps: CoreDeps, tenantId: string, adId: string, state: 'active' | 'paused') {
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [ad] = await tx.select().from(ads).where(eq(ads.id, adId));
    if (!ad?.externalIds.ad) return null;
    return { ad, acc: await accountFor(tx, ad.platform) };
  });
  if (!data?.acc) return { skipped: 'no_account' };
  const publisher = publisherFor(deps, data.ad.platform, data.acc.conn.mode);
  if (!publisher) return { skipped: 'publisher_unavailable' };
  try {
    await publisher.setDelivery(adsContext(data.acc, deps), data.ad.externalIds.ad!, 'ad', state);
  } catch (err) {
    const e = err instanceof ExternalServiceError ? err : null;
    await withTenant(deps.db.app, { tenantId, userId: null }, (tx) =>
      notify(tx, { tenantId, type: 'publish_status', title: `${NAME[data.ad.platform]}: Anzeige „${data.ad.name}“ – ${state === 'paused' ? 'Pausieren' : 'Fortsetzen'} fehlgeschlagen`, body: err instanceof Error ? err.message : '', linkPath: `/campaigns/${data.ad.campaignId}/ads?ad=${data.ad.id}` }),
    );
    if (!e || e.retryable) throw err;
    return { failed: e.code };
  }
  return syncCampaignPlatform(deps, tenantId, data.ad.campaignId, data.ad.platform);
}

/** Status manuell abgleichen (P30) – Abruf bei der Plattform im Worker. */
export const syncCampaignStatus = defineAction({
  name: 'campaign.syncStatus',
  title: 'Plattformstatus abgleichen',
  description: 'Fragt den aktuellen Status und die Kennzahlen der veröffentlichten Plattformkampagnen ab.',
  input: z.object({ campaignId: z.uuid() }),
  permission: 'campaign:read',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const rows = await ctx.tx.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, input.campaignId), isNotNull(campaignPlatforms.externalCampaignId)));
    if (!rows.length) throw precondition('Diese Kampagne wurde noch auf keiner Plattform veröffentlicht.');
    for (const r of rows) await enqueueJob(ctx.tx, 'publishing.syncCampaign', { tenantId: ctx.tenantId, payload: { campaignId: input.campaignId, platform: r.platform }, singletonKey: `sync:${input.campaignId}:${r.platform}` });
    return { data: { platforms: rows.map((r) => r.platform) }, summary: 'Abgleich mit den Plattformen angestoßen' };
  },
});

// ---------------------------------------------------------------- Abfrage für den Anzeigenmanager

export async function publishingOverview(deps: CoreDeps, tx: Tx, campaignId: string) {
  const pre = await preflightCampaign(deps, tx, campaignId);
  const allAds = await tx.select().from(ads).where(eq(ads.campaignId, campaignId)).orderBy(desc(ads.updatedAt));
  const form = await nativeFormFor(tx, campaignId);
  const [request] = await tx.select().from(publishRequests).where(eq(publishRequests.campaignId, campaignId)).orderBy(desc(publishRequests.createdAt)).limit(1);
  const jobs = request ? await tx.select().from(publishJobs).where(eq(publishJobs.publishRequestId, request.id)) : [];
  const [pending] = await tx.select().from(approvals).where(and(eq(approvals.subjectId, campaignId), eq(approvals.kind, 'publish'), eq(approvals.decision, 'pending'))).orderBy(desc(approvals.createdAt)).limit(1);
  const platformRows = await tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, campaignId));
  return {
    preflight: { campaignIssues: pre.campaignIssues, platforms: pre.platforms, tariff: pre.tariff },
    ads: allAds.map((a) => ({ ...a, issues: validateAd(a) })),
    nativeForm: form,
    latestRequest: request ?? null,
    jobs,
    pendingApproval: pending && (!pending.expiresAt || pending.expiresAt > new Date()) ? { id: pending.id, snapshot: pending.snapshot, snapshotHash: pending.snapshotHash, createdAt: pending.createdAt, requestedByType: pending.requestedByType } : null,
    platformRows,
  };
}

// ---------------------------------------------------------------- Worker

async function saveStep(deps: CoreDeps, tenantId: string, jobId: string, step: PublishStep) {
  await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [job] = await tx.select({ steps: publishJobs.steps }).from(publishJobs).where(eq(publishJobs.id, jobId));
    const steps = (job?.steps ?? []).filter((s) => s.key !== step.key);
    steps.push(step);
    await tx.update(publishJobs).set({ steps, updatedAt: new Date() }).where(eq(publishJobs.id, jobId));
  });
}

async function aggregateRequest(tx: Tx, requestId: string) {
  const jobs = await tx.select({ status: publishJobs.status }).from(publishJobs).where(eq(publishJobs.publishRequestId, requestId));
  const failed = jobs.filter((j) => ['error', 'blocked', 'rejected'].includes(j.status)).length;
  const done = jobs.filter((j) => ['submitted', 'in_review', 'active'].includes(j.status)).length;
  const status = done === jobs.length ? 'completed' : failed === jobs.length ? 'failed' : done + failed === jobs.length ? 'partially_completed' : 'running';
  await tx.update(publishRequests).set({ status, ...(status !== 'running' ? { finishedAt: new Date() } : {}) }).where(eq(publishRequests.id, requestId));
}

export async function runPublishJob(deps: CoreDeps, tenantId: string, publishJobId: string) {
  const loaded = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [job] = await tx.select().from(publishJobs).where(eq(publishJobs.id, publishJobId));
    if (!job) return null;
    if (['submitted', 'in_review', 'active'].includes(job.status)) return { done: true as const, job };
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, job.campaignId));
    const [row] = await tx.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, job.campaignId), eq(campaignPlatforms.platform, job.platform)));
    const acc = await accountFor(tx, job.platform);
    const list = await adsToPublish(tx, job.campaignId, job.platform);
    const form = await nativeFormFor(tx, job.campaignId);
    const missingRt = job.platform === 'meta' ? await liveAdsWithoutRetargeting(tx, job.campaignId, list.map((a) => a.id)) : [];
    const website = job.platform === 'meta' && c ? await retargetingWebsite(tx, c) : null;
    const excludeAudienceId = job.platform === 'meta' ? await metaExclusionAudience(tx) : null;
    const versionIds = list.flatMap((a) => a.creativeVersionIds);
    const versions = versionIds.length ? await tx.select({ id: creativeVersions.id, render: creativeVersions.renderAssetId, base: creativeVersions.baseAssetId }).from(creativeVersions).where(inArray(creativeVersions.id, versionIds)) : [];
    await tx.update(publishJobs).set({ status: 'submitting', attempt: job.attempt + 1, startedAt: job.startedAt ?? new Date(), updatedAt: new Date() }).where(eq(publishJobs.id, job.id));
    return { done: false as const, job, c: c!, row: row ?? null, acc, list, form, missingRt, website, excludeAudienceId, creativeAssets: Object.fromEntries(versions.map((v) => [v.id, v.render ?? v.base ?? ''])), advertiserName: await advertiserNameOf(tx) };
  });
  if (!loaded) return { skipped: 'job_not_found' };
  if (loaded.done) return { skipped: 'already_submitted' };
  const { job, c, row, acc, list, form, missingRt, creativeAssets, advertiserName } = loaded;
  const rt = job.platform === 'meta' ? retargetingPlan(c, row, row?.budgetCents ?? 0, missingRt, loaded.website) : null;

  const fail = async (code: string, message: string, retryable: boolean, blocked = false) => {
    await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
      await tx.update(publishJobs).set({ status: blocked ? 'blocked' : 'error', lastError: { code, message, retryable }, updatedAt: new Date() }).where(eq(publishJobs.id, job.id));
      await tx
        .update(campaignPlatforms)
        .set({ status: 'error', statusDetail: retryable ? 'Fehler – automatische Wiederholung geplant' : 'Fehler – Eingriff erforderlich', lastError: { code, message, at: new Date().toISOString() }, updatedAt: new Date() })
        .where(and(eq(campaignPlatforms.campaignId, job.campaignId), eq(campaignPlatforms.platform, job.platform)));
      await aggregateRequest(tx, job.publishRequestId);
      if (!retryable) {
        await notify(tx, { tenantId, type: 'publish_status', title: `${NAME[job.platform]}: Veröffentlichung fehlgeschlagen`, body: message, linkPath: `/campaigns/${job.campaignId}/ads`, dedupeKey: `publish-error:${job.id}:${code}` });
        await tx.insert(campaignTasks).values({ tenantId, campaignId: job.campaignId, title: `${NAME[job.platform]}: Veröffentlichungsfehler beheben – ${message.slice(0, 120)}`, kind: 'system', linkPath: `/campaigns/${job.campaignId}/ads`, systemRef: { type: 'publish_error', id: job.id } });
      }
    });
  };

  if (!acc) {
    await fail('no_account', `Kein ${NAME[job.platform]}-Werbekonto verbunden.`, false, true);
    return { failed: 'no_account' };
  }
  const publisher = publisherFor(deps, job.platform, acc.conn.mode);
  if (!publisher) {
    await fail('not_configured', `Live-Veröffentlichung für ${NAME[job.platform]} ist nicht freigeschaltet.`, false, true);
    return { failed: 'not_configured' };
  }
  const ctxA = adsContext(acc, deps, tenantId);
  const specs = buildSteps(job.platform, c, list, form, row?.budgetCents ?? 0, creativeAssets, { pagesBaseUrl: deps.config.PAGES_BASE_URL, advertiserName, retargeting: rt, excludeAudienceId: loaded.excludeAudienceId });
  // Bereits bestehende Plattformobjekte (frühere Veröffentlichungen) nicht erneut anlegen
  const refs: Record<string, string> = { ...(row?.externalIds ?? {}) };
  const previous = new Map(job.steps.map((s) => [s.key, s]));

  for (const spec of specs) {
    const prev = previous.get(spec.key);
    if (prev?.status === 'done' && prev.externalId) {
      refs[spec.key] = prev.externalId;
      continue;
    }
    if (refs[spec.key] && spec.kind !== 'activate') continue;
    try {
      // Nach unklarem Ergebnis (Zeitüberschreitung) zuerst abgleichen, dann ggf. senden (P31)
      let externalId = prev?.status === 'failed' ? await publisher.findExisting(ctxA, spec) : null;
      if (!externalId) externalId = (await publisher.executeStep(ctxA, spec, refs)).externalId;
      refs[spec.key] = externalId;
      await saveStep(deps, tenantId, job.id, { key: spec.key, status: 'done', externalId, at: new Date().toISOString() });
    } catch (err) {
      const e = err instanceof ExternalServiceError ? err : null;
      const message = err instanceof Error ? err.message : String(err);
      await saveStep(deps, tenantId, job.id, { key: spec.key, status: 'failed', error: message, at: new Date().toISOString() });
      const retryable = e ? e.retryable : true;
      if (e?.code === 'token_invalid') await markLiveConnectionExpired(deps, tenantId, acc.conn.id, acc.conn.provider, message);
      await fail(e?.code ?? 'error', message, retryable);
      if (retryable) throw err;
      return { failed: e?.code ?? 'error' };
    }
  }

  await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const externalIds: Record<string, string> = {};
    for (const [k, v] of Object.entries(refs)) {
      if (['campaign', 'adset', 'ad_group', 'lead_form', 'adset_rt', 'audience_rt'].includes(k)) externalIds[k] = v;
      else if (k.startsWith('audience:rt:')) externalIds.audience_rt = v;
    }
    // Umgesetzte Retargeting-Einstellung festhalten (Grundlage für Folgeveröffentlichungen und Budgetänderungen)
    const retargetingState: RetargetingAppliedState | null = rt
      ? rt.active && rt.split
        ? { enabled: true, sharePercent: rt.settings.sharePercent, windowDays: rt.settings.windowDays, sources: rt.settings.sources, mainCents: rt.split.mainCents, retargetingCents: rt.split.retargetingCents, websiteKey: rt.website ? `${rt.website.pixelId}:${rt.website.paths.join(',')}` : '', appliedAt: new Date().toISOString(), audience: rt.applied?.audience ?? null }
        : { ...rt.applied!, enabled: false, mainCents: row?.budgetCents ?? 0, retargetingCents: 0, appliedAt: new Date().toISOString() }
      : (row?.retargetingState ?? null);
    await tx.update(publishJobs).set({ status: 'in_review', finishedAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(publishJobs.id, job.id));
    await tx
      .update(campaignPlatforms)
      .set({ status: 'in_review', statusDetail: `Übermittelt – Prüfung durch ${NAME[job.platform]}`, externalCampaignId: refs.campaign ?? null, externalIds, retargetingState, lastError: null, updatedAt: new Date() })
      .where(and(eq(campaignPlatforms.campaignId, job.campaignId), eq(campaignPlatforms.platform, job.platform)));
    for (const a of list) {
      const adExternal = refs[`ad:${a.id}:r${a.revision}`];
      const rtExternal = refs[`ad_rt:${a.id}:r${a.revision}`];
      await tx
        .update(ads)
        .set({ status: 'in_review', publishedRevision: a.revision, externalIds: { ...a.externalIds, ad: adExternal ?? '', [`r${a.revision}`]: adExternal ?? '', ...(rtExternal ? { ad_rt: rtExternal } : {}) }, campaignPlatformId: row?.id ?? null, updatedAt: new Date() })
        .where(eq(ads.id, a.id));
    }
    for (const a of rt?.missingRtAds ?? []) {
      const rtExternal = refs[`ad_rt:${a.id}:r${a.publishedRevision}`];
      if (rtExternal) await tx.update(ads).set({ externalIds: { ...a.externalIds, ad_rt: rtExternal }, updatedAt: new Date() }).where(eq(ads.id, a.id));
    }
    if (form && refs.lead_form) {
      const [ver] = await tx.select().from(formVersions).where(and(eq(formVersions.formId, form.id), eq(formVersions.versionNo, form.revision)));
      const versionId = ver?.id ?? (await tx.insert(formVersions).values({ tenantId, formId: form.id, versionNo: form.revision, definition: form.draft, note: 'Mit Kampagne veröffentlicht' }).returning({ id: formVersions.id }))[0]!.id;
      await tx
        .insert(formPublications)
        .values({ tenantId, formId: form.id, formVersionId: versionId, target: job.platform === 'meta' ? 'meta_native' : 'google_native', connectionId: acc.conn.id, externalId: refs.lead_form, status: 'ready', compatibility: { ok: true, issues: [] } })
        .onConflictDoNothing();
      await tx.update(forms).set({ status: 'ready', latestVersionNo: form.revision }).where(eq(forms.id, form.id));
    }
    await aggregateRequest(tx, job.publishRequestId);
    await enqueueJob(tx, 'publishing.syncCampaign', { tenantId, payload: { campaignId: job.campaignId, platform: job.platform }, runAt: new Date(Date.now() + 5_000), singletonKey: `sync:${job.campaignId}:${job.platform}` });
  });
  return { submitted: true, steps: specs.length, mode: acc.conn.mode };
}

const STATUS_MAP: Record<string, PlatformStatus> = { in_review: 'in_review', active: 'active', paused: 'paused', rejected: 'rejected', error: 'error', unknown: 'unknown' };

/** Status- und Kennzahlenabgleich je Plattformkampagne (P30, A01). */
export async function syncCampaignPlatform(deps: CoreDeps, tenantId: string, campaignId: string, platform: Platform) {
  const ctxData = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [row] = await tx.select().from(campaignPlatforms).where(and(eq(campaignPlatforms.campaignId, campaignId), eq(campaignPlatforms.platform, platform)));
    if (!row?.externalCampaignId) return null;
    const acc = await accountFor(tx, platform);
    const live = await tx.select().from(ads).where(and(eq(ads.campaignId, campaignId), eq(ads.platform, platform), isNotNull(ads.publishedRevision)));
    const [c] = await tx.select({ name: campaigns.name }).from(campaigns).where(eq(campaigns.id, campaignId));
    return { row, acc, live, name: c?.name ?? '' };
  });
  if (!ctxData?.acc) return { skipped: 'no_account_or_external_campaign' };
  const { row, acc, live, name } = ctxData;
  const publisher = publisherFor(deps, platform, acc.conn.mode);
  if (!publisher) return { skipped: 'publisher_unavailable' };
  const ctxA = adsContext(acc, deps);
  const adExternal = live.flatMap((a) => [a.externalIds.ad, a.externalIds.ad_rt]).filter((x): x is string => Boolean(x));
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  let snap: Awaited<ReturnType<AdsPublisher['fetchStatus']>>;
  let metrics: Awaited<ReturnType<AdsPublisher['fetchMetrics']>>;
  let audience: RetargetingAppliedState['audience'] = null;
  try {
    snap = await publisher.fetchStatus(ctxA, row.externalCampaignId!, adExternal);
    metrics = await publisher.fetchMetrics(ctxA, row.externalCampaignId!, from, to);
    // Größe der Retargeting-Zielgruppe laut Plattform (Hinweis, kein Abbruchgrund)
    const audienceId = row.externalIds.audience_rt;
    if (audienceId && publisher.audienceStatus) {
      try {
        const st = (await publisher.audienceStatus(ctxA, [audienceId]))[audienceId];
        if (st) audience = { ...st, checkedAt: new Date().toISOString() };
      } catch {
        audience = null;
      }
    }
  } catch (err) {
    // Abgelaufene Anmeldung: Verbindung markieren statt endloser Wiederholungen
    if (err instanceof ExternalServiceError && err.code === 'token_invalid') {
      await markLiveConnectionExpired(deps, tenantId, acc.conn.id, acc.conn.provider, err.message);
      return { skipped: 'token_invalid' };
    }
    throw err;
  }
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const newStatus = STATUS_MAP[snap.campaignStatus] ?? 'unknown';
    await tx
      .update(campaignPlatforms)
      .set({ status: newStatus, statusDetail: snap.detail, statusConfirmedAt: new Date(snap.checkedAt), lastSyncedAt: new Date(), updatedAt: new Date() })
      .where(eq(campaignPlatforms.id, row.id));
    for (const a of live) {
      const s = snap.ads[a.externalIds.ad ?? ''];
      if (!s) continue;
      await tx.update(ads).set({ status: STATUS_MAP[s.status] ?? 'unknown', reviewStatus: s.reviewFeedback ?? null, statusConfirmedAt: new Date(snap.checkedAt), lastSyncedAt: new Date() }).where(eq(ads.id, a.id));
      if (s.status === 'rejected' && a.status !== 'rejected') {
        await notify(tx, { tenantId, type: 'ad_rejected', title: `${NAME[platform]}: Anzeige „${a.name}“ abgelehnt`, body: s.reviewFeedback ?? '', linkPath: `/campaigns/${campaignId}/ads?ad=${a.id}`, dedupeKey: `rejected:${a.id}:${a.revision}` });
      }
    }
    if (newStatus !== row.status && (newStatus === 'active' || newStatus === 'rejected')) {
      await notify(tx, { tenantId, type: 'publish_status', title: `${NAME[platform]}: „${name}“ ${newStatus === 'active' ? 'ist aktiv' : 'wurde abgelehnt'}`, body: snap.detail ?? '', linkPath: `/campaigns/${campaignId}/ads`, dedupeKey: `status:${row.id}:${newStatus}` });
    }
    await tx.update(publishJobs).set({ status: newStatus === 'active' ? 'active' : newStatus === 'rejected' ? 'rejected' : 'in_review', updatedAt: new Date() }).where(and(eq(publishJobs.campaignId, campaignId), eq(publishJobs.platform, platform), inArray(publishJobs.status, ['in_review', 'submitted', 'active'])));
    // Kennzahlen nur aus Plattformdaten; der Testadapter liefert bewusst keine (keine erfundenen Werte).
    // Retargeting-Anzeigen zählen zur selben OKUN-Anzeige, aber getrennt als Segment „retargeting“.
    for (const m of metrics) {
      const ad = live.find((a) => a.externalIds.ad === m.externalAdId) ?? live.find((a) => a.externalIds.ad_rt === m.externalAdId);
      const segment = ad && ad.externalIds.ad_rt === m.externalAdId ? ('retargeting' as const) : ('prospecting' as const);
      await tx
        .insert(platformMetricsDaily)
        .values({ tenantId, campaignId, platform, adId: ad?.id ?? null, segment, date: m.date, impressions: m.impressions, clicks: m.clicks, spendCents: m.spendCents, platformLeads: m.leads, source: acc.conn.mode === 'sandbox' ? 'sandbox' : 'api', syncedAt: new Date() })
        .onConflictDoUpdate({
          target: [platformMetricsDaily.tenantId, platformMetricsDaily.campaignId, platformMetricsDaily.platform, platformMetricsDaily.adId, platformMetricsDaily.segment, platformMetricsDaily.date],
          set: { impressions: m.impressions, clicks: m.clicks, spendCents: m.spendCents, platformLeads: m.leads, syncedAt: new Date() },
        });
    }
    if (audience && row.retargetingState) {
      await tx.update(campaignPlatforms).set({ retargetingState: { ...row.retargetingState, audience } }).where(eq(campaignPlatforms.id, row.id));
    }
    // Gesamtstatus der Kampagne aus Plattformständen
    const rows = await tx.select({ status: campaignPlatforms.status }).from(campaignPlatforms).where(eq(campaignPlatforms.campaignId, campaignId));
    if (rows.length && rows.every((r) => r.status === 'paused')) await tx.update(campaigns).set({ status: 'paused', updatedAt: new Date() }).where(and(eq(campaigns.id, campaignId), ne(campaigns.status, 'archived')));
    else if (rows.some((r) => r.status === 'active')) await tx.update(campaigns).set({ status: 'active', updatedAt: new Date() }).where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'paused')));
    if (newStatus === 'in_review') {
      // Folgeabgleich mit eigenem Schlüssel (der laufende Auftrag hält den Standardschlüssel noch)
      await enqueueJob(tx, 'publishing.syncCampaign', { tenantId, payload: { campaignId, platform }, runAt: new Date(Date.now() + 60_000), singletonKey: `sync-next:${campaignId}:${platform}:${Math.floor(Date.now() / 60_000)}` });
    }
    return { status: newStatus, ads: Object.keys(snap.ads).length, metrics: metrics.length };
  });
}

export async function applyDelivery(deps: CoreDeps, tenantId: string, campaignPlatformId: string, state: 'active' | 'paused') {
  const data = await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [row] = await tx.select().from(campaignPlatforms).where(eq(campaignPlatforms.id, campaignPlatformId));
    if (!row?.externalCampaignId) return null;
    return { row, acc: await accountFor(tx, row.platform) };
  });
  if (!data?.acc) return { skipped: 'no_account' };
  const publisher = publisherFor(deps, data.row.platform, data.acc.conn.mode);
  if (!publisher) return { skipped: 'publisher_unavailable' };
  try {
    await publisher.setDelivery(adsContext(data.acc, deps), data.row.externalCampaignId!, 'campaign', state);
  } catch (err) {
    const e = err instanceof ExternalServiceError ? err : null;
    if (e?.code === 'token_invalid') await markLiveConnectionExpired(deps, tenantId, data.acc.conn.id, data.acc.conn.provider, e.message);
    await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
      await tx.update(campaignPlatforms).set({ statusDetail: `${state === 'paused' ? 'Pausieren' : 'Fortsetzen'} fehlgeschlagen: ${err instanceof Error ? err.message : 'Fehler'}`, updatedAt: new Date() }).where(eq(campaignPlatforms.id, campaignPlatformId));
      await notify(tx, { tenantId, type: 'publish_status', title: `${NAME[data.row.platform]}: ${state === 'paused' ? 'Pausieren' : 'Fortsetzen'} fehlgeschlagen`, body: err instanceof Error ? err.message : '', linkPath: `/campaigns/${data.row.campaignId}/ads` });
    });
    if (!e || e.retryable) throw err;
    return { failed: e.code };
  }
  // Bestätigung über den Statusabgleich
  return syncCampaignPlatform(deps, tenantId, data.row.campaignId, data.row.platform);
}

/** Geplanter Abgleich: verteilt je Plattformkampagne einen Sync-Auftrag (Systemrolle nur für Fan-out). */
async function fanOutStatusSync(deps: CoreDeps) {
  const rows = await deps.db.system
    .select({ tenantId: campaignPlatforms.tenantId, campaignId: campaignPlatforms.campaignId, platform: campaignPlatforms.platform })
    .from(campaignPlatforms)
    .where(and(isNotNull(campaignPlatforms.externalCampaignId), inArray(campaignPlatforms.status, ['submitting', 'in_review', 'active', 'paused', 'unknown'])));
  for (const r of rows) {
    await enqueueJob(deps.db.system, 'publishing.syncCampaign', { tenantId: r.tenantId, payload: { campaignId: r.campaignId, platform: r.platform }, singletonKey: `sync:${r.campaignId}:${r.platform}` });
  }
  return { scheduled: rows.length };
}

registerJobHandlers((deps) => ({
  'publishing.run': async (job) => runPublishJob(deps, String(job.tenantId), String(job.payload.publishJobId)),
  'publishing.syncCampaign': async (job) => syncCampaignPlatform(deps, String(job.tenantId), String(job.payload.campaignId), job.payload.platform as Platform),
  'publishing.setDelivery': async (job) => applyDelivery(deps, String(job.tenantId), String(job.payload.campaignPlatformId), job.payload.state as 'active' | 'paused'),
  'publishing.statusSync': async () => fanOutStatusSync(deps),
  'publishing.setAdDelivery': async (job) => applyAdDelivery(deps, String(job.tenantId), String(job.payload.adId), job.payload.state as 'active' | 'paused'),
}));

export const publishingActions = [requestPublish, publishCampaign, retryPublishJob, setCampaignDelivery, setAdDelivery, syncCampaignStatus];
