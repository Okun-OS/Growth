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
  type CreativeGenerationInfo,
  type CreativeIdea,
  type CreativeImageText,
  type CreativeLayer,
  type Tx,
} from '@okun/db';
import { ExternalServiceError, type ImageRequest, type StandardImageSize } from '@okun/integrations';
import { defineAction, type ActionContext } from '../actions/framework.js';
import { AppError, conflict, invalid, notFound, precondition } from '../errors.js';
import { enqueueJob, type JobHelpers } from '../jobs.js';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { aiJson, DEFAULT_MONTHLY_AI_LIMIT_MICROS, monthToDateUsageMicros, recordUsage, reserveCost, resolveRoute, settleReservation } from '../ai/gateway.js';
import { readAsset, storeGenerated } from './assets.js';
import { notify } from './notifications.js';
import { roleSystemPrompt } from './ai-profiles.js';

export const CREATIVE_FORMATS: CreativeFormat[] = ['1:1', '4:5', '9:16', '16:9', '1.91:1'];
export const APPROACHES = ['provocative', 'problem', 'comparison', 'product', 'result'] as const;
export const APPROACH_LABEL: Record<(typeof APPROACHES)[number], string> = { provocative: 'Provokativ', problem: 'Problemorientiert', comparison: 'Vergleich', product: 'Produkt', result: 'Ergebnisorientiert' };

/**
 * Exakte Auflösungen je Format (Vielfache von 16, kurze Seite ≥ 1080 px wie von Meta empfohlen). Lehnt das Bildmodell
 * freie Größen ab, wird einmalig die nächste Standardgröße verwendet (Ausschnitt dann im Editor prüfen).
 */
export const FORMAT_SIZE: Record<CreativeFormat, { size: `${number}x${number}`; fallback: StandardImageSize }> = {
  '1:1': { size: '1088x1088', fallback: '1024x1024' },
  '4:5': { size: '1088x1360', fallback: '1024x1536' },
  '9:16': { size: '1088x1936', fallback: '1024x1536' },
  '16:9': { size: '1936x1088', fallback: '1536x1024' },
  '1.91:1': { size: '2080x1088', fallback: '1536x1024' },
};

const FORMAT_DESC: Record<CreativeFormat, string> = {
  '1:1': 'quadratisch (1:1) für den Feed',
  '4:5': 'Hochformat (4:5) für den Feed',
  '9:16': 'Hochformat (9:16) für Stories und Reels',
  '16:9': 'Querformat (16:9)',
  '1.91:1': 'Querformat (1,91:1) für Link-Anzeigen',
};

/** Als Bildvorlage geeignete Dateitypen (Bildmodell akzeptiert PNG, JPG, WebP) */
const REFERENCE_MIME = ['image/png', 'image/jpeg', 'image/webp'];

export const conceptSchema = z.object({
  concepts: z
    .array(
      z.object({
        concept: z.enum(APPROACHES),
        rationale: z.string().max(400),
        headline: z.string().max(120).describe('Überschrift, im Bild höchstens 40 Zeichen'),
        subline: z.string().max(200).default('').describe('Unterzeile im Bild, höchstens 90 Zeichen; leer, wenn nicht nötig'),
        primaryText: z.string().max(600).describe('Anzeigentext über dem Bild, empfohlen höchstens 125 Zeichen'),
        description: z.string().max(200),
        cta: z.string().max(40).describe('Button-Text, höchstens 20 Zeichen'),
        hooks: z.array(z.string().max(160)).max(5),
        keywords: z.array(z.string().max(80)).max(10),
        visual: z.string().max(800).default('').describe('Was auf dem Bild zu sehen ist: Motiv, Personen, Umgebung, Licht, Perspektive, Bildstil'),
        layout: z.string().max(400).default('').describe('Aufbau: Position von Headline, Unterzeile, Button, Logo und Motiv'),
        imagePrompt: z.string().max(800).describe('Kurze Bildbeschreibung des Motivs ohne Text und ohne Logos'),
      }),
    )
    .min(1)
    .max(10),
});
type Concept = z.infer<typeof conceptSchema>['concepts'][number];

const CONCEPT_SYSTEM = `Du bist der Creative-Assistent von OKUN Growth für Meta- und Google-Werbung und arbeitest wie ein erfahrenes Performance-Designteam.
Regeln: Keine erfundenen Zahlen, Nachweise, Referenzen, Kundenstimmen, Bewertungen, Siegel, Garantien oder Preise. Nur Aussagen, die aus Angebot, Strategie und den Vorgaben des Nutzers folgen.
Texte: Headline im Bild höchstens 40 Zeichen, Unterzeile höchstens 90 Zeichen (optional), Button-Text höchstens 20 Zeichen, Primärtext (Anzeigentext über dem Bild) empfohlen höchstens 125 Zeichen.
„visual“ beschreibt konkret, was auf dem Bild zu sehen ist (Motiv, Personen, Umgebung, Licht, Perspektive, Bildstil) – keine austauschbaren Stockfoto-Floskeln.
„layout“ beschreibt den Aufbau des Werbemittels (Position von Headline, Unterzeile, Button, Logo und Motiv; ruhige Flächen hinter Text).
„imagePrompt“ ist eine kurze Beschreibung des Motivs ohne Text und ohne Logos.
Sprache: Deutsch, Du-Ansprache.`;

// ---------------------------------------------------------------- Bildanweisungen (fertiges Werbemotiv bzw. Motiv)

export interface AdPromptInput {
  mode: 'complete' | 'layers';
  format: CreativeFormat;
  concept: Pick<Concept, 'visual' | 'layout' | 'imagePrompt' | 'headline' | 'subline' | 'cta'>;
  brand: { colors: { hex: string; name: string; role: string }[]; fonts: { family: string; role: string }[]; tone: string } | null;
  /** Logo wird als erstes Bild mitgegeben */
  hasLogo: boolean;
  /** Weitere Vorlagen (Produktfotos, Stilbeispiele) nach dem Logo */
  referenceCount: number;
  userPrompt: string;
  style?: string;
  negative?: string;
}

const quote = (t: string) => `„${t.replace(/[„“"]/g, '').trim()}“`;
const colorList = (colors: { hex: string; name: string; role: string }[]) => colors.map((c) => `${c.hex.toUpperCase()}${c.name ? ` (${c.name})` : c.role ? ` (${c.role})` : ''}`).join(', ');
const imageRange = (from: number, count: number) => (count === 1 ? `Bild ${from} ist eine Vorlage` : `Bild ${from} bis ${from + count - 1} sind Vorlagen`);

/**
 * Bildanweisung an das Bildmodell. „complete“: fertiges Werbemotiv mit exakt vorgegebenen Texten, Markenfarben und dem
 * echten Logo als Vorlage (wie in ChatGPT). „layers“: Motiv ohne Text – Texte folgen als bearbeitbare Ebenen.
 */
