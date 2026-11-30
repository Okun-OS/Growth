/**
 * Auswertung des Conversion-Wegs nach Gerät und Quelle (A05–A07, L36, F32). Grundlage sind ausschließlich eigene,
 * cookielose Funnel-Ereignisse (eindeutige Sitzungen, Testsitzungen ausgeschlossen; RLS über den Mandantenkontext).
 * Segmente mit wenigen Sitzungen werden als „geringe Datenbasis“ gekennzeichnet, damit niemand aus
 * Zufallsschwankungen Schlüsse zieht.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '@okun/db';

/** Unterhalb dieser Sitzungszahl ist eine Quote nicht belastbar (Anzeigehinweis, keine Unterdrückung). */
export const SMALL_SAMPLE_SESSIONS = 30;

export interface FunnelSegment {
  key: string;
  label: string;
  sessions: number;
  engaged: number;
  converted: number;
  rate: number | null;
  small: boolean;
}

const DEVICE_LABEL: Record<string, string> = { mobile: 'Smartphone', tablet: 'Tablet', desktop: 'Desktop', unknown: 'Unbekannt' };
const SOURCE_LABEL: Record<string, string> = { meta: 'Meta (Klick aus Anzeige)', google: 'Google (Klick aus Anzeige)', direct: 'Direkt / ohne Kennzeichnung' };

/**
 * Segmente (Gerät, Quelle, veröffentlichte Version) für eine Landingpage (Aufruf → Button-Klick → Absendung) oder ein
 * Formular (Aufruf → Start → Absendung).
 * Jede Sitzung zählt in genau einem Segment: Gerät des Einstiegs, Quelle aus allen Ereignissen der Sitzung
 * (Klick-IDs der Plattformen vor UTM-Quelle, ohne Kennzeichnung „direkt“).
 * Die Quote ist Absendungen je Sitzung mit Aufruf.
 */
export async function funnelSegments(tx: Tx, target: { pageId: string } | { formId: string }, since: Date) {
  const isPage = 'pageId' in target;
  const filter = isPage ? sql`page_id = ${target.pageId}` : sql`form_id = ${target.formId}`;
  const versionCol = isPage ? sql.raw('page_version_id') : sql.raw('form_version_id');
  const versionTable = isPage ? sql.raw('landing_page_versions') : sql.raw('form_versions');
  const engagedType = isPage ? 'cta_click' : 'form_start';
  const rows = await tx.execute<{ dim: 'device' | 'source' | 'version'; key: string; sessions: number; engaged: number; converted: number }>(sql`
    with ev as (
      select id, session_id, event_type, device_class, source, occurred_at, ${versionCol} as version_id
      from funnel_events
      where ${filter} and is_test = false and occurred_at >= ${since}
    ),
    per_session as (
      select session_id,
        (array_agg(device_class order by occurred_at, (event_type <> 'page_view'), id))[1] as device_class,
        (array_agg(version_id order by occurred_at, (event_type <> 'page_view'), id) filter (where version_id is not null))[1] as version_id,
        bool_or(coalesce((source->>'fbclid')::boolean, false)) as fb,
        bool_or(coalesce((source->>'gclid')::boolean, false)) as g,
        (array_agg(lower(left(source->>'utm_source', 40)) order by occurred_at, id) filter (where coalesce(source->>'utm_source', '') <> ''))[1] as utm,
        bool_or(event_type = 'page_view') as viewed,
        bool_or(event_type = ${engagedType}) as engaged,
        bool_or(event_type = 'form_submit') as converted
      from ev
      group by session_id
    ),
    seg as (
      select device_class, version_id, case when fb then 'meta' when g then 'google' when utm is not null then utm else 'direct' end as src, viewed, engaged, converted
      from per_session
    )
    select 'device' as dim, device_class as key, count(*) filter (where viewed)::int as sessions, count(*) filter (where engaged)::int as engaged, count(*) filter (where converted)::int as converted
    from seg group by device_class
    union all
    select 'source' as dim, src as key, count(*) filter (where viewed)::int, count(*) filter (where engaged)::int, count(*) filter (where converted)::int
    from seg group by src
    union all
    select 'version' as dim, coalesce(v.version_no::text, 'unbekannt') as key, count(*) filter (where viewed)::int, count(*) filter (where engaged)::int, count(*) filter (where converted)::int
    from seg left join ${versionTable} v on v.id = seg.version_id
    group by v.version_no
  `);
  const shape = (dim: 'device' | 'source' | 'version', labels: Record<string, string>): FunnelSegment[] =>
    rows.rows
      .filter((r) => r.dim === dim && (r.sessions || r.engaged || r.converted))
      .map((r) => ({ key: r.key, label: labels[r.key] ?? (dim === 'version' ? `Version ${r.key}` : `UTM-Quelle „${r.key}“`), sessions: r.sessions, engaged: r.engaged, converted: r.converted, rate: r.sessions ? r.converted / r.sessions : null, small: r.sessions < SMALL_SAMPLE_SESSIONS }))
      .sort((a, b) => b.sessions - a.sessions || b.converted - a.converted || a.label.localeCompare(b.label, 'de'));
  return {
    engagedLabel: isPage ? 'Button-Klicks' : 'Gestartet',
    smallSample: SMALL_SAMPLE_SESSIONS,
    byDevice: shape('device', DEVICE_LABEL),
    bySource: shape('source', SOURCE_LABEL),
    // Neueste Version zuerst
    byVersion: shape('version', { unbekannt: 'Version unbekannt' }).sort((a, b) => Number(b.key) - Number(a.key) || 0),
  };
}
