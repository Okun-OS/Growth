/**
 * Live-Veröffentlichung über die Meta Marketing API (P02, P29–P34, API01, API04).
 *
 * Ein Aufruf je Schritt der Publishing Engine; jedes Objekt trägt die Idempotenz-Kennung im Namen
 * („Name [okun-…]“), damit nach einer Zeitüberschreitung per `findExisting` abgeglichen werden kann, statt doppelt
 * anzulegen. Kampagnen entstehen pausiert und werden erst im Schritt „activate“ eingeschaltet.
 *
 * Bewusste Festlegungen:
 * - Sofortformular → Ziel OUTCOME_LEADS, Optimierung LEAD_GENERATION, destination_type ON_AD.
 *   Website/Landingpage → OUTCOME_TRAFFIC mit LINK_CLICKS (ohne Meta-Pixel ist keine Lead-Optimierung möglich).
 * - Budgets werden nur bei EUR-Werbekonten übertragen (OKUN plant Budgets in EUR; keine stille Umrechnung).
 * - EU-DSA: Begünstigter und Zahler = rechtlicher Unternehmensname aus dem Unternehmensprofil.
 * - Automatische Creative-Anpassungen durch Meta werden abgewählt, damit die freigegebene Anzeige unverändert läuft.
 */
import { ExternalServiceError } from '../types.js';
import type { AdsConnectionContext, AdsPublisher, CampaignTarget, PlatformMetricRow, PlatformStatusSnapshot, PreflightIssue, PublishStepSpec } from './types.js';
import type { MetaGraph } from './meta-graph.js';

type Status = PlatformStatusSnapshot['campaignStatus'];
type Budget = { type: 'daily' | 'total'; amountCents: number; start?: string | null; end?: string | null };

interface FormQuestionLike {
  id: string;
  type: string;
  label: string;
  required?: boolean;
  options?: { id: string; label: string }[];
  contactField?: string;
  key: string;
}
interface FormDefinitionLike {
  steps: { kind: string; title: string; description?: string; questions: FormQuestionLike[] }[];
  rules: unknown[];
  endings: { key: string; title: string; text: string; ctaLabel?: string; ctaUrl?: string }[];
  settings: { privacyUrl: string; consentText?: string };
}
interface GeoMatch {
  key: string;
  name: string;
  type: 'country' | 'region' | 'city' | string;
  country_code?: string;
}

/** Standardfragen der Sofortformulare (vorausgefüllt aus dem Meta-Profil) */
const META_QUESTION: Record<string, string> = {
  full_name: 'FULL_NAME',
  first_name: 'FIRST_NAME',
  last_name: 'LAST_NAME',
  email: 'EMAIL',
  phone: 'PHONE',
  company: 'COMPANY_NAME',
  job_title: 'JOB_TITLE',
  city: 'CITY',
  zip: 'ZIP',
};

/** Lieferstatus (effective_status) → OKUN-Status */
export function metaDeliveryStatus(effective: string | undefined): Status {
  switch (effective) {
    case 'ACTIVE':
    case 'PREAPPROVED':
      return 'active';
    case 'PENDING_REVIEW':
    case 'IN_PROCESS':
      return 'in_review';
    case 'DISAPPROVED':
      return 'rejected';
    case 'PAUSED':
    case 'CAMPAIGN_PAUSED':
    case 'ADSET_PAUSED':
    case 'ARCHIVED':
    case 'DELETED':
      return 'paused';
    case 'WITH_ISSUES':
    case 'PENDING_BILLING_INFO':
      return 'error';
    default:
      return 'unknown';
  }
}

/** Kurzschreibweisen, die die Ortssuche von Meta nicht kennt, in Länder auflösen */
const REGION_ALIASES: Record<string, string[]> = {
  dach: ['DE', 'AT', 'CH'],
  'd-a-ch': ['DE', 'AT', 'CH'],
  bundesweit: ['DE'],
  deutschlandweit: ['DE'],
  'ganz deutschland': ['DE'],
};