export function buildAdImagePrompt(i: AdPromptInput): string {
  const motif = (i.concept.visual || i.concept.imagePrompt).trim();
  const lines: string[] = [];
  const refs = i.referenceCount ? `${imageRange(i.hasLogo ? 2 : 1, i.referenceCount)} (z. B. Produktfotos oder Stilbeispiele) – nutze sie für Produkt, Bildsprache und Stil, übernimm daraus keine fremden Texte oder Logos.` : null;
  if (i.mode === 'layers') {
    lines.push(`Werbemotiv, ${FORMAT_DESC[i.format]}.`, `Motiv: ${motif}`);
    if (i.brand?.colors.length) lines.push(`Farbwelt passend zu den Markenfarben ${colorList(i.brand.colors)}.`);
    if (refs) lines.push(refs);
    if (i.userPrompt) lines.push(`Wunsch des Nutzers: ${i.userPrompt}`);
    if (i.style) lines.push(`Stil: ${i.style}`);
    if (i.negative) lines.push(`Vermeiden: ${i.negative}`);
    lines.push('Kein Text, keine Schrift, keine Logos im Bild. Ruhige Flächen für später eingesetzte Texte lassen.');
    return lines.join('\n');
  }
  lines.push(`Gestalte eine fertige, professionelle Social-Media-Werbeanzeige, ${FORMAT_DESC[i.format]}, für Facebook und Instagram.`);
  lines.push(`Motiv: ${motif}`);
  lines.push(`Aufbau: ${i.concept.layout.trim() || 'Headline groß und gut lesbar, Motiv als Blickfang, Button gut sichtbar, Logo klein in einer Ecke.'}`);
  lines.push('Text im Bild – genau diese Texte, exakt so geschrieben (Groß- und Kleinschreibung, Umlaute und Satzzeichen beibehalten), keine weiteren Wörter:');
  lines.push(`• Überschrift (groß, kräftig): ${quote(i.concept.headline)}`);
  if (i.concept.subline.trim()) lines.push(`• Unterzeile (kleiner): ${quote(i.concept.subline)}`);
  if (i.concept.cta.trim()) lines.push(`• Button (abgerundete Fläche): ${quote(i.concept.cta)}`);
  if (i.brand?.colors.length) lines.push(`Markenfarben: ${colorList(i.brand.colors)} – Flächen, Akzente und Button in diesen Farben, deutlicher Kontrast zwischen Text und Hintergrund.`);
  const fonts = i.brand?.fonts.map((f) => f.family.trim()).filter(Boolean) ?? [];
  lines.push(fonts.length ? `Schrift: im Stil von ${[...new Set(fonts)].join(' bzw. ')}, Überschrift kräftig.` : 'Schrift: moderne, serifenlose Schrift, Überschrift kräftig.');
  if (i.brand?.tone.trim()) lines.push(`Tonalität der Marke: ${i.brand.tone.trim()}`);
  lines.push(
    i.hasLogo
      ? `Logo: Bild 1 ist das Firmenlogo. Übernimm es originalgetreu – gleiche Form, Farben und Schreibweise, nicht neu zeichnen, nicht verändern, nicht verzerren – und platziere es klein, gut sichtbar und mit Abstand zum Rand${/logo/i.test(i.concept.layout) ? ' wie im Aufbau beschrieben' : ' oben links oder oben rechts'}. Keine weiteren Logos.`
      : 'Kein Logo und keine Markenzeichen im Bild.',
  );
  if (refs) lines.push(refs);
  if (i.format === '9:16') lines.push('Story-Format: oberes Siebtel und unteres Fünftel frei von Text, Logo und Button lassen.');
  lines.push('Gestaltung: klare Hierarchie, ruhige Flächen hinter dem Text, alle Elemente vollständig im Bild mit Rand. Keine erfundenen Zahlen, Preise, Siegel, Sterne-Bewertungen, Wasserzeichen oder Platzhaltertexte.');
  if (i.userPrompt) lines.push(`Wunsch des Nutzers: ${i.userPrompt}`);
  if (i.style) lines.push(`Stil: ${i.style}`);
  if (i.negative) lines.push(`Vermeiden: ${i.negative}`);
  return lines.join('\n');
}

/** Bildanweisung für die Anpassung eines bestehenden Motivs (Bild 1 = bisheriges Motiv). */
export function buildRefinePrompt(i: { instruction: string; format: CreativeFormat; mode: 'complete' | 'layers' | 'unknown'; imageText: CreativeImageText | null; hasLogo: boolean; referenceCount: number }): string {
  const lines = [`Bild 1 ist ein bestehendes Werbemotiv (${FORMAT_DESC[i.format]}). Bearbeite es genau nach dieser Anweisung: ${quote(i.instruction)}`];
  lines.push('Alles, was die Anweisung nicht betrifft, bleibt unverändert: Bildaufbau, Motiv, Farben, Stil, Texte und Logo.');
  if (i.mode === 'complete' && i.imageText) {
    const texts = [i.imageText.headline, i.imageText.subline, i.imageText.cta].filter((t) => t.trim()).map(quote);
    if (texts.length) lines.push(`Texte im Bild bleiben wortgleich, sofern die Anweisung nichts anderes verlangt: ${texts.join(', ')}. Rechtschreibung, Umlaute und Satzzeichen exakt.`);
  }
  if (i.mode === 'layers') lines.push('Das Motiv enthält keinen Text und keine Logos und soll auch danach keine enthalten.');
  if (i.hasLogo) lines.push('Bild 2 ist das Firmenlogo: Ist im Werbemotiv ein Logo zu sehen, muss es exakt diesem entsprechen (Form, Farben, Schriftzug).');
  if (i.referenceCount) lines.push(`${imageRange(i.hasLogo ? 3 : 2, i.referenceCount)} für Produkt und Stil – keine fremden Texte oder Logos übernehmen.`);
  lines.push('Keine erfundenen Zahlen, Preise, Siegel oder Bewertungen ergänzen.');
  return lines.join('\n');
}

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

