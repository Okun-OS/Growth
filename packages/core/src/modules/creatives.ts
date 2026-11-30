/**
 * Creative Studio (S01–S40): kampagnenbezogene Creatives – KI-Generierung (asynchron, Kostenlimit,
 * Teilergebnisse, Retry ohne Doppelabbuchung), Upload, Versionen mit Ebenen, Qualitätsprüfung,
 * Freigabe und Übergabe an Anzeigenentwürfe. Erstellung und Bearbeitung sind nie eine Veröffentlichung.
 */
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ads,
  assets,
  billingSettings,
  brandProfiles,
  campaignStrategies,
  campaigns,
  companyProfiles,
  creativeGenerationJobs,
  creativeVersions,
  creatives,
  jobs,
  offers,
  withTenant,
  type CreativeBrief,
  type CreativeCheck,
  type CreativeCopy,
  type CreativeFormat,
  type CreativeLayer,
  type Tx,
} from '@okun/db';
import { ExternalServiceError, type ImageRequest } from '@okun/integrations';
import { defineAction } from '../actions/framework.js';
import { AppError, conflict, invalid, notFound, precondition } from '../errors.js';
import { enqueueJob, type JobHelpers } from '../jobs.js';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { aiJson, DEFAULT_MONTHLY_AI_LIMIT_MICROS, monthToDateUsageMicros, recordUsage, reserveCost, resolveRoute, settleReservation } from '../ai/gateway.js';
import { storeGenerated } from './assets.js';
import { notify } from './notifications.js';
import { roleSystemPrompt } from './ai-profiles.js';

export const CREATIVE_FORMATS: CreativeFormat[] = ['1:1', '4:5', '9:16', '16:9', '1.91:1'];
export const APPROACHES = ['provocative', 'problem', 'comparison', 'product', 'result'] as const;
export const APPROACH_LABEL: Record<(typeof APPROACHES)[number], string> = { provocative: 'Provokativ', problem: 'Problemorientiert', comparison: 'Vergleich', product: 'Produkt', result: 'Ergebnisorientiert' };

const FORMAT_SIZE: Record<CreativeFormat, ImageRequest['size']> = { '1:1': '1024x1024', '4:5': '1024x1536', '9:16': '1024x1536', '16:9': '1536x1024', '1.91:1': '1536x1024' };

export const conceptSchema = z.object({
  concepts: z
    .array(
      z.object({
        concept: z.enum(APPROACHES),
        rationale: z.string().max(400),
        headline: z.string().max(120),
        primaryText: z.string().max(600),
        description: z.string().max(200),
        cta: z.string().max(40),
        hooks: z.array(z.string().max(160)).max(5),
        keywords: z.array(z.string().max(80)).max(10),
        imagePrompt: z.string().max(800),
      }),
    )
    .min(1)
    .max(10),
});

const CONCEPT_SYSTEM = `Du bist der Creative-Assistent von OKUN Growth für Meta- und Google-Werbung.
Regeln: Keine erfundenen Zahlen, Nachweise, Referenzen, Kundenstimmen, Garantien oder Preise. Nur Aussagen, die aus den Angebotsdaten folgen.
Headlines kurz (max. 40 Zeichen für Meta), Primärtext max. 125 Zeichen empfohlen, klare Handlungsaufforderung.
Bildprompts beschreiben Motiv, Stil und Komposition ohne Text im Bild (Text wird als separate Ebene gesetzt), ohne Logos und Marken Dritter.
Sprache: Deutsch, Du-Ansprache.`;

// ---------------------------------------------------------------- Qualitätsprüfung (S04, S27)

function luminance(hex: string): number | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG-Kontrastverhältnis zweier Hex-Farben; unbekannte Farben gelten als ausreichend (keine Fehlwarnung). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return 21;
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// ---------------------------------------------------------------- Abweichungen vom Markenprofil (S27)

interface BrandRef {
  colors: { hex: string; name: string }[];
  fonts: { family: string }[];
  logoAssetIds: string[];
}

function rgbOf(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!.slice(0, 6);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
/** Weiß, Schwarz und neutrale Grautöne gelten nicht als Markenabweichung. */
const isNeutral = ([r, g, b]: [number, number, number]) => Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) <= 8;
const near = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 12;
const LAYER_LABEL: Record<string, string> = { headline: 'Überschrift', subline: 'Unterzeile', body: 'Text', cta: 'Button', price: 'Preis', badge: 'Hinweis' };
const layerName = (l: CreativeLayer) => (l.role ? LAYER_LABEL[l.role] : null) ?? (l.kind === 'shape' ? 'Form' : l.kind === 'icon' ? 'Symbol' : l.kind === 'logo' ? 'Logo' : 'Ebene');

/**
 * Farben, Schriften und Logo, die vom Markenprofil abweichen. Ohne Markenprofil keine Abweichung. Das Logo wird stets
 * proportional gezeichnet (Renderer: „contain“) – geprüft werden daher Herkunft, Drehung und Transparenz.
 */
