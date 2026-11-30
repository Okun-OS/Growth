/**
 * Auswertung des Conversion-Wegs nach Gerät, Quelle, Anzeige und Version (A05–A07, L36, F32). Grundlage sind
 * ausschließlich eigene, cookielose Funnel-Ereignisse (eindeutige Sitzungen, Testsitzungen ausgeschlossen; RLS über den
 * Mandantenkontext). Segmente mit wenigen Sitzungen werden als „geringe Datenbasis“ gekennzeichnet, damit niemand aus
 * Zufallsschwankungen Schlüsse zieht.
 *
 * Beobachtungsfenster (A06): Eine Sitzung gilt erst als Abbruch, wenn seit ihrem Beginn das Fenster verstrichen ist.
 * Jüngere, noch nicht abgeschlossene Sitzungen werden als „offen“ ausgewiesen und nicht in die Quote gerechnet;
 * Absendungen innerhalb des Fensters nach Zeitraumende zählen noch zur Sitzung. Rückkehrer werden ohne Einwilligung
 * nicht wiedererkannt (Sitzungs-ID nur im sessionStorage) und zählen als neue Sitzung.
 */
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { ads, type Tx } from '@okun/db';
import type { DateRange } from '@okun/shared';

/** Unterhalb dieser Sitzungszahl ist eine Quote nicht belastbar (Anzeigehinweis, keine Unterdrückung). */
export const SMALL_SAMPLE_SESSIONS = 30;
/** Vorläufiges Beobachtungsfenster in Minuten (OFFENE_PUNKTE): erst danach zählt eine Sitzung als Abbruch. */
export const FUNNEL_OBSERVATION_MINUTES = 30;

export interface FunnelSegment {
  key: string;
  label: string;
  sessions: number;
  engaged: number;
  converted: number;
  rate: number | null;
  small: boolean;
}

/** Anzeigenbezug aus dem Parameter `oa`: nur Anzeigen derselben Kampagne werden übernommen (sonst kein Bezug). */
export async function campaignAdId(tx: Tx, adRef: string | undefined, campaignId: string): Promise<string | null> {
  if (!adRef || !/^[0-9a-f-]{36}$/i.test(adRef)) return null;
  const [ad] = await tx.select({ id: ads.id }).from(ads).where(and(eq(ads.id, adRef.toLowerCase()), eq(ads.campaignId, campaignId)));
  return ad?.id ?? null;
}

/** Zeitfenster: fester Beginn (Detailansichten) oder Kalendertage in der Zeitzone des Mandanten (freier Zeitraum). */
export type SegmentWindow = { since: Date; until?: Date } | { range: DateRange; tz: string };

const DEVICE_LABEL: Record<string, string> = { mobile: 'Smartphone', tablet: 'Tablet', desktop: 'Desktop', unknown: 'Unbekannt' };
const SOURCE_LABEL: Record<string, string> = { meta: 'Meta (Klick aus Anzeige)', google: 'Google (Klick aus Anzeige)', direct: 'Direkt / ohne Kennzeichnung' };
const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', google: 'Google' };

/**
 * Segmente (Gerät, Quelle, Anzeige, veröffentlichte Version) für eine Landingpage (Aufruf → Button-Klick → Absendung)
 * oder ein Formular (Aufruf → Start → Absendung).
 * Jede Sitzung zählt in genau einem Segment je Dimension: Gerät des Einstiegs, Quelle aus allen Ereignissen der Sitzung
 * (Klick-IDs der Plattformen vor UTM-Quelle, ohne Kennzeichnung „direkt“), Anzeige aus dem Parameter `oa`.
 * Die Quote ist Absendungen je abgeschlossener Sitzung mit Aufruf.
 */