export function creativeChecks(input: {
  copy: CreativeCopy;
  layers: CreativeLayer[];
  format: CreativeFormat;
  width: number | null;
  mime: string | null;
  brandConfirmed: boolean;
  hasLogoLayer: boolean;
  sandboxImage: boolean;
  brand?: BrandRef | null;
  /** Entstehung des Motivs; bei „complete“ stehen Text und Logo im Bild selbst */
  generation?: Pick<CreativeGenerationInfo, 'kind' | 'mode' | 'imageText' | 'logoAssetId'> | null;
}): CreativeCheck[] {
  const checks: CreativeCheck[] = [];
  const baked = input.generation?.mode === 'complete' ? input.generation : null;
  const visibleLayers = input.layers.filter((l) => !l.hidden);
  const deviations = brandDeviations(input.layers, input.brand);
  if (input.brand) {
    checks.push(
      deviations.length
        ? { key: 'brand_deviation', status: 'warn', message: `${deviations.length} Abweichung(en) vom Markenprofil – vor der Freigabe bewusst bestätigen.`, details: deviations }
        : baked
          ? { key: 'brand_deviation', status: 'not_checked', message: 'Farben und Schrift im KI-Bild bitte mit dem Markenprofil abgleichen – automatisch geprüft werden nur Ebenen.' }
          : { key: 'brand_deviation', status: 'pass', message: 'Farben, Schriften und Logo entsprechen dem Markenprofil.' },
    );
  }
  const imageTexts = baked?.imageText ? [baked.imageText.headline, baked.imageText.subline, baked.imageText.cta].filter((t) => t.trim()) : [];
  const allText = [input.copy.headline, input.copy.primaryText, input.copy.description, ...imageTexts, ...input.layers.filter((l) => l.text).map((l) => l.text ?? '')].join(' ');
  checks.push(
    baked
      ? {
          key: 'spelling',
          status: 'not_checked',
          message:
            baked.kind === 'refine' || !imageTexts.length
              ? 'Den Text im Bild hat die KI gesetzt bzw. angepasst – bitte vollständig Buchstabe für Buchstabe prüfen.'
              : `Den Text im Bild hat die KI gesetzt – bitte Buchstabe für Buchstabe prüfen: ${imageTexts.map((t) => `„${t}“`).join(', ')}.`,
        }
      : { key: 'spelling', status: 'not_checked', message: 'Rechtschreibung bitte selbst prüfen – keine automatische Prüfung angebunden.' },
  );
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
      : baked?.logoAssetId
        ? { key: 'branding', status: 'not_checked', message: 'Das Logo wurde der KI als Vorlage mitgegeben – bitte prüfen, ob es originalgetreu im Bild steht.' }
        : { key: 'branding', status: 'warn', message: baked ? 'Kein Logo im Creative – hinterlege es im Markenprofil, dann übernimmt die KI es ins Bild.' : 'Kein Logo im Creative.' },
  );
  const overlayChars = visibleLayers.filter((l) => l.text).reduce((n, l) => n + (l.text?.length ?? 0), 0) + imageTexts.reduce((n, t) => n + t.length, 0);
  checks.push(overlayChars > 90 ? { key: 'text_density', status: 'warn', message: 'Viel Text im Bild – Plattformen bevorzugen wenig Text.' } : { key: 'text_density', status: 'pass', message: 'Textmenge im Bild unauffällig.' });
  checks.push(
    input.width && input.width >= 1080
      ? { key: 'resolution', status: 'pass', message: `Auflösung ${input.width} px.` }
      : { key: 'resolution', status: 'warn', message: `Auflösung ${input.width ?? 'unbekannt'} px – mindestens 1080 px empfohlen.` },
  );
  const visible = visibleLayers;
  // Sichere Bereiche nach tatsächlicher Position (Story/Reel: oben ca. 14 %, unten ca. 20 % von Bedienelementen verdeckt)
  if (input.format === '9:16') {
    const unsafe = visible.filter((l) => (l.text || l.kind === 'logo' || l.kind === 'cta') && (l.y < 0.14 || l.y + l.h > 0.8));
    checks.push(
      unsafe.length
        ? { key: 'safe_area', status: 'warn', message: `Story/Reel: ${unsafe.length} Ebene(n) im oberen (14 %) oder unteren (20 %) Bereich – dort verdecken Bedienelemente Inhalte.` }
        : baked
          ? { key: 'safe_area', status: 'not_checked', message: 'Story/Reel: Bitte prüfen, dass Text, Logo und Button im KI-Bild nicht im oberen (14 %) oder unteren (20 %) Bereich liegen.' }
          : { key: 'safe_area', status: 'pass', message: 'Texte, Logo und Button liegen im sicheren Bereich für Story/Reel.' },
    );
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
        : baked
          ? { key: 'layout', status: 'not_checked', message: 'Aufbau des KI-Bildes bitte selbst prüfen: Text vollständig im Bild, Logo mit Abstand zum Rand.' }
          : { key: 'layout', status: 'pass', message: 'Alle Ebenen innerhalb der Fläche, Logo mit Abstand zum Rand.' },
  );
  // Kontrast nur dort, wo er sicher berechenbar ist: Text auf einfarbiger Fläche (Bildhintergründe prüft der Editor live)
  const lowContrast = visible.filter((l) => l.text && (l.kind === 'cta' || l.style?.background) && contrastRatio(l.style?.color ?? '#ffffff', l.style?.background ?? '#ff7900') < 4.5);
  checks.push(
    lowContrast.length
      ? { key: 'contrast', status: 'warn', message: `${lowContrast.length} Text(e) auf Farbfläche mit Kontrast unter 4,5 : 1 – schwer lesbar.` }
      : baked
        ? { key: 'contrast', status: 'not_checked', message: 'Lesbarkeit des Textes im KI-Bild bitte selbst prüfen (auch auf dem Smartphone).' }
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

/** Monatliches KI-Kostenlimit vor dem Start prüfen (Bilder werden einzeln reserviert und abgerechnet) */
async function assertCostLimit(ctx: ActionContext, estimateMicros: number) {
  if (estimateMicros <= 0) return;
  const [settings] = await ctx.deps.db.system.select({ limit: billingSettings.aiMonthlyLimitUsdMicros }).from(billingSettings).where(eq(billingSettings.tenantId, ctx.tenantId));
  const limit = settings?.limit ?? DEFAULT_MONTHLY_AI_LIMIT_MICROS;
  const used = await monthToDateUsageMicros(ctx.deps, ctx.tenantId);
  if (used + estimateMicros > limit) throw new AppError('cost_limit', 'Das monatliche KI-Kostenlimit wäre überschritten. Die Generierung wurde nicht gestartet.', { usedUsd: used / 1e6, estimateUsd: estimateMicros / 1e6, limitUsd: limit / 1e6 });
}

/** Vorlagen prüfen: vorhanden, nicht archiviert, als Bildvorlage geeignet */
async function assertReferenceImages(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const refs = await tx.select({ id: assets.id, mime: assets.mimeType, archivedAt: assets.archivedAt }).from(assets).where(inArray(assets.id, ids));
  if (refs.length !== new Set(ids).size || refs.some((r) => r.archivedAt)) throw notFound('Vorlage');
  if (refs.some((r) => !REFERENCE_MIME.includes(r.mime))) throw precondition('Als Vorlagen sind nur PNG-, JPG- oder WebP-Bilder möglich.');
}

/** Logo des Markenprofils, sofern als Bildvorlage nutzbar (PNG, JPG, WebP) */
async function usableLogo(tx: Tx, logoAssetIds: string[]): Promise<string | null> {
  for (const id of logoAssetIds) {
    const [a] = await tx.select({ id: assets.id, mime: assets.mimeType, archivedAt: assets.archivedAt }).from(assets).where(eq(assets.id, id));
    if (a && !a.archivedAt && REFERENCE_MIME.includes(a.mime)) return a.id;
  }
  return null;
}

/** Strategie für Creative-Ideen: ausdrücklich gewählte Version, sonst die übernommene, sonst die neueste */
async function ideaStrategy(tx: Tx, campaignId: string, strategyId?: string) {
  if (strategyId) {
    const [s] = await tx.select().from(campaignStrategies).where(and(eq(campaignStrategies.id, strategyId), eq(campaignStrategies.campaignId, campaignId)));
    if (!s) throw notFound('Strategie');
    return s;
  }
  const [accepted] = await tx.select().from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, campaignId), eq(campaignStrategies.status, 'accepted'))).limit(1);
  if (accepted) return accepted;
  const [latest] = await tx.select().from(campaignStrategies).where(eq(campaignStrategies.campaignId, campaignId)).orderBy(desc(campaignStrategies.version)).limit(1);
  return latest ?? null;
}