export function brandDeviations(layers: CreativeLayer[], brand: BrandRef | null | undefined): string[] {
  if (!brand) return [];
  const out: string[] = [];
  const palette = brand.colors.map((c) => rgbOf(c.hex)).filter((c): c is [number, number, number] => Boolean(c));
  const families = brand.fonts.map((f) => f.family.trim().toLowerCase()).filter(Boolean);
  const seenColors = new Set<string>();
  const seenFonts = new Set<string>();
  for (const l of layers.filter((x) => !x.hidden)) {
    if (palette.length && l.kind !== 'logo' && l.kind !== 'image') {
      for (const value of [l.style?.color, l.style?.background, l.style?.fill, l.style?.stroke]) {
        if (!value || value === 'transparent') continue;
        const rgb = rgbOf(value);
        if (!rgb || isNeutral(rgb) || palette.some((p) => near(p, rgb))) continue;
        const hex = `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
        if (seenColors.has(hex)) continue;
        seenColors.add(hex);
        out.push(`Farbe ${hex} (${layerName(l)}) gehört nicht zur Markenpalette.`);
      }
    }
    const font = l.style?.fontFamily?.trim();
    if (families.length && l.text && font && !families.includes(font.toLowerCase()) && !seenFonts.has(font.toLowerCase())) {
      seenFonts.add(font.toLowerCase());
      out.push(`Schrift „${font}“ (${layerName(l)}) ist nicht im Markenprofil hinterlegt.`);
    }
    if (l.kind === 'logo') {
      if (brand.logoAssetIds.length && l.assetId && !brand.logoAssetIds.includes(l.assetId)) out.push('Das Logo stammt nicht aus dem Markenprofil.');
      if (Math.abs(l.rotation ?? 0) > 0.5) out.push('Das Logo ist gedreht – das Original-Logo bleibt unverändert.');
      if (l.style?.opacity !== undefined && l.style.opacity < 1) out.push('Das Logo ist transparent dargestellt – das Original-Logo bleibt unverändert.');
    }
  }
  return out;
}

export function creativeChecks(input: { copy: CreativeCopy; layers: CreativeLayer[]; format: CreativeFormat; width: number | null; mime: string | null; brandConfirmed: boolean; hasLogoLayer: boolean; sandboxImage: boolean; brand?: BrandRef | null }): CreativeCheck[] {
  const checks: CreativeCheck[] = [];
  const deviations = brandDeviations(input.layers, input.brand);
  if (input.brand) {
    checks.push(
      deviations.length
        ? { key: 'brand_deviation', status: 'warn', message: `${deviations.length} Abweichung(en) vom Markenprofil – vor der Freigabe bewusst bestätigen.`, details: deviations }
        : { key: 'brand_deviation', status: 'pass', message: 'Farben, Schriften und Logo entsprechen dem Markenprofil.' },
    );
  }
  const allText = [input.copy.headline, input.copy.primaryText, input.copy.description, ...input.layers.filter((l) => l.text).map((l) => l.text ?? '')].join(' ');
  checks.push({ key: 'spelling', status: 'not_checked', message: 'Rechtschreibung bitte selbst prüfen – keine automatische Prüfung angebunden.' });
  checks.push(
    /\d|%|garant|beste[nrs]?\b|nr\.?\s?1|sofort\b/i.test(allText)
      ? { key: 'claims', status: 'warn', message: 'Enthält Zahlen oder starke Versprechen – bitte nur belegbare Aussagen verwenden.' }
      : { key: 'claims', status: 'pass', message: 'Keine Zahlen oder Superlative erkannt.' },
  );
  checks.push(
    input.hasLogoLayer
      ? input.brandConfirmed
        ? { key: 'branding', status: 'pass', message: 'Logo aus dem bestätigten Markenprofil.' }
        : { key: 'branding', status: 'warn', message: 'Markenprofil ist noch nicht bestätigt.' }
      : { key: 'branding', status: 'warn', message: 'Kein Logo im Creative.' },
  );
  const overlayChars = input.layers.filter((l) => !l.hidden && l.text).reduce((n, l) => n + (l.text?.length ?? 0), 0);
  checks.push(overlayChars > 90 ? { key: 'text_density', status: 'warn', message: 'Viel Text im Bild – Plattformen bevorzugen wenig Text.' } : { key: 'text_density', status: 'pass', message: 'Textmenge im Bild unauffällig.' });
  checks.push(
    input.width && input.width >= 1080
      ? { key: 'resolution', status: 'pass', message: `Auflösung ${input.width} px.` }
      : { key: 'resolution', status: 'warn', message: `Auflösung ${input.width ?? 'unbekannt'} px – mindestens 1080 px empfohlen.` },
  );
  const visible = input.layers.filter((l) => !l.hidden);
  // Sichere Bereiche nach tatsächlicher Position (Story/Reel: oben ca. 14 %, unten ca. 20 % von Bedienelementen verdeckt)
  if (input.format === '9:16') {
    const unsafe = visible.filter((l) => (l.text || l.kind === 'logo' || l.kind === 'cta') && (l.y < 0.14 || l.y + l.h > 0.8));
    checks.push(unsafe.length ? { key: 'safe_area', status: 'warn', message: `Story/Reel: ${unsafe.length} Ebene(n) im oberen (14 %) oder unteren (20 %) Bereich – dort verdecken Bedienelemente Inhalte.` } : { key: 'safe_area', status: 'pass', message: 'Texte, Logo und Button liegen im sicheren Bereich für Story/Reel.' });
  }
  // Layout: Elemente außerhalb der Fläche, Logo-Mindestabstand (S27)
  const outside = visible.filter((l) => l.x < -0.001 || l.y < -0.001 || l.x + l.w > 1.001 || l.y + l.h > 1.001);
  const logo = visible.find((l) => l.kind === 'logo');
  const logoTight = logo && (logo.x < 0.03 || logo.y < 0.03 || logo.x + logo.w > 0.97 || logo.y + logo.h > 0.97);
  checks.push(
    outside.length
      ? { key: 'layout', status: 'warn', message: `${outside.length} Ebene(n) ragen über den Rand hinaus und werden abgeschnitten.` }
      : logoTight
        ? { key: 'layout', status: 'warn', message: 'Logo liegt näher als 3 % am Rand – Mindestabstand des Markenprofils prüfen.' }
        : { key: 'layout', status: 'pass', message: 'Alle Ebenen innerhalb der Fläche, Logo mit Abstand zum Rand.' },
  );
  // Kontrast nur dort, wo er sicher berechenbar ist: Text auf einfarbiger Fläche (Bildhintergründe prüft der Editor live)
  const lowContrast = visible.filter((l) => l.text && (l.kind === 'cta' || l.style?.background) && contrastRatio(l.style?.color ?? '#ffffff', l.style?.background ?? '#ff7900') < 4.5);
  checks.push(
    lowContrast.length
      ? { key: 'contrast', status: 'warn', message: `${lowContrast.length} Text(e) auf Farbfläche mit Kontrast unter 4,5 : 1 – schwer lesbar.` }
      : { key: 'contrast', status: 'pass', message: 'Texte auf Farbflächen ausreichend kontrastreich (Text auf Bild prüft der Editor).' },
  );
  checks.push(
    input.sandboxImage
      ? { key: 'rights', status: 'warn', message: 'Testbild aus dem Testmodus – vor einer echten Veröffentlichung durch ein echtes Motiv ersetzen.' }
      : { key: 'rights', status: 'pass', message: 'Nutzungsrechte: KI-generiert bzw. eigener Upload (Rechte beim Upload bestätigt).' },
  );
  checks.push({ key: 'policy', status: 'not_checked', message: 'Werberichtlinien bewertet die Plattform bei der Prüfung.' });
  return checks;
}

function defaultLayers(copy: CreativeCopy, logoAssetId: string | null, brandColor: string): CreativeLayer[] {
  const layers: CreativeLayer[] = [
    { id: 'headline', kind: 'text', role: 'headline', x: 0.07, y: 0.68, w: 0.86, h: 0.14, rotation: 0, locked: false, hidden: !copy.headline, text: copy.headline, style: { fontFamily: 'Inter', fontSize: 0.06, fontWeight: 800, color: '#ffffff', align: 'left' } },
    { id: 'cta', kind: 'cta', role: 'cta', x: 0.07, y: 0.85, w: 0.4, h: 0.07, rotation: 0, locked: false, hidden: !copy.cta, text: copy.cta, style: { fontFamily: 'Inter', fontSize: 0.032, fontWeight: 700, color: '#080A0D', background: brandColor, radius: 0.02, align: 'center' } },
  ];
  if (logoAssetId) layers.push({ id: 'logo', kind: 'logo', x: 0.07, y: 0.06, w: 0.26, h: 0.08, rotation: 0, locked: false, hidden: false, assetId: logoAssetId });
  return layers;
}

async function brandFor(tx: Tx) {
  const [b] = await tx.select().from(brandProfiles).limit(1);
  const primary = b?.colors.find((c) => c.role === 'primary')?.hex ?? '#FF7900';
  return { brand: b ?? null, primary, logo: b?.logoAssetIds[0] ?? null, confirmed: b?.status === 'confirmed' };
}

async function loadCreative(tx: Tx, id: string) {
  const [c] = await tx.select().from(creatives).where(eq(creatives.id, id));
  if (!c) throw notFound('Creative');
  return c;
}

async function currentVersion(tx: Tx, c: typeof creatives.$inferSelect) {
  if (!c.currentVersionId) return null;
  const [v] = await tx.select().from(creativeVersions).where(eq(creativeVersions.id, c.currentVersionId));
  return v ?? null;
}

async function assetMeta(tx: Tx, assetId: string | null) {
  if (!assetId) return null;
  const [a] = await tx.select({ width: assets.width, mime: assets.mimeType, source: assets.source }).from(assets).where(eq(assets.id, assetId));
  return a ?? null;
}

// ---------------------------------------------------------------- Generierung (S01, S02, S12–S19)

export const generateCreatives = defineAction({
  name: 'creative.generate',
  title: 'Creatives generieren',
  description:
    'Startet einen Generierungsauftrag für Bild-Creatives der Kampagne (Werbeansätze, Format, Anzahl, eigene Idee). Nutzt Strategie, Angebot und Markenprofil, prüft das Kostenlimit und speichert Ergebnisse als Entwurf. Nicht veröffentlicht.',
  input: z.object({
    campaignId: z.uuid(),
    approaches: z.array(z.enum(APPROACHES)).max(5).default([]),
    prompt: z.string().trim().max(2000).default(''),
    format: z.enum(['1:1', '4:5', '9:16', '16:9', '1.91:1']).default('1:1'),
    variants: z.number().int().min(1).max(5).default(3),
    quality: z.enum(['fast', 'premium']).default('fast'),
    textAmount: z.enum(['low', 'medium', 'high']).default('low'),
    style: z.string().trim().max(300).optional(),
    referenceAssetIds: z.array(z.uuid()).max(4).default([]),
  }),
  permission: 'creative:generate',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [offer] = c.offerId ? await ctx.tx.select().from(offers).where(eq(offers.id, c.offerId)) : [];
    const [strategy] = await ctx.tx.select().from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, c.id), eq(campaignStrategies.status, 'accepted'))).limit(1);
    const [company] = await ctx.tx.select().from(companyProfiles).where(eq(companyProfiles.tenantId, ctx.tenantId));
    const { brand } = await brandFor(ctx.tx);
    if (!offer && !input.prompt) throw precondition('Für die Generierung wird ein Angebot in der Kampagne oder eine eigene Beschreibung benötigt.');
    if (input.referenceAssetIds.length) {
      const refs = await ctx.tx.select({ id: assets.id }).from(assets).where(inArray(assets.id, input.referenceAssetIds));
      if (refs.length !== input.referenceAssetIds.length) throw notFound('Referenzdatei');
    }
    const brief: CreativeBrief = {
      goal: c.goalType ?? 'leads',
      offer: offer ? `${offer.name}: ${offer.description}`.slice(0, 1500) : '',
      audience: [c.audience?.decisionMakers, c.audience?.industries, c.audience?.regions].flat().filter(Boolean).join(', '),
      brand: brand ? `Ton: ${brand.tone}; Farben: ${brand.colors.map((x) => x.hex).join(', ')}` : company?.legalName ?? '',
      concepts: input.approaches.length ? input.approaches : strategy ? strategy.content.messages.map((m) => m.angle).slice(0, input.variants) : ['problem', 'result', 'provocative'],
      platform: 'meta',
      type: 'image',
      format: input.format,
      language: 'de',
      variants: input.variants,
      prompt: input.prompt,
      style: input.style,
      tone: brand?.tone,
      textAmount: input.textAmount,
      brandBinding: brand?.status === 'confirmed' ? 'strict' : 'flexible',
      quality: input.quality,
      referenceAssetIds: input.referenceAssetIds,
    };
    const route = await resolveRoute(ctx.deps, input.quality === 'premium' ? 'image_premium' : 'image_fast');
    const sandbox = !ctx.deps.ai.images.openai;
    const perImage = sandbox ? 0 : (route.prices.imageMicros ?? 0);
    const estimate = perImage * input.variants;
    if (!sandbox && estimate > 0) {
      const [settings] = await ctx.deps.db.system.select({ limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(eq(billingSettings.tenantId, ctx.tenantId));
      const limit = settings?.limit ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS;
      const used = await monthToDateUsageMicros(ctx.deps, ctx.tenantId);
      if (used + estimate > limit) throw new AppError('cost_limit', 'Das monatliche KI-Kostenlimit wäre überschritten. Die Generierung wurde nicht gestartet.', { usedUsd: used / 1e6, estimateUsd: estimate / 1e6, limitUsd: limit / 1e6 });
    }
    const [job] = await ctx.tx
      .insert(creativeGenerationJobs)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, brief, provider: sandbox ? 'sandbox' : route.provider, model: sandbox ? 'okun-testmodus' : route.modelId, variantsRequested: input.variants, estimatedCostUsdMicros: estimate, createdBy: ctx.actor.userId })
      .returning({ id: creativeGenerationJobs.id });
    await enqueueJob(ctx.tx, 'creative.generate', { tenantId: ctx.tenantId, payload: { generationJobId: job!.id }, singletonKey: `creative-gen:${job!.id}`, maxAttempts: 3 });
    return {
      data: { generationJobId: job!.id, sandbox, estimatedCostUsd: estimate / 1e6 },
      summary: `Generierung von ${input.variants} Creative${input.variants > 1 ? 's' : ''} gestartet${sandbox ? ' – Testmodus: Testbilder statt KI-Bilder, keine Kosten' : ` (geschätzt ${(estimate / 1e6).toFixed(2)} USD)`}`,
      object: { type: 'creative_generation_job', id: job!.id, linkPath: `/campaigns/${c.id}/creatives` },
    };
  },
});

export const cancelGeneration = defineAction({
  name: 'creative.cancelGeneration',
  title: 'Generierung abbrechen',
  description: 'Bricht einen laufenden Generierungsauftrag nach dem aktuellen Bild ab. Bereits erstellte Creatives bleiben erhalten.',
  input: z.object({ generationJobId: z.uuid() }),
  permission: 'creative:generate',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [job] = await ctx.tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, input.generationJobId));
    if (!job) throw notFound('Generierungsauftrag');
    if (!['queued', 'running'].includes(job.status)) throw precondition('Der Auftrag läuft nicht mehr.');
    await ctx.tx.update(creativeGenerationJobs).set({ cancelRequested: true }).where(eq(creativeGenerationJobs.id, job.id));
    return { data: { generationJobId: job.id }, summary: 'Abbruch angefordert – bereits erstellte Creatives bleiben erhalten' };
  },
});

/** Verständliche Fehlermeldung für den Auftrag (ohne interne Details wie Anfrage-IDs) */
function generationError(err: unknown): string {
  // Fehler der KI-Anbieter kommen direkt (Bilder) oder über das KI-Gateway als AppError (Texte)
  const ext = err instanceof ExternalServiceError ? { code: err.code, message: err.message } : err instanceof AppError && (err.code === 'external_error' || err.code === 'not_configured') ? { code: String((err.details as { providerCode?: string } | undefined)?.providerCode ?? err.code), message: err.message } : null;
  if (ext) {
    if (ext.code === 'rate_limited') return 'Der KI-Dienst ist gerade ausgelastet – die Generierung wird automatisch wiederholt.';
    if (ext.code === 'refusal') return 'Die KI hat die Anfrage abgelehnt. Bitte die Beschreibung anpassen und erneut starten.';
    return `KI-Dienst: ${ext.message}`.slice(0, 500);
  }
  if (err instanceof z.ZodError) return 'Die KI-Antwort war unvollständig. Bitte erneut starten.';
  return err instanceof Error ? err.message.slice(0, 500) : 'Fehler bei der Generierung';
}

/** Worker: Konzepte + Bilder je Variante; bereits erstellte Varianten werden bei Wiederholung übersprungen (keine Doppelabbuchung). */
export async function runCreativeGeneration(deps: CoreDeps, tenantId: string, generationJobId: string, h?: JobHelpers) {
  const scope = { tenantId, userId: null };
  const job = await withTenant(deps.db.app, scope, async (tx) => {
    const [j] = await tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, generationJobId));
    if (!j || ['completed', 'cancelled'].includes(j.status)) return null;
    await tx.update(creativeGenerationJobs).set({ status: 'running', error: null }).where(eq(creativeGenerationJobs.id, j.id));
    return j;
  });
  if (!job) return { skipped: 'not_found_or_done' };
  // Jeder Fehler wird am Auftrag sichtbar (statt dauerhaft „Wird erstellt“); nicht wiederholbare beenden sofort
  const failJob = async (err: unknown, createdCount: number): Promise<never> => {
    const message = generationError(err);
    await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ status: createdCount ? 'partial' : 'failed', error: message }).where(eq(creativeGenerationJobs.id, job.id)));
    const permanent =
      (err instanceof ExternalServiceError && !err.retryable) ||
      err instanceof z.ZodError ||
      (err instanceof AppError && (err.code === 'not_configured' || (err.code === 'external_error' && (err.details as { retryable?: boolean } | undefined)?.retryable === false)));
    if (h && permanent) h.fatal(message);
    throw err;
  };
  const brief = job.brief;
  let concepts: z.infer<typeof conceptSchema>['concepts'] = [];
  let textSandbox = false;
  if (brief.generated?.length) {
    concepts = conceptSchema.parse({ concepts: brief.generated }).concepts;
  } else try {
    const res = await aiJson<z.infer<typeof conceptSchema>>(deps, { tenantId, campaignId: job.campaignId, actionName: 'creative.generate' }, 'copy', {
      schemaName: 'creative_concepts',
      schema: z.toJSONSchema(conceptSchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: await withTenant(deps.db.app, scope, (tx) => roleSystemPrompt(tx, 'creative', CONCEPT_SYSTEM)),
      instructions: `Entwickle ${brief.variants} unterschiedliche Werbekonzepte (Ansätze: ${brief.concepts.join(', ')}).${brief.prompt ? ` Vorgabe des Nutzers: ${brief.prompt}` : ''}`,
      input: { offer: brief.offer, audience: brief.audience, brand: brief.brand, goal: brief.goal, format: brief.format, textAmount: brief.textAmount, style: brief.style ?? null, variants: brief.variants, approaches: brief.concepts },
      maxTokens: 4000,
    });
    textSandbox = res.isSandbox;
    concepts = conceptSchema.parse(res.data).concepts.slice(0, brief.variants);
    // Konzepte sichern: eine Wiederholung nach Teilfehler erzeugt keine neuen Texte und keine Zusatzkosten
    await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ brief: { ...brief, generated: concepts } }).where(eq(creativeGenerationJobs.id, job.id)));
  } catch (err) {
    await failJob(err, job.creativeIds.length);
  }
  const route = await resolveRoute(deps, brief.quality === 'premium' ? 'image_premium' : 'image_fast');
  const provider = deps.ai.images.openai ?? deps.ai.images.sandbox;
  const sandbox = provider.mode === 'sandbox';
  const created: string[] = [...job.creativeIds];
  for (let k = created.length; k < concepts.length; k++) {
    const [fresh] = await withTenant(deps.db.app, scope, (tx) => tx.select({ cancel: creativeGenerationJobs.cancelRequested }).from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, job.id)));
    if (fresh?.cancel) {
      await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(creativeGenerationJobs.id, job.id)));
      return { cancelled: true, created: created.length };
    }
    const concept = concepts[k]!;
    const reservation = sandbox ? null : await reserveCost(deps, tenantId, 'creative.image', route.prices.imageMicros ?? 0);
    let image: Awaited<ReturnType<typeof provider.generate>>['images'][number] | undefined;
    try {
      const res = await provider.generate({
        model: sandbox ? 'okun-testmodus' : route.modelId,
        prompt: `${concept.imagePrompt}${brief.style ? `\nStil: ${brief.style}` : ''}${brief.negative ? `\nVermeiden: ${brief.negative}` : ''}\nKein Text, keine Schrift, keine Logos im Bild.`,
        size: FORMAT_SIZE[brief.format],
        quality: brief.quality === 'premium' ? 'high' : 'medium',
        count: 1,
      });
      image = res.images[0]!;
      await recordUsage(deps, { tenantId, campaignId: job.campaignId, actionName: 'creative.generate' }, route, provider.id, res.model, { images: 1 }, 'succeeded', sandbox);
      await settleReservation(deps, reservation, true);
    } catch (err) {
      await settleReservation(deps, reservation, false);
      await failJob(err, created.length);
    }
    const img = image!;
    let asset: Awaited<ReturnType<typeof storeGenerated>>;
    try {
      asset = await storeGenerated(deps, scope, { buffer: img.data, mimeType: img.mimeType, campaignId: job.campaignId, width: img.width, height: img.height, source: 'ai', altText: concept.headline });
    } catch (err) {
      return failJob(err, created.length);
    }
    const creativeId = await withTenant(deps.db.app, scope, async (tx) => {
      const { primary, logo, confirmed, brand } = await brandFor(tx);
      const copy: CreativeCopy = { headline: concept.headline, primaryText: concept.primaryText, description: concept.description, cta: concept.cta, hooks: concept.hooks, keywords: concept.keywords };
      const layers = defaultLayers(copy, logo, primary);
      const [cr] = await tx
        .insert(creatives)
        .values({ tenantId, campaignId: job.campaignId, name: `Konzept ${String.fromCharCode(65 + k)} – ${APPROACH_LABEL[concept.concept]}`, type: 'image', format: brief.format, status: 'ready', concept: concept.concept, conceptRationale: concept.rationale, platforms: ['meta'], origin: 'ai', createdBy: job.createdBy })
        .returning({ id: creatives.id });
      const checks = creativeChecks({ copy, layers, format: brief.format, width: img.width, mime: img.mimeType, brandConfirmed: confirmed, hasLogoLayer: Boolean(logo), sandboxImage: sandbox, brand });
      const [v] = await tx.insert(creativeVersions).values({ tenantId, creativeId: cr!.id, versionNo: 1, baseAssetId: asset.id, layers, copy, checks, note: textSandbox || sandbox ? 'Testmodus-Entwurf' : 'KI-Entwurf', createdByType: 'ai' }).returning({ id: creativeVersions.id });
      await tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
      const ids = [...created, cr!.id];
      await tx.update(creativeGenerationJobs).set({ creativeIds: ids, variantsCompleted: ids.length }).where(eq(creativeGenerationJobs.id, job.id));
      return cr!.id;
    });
    created.push(creativeId);
  }
  await withTenant(deps.db.app, scope, async (tx) => {
    await tx.update(creativeGenerationJobs).set({ status: 'completed', finishedAt: new Date(), error: null }).where(eq(creativeGenerationJobs.id, job.id));
    await notify(tx, { tenantId, type: 'ai_activity', title: `${created.length} Creative${created.length > 1 ? 's' : ''} erstellt${sandbox ? ' (Testmodus)' : ''}`, body: 'Als Entwurf im Creative Studio gespeichert – bitte prüfen und freigeben.', linkPath: `/campaigns/${job.campaignId}/creatives`, dedupeKey: `creative-job:${job.id}` });
  });
  return { created: created.length, sandbox };
}

/**
 * Hängende Aufträge abschließen: „wartet“ bzw. „wird erstellt“ seit über 30 Minuten ohne aktiven Worker-Auftrag
 * (z. B. nach Absturz oder ausgeschöpften Wiederholungen) → fehlgeschlagen mit Hinweis. Systemrolle nur für den Abgleich.
 */
export async function failStaleGenerationJobs(deps: CoreDeps) {
  const cutoff = new Date(Date.now() - 30 * 60_000);
  const stale = await deps.db.system
    .select({ id: creativeGenerationJobs.id, tenantId: creativeGenerationJobs.tenantId, completed: creativeGenerationJobs.variantsCompleted })
    .from(creativeGenerationJobs)
    .where(and(inArray(creativeGenerationJobs.status, ['queued', 'running']), lt(creativeGenerationJobs.createdAt, cutoff)));
  let failed = 0;
  for (const j of stale) {
    const active = await deps.db.system
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.queue, 'creative.generate'), eq(jobs.singletonKey, `creative-gen:${j.id}`), inArray(jobs.status, ['queued', 'running'])))
      .limit(1);
    if (active.length) continue;
    await withTenant(deps.db.app, { tenantId: j.tenantId }, (tx) =>
      tx.update(creativeGenerationJobs).set({ status: j.completed ? 'partial' : 'failed', error: 'Die Generierung wurde nicht abgeschlossen. Bitte erneut starten.', finishedAt: new Date() }).where(and(eq(creativeGenerationJobs.id, j.id), inArray(creativeGenerationJobs.status, ['queued', 'running']))),
    );
    failed++;
  }
  return { checked: stale.length, failed };
}

// ---------------------------------------------------------------- Upload, Versionen, Freigabe (S14, S24–S33)

export const createCreativeFromUpload = defineAction({
  name: 'creative.createFromUpload',
  title: 'Creative aus Upload anlegen',
  description: 'Legt ein Creative aus einer hochgeladenen Bilddatei der Kampagne an (Original bleibt erhalten).',
  input: z.object({ campaignId: z.uuid(), assetId: z.uuid(), name: z.string().trim().min(2).max(120).optional(), format: z.enum(['1:1', '4:5', '9:16', '16:9', '1.91:1']).default('1:1'), rightsConfirmed: z.literal(true) }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [a] = await ctx.tx.select().from(assets).where(eq(assets.id, input.assetId));
    if (!a || a.kind === 'document' || a.kind === 'audio') throw precondition('Bitte ein Bild auswählen.');
    if (!a.mimeType.startsWith('image/')) throw precondition('Für Bild-Creatives werden PNG, JPG oder WebP benötigt.');
    await ctx.tx.update(assets).set({ rightsStatus: 'owned', campaignId: a.campaignId ?? c.id }).where(eq(assets.id, a.id));
    const { primary, logo, confirmed, brand } = await brandFor(ctx.tx);
    const copy: CreativeCopy = { headline: '', primaryText: '', description: '', cta: '', hooks: [], keywords: [] };
    const layers = defaultLayers(copy, logo, primary);
    const [cr] = await ctx.tx
      .insert(creatives)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, name: input.name ?? (a.originalFilename || 'Eigenes Motiv').slice(0, 120), type: 'image', format: input.format, status: 'ready', concept: 'custom', platforms: ['meta'], origin: 'upload', createdBy: ctx.actor.userId })
      .returning();
    const checks = creativeChecks({ copy, layers, format: input.format, width: a.width, mime: a.mimeType, brandConfirmed: confirmed, hasLogoLayer: Boolean(logo), sandboxImage: false, brand });
    const [v] = await ctx.tx.insert(creativeVersions).values({ tenantId: ctx.tenantId, creativeId: cr!.id, versionNo: 1, baseAssetId: a.id, layers, copy, checks, note: 'Upload', createdBy: ctx.actor.userId }).returning({ id: creativeVersions.id });
    await ctx.tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
    return { data: { creativeId: cr!.id }, summary: `Creative „${cr!.name}“ aus Upload angelegt`, object: { type: 'creative', id: cr!.id, linkPath: `/campaigns/${c.id}/creatives?creative=${cr!.id}` } };
  },
});

const layerInput = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(['text', 'logo', 'price', 'cta', 'shape', 'image', 'icon']),
  role: z.enum(['headline', 'subline', 'body', 'cta', 'price', 'badge']).optional(),
  x: z.number().min(-1).max(2),
  y: z.number().min(-1).max(2),
  w: z.number().min(0).max(2),
  h: z.number().min(0).max(2),
  rotation: z.number().min(-360).max(360),
  locked: z.boolean(),
  hidden: z.boolean(),
  text: z.string().max(300).optional(),
  shape: z.enum(['rect', 'ellipse', 'line', 'frame']).optional(),
  icon: z.enum(['check', 'star', 'arrow', 'calendar', 'pin', 'heart', 'phone', 'bolt']).optional(),
  style: z
    .object({
      fontFamily: z.string().max(80).optional(),
      fontSize: z.number().min(0).max(1).optional(),
      fontWeight: z.number().int().min(100).max(900).optional(),
      color: z.string().max(30).optional(),
      background: z.string().max(30).optional(),
      align: z.enum(['left', 'center', 'right']).optional(),
      radius: z.number().min(0).max(1).optional(),
      fill: z.string().max(30).optional(),
      stroke: z.string().max(30).optional(),
      strokeWidth: z.number().min(0).max(0.2).optional(),
      opacity: z.number().min(0).max(1).optional(),
      lineHeight: z.number().min(0.7).max(2.5).optional(),
      letterSpacing: z.number().min(-0.2).max(1).optional(),
    })
    .optional(),
  assetId: z.uuid().optional(),
});

const baseAdjustInput = z.object({
  zoom: z.number().min(1).max(3),
  focusX: z.number().min(0).max(1),
  focusY: z.number().min(0).max(1),
  brightness: z.number().min(0.5).max(1.5),
  contrast: z.number().min(0.5).max(1.5),
  saturation: z.number().min(0).max(2),
});

export const saveCreativeVersion = defineAction({
  name: 'creative.saveVersion',
  title: 'Creative-Version speichern',
  description: 'Speichert Texte, Ebenen und Darstellung als neue Version (oder aktualisiert die automatische Zwischenspeicherung). Live-Anzeigen bleiben unverändert.',
  input: z.object({
    creativeId: z.uuid(),
    expectedVersionId: z.uuid().optional(),
    copy: z.object({ headline: z.string().max(200), primaryText: z.string().max(2200), description: z.string().max(300), cta: z.string().max(40), hooks: z.array(z.string().max(160)).max(5).default([]), keywords: z.array(z.string().max(80)).max(20).default([]) }).optional(),
    layers: z.array(layerInput).max(40).optional(),
    /** Ausschnitt und Bildwerte des Motivs (S25); null = unverändert */
    baseAdjust: baseAdjustInput.nullable().optional(),
    /** Neues Motiv für diese und folgende Versionen – frühere Versionen behalten ihr Original (S25) */
    baseAssetId: z.uuid().optional(),
    renderAssetId: z.uuid().nullable().optional(),
    note: z.string().trim().max(200).default(''),
    autosave: z.boolean().default(false),
  }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    if (c.status === 'archived') throw precondition('Archivierte Creatives können nicht bearbeitet werden.');
    const cur = await currentVersion(ctx.tx, c);
    if (!cur) throw precondition('Das Creative hat keine Version.');
    if (input.expectedVersionId && input.expectedVersionId !== cur.id && !cur.isAutosave) throw conflict('Das Creative wurde zwischenzeitlich geändert. Bitte neu laden.');
    if (input.renderAssetId) {
      const [r] = await ctx.tx.select({ id: assets.id }).from(assets).where(eq(assets.id, input.renderAssetId));
      if (!r) throw notFound('Gerenderte Datei');
    }
    for (const l of input.layers ?? []) {
      if (l.assetId) {
        const [a] = await ctx.tx.select({ id: assets.id }).from(assets).where(eq(assets.id, l.assetId));
        if (!a) throw notFound('Ebenen-Datei');
      }
    }
    if (input.baseAssetId) {
      const [b] = await ctx.tx.select({ id: assets.id, mime: assets.mimeType, archivedAt: assets.archivedAt }).from(assets).where(eq(assets.id, input.baseAssetId));
      if (!b || b.archivedAt) throw notFound('Motiv');
      if (!b.mime.startsWith('image/')) throw invalid('Als Motiv sind nur Bilder möglich.');
    }
    const copy = input.copy ? { ...input.copy } : cur.copy;
    const layers = (input.layers as CreativeLayer[] | undefined) ?? cur.layers;
    const baseAssetId = input.baseAssetId ?? cur.baseAssetId;
    const baseAdjust = input.baseAdjust === undefined ? cur.baseAdjust : input.baseAdjust;
    const base = await assetMeta(ctx.tx, baseAssetId);
    const { confirmed, brand } = await brandFor(ctx.tx);
    const checks = creativeChecks({ copy, layers, format: c.format, width: base?.width ?? null, mime: base?.mime ?? null, brandConfirmed: confirmed, hasLogoLayer: layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: base?.mime === 'image/svg+xml', brand });
    let versionId: string;
    let versionNo: number;
    if (input.autosave && cur.isAutosave) {
      await ctx.tx.update(creativeVersions).set({ copy, layers, checks, baseAssetId, baseAdjust, renderAssetId: input.renderAssetId ?? cur.renderAssetId }).where(eq(creativeVersions.id, cur.id));
      versionId = cur.id;
      versionNo = cur.versionNo;
    } else {
      const [v] = await ctx.tx
        .insert(creativeVersions)
        .values({ tenantId: ctx.tenantId, creativeId: c.id, versionNo: cur.versionNo + 1, baseAssetId, baseAdjust, renderAssetId: input.renderAssetId ?? null, layers, copy, checks, note: input.note, isAutosave: input.autosave, createdBy: ctx.actor.userId, createdByType: ctx.actor.type === 'ai' ? 'ai' : 'user' })
        .returning({ id: creativeVersions.id, versionNo: creativeVersions.versionNo });
      versionId = v!.id;
      versionNo = v!.versionNo;
      await ctx.tx.update(creatives).set({ currentVersionId: v!.id, updatedAt: new Date() }).where(eq(creatives.id, c.id));
    }
    // Neue Inhalte erfordern eine neue Freigabe; laufende Anzeigen nutzen weiter ihre freigegebene Version (S31)
    if (c.status === 'approved' && !input.autosave) await ctx.tx.update(creatives).set({ status: 'ready', updatedAt: new Date() }).where(eq(creatives.id, c.id));
    return { data: { creativeId: c.id, versionId, versionNo, checks }, summary: input.autosave ? 'Zwischengespeichert' : `Version ${versionNo} von „${c.name}“ gespeichert`, object: { type: 'creative', id: c.id, linkPath: `/campaigns/${c.campaignId}/creatives?creative=${c.id}` } };
  },
});

export const approveCreative = defineAction({
  name: 'creative.approve',
  title: 'Creative freigeben',
  description: 'Gibt die aktuelle Version nach Prüfung der Hinweise für Anzeigenentwürfe frei. Keine Veröffentlichung.',
  input: z.object({ creativeId: z.uuid(), acknowledgeChecks: z.literal(true), acknowledgeBrandDeviations: z.boolean().default(false) }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    const cur = await currentVersion(ctx.tx, c);
    if (!cur) throw precondition('Das Creative hat keine Version.');
    const failed = cur.checks.filter((x) => x.status === 'fail');
    if (failed.length) throw precondition(`Freigabe nicht möglich: ${failed.map((f) => f.message).join(' · ')}`);
    // S27: Abweichungen vom (aktuellen) Markenprofil nur nach bewusster Bestätigung
    const { brand } = await brandFor(ctx.tx);
    const deviations = brandDeviations(cur.layers, brand);
    if (deviations.length && !input.acknowledgeBrandDeviations) {
      throw precondition(`Dieses Creative weicht vom Markenprofil ab: ${deviations.join(' ')} Bitte bestätige die Abweichungen bewusst.`, { brandDeviations: deviations });
    }
    const brandAck = deviations.length ? { at: new Date().toISOString(), by: ctx.actor.userId ?? null, items: deviations } : null;
    await ctx.tx
      .update(creativeVersions)
      .set({ ...(cur.isAutosave ? { isAutosave: false, note: cur.note || 'Freigegeben' } : {}), brandAck })
      .where(eq(creativeVersions.id, cur.id));
    await ctx.tx.update(creatives).set({ status: c.status === 'active' ? 'active' : 'approved', updatedAt: new Date() }).where(eq(creatives.id, c.id));
    return {
      data: { creativeId: c.id, versionId: cur.id, brandDeviations: deviations },
      summary: `„${c.name}“ (Version ${cur.versionNo}) freigegeben${deviations.length ? ` – ${deviations.length} Abweichung(en) vom Markenprofil bewusst bestätigt` : ''}`,
      object: { type: 'creative', id: c.id, linkPath: `/campaigns/${c.campaignId}/creatives?creative=${c.id}` },
    };
  },
});

export const renameCreative = defineAction({
  name: 'creative.rename',
  title: 'Creative umbenennen',
  description: 'Ändert den Namen eines Creatives.',
  input: z.object({ creativeId: z.uuid(), name: z.string().trim().min(2).max(120) }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    await ctx.tx.update(creatives).set({ name: input.name, updatedAt: new Date() }).where(eq(creatives.id, c.id));
    return { data: { creativeId: c.id }, summary: `Creative in „${input.name}“ umbenannt` };
  },
});

export const duplicateCreative = defineAction({
  name: 'creative.duplicate',
  title: 'Creative duplizieren oder Formatvariante erstellen',
  description: 'Kopiert die aktuelle Version als neues Creative – optional in einem anderen Format (Layout bitte prüfen).',
  input: z.object({ creativeId: z.uuid(), format: z.enum(['1:1', '4:5', '9:16', '16:9', '1.91:1']).optional() }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    const cur = await currentVersion(ctx.tx, c);
    if (!cur) throw precondition('Das Creative hat keine Version.');
    const format = input.format ?? c.format;
    const [copyRow] = await ctx.tx
      .insert(creatives)
      .values({ tenantId: ctx.tenantId, campaignId: c.campaignId, name: `${c.name} ${format !== c.format ? `(${format})` : '(Kopie)'}`.slice(0, 120), type: c.type, format, status: 'ready', concept: c.concept, conceptRationale: c.conceptRationale, platforms: c.platforms, masterCreativeId: c.masterCreativeId ?? c.id, origin: c.origin, createdBy: ctx.actor.userId })
      .returning();
    const base = await assetMeta(ctx.tx, cur.baseAssetId);
    const { confirmed, brand } = await brandFor(ctx.tx);
    const checks = creativeChecks({ copy: cur.copy, layers: cur.layers, format, width: base?.width ?? null, mime: base?.mime ?? null, brandConfirmed: confirmed, hasLogoLayer: cur.layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: base?.mime === 'image/svg+xml', brand });
    if (format !== c.format) checks.push({ key: 'safe_area', status: 'warn', message: `Aus ${c.format} abgeleitet – Bildausschnitt und Textpositionen im neuen Format prüfen.` });
    const [v] = await ctx.tx.insert(creativeVersions).values({ tenantId: ctx.tenantId, creativeId: copyRow!.id, versionNo: 1, baseAssetId: cur.baseAssetId, baseAdjust: cur.baseAdjust, layers: cur.layers, copy: cur.copy, checks, note: `Abgeleitet von „${c.name}“ Version ${cur.versionNo}`, createdBy: ctx.actor.userId }).returning({ id: creativeVersions.id });
    await ctx.tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, copyRow!.id));
    return { data: { creativeId: copyRow!.id }, summary: format !== c.format ? `Formatvariante ${format} von „${c.name}“ erstellt` : `Kopie von „${c.name}“ erstellt`, object: { type: 'creative', id: copyRow!.id, linkPath: `/campaigns/${c.campaignId}/creatives?creative=${copyRow!.id}` } };
  },
});

export const archiveCreative = defineAction({
  name: 'creative.archive',
  title: 'Creative archivieren',
  description: 'Archiviert ein Creative. In aktiven Anzeigen verwendete Creatives bleiben erhalten, bis die Anzeige pausiert ist.',
  input: z.object({ creativeId: z.uuid() }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    const versions = await ctx.tx.select({ id: creativeVersions.id }).from(creativeVersions).where(eq(creativeVersions.creativeId, c.id));
    const ids = versions.map((v) => v.id);
    const used = ids.length
      ? await ctx.tx.select({ id: ads.id, status: ads.status, versions: ads.creativeVersionIds }).from(ads).where(and(eq(ads.campaignId, c.campaignId), inArray(ads.status, ['active', 'in_review', 'submitting'])))
      : [];
    if (used.some((a) => a.versions.some((v) => ids.includes(v)))) throw precondition('Dieses Creative wird in einer laufenden Anzeige verwendet. Pausiere die Anzeige zuerst.');
    await ctx.tx.update(creatives).set({ status: 'archived', archivedAt: new Date(), updatedAt: new Date() }).where(eq(creatives.id, c.id));
    return { data: { creativeId: c.id }, summary: `„${c.name}“ archiviert (Versionen und Historie bleiben erhalten)` };
  },
});

const CTA_MAP: Record<string, string> = { 'mehr erfahren': 'LEARN_MORE', 'mehr dazu': 'LEARN_MORE', registrieren: 'SIGN_UP', 'kontakt aufnehmen': 'CONTACT_US', 'angebot anfordern': 'GET_QUOTE', 'jetzt bewerben': 'APPLY_NOW', 'termin buchen': 'BOOK_NOW', herunterladen: 'DOWNLOAD' };

/** S36: Ausgewählte, freigegebene Creatives als Meta-Anzeigenentwürfe übernehmen. */
export const assignCreativesToAds = defineAction({
  name: 'creative.assignToAds',
  title: 'Creatives in Anzeigenentwürfe übernehmen',
  description: 'Erstellt aus freigegebenen Creatives je einen Meta-Anzeigenentwurf mit Texten und CTA. Keine Veröffentlichung.',
  input: z.object({ campaignId: z.uuid(), creativeIds: z.array(z.uuid()).min(1).max(10) }),
  permission: 'campaign:write',
  effect: 'internal',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    if (!c.platforms.includes('meta')) throw precondition('Meta ist für diese Kampagne nicht ausgewählt.');
    const list = await ctx.tx.select().from(creatives).where(and(eq(creatives.campaignId, c.id), inArray(creatives.id, input.creativeIds)));
    if (list.length !== input.creativeIds.length) throw notFound('Creative');
    const notApproved = list.filter((x) => !['approved', 'active'].includes(x.status));
    if (notApproved.length) throw precondition(`Bitte zuerst freigeben: ${notApproved.map((x) => x.name).join(', ')}`);
    const cp = c.conversionPaths.meta;
    const destination = cp?.path === 'meta_instant_form' ? 'meta_instant_form' : cp?.path === 'external_website' ? 'external_url' : cp?.path ? 'landing_page' : null;
    const created: string[] = [];
    for (const cr of list) {
      const v = await currentVersion(ctx.tx, cr);
      if (!v) continue;
      const [ad] = await ctx.tx
        .insert(ads)
        .values({
          tenantId: ctx.tenantId,
          campaignId: c.id,
          platform: 'meta',
          name: `Meta · ${cr.name}`.slice(0, 120),
          format: 'meta_single_image',
          status: 'draft',
          content: { headlines: [v.copy.headline].filter(Boolean), descriptions: v.copy.description ? [v.copy.description] : [], primaryText: v.copy.primaryText, cta: CTA_MAP[v.copy.cta.toLowerCase()] ?? 'LEARN_MORE', keywords: [], negativeKeywords: [] },
          creativeVersionIds: [v.id],
          destination,
          destinationUrl: cp?.url ?? null,
          createdBy: ctx.actor.userId,
        })
        .returning({ id: ads.id });
      created.push(ad!.id);
    }
    return { data: { adIds: created }, summary: `${created.length} Anzeigenentwurf/-entwürfe aus Creatives erstellt – noch nicht veröffentlicht`, object: { type: 'campaign', id: c.id, linkPath: `/campaigns/${c.id}/ads` } };
  },
});

// ---------------------------------------------------------------- Abfragen

export async function creativeStudio(deps: CoreDeps, tx: Tx, campaignId: string) {
  const [c] = await tx.select({ id: campaigns.id, name: campaigns.name, platforms: campaigns.platforms }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) throw notFound('Kampagne');
  const rows = await tx
    .select({ creative: creatives, version: creativeVersions })
    .from(creatives)
    .leftJoin(creativeVersions, eq(creativeVersions.id, creatives.currentVersionId))
    .where(and(eq(creatives.campaignId, campaignId), ne(creatives.status, 'archived')))
    .orderBy(desc(creatives.updatedAt));
  const versionIds = rows.map((r) => r.version?.id).filter((x): x is string => Boolean(x));
  const allVersions = rows.length
    ? await tx.select({ id: creativeVersions.id, creativeId: creativeVersions.creativeId }).from(creativeVersions).where(inArray(creativeVersions.creativeId, rows.map((r) => r.creative.id)))
    : [];
  const adRows = await tx.select({ id: ads.id, name: ads.name, status: ads.status, versions: ads.creativeVersionIds }).from(ads).where(and(eq(ads.campaignId, campaignId), ne(ads.status, 'archived')));
  const jobs = await tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.campaignId, campaignId)).orderBy(desc(creativeGenerationJobs.createdAt)).limit(10);
  const { brand } = await brandFor(tx);
  const fastRoute = await resolveRoute(deps, 'image_fast');
  const premiumRoute = await resolveRoute(deps, 'image_premium');
  const sandbox = !deps.ai.images.openai;
  const [counts] = await tx.select({ total: sql<number>`count(*)::int`, active: sql<number>`count(*) filter (where ${creatives.status} = 'active')::int` }).from(creatives).where(and(eq(creatives.campaignId, campaignId), ne(creatives.status, 'archived')));
  return {
    campaign: c,
    creatives: rows.map((r) => {
      const ids = allVersions.filter((v) => v.creativeId === r.creative.id).map((v) => v.id);
      return { ...r.creative, version: r.version, versionCount: ids.length, usedInAds: adRows.filter((a) => a.versions.some((v) => ids.includes(v))).map((a) => ({ id: a.id, name: a.name, status: a.status })) };
    }),
    jobs,
    counts: { total: counts?.total ?? 0, active: counts?.active ?? 0 },
    brand: brand ? { colors: brand.colors, fonts: brand.fonts, logoAssetIds: brand.logoAssetIds, status: brand.status } : null,
    pricing: { sandbox, fastUsdPerImage: sandbox ? 0 : (fastRoute.prices.imageMicros ?? 0) / 1e6, premiumUsdPerImage: sandbox ? 0 : (premiumRoute.prices.imageMicros ?? 0) / 1e6 },
    versionIds,
  };
}

export async function creativeVersionsOf(tx: Tx, creativeId: string) {
  return tx.select().from(creativeVersions).where(eq(creativeVersions.creativeId, creativeId)).orderBy(desc(creativeVersions.versionNo)).limit(50);
}

registerJobHandlers((deps) => ({
  'creative.generate': async (job, h) => runCreativeGeneration(deps, String(job.tenantId), String(job.payload.generationJobId), h),
  'creative.staleSweep': async () => failStaleGenerationJobs(deps),
}));

/** S22: Ungenutzte Entwürfe nach Bestätigung löschen – freigegebene, verwendete oder als Master genutzte Creatives nur archivieren. */
export const deleteCreativeDraft = defineAction({
  name: 'creative.deleteDraft',
  title: 'Ungenutzten Creative-Entwurf löschen',
  description: 'Löscht einen nie freigegebenen und nie in Anzeigen verwendeten Entwurf samt Versionen. Freigegebene, verwendete oder als Master genutzte Creatives bleiben erhalten und werden nur archiviert.',
  input: z.object({ creativeId: z.uuid(), confirm: z.literal(true) }),
  permission: 'creative:write',
  effect: 'internal',
  aiExposed: false,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    if (!['draft', 'ready', 'failed'].includes(c.status)) throw precondition('Nur nicht freigegebene Entwürfe können gelöscht werden – freigegebene oder verwendete Creatives archivierst du.');
    const versions = await ctx.tx.select({ id: creativeVersions.id }).from(creativeVersions).where(eq(creativeVersions.creativeId, c.id));
    const ids = versions.map((v) => v.id);
    const campaignAds = ids.length ? await ctx.tx.select({ versions: ads.creativeVersionIds }).from(ads).where(eq(ads.campaignId, c.campaignId)) : [];
    if (campaignAds.some((a) => a.versions.some((v) => ids.includes(v)))) throw precondition('Der Entwurf ist einer Anzeige zugeordnet und bleibt deshalb erhalten. Archiviere ihn stattdessen.');
    const [variant] = await ctx.tx.select({ id: creatives.id }).from(creatives).where(eq(creatives.masterCreativeId, c.id)).limit(1);
    if (variant) throw precondition('Von diesem Entwurf gibt es Varianten – archiviere ihn stattdessen, damit die Herkunft nachvollziehbar bleibt.');
    await ctx.tx.update(creatives).set({ currentVersionId: null }).where(eq(creatives.id, c.id));
    await ctx.tx.delete(creativeVersions).where(eq(creativeVersions.creativeId, c.id));
    await ctx.tx.delete(creatives).where(eq(creatives.id, c.id));
    return { data: { creativeId: c.id }, summary: `Entwurf „${c.name}“ gelöscht` };
  },
});

export const creativeActions = [generateCreatives, cancelGeneration, createCreativeFromUpload, saveCreativeVersion, approveCreative, renameCreative, duplicateCreative, archiveCreative, deleteCreativeDraft, assignCreativesToAds];