/** Uhrzeit in der Zeitzone des Werbekontos als ISO-8601 mit Versatz (Meta erwartet Ortszeit des Kontos) */
export function zonedIso(date: string, time: string, timeZone: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm, ss] = time.split(':').map(Number) as [number, number, number];
  const asUtc = Date.UTC(y, m - 1, d, hh, mm, ss);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(asUtc));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const offsetMin = Math.round((Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - asUtc) / 60_000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return `${date}T${time}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Beträge der Insights (Hauptwährungseinheit als Text) in Cent */
function toCents(spend: string | number | undefined): number {
  const n = typeof spend === 'number' ? spend : Number.parseFloat(spend ?? '0');
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Alle Texte eines verschachtelten Prüf-Feedbacks (global bzw. je Platzierung) */
function collectStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out);
  return out;
}

export function withLabel(name: string, label: string) {
  return `${name.trim().slice(0, 300) || 'OKUN Growth'} [${label}]`;
}

export class MetaAdsPublisher implements AdsPublisher {
  readonly platform = 'meta' as const;
  readonly mode = 'live' as const;
  private readonly geoCache = new Map<string, { at: number; value: GeoMatch[] }>();

  constructor(private readonly graph: MetaGraph) {}

  private token(ctx: AdsConnectionContext): string {
    if (!ctx.accessToken) throw new ExternalServiceError('meta', 'token_missing', 'Kein gültiger Meta-Zugriffsschlüssel – bitte Meta im Integrationscenter erneut verbinden.', false);
    return ctx.accessToken;
  }

  private act(ctx: AdsConnectionContext) {
    return ctx.adAccountId.startsWith('act_') ? ctx.adAccountId : `act_${ctx.adAccountId}`;
  }

  // ------------------------------------------------------------ Orte (Regionen der Kampagne → Meta-Geo-Schlüssel)

  private async searchGeo(token: string, query: string): Promise<GeoMatch[]> {
    const k = query.toLowerCase();
    const hit = this.geoCache.get(k);
    if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.value;
    const r = await this.graph.get<{ data?: GeoMatch[] }>('search', token, { type: 'adgeolocation', q: query, location_types: ['country', 'region', 'city'], limit: 10, locale: 'de_DE' });
    const value = r.data ?? [];
    this.geoCache.set(k, { at: Date.now(), value });
    return value;
  }

  /** Regionen in geo_locations auflösen; nicht auflösbare Angaben werden gemeldet, nie geraten */
  async resolveGeo(token: string, regions: string[]): Promise<{ geo: Record<string, unknown>; unresolved: string[] }> {
    const countries = new Set<string>();
    const regionKeys = new Map<string, { key: string }>();
    const cities = new Map<string, { key: string; radius: number; distance_unit: 'kilometer' }>();
    const unresolved: string[] = [];
    for (const raw of regions.map((r) => r.trim()).filter(Boolean)) {
      const alias = REGION_ALIASES[raw.toLowerCase()];
      if (alias) {
        alias.forEach((c) => countries.add(c));
        continue;
      }
      const matches = await this.searchGeo(token, raw);
      const exact = matches.find((m) => m.name.toLowerCase() === raw.toLowerCase()) ?? matches[0];
      if (!exact) {
        unresolved.push(raw);
        continue;
      }
      if (exact.type === 'country') countries.add(exact.country_code ?? exact.key);
      else if (exact.type === 'region') regionKeys.set(exact.key, { key: exact.key });
      else if (exact.type === 'city') cities.set(exact.key, { key: exact.key, radius: 25, distance_unit: 'kilometer' });
      else unresolved.push(raw);
    }
    const geo: Record<string, unknown> = {};
    if (countries.size) geo.countries = [...countries];
    if (regionKeys.size) geo.regions = [...regionKeys.values()];
    if (cities.size) geo.cities = [...cities.values()];
    return { geo, unresolved };
  }

  // ------------------------------------------------------------ Startprüfung

  async preflight(ctx: AdsConnectionContext, steps: PublishStepSpec[]): Promise<PreflightIssue[]> {
    const issues: PreflightIssue[] = [];
    if (!ctx.accessToken) {
      return [{ code: 'meta_token', severity: 'blocker', message: 'Meta: Die Verbindung hat keinen gültigen Zugriffsschlüssel. Bitte Meta im Integrationscenter erneut anmelden.', fixPath: '/settings/integrations?provider=meta_ads' }];
    }
    const token = ctx.accessToken;
    try {
      const acc = await this.graph.get<{ account_status?: number; currency?: string; disable_reason?: number; name?: string }>(this.act(ctx), token, { fields: 'name,account_status,currency,disable_reason' });
      if (acc.account_status !== 1) {
        const reason = acc.account_status === 2 ? 'deaktiviert' : acc.account_status === 3 ? 'wegen offener Zahlungen gesperrt' : acc.account_status === 101 ? 'geschlossen' : 'derzeit nicht aktiv';
        issues.push({ code: 'meta_account_status', severity: 'blocker', message: `Meta: Das Werbekonto „${acc.name ?? ctx.adAccountId}“ ist ${reason}. Bitte im Meta Werbeanzeigenmanager prüfen.`, fixPath: '/settings/integrations?provider=meta_ads' });
      }
      if (acc.currency && acc.currency !== 'EUR') {
        issues.push({ code: 'meta_currency', severity: 'blocker', message: `Meta: Das Werbekonto rechnet in ${acc.currency} ab; OKUN Growth plant Budgets in EUR. Bitte ein EUR-Werbekonto auswählen.`, fixPath: '/settings/integrations?provider=meta_ads' });
      }
    } catch (err) {
      const e = err instanceof ExternalServiceError ? err : null;
      if (e?.code === 'token_invalid') issues.push({ code: 'meta_token', severity: 'blocker', message: 'Meta: Die Anmeldung ist abgelaufen oder wurde entzogen. Bitte Meta im Integrationscenter erneut anmelden.', fixPath: '/settings/integrations?provider=meta_ads' });
      else if (e?.code === 'permission') issues.push({ code: 'meta_permission', severity: 'blocker', message: `Meta: Keine Berechtigung für das Werbekonto (${e.message}).`, fixPath: '/settings/integrations?provider=meta_ads' });
      else issues.push({ code: 'meta_unreachable', severity: 'warning', message: `Meta: Das Werbekonto konnte gerade nicht geprüft werden (${(err as Error).message}). Die Veröffentlichung wiederholt sich bei vorübergehenden Fehlern automatisch.` });
    }
    const adset = steps.find((s) => s.kind === 'adset');
    if (adset) {
      const p = adset.payload as { geo?: string[]; budget?: Budget; advertiserName?: string | null; destination?: string };
      if (!p.advertiserName?.trim()) issues.push({ code: 'meta_dsa', severity: 'blocker', message: 'Meta: Für Anzeigen in der EU sind Begünstigter und Zahler anzugeben – bitte den rechtlichen Unternehmensnamen im Unternehmensprofil eintragen.', fixPath: '/company' });
      if (p.budget?.type === 'total' && !p.budget.end) issues.push({ code: 'meta_lifetime_end', severity: 'blocker', message: 'Meta: Ein Gesamtbudget braucht ein Enddatum.' });
      if (!p.geo?.length) issues.push({ code: 'meta_geo', severity: 'blocker', message: 'Meta: Bitte mindestens eine Region (z. B. Deutschland oder eine Stadt) für die Zielgruppe angeben.' });
      else {
        try {
          const { unresolved } = await this.resolveGeo(token, p.geo);
          if (unresolved.length) issues.push({ code: 'meta_geo', severity: 'blocker', message: `Meta: Region(en) nicht eindeutig zuzuordnen: ${unresolved.join(', ')}. Bitte Land, Bundesland oder Stadt angeben.` });
        } catch {
          // Ortssuche nicht erreichbar → wird bei der Veröffentlichung erneut versucht
        }
      }
      // Sonderkategorien (Beschäftigung, Wohnen, Kredit, Finanzprodukte, Politik, Glücksspiel) bildet OKUN noch nicht ab
      issues.push({ code: 'meta_special_categories', severity: 'warning', message: 'Meta: Kampagnen werden ohne Sonderkategorie angelegt. Anzeigen zu Stellenangeboten, Wohnraum, Krediten, Finanzprodukten, Politik oder Glücksspiel bitte nicht über OKUN veröffentlichen – Meta verlangt dafür eine eigene Kategorie.' });
      if (p.destination === 'website') {
        issues.push({ code: 'meta_link_clicks', severity: 'warning', message: 'Meta: Ziel ist eine Website – ohne Meta-Pixel optimiert Meta auf Link-Klicks, nicht auf Leads. Für Lead-Optimierung das Sofortformular nutzen.' });
      }
    }
    const form = steps.find((s) => s.kind === 'lead_form');
    if (form) issues.push(...formIssues((form.payload as { definition: FormDefinitionLike }).definition));
    for (const c of steps.filter((s) => s.kind === 'creative')) {
      const p = c.payload as { name?: string; destination?: string; content?: { cta?: string } };
      if (p.destination === 'meta_instant_form' && p.content?.cta && !LEAD_AD_CTAS.includes(p.content.cta)) {
        issues.push({ code: 'meta_cta', severity: 'blocker', message: `Meta: Anzeige „${p.name ?? ''}“ – für Sofortformulare sind nur die Buttons „Mehr dazu“, „Registrieren“, „Angebot anfordern“, „Jetzt bewerben“ und „Herunterladen“ erlaubt.` });
      }
    }
    return issues;
  }

  // ------------------------------------------------------------ Schritte

  async executeStep(ctx: AdsConnectionContext, step: PublishStepSpec, refs: Record<string, string>): Promise<{ externalId: string }> {
    const token = this.token(ctx);
    const act = this.act(ctx);
    const p = step.payload as Record<string, unknown>;
    const need = (key: string) => {
      const v = refs[key];
      if (!v) throw new ExternalServiceError('meta', 'missing_dependency', `Interner Ablauffehler: Schritt „${key}“ fehlt.`, false);
      return v;
    };
    switch (step.kind) {
      case 'campaign': {
        const r = await this.graph.post<{ id: string }>(`${act}/campaigns`, token, {
          name: withLabel(String(p.name ?? ''), step.idempotencyLabel),
          objective: String(p.objective ?? 'OUTCOME_LEADS'),
          status: 'PAUSED',
          special_ad_categories: (p.specialAdCategories as string[] | undefined) ?? [],
          buying_type: 'AUCTION',
          // Budget liegt auf der Anzeigengruppe (kein Kampagnenbudget)
          is_adset_budget_sharing_enabled: false,
        });
        return { externalId: r.id };
      }
      case 'adset': {
        const budget = p.budget as Budget;
        const native = p.destination !== 'website';
        if (!ctx.pageId) throw new ExternalServiceError('meta', 'page_missing', 'Für Meta-Anzeigen ist eine Facebook-Seite nötig.', false);
        const { geo, unresolved } = await this.resolveGeo(token, (p.geo as string[]) ?? []);
        if (unresolved.length || !Object.keys(geo).length) throw new ExternalServiceError('meta', 'geo_unresolved', `Region(en) nicht zuzuordnen: ${unresolved.join(', ') || 'keine angegeben'}.`, false);
        const today = new Date().toISOString().slice(0, 10);
        const advertiser = String(p.advertiserName ?? '').trim();
        const r = await this.graph.post<{ id: string }>(`${act}/adsets`, token, {
          name: withLabel(String(p.name ?? ''), step.idempotencyLabel),
          campaign_id: need('campaign'),
          status: 'ACTIVE',
          billing_event: 'IMPRESSIONS',
          optimization_goal: native ? 'LEAD_GENERATION' : 'LINK_CLICKS',
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          destination_type: native ? 'ON_AD' : 'WEBSITE',
          ...(native ? { promoted_object: { page_id: ctx.pageId } } : {}),
          ...(budget.type === 'total' ? { lifetime_budget: budget.amountCents } : { daily_budget: budget.amountCents }),
          ...(budget.start && budget.start > today ? { start_time: zonedIso(budget.start, '00:00:00', ctx.timezone) } : {}),
          ...(budget.end ? { end_time: zonedIso(budget.end, '23:59:59', ctx.timezone) } : {}),
          targeting: { geo_locations: geo, age_min: 18, targeting_automation: { advantage_audience: 0 } },
          ...(advertiser ? { dsa_beneficiary: advertiser.slice(0, 200), dsa_payor: advertiser.slice(0, 200) } : {}),
        });
        return { externalId: r.id };
      }
      case 'lead_form': {
        if (!ctx.pageId) throw new ExternalServiceError('meta', 'page_missing', 'Für Sofortformulare ist eine Facebook-Seite nötig.', false);
        const def = (p.definition as FormDefinitionLike) ?? null;
        const pageToken = await this.graph.pageAccessToken(token, ctx.pageId);
        const r = await this.graph.post<{ id: string }>(`${ctx.pageId}/leadgen_forms`, pageToken, metaLeadForm(def, withLabel(String(p.name ?? 'Leadformular'), step.idempotencyLabel)));
        return { externalId: r.id };
      }
      case 'image_asset': {
        const assetId = p.assetId ? String(p.assetId) : null;
        if (!assetId || !ctx.loadAsset) throw new ExternalServiceError('meta', 'creative_missing', 'Für die Anzeige fehlt das freigegebene Bild.', false);
        const file = await ctx.loadAsset(assetId);
        if (!file) throw new ExternalServiceError('meta', 'creative_missing', 'Das Bild der Anzeige ist nicht verfügbar (gelöscht oder nicht geprüft).', false);
        if (!/^image\/(jpeg|png)$/.test(file.mimeType)) throw new ExternalServiceError('meta', 'creative_format', `Meta akzeptiert für Bildanzeigen JPG oder PNG (vorliegend: ${file.mimeType}).`, false);
        const r = await this.graph.post<{ images?: Record<string, { hash?: string }> }>(`${act}/adimages`, token, { bytes: file.data.toString('base64') }, { timeoutMs: 120_000 });
        const hash = Object.values(r.images ?? {})[0]?.hash;
        if (!hash) throw new ExternalServiceError('meta', 'image_upload', 'Meta hat für das Bild keinen Hash geliefert.', true);
        return { externalId: hash };
      }
      case 'creative': {
        if (!ctx.pageId) throw new ExternalServiceError('meta', 'page_missing', 'Für Meta-Anzeigen ist eine Facebook-Seite nötig.', false);
        const content = p.content as { headlines: string[]; descriptions: string[]; primaryText: string; cta: string };
        const imageHash = need(String(p.imageStep));
        const formId = p.destination === 'meta_instant_form' ? need('lead_form') : null;
        const url = p.destinationUrl ? String(p.destinationUrl) : null;
        if (!formId && !url) throw new ExternalServiceError('meta', 'destination_missing', 'Für die Anzeige fehlt das Ziel (Sofortformular oder Website).', false);
        const cta = String(content.cta || (formId ? 'SIGN_UP' : 'LEARN_MORE'));
        if (formId && !LEAD_AD_CTAS.includes(cta)) throw new ExternalServiceError('meta', 'cta_not_allowed', `Für Sofortformular-Anzeigen erlaubt Meta den Button „${cta}“ nicht.`, false);
        const body = {
          name: withLabel(String(p.name ?? ''), step.idempotencyLabel),
          object_story_spec: {
            page_id: ctx.pageId,
            ...(ctx.instagramActorId ? { instagram_user_id: ctx.instagramActorId } : {}),
            link_data: {
              image_hash: imageHash,
              // Sofortformular: laut Meta-Doku ist als Link nur https://fb.me/ zulässig (Meta öffnet das Formular)
              link: formId ? 'https://fb.me/' : url,
              message: content.primaryText,
              name: content.headlines[0] ?? '',
              ...(content.descriptions[0] ? { description: content.descriptions[0] } : {}),
              call_to_action: formId ? { type: cta, value: { lead_gen_form_id: formId } } : { type: cta, value: { link: url } },
            },
          },
        };
        try {
          // Freigegebene Anzeige möglichst unverändert ausspielen: dokumentierte automatische Anpassungen abwählen
          const r = await this.graph.post<{ id: string }>(`${act}/adcreatives`, token, { ...body, degrees_of_freedom_spec: { creative_features_spec: META_CREATIVE_OPT_OUT } });
          return { externalId: r.id };
        } catch (err) {
          // Unbekannte Abwahl-Option (API-Änderung) darf die Veröffentlichung nicht blockieren → Meta-Standard
          if (!(err instanceof ExternalServiceError) || !/degrees_of_freedom|creative_features_spec/i.test(err.message)) throw err;
          const r = await this.graph.post<{ id: string }>(`${act}/adcreatives`, token, body);
          return { externalId: r.id };
        }
      }
      case 'ad': {
        const r = await this.graph.post<{ id: string }>(`${act}/ads`, token, {
          name: withLabel(String(p.name ?? ''), step.idempotencyLabel),
          adset_id: need('adset'),
          creative: { creative_id: need(String(p.creativeStep)) },
          status: 'ACTIVE',
        });
        return { externalId: r.id };
      }
      case 'activate': {
        const campaignId = need('campaign');
        await this.graph.post(campaignId, token, { status: 'ACTIVE' });
        return { externalId: campaignId };
      }
      default:
        throw new ExternalServiceError('meta', 'unsupported_step', `Schritt „${step.kind}“ gibt es bei Meta nicht.`, false);
    }
  }

  async findExisting(ctx: AdsConnectionContext, step: PublishStepSpec): Promise<string | null> {
    const token = this.token(ctx);
    const act = this.act(ctx);
    const byName = async (edge: string, tok = token, serverFilter = true) => {
      const rows = await this.graph.list<{ id: string; name?: string }>(edge, tok, {
        fields: 'id,name',
        ...(serverFilter ? { filtering: [{ field: 'name', operator: 'CONTAIN', value: step.idempotencyLabel }] } : {}),
      }, serverFilter ? 50 : 500);
      return rows.find((r) => r.name?.includes(`[${step.idempotencyLabel}]`))?.id ?? null;
    };
    switch (step.kind) {
      case 'campaign':
        return byName(`${act}/campaigns`);
      case 'adset':
        return byName(`${act}/adsets`);
      case 'ad':
        return byName(`${act}/ads`);
      case 'creative':
        return byName(`${act}/adcreatives`, token, false);
      case 'lead_form':
        return ctx.pageId ? byName(`${ctx.pageId}/leadgen_forms`, await this.graph.pageAccessToken(token, ctx.pageId), false) : null;
      default:
        // Bild-Upload und Aktivierung sind wiederholbar ohne Duplikate (gleicher Hash bzw. gleicher Status)
        return null;
    }
  }

  async setDelivery(ctx: AdsConnectionContext, externalId: string, _level: 'campaign' | 'ad', state: 'active' | 'paused'): Promise<void> {
    await this.graph.post(externalId, this.token(ctx), { status: state === 'active' ? 'ACTIVE' : 'PAUSED' });
  }

  async fetchStatus(ctx: AdsConnectionContext, externalCampaignId: string, externalAdIds: string[]): Promise<PlatformStatusSnapshot> {
    const token = this.token(ctx);
    const camp = await this.graph.get<{ effective_status?: string; configured_status?: string; issues_info?: { error_summary?: string; error_message?: string }[] }>(externalCampaignId, token, { fields: 'effective_status,configured_status,issues_info' });
    const ads: PlatformStatusSnapshot['ads'] = {};
    for (let i = 0; i < externalAdIds.length; i += 50) {
      const ids = externalAdIds.slice(i, i + 50);
      const r = await this.graph.get<Record<string, { id: string; effective_status?: string; ad_review_feedback?: unknown }>>('', token, { ids: ids.join(','), fields: 'effective_status,ad_review_feedback' });
      for (const id of ids) {
        const a = r[id];
        if (!a) continue;
        const feedback = a.ad_review_feedback ? collectStrings(a.ad_review_feedback).join(' ').slice(0, 1000) : null;
        ads[id] = { status: metaDeliveryStatus(a.effective_status), reviewFeedback: feedback || null };
      }
    }
    let status = metaDeliveryStatus(camp.effective_status);
    // Kampagne eingeschaltet, Anzeigen noch in Prüfung bzw. abgelehnt → das bestimmt den sichtbaren Stand
    const adStates = Object.values(ads).map((a) => a.status);
    if (status === 'active' && adStates.length) {
      if (adStates.includes('active')) status = 'active';
      else if (adStates.includes('in_review')) status = 'in_review';
      else if (adStates.every((s) => s === 'rejected')) status = 'rejected';
    }
    const detail =
      status === 'in_review'
        ? 'In Prüfung bei Meta'
        : status === 'rejected'
          ? 'Von Meta abgelehnt'
          : status === 'error'
            ? `Meta meldet ein Problem: ${camp.issues_info?.[0]?.error_summary ?? camp.issues_info?.[0]?.error_message ?? camp.effective_status}`
            : status === 'paused'
              ? 'Pausiert'
              : status === 'active'
                ? 'Aktiv bei Meta'
                : null;
    return { campaignStatus: status, detail, ads, checkedAt: new Date().toISOString() };
  }

  async fetchMetrics(ctx: AdsConnectionContext, externalCampaignId: string, from: string, to: string): Promise<PlatformMetricRow[]> {
    const rows = await this.graph.list<{ date_start: string; ad_id?: string; impressions?: string; clicks?: string; spend?: string; actions?: { action_type: string; value: string }[] }>(
      `${externalCampaignId}/insights`,
      this.token(ctx),
      { level: 'ad', fields: 'ad_id,impressions,clicks,spend,actions', time_range: { since: from, until: to }, time_increment: 1 },
      5000,
    );
    return rows.map((r) => {
      const lead = r.actions?.find((a) => a.action_type === 'lead') ?? r.actions?.find((a) => a.action_type === 'onsite_conversion.lead_grouped');
      return {
        date: r.date_start,
        externalAdId: r.ad_id ?? null,
        impressions: Number(r.impressions ?? 0),
        clicks: Number(r.clicks ?? 0),
        spendCents: toCents(r.spend),
        leads: lead ? Number(lead.value) : 0,
      };
    });
  }

  async updateBudget(ctx: AdsConnectionContext, target: CampaignTarget, budget: { type: 'daily' | 'total'; amountCents: number }): Promise<void> {
    const adset = target.externalIds.adset;
    if (!adset) throw new ExternalServiceError('meta', 'adset_missing', 'Die Meta-Anzeigengruppe dieser Kampagne ist nicht bekannt.', false);
    await this.graph.post(adset, this.token(ctx), budget.type === 'total' ? { lifetime_budget: budget.amountCents } : { daily_budget: budget.amountCents });
  }

  async updateSchedule(ctx: AdsConnectionContext, target: CampaignTarget, schedule: { endDate: string | null }): Promise<void> {
    const adset = target.externalIds.adset;
    if (!adset) throw new ExternalServiceError('meta', 'adset_missing', 'Die Meta-Anzeigengruppe dieser Kampagne ist nicht bekannt.', false);
    await this.graph.post(adset, this.token(ctx), { end_time: schedule.endDate ? zonedIso(schedule.endDate, '23:59:59', ctx.timezone) : 0 });
  }
}

/**
 * Automatische Creative-Anpassungen, die Meta sonst selbst einschalten kann (dokumentiert: Bildanimation,
 * Produkt-Showcase ab v27). Das frühere Bündel „standard_enhancements“ wird von Meta nicht mehr unterstützt.
 */
export const META_CREATIVE_OPT_OUT: Record<string, Record<string, unknown>> = {
  image_animation: { enroll_status: 'OPT_OUT' },
  product_extensions: { enroll_status: 'OPT_OUT', action_metadata: { type: 'MANUAL' } },
};

/** Für Sofortformular-Anzeigen zulässige Buttons laut Meta-Doku */
export const LEAD_AD_CTAS = ['APPLY_NOW', 'DOWNLOAD', 'GET_QUOTE', 'LEARN_MORE', 'SIGN_UP', 'SUBSCRIBE'];

/** Was ein OKUN-Formular als Meta-Sofortformular nicht abbilden kann (Vorabprüfung statt Fehlschlag bei Meta) */
export function formIssues(def: FormDefinitionLike | null): PreflightIssue[] {
  if (!def) return [{ code: 'meta_form', severity: 'blocker', message: 'Meta: Das Leadformular fehlt.' }];
  const issues: PreflightIssue[] = [];
  const questions = def.steps.flatMap((s) => s.questions);
  if (!def.settings.privacyUrl || !/^https:\/\//.test(def.settings.privacyUrl)) issues.push({ code: 'meta_form_privacy', severity: 'blocker', message: 'Meta: Sofortformulare brauchen eine https-Datenschutz-URL.' });
  if (questions.some((q) => q.type === 'multi_choice')) issues.push({ code: 'meta_form_multi', severity: 'blocker', message: 'Meta: Sofortformulare unterstützen keine Mehrfachauswahl – bitte Einfachauswahl verwenden.' });
  if (!questions.some((q) => q.type === 'contact' && (q.contactField === 'email' || q.contactField === 'phone'))) issues.push({ code: 'meta_form_contact', severity: 'blocker', message: 'Meta: Das Sofortformular braucht mindestens E-Mail oder Telefon.' });
  if (def.rules.length) issues.push({ code: 'meta_form_rules', severity: 'warning', message: 'Meta: Verzweigungen des Formulars werden im Sofortformular nicht übernommen – alle Fragen werden nacheinander gestellt.' });
  if (questions.some((q) => q.type === 'single_choice' && (q.options?.length ?? 0) > 20)) issues.push({ code: 'meta_form_options', severity: 'blocker', message: 'Meta: Höchstens 20 Antwortoptionen je Frage.' });
  return issues;
}

/** OKUN-Formulardefinition → Meta-Sofortformular (Fragen, Datenschutz, Danke-Seite) */
export function metaLeadForm(def: FormDefinitionLike | null, name: string) {
  if (!def) throw new ExternalServiceError('meta', 'form_missing', 'Das Leadformular fehlt.', false);
  const questions: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const q of def.steps.flatMap((s) => s.questions)) {
    if (q.type === 'contact') {
      const t = q.contactField ? META_QUESTION[q.contactField] : undefined;
      if (t && !seen.has(t)) {
        seen.add(t);
        questions.push({ type: t, key: q.key.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40) || t.toLowerCase() });
      }
      continue;
    }
    const key = q.key.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40) || q.id.replace(/[^a-zA-Z0-9_]/g, '_');
    questions.push({
      type: 'CUSTOM',
      key,
      label: q.label.slice(0, 300),
      ...(q.type === 'single_choice' && q.options?.length ? { options: q.options.map((o, i) => ({ value: o.label.slice(0, 100), key: `${key}_${i + 1}` })) } : {}),
    });
  }
  const ending = def.endings.find((e) => e.key === 'default') ?? def.endings[0];
  const site = ending?.ctaUrl && /^https:\/\//.test(ending.ctaUrl) ? ending.ctaUrl : null;
  return {
    name,
    locale: 'DE_DE',
    questions,
    privacy_policy: { url: def.settings.privacyUrl, link_text: 'Datenschutzerklärung' },
    ...(site ? { follow_up_action_url: site } : {}),
    // Danke-Seite nur mit Inhalten aus dem Formular; ohne Ziel-URL kein Button
    thank_you_page: {
      title: (ending?.title || 'Vielen Dank!').slice(0, 60),
      ...(ending?.text ? { body: ending.text.slice(0, 160) } : {}),
      ...(site ? { button_type: 'VIEW_WEBSITE', button_text: (ending?.ctaLabel || 'Zur Website').slice(0, 30), website_url: site } : { button_type: 'NONE' }),
    },
  };
}