export const generateCreatives = defineAction({
  name: 'creative.generate',
  title: 'Creatives generieren',
  description:
    'Startet einen Generierungsauftrag für Bild-Creatives der Kampagne – wie in einem Bild-Chat: freie Beschreibung (prompt), optional eine Creative-Idee aus der Strategie (ideaIndex), Logo und Markenprofil als Vorlage, eigene Vorlagenbilder. Standard: fertiges Werbemotiv mit Headline, Button und Logo im Bild (mode „complete“); „layers“ erzeugt nur das Motiv, Texte folgen als bearbeitbare Ebenen. Prüft das Kostenlimit und speichert Ergebnisse als Entwurf. Nicht veröffentlicht.',
  input: z.object({
    campaignId: z.uuid(),
    approaches: z.array(z.enum(APPROACHES)).max(5).default([]),
    prompt: z.string().trim().max(2000).default('').describe('Freie Beschreibung wie im Chat: Idee, Motiv, gewünschte Texte, Stil'),
    format: z.enum(['1:1', '4:5', '9:16', '16:9', '1.91:1']).default('1:1'),
    variants: z.number().int().min(1).max(5).default(3),
    quality: z.enum(['fast', 'premium']).default('fast'),
    mode: z.enum(['complete', 'layers']).default('complete').describe('complete = fertiges Werbemotiv mit Text und Logo im Bild; layers = Motiv ohne Text, Texte als bearbeitbare Ebenen'),
    useLogo: z.boolean().default(true).describe('Logo aus dem Markenprofil als Vorlage ins Bild übernehmen (nur complete)'),
    useBrand: z.boolean().default(true).describe('Markenfarben, Schriften und Tonalität vorgeben'),
    strategyId: z.uuid().optional(),
    ideaIndex: z.number().int().min(0).max(9).optional().describe('Index der Creative-Idee aus der Strategie (übernommene bzw. neueste Version)'),
    textAmount: z.enum(['low', 'medium', 'high']).default('low'),
    style: z.string().trim().max(300).optional(),
    referenceAssetIds: z.array(z.uuid()).max(4).default([]).describe('Eigene Vorlagenbilder, z. B. Produktfotos oder Stilbeispiele'),
  }),
  permission: 'creative:generate',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const [c] = await ctx.tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
    if (!c) throw notFound('Kampagne');
    const [offer] = c.offerId ? await ctx.tx.select().from(offers).where(eq(offers.id, c.offerId)) : [];
    const [company] = await ctx.tx.select().from(companyProfiles).where(eq(companyProfiles.tenantId, ctx.tenantId));
    const { brand } = await brandFor(ctx.tx);
    const strategy = input.ideaIndex !== undefined || input.strategyId ? await ideaStrategy(ctx.tx, c.id, input.strategyId) : await ideaStrategy(ctx.tx, c.id).then((s) => (s?.status === 'accepted' ? s : null));
    const idea: CreativeIdea | null = input.ideaIndex !== undefined ? (strategy?.content.creativeIdeas?.[input.ideaIndex] ?? null) : null;
    if (input.ideaIndex !== undefined && !idea) throw notFound('Creative-Idee');
    if (!offer && !input.prompt && !idea) throw precondition('Für die Generierung wird ein Angebot in der Kampagne, eine Creative-Idee oder eine eigene Beschreibung benötigt.');
    await assertReferenceImages(ctx.tx, input.referenceAssetIds);
    const logoAssetId = input.mode === 'complete' && input.useLogo && brand ? await usableLogo(ctx.tx, brand.logoAssetIds) : null;
    const brief: CreativeBrief = {
      kind: 'generate',
      mode: input.mode,
      logoAssetId,
      useBrand: input.useBrand,
      idea,
      goal: c.goalType ?? 'leads',
      offer: offer ? `${offer.name}: ${offer.description}`.slice(0, 1500) : '',
      audience: [c.audience?.decisionMakers, c.audience?.industries, c.audience?.regions].flat().filter(Boolean).join(', '),
      brand: brand && input.useBrand ? `Ton: ${brand.tone}; Farben: ${brand.colors.map((x) => x.hex).join(', ')}` : (company?.legalName ?? ''),
      concepts: idea ? [idea.angle || idea.title] : input.approaches.length ? input.approaches : strategy ? strategy.content.messages.map((m) => m.angle).slice(0, input.variants) : ['problem', 'result', 'provocative'],
      platform: 'meta',
      type: 'image',
      format: input.format,
      language: 'de',
      variants: input.variants,
      prompt: input.prompt,
      style: input.style,
      tone: input.useBrand ? brand?.tone : undefined,
      textAmount: input.textAmount,
      brandBinding: brand?.status === 'confirmed' ? 'strict' : 'flexible',
      quality: input.quality,
      referenceAssetIds: input.referenceAssetIds,
    };
    const route = await resolveRoute(ctx.deps, input.quality === 'premium' ? 'image_premium' : 'image_fast');
    const sandbox = !ctx.deps.ai.images.openai;
    const perImage = sandbox ? 0 : (route.prices.imageMicros ?? 0);
    const estimate = perImage * input.variants;
    if (!sandbox) await assertCostLimit(ctx, estimate);
    const [job] = await ctx.tx
      .insert(creativeGenerationJobs)
      .values({ tenantId: ctx.tenantId, campaignId: c.id, brief, provider: sandbox ? 'sandbox' : route.provider, model: sandbox ? 'okun-testmodus' : route.modelId, variantsRequested: input.variants, estimatedCostUsdMicros: estimate, createdBy: ctx.actor.userId })
      .returning({ id: creativeGenerationJobs.id });
    await enqueueJob(ctx.tx, 'creative.generate', { tenantId: ctx.tenantId, payload: { generationJobId: job!.id }, singletonKey: `creative-gen:${job!.id}`, maxAttempts: 3 });
    const what = input.mode === 'complete' ? `fertige${input.variants > 1 ? '' : 's'} Werbemotiv${input.variants > 1 ? 'e' : ''}${logoAssetId ? ' mit Logo' : ''}` : `Motiv${input.variants > 1 ? 'e' : ''} mit Textebenen`;
    return {
      data: { generationJobId: job!.id, sandbox, estimatedCostUsd: estimate / 1e6, logoUsed: Boolean(logoAssetId) },
      summary: `Generierung von ${input.variants} Creative${input.variants > 1 ? 's' : ''} gestartet (${what})${sandbox ? ' – Testmodus: Testbilder statt KI-Bilder, keine Kosten' : ` – geschätzt ${(estimate / 1e6).toFixed(2)} USD`}`,
      object: { type: 'creative_generation_job', id: job!.id, linkPath: `/campaigns/${c.id}/creatives` },
    };
  },
});

