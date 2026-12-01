/**
 * Retargeting – Übersicht je Kampagne: gewünschte Einstellung, bei Meta umgesetzter Stand (Budgetaufteilung,
 * Zielgruppengröße laut Meta) und Ergebnisse der Retargeting-Anzeigengruppe getrennt von der Neukundenansprache.
 * Kennzahlen ausschließlich aus Plattformdaten (Testmodus liefert keine – es werden keine Werte erfunden).
 */
import { and, eq, sql } from 'drizzle-orm';
import { campaignPlatforms, campaigns, platformMetricsDaily, trackingSettings, type Tx } from '@okun/db';
import { retargetingOf, retargetingSplit, type ResolvedPeriod } from '@okun/shared';

export async function campaignRetargeting(tx: Tx, campaignId: string, period: ResolvedPeriod) {
  const [c] = await tx.select({ retargeting: campaigns.retargeting, platforms: campaigns.platforms, budgetSplit: campaigns.budgetSplit, budgetAmountCents: campaigns.budgetAmountCents, budgetType: campaigns.budgetType }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) return null;
  const [row] = await tx
    .select({ state: campaignPlatforms.retargetingState, budgetCents: campaignPlatforms.budgetCents, mode: sql<string | null>`(select mode from integration_connections ic where ic.id = ${campaignPlatforms.connectionId})` })
    .from(campaignPlatforms)
    .where(and(eq(campaignPlatforms.campaignId, campaignId), eq(campaignPlatforms.platform, 'meta')));
  const [m] = await tx
    .select({
      spend: sql<number>`coalesce(sum(${platformMetricsDaily.spendCents}), 0)::bigint`,
      impressions: sql<number>`coalesce(sum(${platformMetricsDaily.impressions}), 0)::bigint`,
      clicks: sql<number>`coalesce(sum(${platformMetricsDaily.clicks}), 0)::bigint`,
      leads: sql<number>`coalesce(sum(${platformMetricsDaily.platformLeads}), 0)::int`,
      days: sql<number>`count(distinct ${platformMetricsDaily.date})::int`,
    })
    .from(platformMetricsDaily)
    .where(and(eq(platformMetricsDaily.campaignId, campaignId), eq(platformMetricsDaily.segment, 'retargeting'), sql`${platformMetricsDaily.source} <> 'sandbox'`, sql`${platformMetricsDaily.date} between ${period.current.from}::date and ${period.current.to}::date`));
  const settings = retargetingOf(c.retargeting);
  const [trk] = await tx.select({ enabled: trackingSettings.enabled, pixel: trackingSettings.metaPixelId }).from(trackingSettings).limit(1);
  const metaBudget = row?.budgetCents ?? (c.platforms.length <= 1 ? c.budgetAmountCents : (c.budgetSplit.meta ?? null));
  const applied = row?.state ?? null;
  const pending = settings.enabled ? !applied?.enabled || applied.sharePercent !== settings.sharePercent || applied.windowDays !== settings.windowDays || [...applied.sources].sort().join() !== [...settings.sources].sort().join() : Boolean(applied?.enabled);
  return {
    available: c.platforms.includes('meta'),
    settings,
    /** Geplante Aufteilung mit dem aktuellen Meta-Budget */
    plannedSplit: settings.enabled && metaBudget ? { ...retargetingSplit(metaBudget, settings.sharePercent), budgetType: c.budgetType ?? 'daily' } : null,
    applied,
    /** Einstellung weicht vom bei Meta umgesetzten Stand ab → wirkt mit der nächsten Veröffentlichung */
    pending: pending && Boolean(applied || settings.enabled),
    sandbox: row?.mode === 'sandbox',
    /** Website-Besucher als Quelle nur mit eingerichtetem Meta-Pixel */
    websiteAvailable: Boolean(trk?.enabled && trk.pixel),
    metrics: m && m.days > 0 ? { spendCents: Number(m.spend), impressions: Number(m.impressions), clicks: Number(m.clicks), platformLeads: Number(m.leads), days: m.days } : null,
  };
}