export async function funnelSegments(tx: Tx, target: { pageId: string } | { formId: string }, window: SegmentWindow | Date, opts: { observationMinutes?: number } = {}) {
  const w: SegmentWindow = window instanceof Date ? { since: window } : window;
  const minutes = opts.observationMinutes ?? FUNNEL_OBSERVATION_MINUTES;
  const isPage = 'pageId' in target;
  const filter = isPage ? sql`page_id = ${target.pageId}` : sql`form_id = ${target.formId}`;
  const versionCol = isPage ? sql.raw('page_version_id') : sql.raw('form_version_id');
  const versionTable = isPage ? sql.raw('landing_page_versions') : sql.raw('form_versions');
  const engagedType = isPage ? 'cta_click' : 'form_start';
  const bounds: { since: SQL; until: SQL } =
    'range' in w
      ? { since: sql`((${w.range.from}::date)::timestamp at time zone ${w.tz})`, until: sql`((${w.range.to}::date + 1)::timestamp at time zone ${w.tz})` }
      : { since: sql`${w.since.toISOString()}::timestamptz`, until: sql`${(w.until ?? new Date()).toISOString()}::timestamptz` };
  const rows = await tx.execute<{ dim: 'device' | 'source' | 'version' | 'ad' | 'open'; key: string; sessions: number; engaged: number; converted: number }>(sql`
    with ev as (
      select id, session_id, event_type, device_class, source, occurred_at, ${versionCol} as version_id
      from funnel_events
      where ${filter} and is_test = false and occurred_at >= ${bounds.since} and occurred_at < ${bounds.until} + make_interval(mins => ${minutes})
    ),
    per_session as (
      select session_id,
        min(occurred_at) as first_at,
        (array_agg(device_class order by occurred_at, (event_type <> 'page_view'), id))[1] as device_class,
        (array_agg(version_id order by occurred_at, (event_type <> 'page_view'), id) filter (where version_id is not null))[1] as version_id,
        bool_or(coalesce((source->>'fbclid')::boolean, false)) as fb,
        bool_or(coalesce((source->>'gclid')::boolean, false)) as g,
        (array_agg(lower(left(source->>'utm_source', 40)) order by occurred_at, id) filter (where coalesce(source->>'utm_source', '') <> ''))[1] as utm,
        (array_agg(source->>'oa' order by occurred_at, id) filter (where coalesce(source->>'oa', '') <> ''))[1] as oa,
        bool_or(event_type = 'page_view') as viewed,
        bool_or(event_type = ${engagedType}) as engaged,
        bool_or(event_type = 'form_submit') as converted
      from ev
      group by session_id
    ),
    seg as (
      select device_class, version_id, coalesce(oa, '') as oa, case when fb then 'meta' when g then 'google' when utm is not null then utm else 'direct' end as src, viewed, engaged, converted,
        (not converted and first_at >= now() - make_interval(mins => ${minutes})) as open
      from per_session
      where first_at < ${bounds.until}
    ),
    done as (select * from seg where not open)
    select 'device' as dim, device_class as key, count(*) filter (where viewed)::int as sessions, count(*) filter (where engaged)::int as engaged, count(*) filter (where converted)::int as converted
    from done group by device_class
    union all
    select 'source' as dim, src as key, count(*) filter (where viewed)::int, count(*) filter (where engaged)::int, count(*) filter (where converted)::int
    from done group by src
    union all
    select 'ad' as dim, oa as key, count(*) filter (where viewed)::int, count(*) filter (where engaged)::int, count(*) filter (where converted)::int
    from done group by oa
    union all
    select 'version' as dim, coalesce(v.version_no::text, 'unbekannt') as key, count(*) filter (where viewed)::int, count(*) filter (where engaged)::int, count(*) filter (where converted)::int
    from done left join ${versionTable} v on v.id = done.version_id
    group by v.version_no
    union all
    select 'open' as dim, '' as key, count(*) filter (where viewed)::int, 0, 0 from seg where open
  `);
  // Anzeigennamen (RLS: nur eigene Anzeigen; fremde oder unbekannte Kennungen bleiben „nicht zuordenbar“)
  const adKeys = rows.rows.filter((r) => r.dim === 'ad' && /^[0-9a-f-]{36}$/i.test(r.key)).map((r) => r.key);
  const adRows = adKeys.length ? await tx.select({ id: ads.id, name: ads.name, platform: ads.platform }).from(ads).where(inArray(ads.id, adKeys)) : [];
  const adLabels: Record<string, string> = { '': 'Ohne Anzeigenbezug' };
  for (const k of adKeys) {
    const a = adRows.find((x) => x.id === k);
    adLabels[k] = a ? `${a.name} (${PLATFORM_LABEL[a.platform] ?? a.platform})` : 'Anzeige nicht zuordenbar';
  }
  const shape = (dim: 'device' | 'source' | 'version' | 'ad', labels: Record<string, string>): FunnelSegment[] =>
    rows.rows
      .filter((r) => r.dim === dim && (r.sessions || r.engaged || r.converted))
      .map((r) => ({ key: r.key, label: labels[r.key] ?? (dim === 'version' ? `Version ${r.key}` : `UTM-Quelle „${r.key}“`), sessions: r.sessions, engaged: r.engaged, converted: r.converted, rate: r.sessions ? r.converted / r.sessions : null, small: r.sessions < SMALL_SAMPLE_SESSIONS }))
      .sort((a, b) => b.sessions - a.sessions || b.converted - a.converted || a.label.localeCompare(b.label, 'de'));
  return {
    engagedLabel: isPage ? 'Button-Klicks' : 'Gestartet',
    smallSample: SMALL_SAMPLE_SESSIONS,
    observationMinutes: minutes,
    openSessions: rows.rows.find((r) => r.dim === 'open')?.sessions ?? 0,
    byDevice: shape('device', DEVICE_LABEL),
    bySource: shape('source', SOURCE_LABEL),
    byAd: shape('ad', adLabels),
    // Neueste Version zuerst
    byVersion: shape('version', { unbekannt: 'Version unbekannt' }).sort((a, b) => Number(b.key) - Number(a.key) || 0),
  };
}