/**
 * Creative per Anweisung anpassen (wie im Bild-Chat): Das bisherige Motiv dient als Vorlage, das Ergebnis wird eine
 * neue Version desselben Creatives. Freigegebene Versionen in laufenden Anzeigen bleiben unverändert.
 */
export const refineCreative = defineAction({
  name: 'creative.refine',
  title: 'Creative mit KI anpassen',
  description:
    'Ändert das Bild eines Creatives nach einer Anweisung (z. B. „Hintergrund heller, Headline größer, Button in Orange“) und speichert das Ergebnis als neue Version. Das bisherige Motiv und auf Wunsch das Logo dienen als Vorlage. Verursacht KI-Bildkosten; nicht veröffentlicht.',
  input: z.object({
    creativeId: z.uuid(),
    instruction: z.string().trim().min(3).max(2000).describe('Was soll sich am Bild ändern?'),
    keepLogo: z.boolean().default(true),
    referenceAssetIds: z.array(z.uuid()).max(3).default([]),
    quality: z.enum(['fast', 'premium']).default('fast'),
  }),
  permission: 'creative:generate',
  effect: 'cost',
  aiExposed: true,
  async handler(ctx, input) {
    const c = await loadCreative(ctx.tx, input.creativeId);
    if (c.status === 'archived') throw precondition('Archivierte Creatives können nicht angepasst werden.');
    const cur = await currentVersion(ctx.tx, c);
    if (!cur?.baseAssetId) throw precondition('Das Creative hat noch kein Motiv, das angepasst werden kann.');
    const sandbox = !ctx.deps.ai.images.openai;
    const base = await assetMeta(ctx.tx, cur.baseAssetId);
    if (!sandbox && (!base?.mime || !REFERENCE_MIME.includes(base.mime))) throw precondition('Testbilder aus dem Testmodus können nicht von der KI angepasst werden – bitte ein neues Creative generieren.');
    const running = await ctx.tx
      .select({ id: creativeGenerationJobs.id, brief: creativeGenerationJobs.brief })
      .from(creativeGenerationJobs)
      .where(and(eq(creativeGenerationJobs.campaignId, c.campaignId), inArray(creativeGenerationJobs.status, ['queued', 'running'])));
    if (running.some((j) => j.brief.refine?.creativeId === c.id)) throw conflict('Für dieses Creative läuft bereits eine Anpassung.');
    await assertReferenceImages(ctx.tx, input.referenceAssetIds);
    const mode = cur.generation?.mode ?? null;
    const { brand } = await brandFor(ctx.tx);
    const logoAssetId = mode === 'complete' && input.keepLogo && brand ? await usableLogo(ctx.tx, brand.logoAssetIds) : null;
    const route = await resolveRoute(ctx.deps, input.quality === 'premium' ? 'image_premium' : 'image_fast');
    const estimate = sandbox ? 0 : (route.prices.imageMicros ?? 0);
    if (!sandbox) await assertCostLimit(ctx, estimate);
    const brief: CreativeBrief = {
      kind: 'refine',
      mode: mode ?? undefined,
      logoAssetId,
      refine: { creativeId: c.id, instruction: input.instruction },
      goal: '',
      offer: '',
      audience: '',
      brand: '',
      concepts: [],
      platform: 'meta',
      type: 'image',
      format: c.format,
      language: 'de',
      variants: 1,
      prompt: input.instruction,
      quality: input.quality,
      referenceAssetIds: input.referenceAssetIds,
    };
    const [job] = await ctx.tx
      .insert(creativeGenerationJobs)
      .values({ tenantId: ctx.tenantId, campaignId: c.campaignId, brief, provider: sandbox ? 'sandbox' : route.provider, model: sandbox ? 'okun-testmodus' : route.modelId, variantsRequested: 1, estimatedCostUsdMicros: estimate, createdBy: ctx.actor.userId })
      .returning({ id: creativeGenerationJobs.id });
    await enqueueJob(ctx.tx, 'creative.generate', { tenantId: ctx.tenantId, payload: { generationJobId: job!.id }, singletonKey: `creative-gen:${job!.id}`, maxAttempts: 3 });
    return {
      data: { generationJobId: job!.id, sandbox, estimatedCostUsd: estimate / 1e6 },
      summary: `Anpassung von „${c.name}“ gestartet – das Ergebnis wird eine neue Version${sandbox ? ' (Testmodus: Testbild, keine Kosten)' : ` (geschätzt ${(estimate / 1e6).toFixed(2)} USD)`}`,
      object: { type: 'creative', id: c.id, linkPath: `/campaigns/${c.campaignId}/creatives?creative=${c.id}` },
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

/** Bildvorlagen laden (Logo zuerst); nicht nutzbare Dateien werden übersprungen */
async function loadImages(deps: CoreDeps, scope: { tenantId: string; userId: null }, ids: (string | null | undefined)[]) {
  const out: { id: string; data: Buffer; mimeType: string }[] = [];
  for (const id of ids) {
    if (!id) continue;
    try {
      const { row, buffer } = await readAsset(deps, scope, id);
      if (REFERENCE_MIME.includes(row.mimeType)) out.push({ id, data: buffer, mimeType: row.mimeType });
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'not_found')) throw err;
    }
  }
  return out;
}

type GenJob = typeof creativeGenerationJobs.$inferSelect;
type FailJob = (err: unknown, createdCount: number) => Promise<never>;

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
  const failJob: FailJob = async (err, createdCount) => {
    const message = generationError(err);
    await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ status: createdCount ? 'partial' : 'failed', error: message }).where(eq(creativeGenerationJobs.id, job.id)));
    const permanent =
      (err instanceof ExternalServiceError && !err.retryable) ||
      err instanceof z.ZodError ||
      (err instanceof AppError &&
        (['not_configured', 'precondition_failed', 'not_found', 'validation'].includes(err.code) || (err.code === 'external_error' && (err.details as { retryable?: boolean } | undefined)?.retryable === false)));
    if (h && permanent) h.fatal(message);
    throw err;
  };
  if (job.brief.kind === 'refine') return runRefine(deps, scope, job, failJob);
  const brief = job.brief;
  const mode = brief.mode ?? 'layers';
  let concepts: Concept[] = [];
  let textSandbox = false;
  if (brief.generated?.length) {
    concepts = conceptSchema.parse({ concepts: brief.generated }).concepts;
  } else try {
    const ctxData = await withTenant(deps.db.app, scope, async (tx) => {
      const system = await roleSystemPrompt(tx, 'creative', CONCEPT_SYSTEM);
      const [strategy] = await tx.select({ content: campaignStrategies.content }).from(campaignStrategies).where(and(eq(campaignStrategies.campaignId, job.campaignId), eq(campaignStrategies.status, 'accepted'))).limit(1);
      const { brand } = await brandFor(tx);
      return { system, strategy, brand };
    });
    const instructions = [
      `Entwickle ${brief.variants} unterschiedliche Werbemittel-Konzepte.`,
      mode === 'complete'
        ? 'Gestaltung: fertiges Werbemotiv – Headline, Unterzeile und Button werden direkt ins Bild gesetzt; das Firmenlogo wird als Vorlage mitgegeben. Wenig, gut lesbarer Text.'
        : 'Gestaltung: Motiv ohne Text – Texte werden später als bearbeitbare Ebenen gesetzt.',
      brief.idea
        ? `Setze die Creative-Idee „${brief.idea.title || brief.idea.angle}“ aus der Strategie um (siehe idea): Konzept 1 übernimmt Motiv, Headline, Unterzeile, Button und Aufbau wörtlich; weitere Konzepte variieren Motiv und Aufbau bei gleicher Botschaft.`
        : `Werbeansätze: ${brief.concepts.join(', ')}.`,
      brief.prompt ? `Vorgabe des Nutzers (hat Vorrang; ausdrücklich genannte Texte wörtlich übernehmen): ${brief.prompt}` : '',
    ].filter(Boolean);
    const res = await aiJson<z.infer<typeof conceptSchema>>(deps, { tenantId, campaignId: job.campaignId, actionName: 'creative.generate' }, 'copy', {
      schemaName: 'creative_concepts',
      schema: z.toJSONSchema(conceptSchema, { target: 'draft-7' }) as Record<string, unknown>,
      system: ctxData.system,
      instructions: instructions.join(' '),
      input: {
        offer: brief.offer,
        audience: brief.audience,
        goal: brief.goal,
        format: brief.format,
        style: brief.style ?? null,
        variants: brief.variants,
        approaches: brief.concepts,
        idea: brief.idea ?? null,
        strategy: ctxData.strategy ? { positioning: ctxData.strategy.content.positioning, messages: ctxData.strategy.content.messages.map((m) => ({ angle: m.angle, headline: m.headline, text: m.text })), leadOffer: ctxData.strategy.content.leadOffer } : null,
        brand: brief.useBrand !== false && ctxData.brand ? { tone: ctxData.brand.tone, colors: ctxData.brand.colors.map((x) => `${x.name || x.role} ${x.hex}`), fonts: ctxData.brand.fonts.map((f) => f.family) } : brief.brand,
      },
      maxTokens: 6000,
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
  // Vorlagen: Logo (nur fertiges Werbemotiv) zuerst, danach eigene Vorlagen
  let logo: Awaited<ReturnType<typeof loadImages>>[number] | null = null;
  let refs: Awaited<ReturnType<typeof loadImages>> = [];
  let brandData: Awaited<ReturnType<typeof brandFor>>['brand'] = null;
  try {
    logo = mode === 'complete' && brief.logoAssetId ? ((await loadImages(deps, scope, [brief.logoAssetId]))[0] ?? null) : null;
    refs = await loadImages(deps, scope, brief.referenceAssetIds ?? []);
    brandData = brief.useBrand === false ? null : (await withTenant(deps.db.app, scope, (tx) => brandFor(tx))).brand;
  } catch (err) {
    await failJob(err, job.creativeIds.length);
  }
  const created: string[] = [...job.creativeIds];
  for (let k = created.length; k < concepts.length; k++) {
    const [fresh] = await withTenant(deps.db.app, scope, (tx) => tx.select({ cancel: creativeGenerationJobs.cancelRequested }).from(creativeGenerationJobs).where(eq(creativeGenerationJobs.id, job.id)));
    if (fresh?.cancel) {
      await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(creativeGenerationJobs.id, job.id)));
      return { cancelled: true, created: created.length };
    }
    const concept = concepts[k]!;
    const imagePrompt = buildAdImagePrompt({
      mode,
      format: brief.format,
      concept,
      brand: brandData ? { colors: brandData.colors, fonts: brandData.fonts, tone: brandData.tone } : null,
      hasLogo: Boolean(logo),
      referenceCount: refs.length,
      userPrompt: brief.prompt,
      style: brief.style,
      negative: brief.negative,
    });
    const reservation = sandbox ? null : await reserveCost(deps, tenantId, 'creative.image', route.prices.imageMicros ?? 0);
    let image: Awaited<ReturnType<typeof provider.generate>>['images'][number] | undefined;
    try {
      const res = await provider.generate({
        model: sandbox ? 'okun-testmodus' : route.modelId,
        prompt: imagePrompt,
        size: FORMAT_SIZE[brief.format].size,
        fallbackSize: FORMAT_SIZE[brief.format].fallback,
        quality: brief.quality === 'premium' ? 'high' : 'medium',
        count: 1,
        referenceImages: [...(logo ? [logo] : []), ...refs].map((r) => ({ data: r.data, mimeType: r.mimeType })),
        previewText: mode === 'complete' ? concept.headline : undefined,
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
    const generation: CreativeGenerationInfo = {
      kind: 'generate',
      mode,
      instruction: brief.prompt,
      imagePrompt,
      imageText: mode === 'complete' ? { headline: concept.headline, subline: concept.subline, cta: concept.cta } : null,
      logoAssetId: logo?.id ?? null,
      referenceAssetIds: refs.map((r) => r.id),
      model: sandbox ? 'okun-testmodus' : route.modelId,
      sandbox,
    };
    const creativeId = await withTenant(deps.db.app, scope, async (tx) => {
      const { primary, logo: brandLogo, confirmed, brand } = await brandFor(tx);
      const copy: CreativeCopy = { headline: concept.headline, primaryText: concept.primaryText, description: concept.description, cta: concept.cta, hooks: concept.hooks, keywords: concept.keywords };
      // Fertiges Werbemotiv: Text und Logo stehen im Bild – keine doppelten Ebenen
      const layers = mode === 'complete' ? [] : defaultLayers(copy, brandLogo, primary);
      const letter = String.fromCharCode(65 + k);
      const name = brief.idea ? `${(brief.idea.title || brief.idea.angle).slice(0, 90)} – Variante ${letter}` : `Konzept ${letter} – ${APPROACH_LABEL[concept.concept]}`;
      const [cr] = await tx
        .insert(creatives)
        .values({ tenantId, campaignId: job.campaignId, name, type: 'image', format: brief.format, status: 'ready', concept: concept.concept, conceptRationale: concept.rationale, platforms: ['meta'], origin: 'ai', createdBy: job.createdBy })
        .returning({ id: creatives.id });
      const checks = creativeChecks({ copy, layers, format: brief.format, width: img.width, mime: img.mimeType, brandConfirmed: confirmed, hasLogoLayer: layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: sandbox, brand, generation });
      const [v] = await tx
        .insert(creativeVersions)
        .values({ tenantId, creativeId: cr!.id, versionNo: 1, baseAssetId: asset.id, layers, copy, checks, generation, note: textSandbox || sandbox ? 'Testmodus-Entwurf' : mode === 'complete' ? 'KI-Werbemotiv' : 'KI-Entwurf', createdByType: 'ai' })
        .returning({ id: creativeVersions.id });
      await tx.update(creatives).set({ currentVersionId: v!.id }).where(eq(creatives.id, cr!.id));
      const ids = [...created, cr!.id];
      await tx
        .update(creativeGenerationJobs)
        .set({ creativeIds: ids, variantsCompleted: ids.length, resultVersionIds: sql`${creativeGenerationJobs.resultVersionIds} || ${JSON.stringify([v!.id])}::jsonb` })
        .where(eq(creativeGenerationJobs.id, job.id));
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

/** Worker: Anpassung per Anweisung → neue Version desselben Creatives (bisheriges Motiv als Bild 1). */
async function runRefine(deps: CoreDeps, scope: { tenantId: string; userId: null }, job: GenJob, failJob: FailJob) {
  const { tenantId } = scope;
  const brief = job.brief;
  const target = brief.refine!;
  if (job.variantsCompleted >= 1) {
    await withTenant(deps.db.app, scope, (tx) => tx.update(creativeGenerationJobs).set({ status: 'completed', finishedAt: new Date(), error: null }).where(eq(creativeGenerationJobs.id, job.id)));
    return { created: 0, refined: target.creativeId };
  }
  const route = await resolveRoute(deps, brief.quality === 'premium' ? 'image_premium' : 'image_fast');
  const provider = deps.ai.images.openai ?? deps.ai.images.sandbox;
  const sandbox = provider.mode === 'sandbox';
  let prepared: { c: typeof creatives.$inferSelect; cur: typeof creativeVersions.$inferSelect; base: { data: Buffer; mimeType: string }; logo: { id: string; data: Buffer; mimeType: string } | null; refs: Awaited<ReturnType<typeof loadImages>> } | undefined;
  try {
    const found = await withTenant(deps.db.app, scope, async (tx) => {
      const [c] = await tx.select().from(creatives).where(eq(creatives.id, target.creativeId));
      if (!c || c.status === 'archived') throw precondition('Das Creative ist nicht mehr verfügbar.');
      const cur = await currentVersion(tx, c);
      if (!cur?.baseAssetId) throw precondition('Das Creative hat kein Motiv, das angepasst werden kann.');
      return { c, cur };
    });
    const { row, buffer } = await readAsset(deps, scope, found.cur.baseAssetId!);
    if (!sandbox && !REFERENCE_MIME.includes(row.mimeType)) throw precondition('Testbilder aus dem Testmodus können nicht von der KI angepasst werden – bitte ein neues Creative generieren.');
    const [logo] = brief.logoAssetId ? await loadImages(deps, scope, [brief.logoAssetId]) : [];
    const refs = await loadImages(deps, scope, brief.referenceAssetIds ?? []);
    prepared = { ...found, base: { data: buffer, mimeType: row.mimeType }, logo: logo ?? null, refs };
  } catch (err) {
    await failJob(err, 0);
  }
  const { c, cur, base, logo, refs } = prepared!;
  const prevMode = cur.generation?.mode ?? 'unknown';
  const imagePrompt = buildRefinePrompt({ instruction: target.instruction, format: c.format, mode: prevMode, imageText: cur.generation?.imageText ?? null, hasLogo: Boolean(logo), referenceCount: refs.length });
  const reservation = sandbox ? null : await reserveCost(deps, tenantId, 'creative.image', route.prices.imageMicros ?? 0);
  let image: Awaited<ReturnType<typeof provider.generate>>['images'][number] | undefined;
  try {
    const res = await provider.generate({
      model: sandbox ? 'okun-testmodus' : route.modelId,
      prompt: imagePrompt,
      size: FORMAT_SIZE[c.format].size,
      fallbackSize: FORMAT_SIZE[c.format].fallback,
      quality: brief.quality === 'premium' ? 'high' : 'medium',
      count: 1,
      baseImage: base,
      referenceImages: [...(logo ? [logo] : []), ...refs].map((r) => ({ data: r.data, mimeType: r.mimeType })),
      previewText: `Anpassung: ${target.instruction}`.slice(0, 80),
    });
    image = res.images[0]!;
    await recordUsage(deps, { tenantId, campaignId: job.campaignId, actionName: 'creative.refine' }, route, provider.id, res.model, { images: 1 }, 'succeeded', sandbox);
    await settleReservation(deps, reservation, true);
  } catch (err) {
    await settleReservation(deps, reservation, false);
    await failJob(err, 0);
  }
  const img = image!;
  let asset: Awaited<ReturnType<typeof storeGenerated>>;
  try {
    asset = await storeGenerated(deps, scope, { buffer: img.data, mimeType: img.mimeType, campaignId: job.campaignId, width: img.width, height: img.height, source: 'ai', altText: cur.copy.headline || c.name });
  } catch (err) {
    return failJob(err, 0);
  }
  const versionNo = await withTenant(deps.db.app, scope, async (tx) => {
    // Neueste Version zum Abschlusszeitpunkt: zwischenzeitliche Text- oder Ebenenänderungen bleiben erhalten
    const [latestCreative] = await tx.select().from(creatives).where(eq(creatives.id, c.id));
    const latest = (latestCreative && (await currentVersion(tx, latestCreative))) ?? cur;
    const [maxRow] = await tx.select({ n: sql<number>`max(${creativeVersions.versionNo})::int` }).from(creativeVersions).where(eq(creativeVersions.creativeId, c.id));
    const next = (maxRow?.n ?? latest.versionNo) + 1;
    const generation: CreativeGenerationInfo = {
      kind: 'refine',
      mode: latest.generation?.mode ?? (prevMode === 'unknown' ? 'layers' : prevMode),
      instruction: target.instruction,
      imagePrompt,
      imageText: latest.generation?.imageText ?? null,
      logoAssetId: logo?.id ?? null,
      referenceAssetIds: refs.map((r) => r.id),
      model: sandbox ? 'okun-testmodus' : route.modelId,
      sandbox,
    };
    const { confirmed, brand } = await brandFor(tx);
    const checks = creativeChecks({ copy: latest.copy, layers: latest.layers, format: c.format, width: img.width, mime: img.mimeType, brandConfirmed: confirmed, hasLogoLayer: latest.layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: sandbox, brand, generation });
    const [v] = await tx
      .insert(creativeVersions)
      .values({ tenantId, creativeId: c.id, versionNo: next, baseAssetId: asset.id, baseAdjust: null, renderAssetId: null, layers: latest.layers, copy: latest.copy, checks, generation, note: `KI-Anpassung: ${target.instruction}`.slice(0, 200), createdBy: job.createdBy, createdByType: 'ai' })
      .returning({ id: creativeVersions.id });
    // Neue Inhalte erfordern eine neue Freigabe; laufende Anzeigen nutzen weiter ihre freigegebene Version (S31)
    const status = latestCreative?.status === 'approved' ? 'ready' : (latestCreative?.status ?? c.status);
    await tx.update(creatives).set({ currentVersionId: v!.id, status, updatedAt: new Date() }).where(eq(creatives.id, c.id));
    await tx.update(creativeGenerationJobs).set({ creativeIds: [c.id], resultVersionIds: [v!.id], variantsCompleted: 1, status: 'completed', finishedAt: new Date(), error: null }).where(eq(creativeGenerationJobs.id, job.id));
    await notify(tx, { tenantId, type: 'ai_activity', title: `„${c.name}“ angepasst${sandbox ? ' (Testmodus)' : ''}`, body: `Version ${next} ist fertig – bitte prüfen und freigeben.`, linkPath: `/campaigns/${job.campaignId}/creatives?creative=${c.id}`, dedupeKey: `creative-job:${job.id}` });
    return next;
  });
  return { refined: c.id, versionNo, sandbox };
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
    // Herkunft des Motivs bleibt erhalten, solange das Motiv nicht ausgetauscht wird
    const generation = input.baseAssetId && input.baseAssetId !== cur.baseAssetId ? null : cur.generation;
    const checks = creativeChecks({ copy, layers, format: c.format, width: base?.width ?? null, mime: base?.mime ?? null, brandConfirmed: confirmed, hasLogoLayer: layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: base?.mime === 'image/svg+xml', brand, generation });
    let versionId: string;
    let versionNo: number;
    if (input.autosave && cur.isAutosave) {
      await ctx.tx.update(creativeVersions).set({ copy, layers, checks, baseAssetId, baseAdjust, generation, renderAssetId: input.renderAssetId ?? cur.renderAssetId }).where(eq(creativeVersions.id, cur.id));
      versionId = cur.id;
      versionNo = cur.versionNo;
    } else {
      const [v] = await ctx.tx
        .insert(creativeVersions)
        .values({ tenantId: ctx.tenantId, creativeId: c.id, versionNo: cur.versionNo + 1, baseAssetId, baseAdjust, renderAssetId: input.renderAssetId ?? null, layers, copy, checks, generation, note: input.note, isAutosave: input.autosave, createdBy: ctx.actor.userId, createdByType: ctx.actor.type === 'ai' ? 'ai' : 'user' })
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
    const checks = creativeChecks({ copy: cur.copy, layers: cur.layers, format, width: base?.width ?? null, mime: base?.mime ?? null, brandConfirmed: confirmed, hasLogoLayer: cur.layers.some((l) => l.kind === 'logo' && !l.hidden), sandboxImage: base?.mime === 'image/svg+xml', brand, generation: cur.generation });
    if (format !== c.format)
      checks.push({
        key: 'safe_area',
        status: 'warn',
        message: cur.generation?.mode === 'complete' ? `Aus ${c.format} abgeleitet – Text und Logo sind Teil des Bildes und werden beschnitten. Besser im Zielformat neu generieren oder mit KI anpassen.` : `Aus ${c.format} abgeleitet – Bildausschnitt und Textpositionen im neuen Format prüfen.`,
      });
    const [v] = await ctx.tx.insert(creativeVersions).values({ tenantId: ctx.tenantId, creativeId: copyRow!.id, versionNo: 1, baseAssetId: cur.baseAssetId, baseAdjust: cur.baseAdjust, layers: cur.layers, copy: cur.copy, checks, generation: cur.generation, note: `Abgeleitet von „${c.name}“ Version ${cur.versionNo}`, createdBy: ctx.actor.userId }).returning({ id: creativeVersions.id });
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

export async function creativeStudio(deps: CoreDeps, tx: Tx, campaignId: string, opts: { strategyId?: string } = {}) {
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
  const jobs = await tx.select().from(creativeGenerationJobs).where(eq(creativeGenerationJobs.campaignId, campaignId)).orderBy(desc(creativeGenerationJobs.createdAt)).limit(20);
  const { brand } = await brandFor(tx);
  const strategy = await ideaStrategy(tx, campaignId, opts.strategyId).catch((err) => {
    if (err instanceof AppError && err.code === 'not_found') return ideaStrategy(tx, campaignId);
    throw err;
  });
  // Ergebnisse je Auftrag (exakte Version, auch wenn das Creative später weiter angepasst wurde)
  const resultIds = [...new Set(jobs.flatMap((j) => j.resultVersionIds))];
  const results = resultIds.length
    ? await tx
        .select({ id: creativeVersions.id, creativeId: creativeVersions.creativeId, versionNo: creativeVersions.versionNo, baseAssetId: creativeVersions.baseAssetId, renderAssetId: creativeVersions.renderAssetId, baseAdjust: creativeVersions.baseAdjust, layers: creativeVersions.layers })
        .from(creativeVersions)
        .where(inArray(creativeVersions.id, resultIds))
    : [];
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
    brand: brand ? { colors: brand.colors, fonts: brand.fonts, logoAssetIds: brand.logoAssetIds, status: brand.status, tone: brand.tone } : null,
    ideas: strategy ? { strategyId: strategy.id, version: strategy.version, status: strategy.status, items: strategy.content.creativeIdeas ?? [] } : null,
    results,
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

export const creativeActions = [generateCreatives, refineCreative, cancelGeneration, createCreativeFromUpload, saveCreativeVersion, approveCreative, renameCreative, duplicateCreative, archiveCreative, deleteCreativeDraft, assignCreativesToAds];
