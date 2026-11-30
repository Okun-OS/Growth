/**
 * KI-TESTADAPTER – klar gekennzeichnet, ohne echtes Sprachmodell.
 * Zweck: lokale Entwicklung und automatisierte Tests der Aktionskette (UI ⇄ Growth AI ⇄ Backend),
 * solange keine OpenAI-/Anthropic-Zugänge vorliegen. Ergebnisse tragen provider = "sandbox" und
 * werden in der Oberfläche als „Testmodus“ markiert. Es werden keine Inhalte als echte KI-Leistung
 * ausgegeben; Transkription ist im Testmodus bewusst nicht verfügbar (keine erfundenen Texte, D07.4).
 */
import type {
  AiChatMessage,
  AiChatRequest,
  AiChatResponse,
  AiJsonRequest,
  AiUsage,
  ChatProvider,
  ImageProvider,
  ImageRequest,
  ImageResult,
  TranscriptionProvider,
} from './types.js';
import { ExternalServiceError } from '../types.js';

const ZERO: AiUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
export const SANDBOX_MODEL = 'okun-testmodus';

/** Maschinenlesbarer Kontext, den das Gateway in die Systemnachricht einbettet. */
export function parseContextJson(messages: AiChatMessage[]): Record<string, unknown> {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'system') {
      const match = m.content.match(/KONTEXT_JSON:\s*(\{[\s\S]*\})\s*$/m);
      if (match?.[1]) {
        try {
          return JSON.parse(match[1]) as Record<string, unknown>;
        } catch {
          return {};
        }
      }
    }
  }
  return {};
}

function lastUserIndex(messages: AiChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'user') return i;
  return -1;
}

const lc = (s: string) => s.toLowerCase();

function extractAfter(text: string, labels: string[]): string | null {
  for (const label of labels) {
    const re = new RegExp(`${label}\\s*[:=]\\s*([^\\n.;]+)`, 'i');
    const m = text.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

function extractEuro(text: string): number | null {
  const m = text.match(/(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:€|eur|euro)/i);
  if (!m?.[1]) return null;
  return Math.round(Number(m[1].replace(/\./g, '').replace(',', '.')) * 100);
}

function inferGoal(text: string): string | null {
  const t = lc(text);
  if (/termin|gespräch|beratung/.test(t)) return 'appointments';
  if (/verkauf|umsatz|kauf/.test(t)) return 'sales';
  if (/bekannt|reichweite|marke/.test(t)) return 'awareness';
  if (/lead|interessent|anfrage|kunden gewinnen|neukunden/.test(t)) return 'leads';
  return null;
}

function hasTool(req: AiChatRequest, name: string): boolean {
  return req.tools.some((t) => t.name === name);
}

/** Werkzeuge, die nur lesen – dafür kündigt der Testmodus kein „Anlegen“ an. */
const READ_ONLY_TOOLS = new Set(['insights__performanceAnalysis', 'insights__appointmentFunnel', 'lead__search', 'campaign__list', 'setter__weakPoints', 'billing__explain']);

let callCounter = 0;
function call(name: string, input: Record<string, unknown>) {
  callCounter += 1;
  return { id: `sandbox_call_${Date.now().toString(36)}_${callCounter}`, name, input };
}

export class SandboxChatProvider implements ChatProvider {
  readonly id = 'sandbox' as const;
  readonly mode = 'sandbox' as const;

  async chat(req: AiChatRequest): Promise<AiChatResponse> {
    const msgs = req.messages;
    const last = msgs[msgs.length - 1];
    const ctx = parseContextJson(msgs);

    // Nach Tool-Ergebnissen: Zusammenfassung der bestätigten Ergebnisse (keine eigenen Erfolgsbehauptungen)
    if (last?.role === 'tool') {
      const results: string[] = [];
      for (let i = msgs.length - 1; i >= 0 && msgs[i]!.role === 'tool'; i--) {
        const t = msgs[i] as Extract<AiChatMessage, { role: 'tool' }>;
        try {
          const parsed = JSON.parse(t.content) as { ok?: boolean; summary?: string; error?: string };
          results.unshift(parsed.ok ? `✓ ${parsed.summary}` : `✗ ${parsed.error ?? 'Fehlgeschlagen'}`);
        } catch {
          results.unshift(t.content.slice(0, 200));
        }
      }
      const text = `${results.join('\n')}\n\nHinweis: Testmodus ohne echtes Sprachmodell – Texte sind Platzhalter-Vorschläge. Möchtest du weitere Angaben ergänzen?`;
      return { text, toolCalls: [], stopReason: 'end_turn', usage: ZERO, model: SANDBOX_MODEL };
    }

    const idx = lastUserIndex(msgs);
    const userText = idx >= 0 ? (msgs[idx] as { content: string }).content : '';
    const t = lc(userText);
    const activeCampaignId = typeof ctx.activeCampaignId === 'string' ? ctx.activeCampaignId : null;
    const calls: ReturnType<typeof call>[] = [];

    const wantsNewCampaign = /kampagne/.test(t) && /(neu|start|erstell|anleg|aufsetz)/.test(t);
    if (wantsNewCampaign && !activeCampaignId && hasTool(req, 'campaign__createDraft')) {
      const name = extractAfter(userText, ['name', 'titel']) ?? 'Neue Kampagne (Entwurf)';
      const goal = inferGoal(userText);
      calls.push(call('campaign__createDraft', { name, creationMode: 'ai', ...(goal ? { goalType: goal } : {}) }));
    } else if (activeCampaignId && hasTool(req, 'campaign__updateDraft')) {
      const patch: Record<string, unknown> = {};
      const goal = inferGoal(userText);
      if (goal) patch.goalType = goal;
      const audience = extractAfter(userText, ['zielgruppe', 'erreichen']) ?? (/(geschäftsführer|entscheider|inhaber)/i.test(userText) ? userText.match(/(Geschäftsführer[^.]*|Entscheider[^.]*|Inhaber[^.]*)/i)?.[1] ?? null : null);
      if (audience) patch.audience = { decisionMakers: [audience.slice(0, 120)] };
      const offerText = extractAfter(userText, ['angebot', 'bewerben']);
      if (offerText) patch.offerNote = offerText.slice(0, 300);
      const euro = extractEuro(userText);
      if (euro && /budget|tag|täglich/.test(t)) patch.budget = { budgetType: 'daily', amountCents: euro };
      if (/meta|facebook|instagram/.test(t) || /google/.test(t)) {
        const platforms: string[] = [];
        if (/meta|facebook|instagram/.test(t)) platforms.push('meta');
        if (/google/.test(t)) platforms.push('google');
        patch.platforms = platforms;
      }
      if (Object.keys(patch).length) calls.push(call('campaign__updateDraft', { campaignId: activeCampaignId, ...patch }));
      if (/strategie/.test(t) && hasTool(req, 'campaign__generateStrategy')) calls.push(call('campaign__generateStrategy', { campaignId: activeCampaignId }));
    }

    // B12: Kosten und Abrechnungsnachweise erklären (nur lesend; „Kosten pro Lead“ meint Werbekosten)
    const wantsBilling = /(abrechn|rechnung|gebühr|abgerechnet|reklam|tarif)/.test(t) || (/kosten/.test(t) && !/(pro lead|je lead|cpl|werbe|klick)/.test(t));
    if (!calls.length && wantsBilling && hasTool(req, 'billing__explain')) {
      const leadId = userText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
      calls.push(call('billing__explain', leadId ? { leadId: leadId.toLowerCase() } : {}));
    }
    // WA36: Schwachstellen des Setters (nur lesend, aus echten Gesprächen)
    if (!calls.length && /setter/.test(t) && /(schwach|analys|verbesser|abbr|antwortquote)/.test(t) && hasTool(req, 'setter__weakPoints')) {
      calls.push(call('setter__weakPoints', {}));
    }
    if (!calls.length && /(analys|performance|verbesser|schwach|cpl)/.test(t) && hasTool(req, 'insights__performanceAnalysis')) {
      calls.push(call('insights__performanceAnalysis', { scope: activeCampaignId ? 'campaign' : 'tenant', campaignId: activeCampaignId ?? undefined }));
    }
    if (!calls.length && /(termin|setter|follow)/.test(t) && hasTool(req, 'insights__appointmentFunnel')) {
      calls.push(call('insights__appointmentFunnel', {}));
    }
    if (!calls.length && /lead/.test(t) && /(such|zeig|find|liste)/.test(t) && hasTool(req, 'lead__search')) {
      const q = extractAfter(userText, ['name', 'suche', 'nach']) ?? '';
      calls.push(call('lead__search', { query: q.slice(0, 80) }));
    }
    if (!calls.length && /kampagnen/.test(t) && /(liste|zeig|welche|übersicht)/.test(t) && hasTool(req, 'campaign__list')) {
      calls.push(call('campaign__list', {}));
    }

    if (calls.length) {
      const readOnly = calls.every((c) => READ_ONLY_TOOLS.has(c.name));
      return {
        text: readOnly ? 'Ich sehe mir die Daten an.' : 'Ich lege das jetzt an und speichere es direkt im Entwurf.',
        toolCalls: calls,
        stopReason: 'tool_use',
        usage: ZERO,
        model: SANDBOX_MODEL,
      };
    }

    const text = activeCampaignId
      ? 'Testmodus: Ich kann im aktiven Entwurf Ziel, Zielgruppe („Zielgruppe: …“), Angebot („Angebot: …“), Budget („100 € pro Tag“) und Plattformen (Meta/Google) speichern oder eine Strategie erstellen („Strategie erstellen“). Für frei formulierte Antworten wird ein echtes Sprachmodell benötigt.'
      : 'Testmodus: Ohne verbundenes Sprachmodell verstehe ich nur einfache Aufträge, z. B. „Neue Kampagne starten“, „Performance analysieren“, „Leads suchen nach …“ oder „Kampagnen anzeigen“. Bitte hinterlege einen OpenAI- oder Anthropic-Zugang für vollwertige Gespräche.';
    return { text, toolCalls: [], stopReason: 'end_turn', usage: ZERO, model: SANDBOX_MODEL };
  }

  async json<T>(req: AiJsonRequest): Promise<{ data: T; usage: AiUsage; model: string }> {
    const input = (() => {
      const m = req.prompt.match(/INPUT_JSON:\s*(\{[\s\S]*\})\s*$/m);
      try {
        return m?.[1] ? (JSON.parse(m[1]) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    })();
    const generator = SANDBOX_JSON[req.schemaName];
    if (!generator) {
      throw new ExternalServiceError('sandbox_ai', 'not_supported', `Testmodus: Für „${req.schemaName}“ ist ohne echtes Sprachmodell keine Generierung möglich.`, false);
    }
    return { data: generator(input) as T, usage: ZERO, model: SANDBOX_MODEL };
  }
}

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

/** Deterministische, klar markierte Platzhalter-Entwürfe je Schema. */
const SANDBOX_JSON: Record<string, (input: Record<string, unknown>) => unknown> = {
  /** L24: ohne Sprachmodell keine echte Umformulierung – Texte bleiben inhaltlich gleich und sind markiert. */
  page_section_rewrite: (i) => ({
    texts: (Array.isArray(i.texts) ? (i.texts as { path: string; text: string }[]) : []).map((t) => ({ path: t.path, text: t.text.startsWith('[Testmodus]') ? t.text : `[Testmodus] ${t.text}` })),
    note: 'Testmodus – ohne verbundenes Sprachmodell wird nicht umformuliert; die Texte sind nur markiert.',
  }),
  /** WA36: ohne Sprachmodell kein neuer Vorlagentext – der Text bleibt unverändert, der Nutzer überarbeitet selbst. */
  setter_template_revision: (i) => ({
    body: str(i.text, ''),
    rationale: '',
    note: 'Testmodus – ohne verbundenes Sprachmodell wird kein neuer Text vorgeschlagen. Überarbeite die Nachricht anhand der Hinweise selbst.',
  }),
  campaign_strategy: (i) => {
    const offer = str(i.offer, 'dein Angebot');
    const audience = str(i.audience, 'deine Zielgruppe');
    const platforms = Array.isArray(i.platforms) && i.platforms.length ? (i.platforms as string[]) : ['meta'];
    return {
      positioning: `[Testmodus-Entwurf] ${offer} für ${audience} – Positionierung bitte mit echtem Sprachmodell oder manuell schärfen.`,
      messages: [
        { angle: 'Problemorientiert', headline: `Kostet dich ${audience.split(' ')[0] ?? 'das'} zu viel Zeit?`, text: `Zeige das konkrete Problem deiner Zielgruppe und wie ${offer} es löst.`, platforms },
        { angle: 'Ergebnisorientiert', headline: 'Messbar mehr Effizienz', text: 'Stelle ein überprüfbares Ergebnis in den Mittelpunkt – keine unbelegten Zahlen verwenden.', platforms },
        { angle: 'Provokativ', headline: 'Deine Konkurrenz ist schon weiter.', text: 'Aufmerksamkeitsstarker Einstieg; Aussagen vor Veröffentlichung belegen.', platforms },
      ],
      creativeIdeas: [
        {
          title: '[Testmodus] Vorher – nachher',
          angle: 'Problemorientiert',
          visual: `Person aus der Zielgruppe (${audience}) im Arbeitsalltag, links gestresst am Schreibtisch, rechts entspannt – Platzhalter-Motiv, bitte konkretisieren.`,
          headline: 'Schluss mit dem Chaos',
          subline: `${offer} – Platzhaltertext (Testmodus)`,
          cta: 'Jetzt anfragen',
          layout: 'Headline groß oben links, Motiv rechts, Logo oben rechts, Button unten links.',
          formats: ['4:5', '1:1'],
          platforms,
        },
        {
          title: '[Testmodus] Ergebnis im Fokus',
          angle: 'Ergebnisorientiert',
          visual: 'Aufgeräumter Arbeitsplatz mit Smartphone, das ein klares Ergebnis zeigt – Platzhalter-Motiv.',
          headline: 'Mehr Zeit fürs Wesentliche',
          subline: '',
          cta: 'Mehr erfahren',
          layout: 'Motiv vollflächig, Headline mittig auf dunkler Fläche, Button darunter, Logo unten rechts.',
          formats: ['1:1', '9:16'],
          platforms,
        },
      ],
      channelMix: platforms.map((p) => ({ platform: p, share: Math.round(100 / platforms.length), rationale: 'Gleichverteilung als Startannahme (Testmodus).' })),
      testPlan: [{ hypothesis: 'Problemorientierte Ansprache erzielt niedrigere Kosten pro Lead als ergebnisorientierte.', variants: 2, kpi: 'Kosten pro qualifiziertem Lead' }],
      kpis: [
        { name: 'Kosten pro Lead', target: null },
        { name: 'Qualifizierte Termine', target: null },
      ],
      assumptions: ['Testmodus: keine echte Marktanalyse durchgeführt.', 'Zielwerte bewusst offen – bitte auf Basis echter Daten festlegen.'],
      leadOffer: 'Kostenloses Erstgespräch',
      conversionRecommendation: platforms.map((p) => ({
        platform: p,
        path: p === 'meta' ? 'meta_instant_form' : 'okun_landing_page',
        reasons: p === 'meta' ? ['Weniger Seitenwechsel, native Erfassung'] : ['Google Search benötigt eine Zielseite oder ein Lead Form Asset'],
        risks: ['Leadqualität vorab nicht bekannt'],
        uncertainty: 'Hoch – noch keine eigenen Erfahrungswerte.',
      })),
    };
  },
  creative_concepts: (i) => {
    const n = Math.min(10, Math.max(1, Number(i.variants ?? 3)));
    const angles = ['provocative', 'problem', 'result', 'comparison', 'product'] as const;
    const labels: Record<string, string> = { provocative: 'Provokativ', problem: 'Problemorientiert', result: 'Ergebnisorientiert', comparison: 'Vergleich', product: 'Produkt' };
    const offer = str(i.offer, 'Dein Angebot');
    // Creative-Idee aus der Strategie: Konzept 1 übernimmt sie wörtlich (wie vom echten Modell verlangt)
    const idea = i.idea && typeof i.idea === 'object' ? (i.idea as Record<string, unknown>) : null;
    return {
      concepts: Array.from({ length: n }, (_, k) => {
        const angle = angles[k % angles.length]!;
        const base = {
          concept: angle,
          rationale: `[Testmodus] ${labels[angle]}er Ansatz als Platzhalter.`,
          headline: angle === 'problem' ? 'Wie viel Zeit kosten dich manuelle Prozesse?' : angle === 'provocative' ? 'Deine Konkurrenz automatisiert bereits.' : 'Mehr Effizienz. Mehr Wachstum.',
          subline: '',
          primaryText: `${offer} – Testmodus-Text. Bitte mit echtem Modell oder manuell formulieren.`,
          description: 'Jetzt unverbindlich informieren.',
          cta: 'Mehr erfahren',
          hooks: ['Testmodus-Hook'],
          keywords: [],
          visual: `[Testmodus] Platzhalter-Motiv (${labels[angle]}) für ${offer}`,
          layout: 'Headline oben, Motiv mittig, Button unten, Logo oben rechts.',
          imagePrompt: `Werbemotiv (${labels[angle]}) für ${offer}`,
        };
        if (!idea || k > 0) return base;
        return { ...base, headline: str(idea.headline, base.headline), subline: str(idea.subline, ''), cta: str(idea.cta, base.cta), visual: str(idea.visual, base.visual), layout: str(idea.layout, base.layout) };
      }),
    };
  },
  form_questions: () => ({
    questions: [
      { label: 'Wie viele Mitarbeiter beschäftigt dein Unternehmen?', type: 'single_choice', options: ['1–5', '6–20', '21–50', '51–200', '200+'], points: [0, 10, 20, 25, 25], reason: 'Testmodus-Beispiel: Unternehmensgröße als Hinweis auf Bedarf – Punkte bitte an dein Angebot anpassen.' },
      { label: 'Wann möchtest du starten?', type: 'single_choice', options: ['Sofort', 'In 1–3 Monaten', 'In 3–6 Monaten', 'Noch unklar'], points: [25, 15, 5, 0], reason: 'Testmodus-Beispiel: zeitnaher Start spricht für konkreten Bedarf.' },
    ],
    note: 'Testmodus-Vorschlag ohne Sprachmodell.',
  }),
  landing_page: (i) => ({
    headline: str(i.headline, '[Testmodus] Deine Überschrift mit klarem Nutzen'),
    highlight: 'Bitte anpassen',
    subline: 'Testmodus-Entwurf ohne Sprachmodell – Inhalte bitte prüfen und durch eigene, belegbare Aussagen ersetzen.',
    bullets: ['Nutzen 1 (bitte konkretisieren)', 'Nutzen 2 (bitte konkretisieren)', 'Nutzen 3 (bitte konkretisieren)'],
    benefits: [
      { icon: 'target', title: 'Vorteil 1', text: 'Testmodus-Platzhalter – bitte mit echtem Nutzen füllen.' },
      { icon: 'clock', title: 'Vorteil 2', text: 'Testmodus-Platzhalter – bitte mit echtem Nutzen füllen.' },
      { icon: 'shield', title: 'Vorteil 3', text: 'Testmodus-Platzhalter – bitte mit echtem Nutzen füllen.' },
    ],
    steps: [
      { title: 'Anfrage', text: 'Du schickst uns deine Anfrage.' },
      { title: 'Gespräch', text: 'Wir klären gemeinsam die Details.' },
      { title: 'Umsetzung', text: 'Wir setzen das Vereinbarte um.' },
    ],
    faq: [{ q: 'Wie läuft das Erstgespräch ab?', a: 'Testmodus: bitte durch eine echte Antwort ersetzen.' }],
    ctaLabel: 'Jetzt anfragen',
    ctaHeadline: 'Bereit für den nächsten Schritt?',
    metaTitle: '[Testmodus] Seitentitel',
    metaDescription: 'Testmodus-Entwurf – Beschreibung bitte anpassen.',
    openPoints: ['Testmodus: Es ist kein Sprachmodell verbunden – alle Texte sind Platzhalter.', 'Referenzen nur mit echten, belegbaren Kundenstimmen ergänzen.'],
  }),
  setter_reply: (i) => sandboxSetterReply(i),
  knowledge_answer: () => ({ answer: 'Testmodus: Antworten aus der Wissensbasis werden ohne Sprachmodell nur als Quellenliste angezeigt.', usedSources: [], uncertainty: 'hoch' }),
  offer_extraction: () => ({ offers: [], notes: 'Testmodus: Website-/Dokumentanalyse erfordert ein Sprachmodell.' }),
};

/**
 * Regelbasierte Testantwort des Setters (keine KI): erkennt einfache Muster, damit Abläufe wie
 * Qualifizierung, Terminangebot, Buchung, Übergabe und Opt-out ohne Sprachmodell prüfbar sind.
 * Jede Antwort ist als Testmodus gekennzeichnet.
 */
function sandboxSetterReply(i: Record<string, unknown>) {
  const msg = str(i.lastLeadMessage, '').toLowerCase();
  const sie = i.address === 'sie';
  const booking = (i.booking ?? {}) as { eligible?: boolean; available?: { id: string }[]; offered?: { id: string }[] };
  const missing = Array.isArray(i.missingQuestions) ? (i.missingQuestions as { key: string; label: string }[]) : [];
  const pending = typeof i.pendingQuestionKey === 'string' ? i.pendingQuestionKey : null;
  const phase = str(i.phase, 'greeting');
  const base = { reply: '', intent: 'continue', phase, extracted: [] as { key: string; value: string }[], askedKey: null as string | null, bookSlotId: null as string | null, handoverReason: null as string | null };
  if (/(stop|abmelden|keine (weiteren )?nachrichten)/.test(msg)) return { ...base, intent: 'opt_out' };
  if (/(mensch|mitarbeiter|beschwerde|echte person)/.test(msg)) return { ...base, intent: 'handover', handoverReason: 'Testmodus: Wunsch nach einem Menschen erkannt' };
  const extracted = pending && msg.trim() ? [{ key: pending, value: str(i.lastLeadMessage, '').slice(0, 300) }] : [];
  const offered = booking.offered ?? [];
  if (offered.length && /(passt|nehme|ja|gerne|erste|zweite|dritte|\b[123]\b)/.test(msg)) {
    const idx = /(zweite|\b2\b)/.test(msg) ? 1 : /(dritte|\b3\b)/.test(msg) ? 2 : 0;
    const slot = offered[Math.min(idx, offered.length - 1)]!;
    return { ...base, intent: 'book_slot', bookSlotId: slot.id, phase: 'appointment', extracted };
  }
  if (/(preis|kost|rabatt|budget)/.test(msg)) {
    return { ...base, intent: 'handover', extracted, handoverReason: 'Testmodus: Preisfrage – ohne freigegebene Preisinformation übernimmt ein Mensch' };
  }
  const stillMissing = missing.filter((q) => q.key !== pending);
  if (stillMissing.length) {
    const q = stillMissing[0]!;
    return { ...base, reply: `[Testmodus – regelbasierte Antwort, keine KI] ${sie ? 'Danke für Ihre Nachricht!' : 'Danke dir!'} ${q.label}`, phase: 'qualification', askedKey: q.key, extracted };
  }
  if (booking.eligible && (booking.available ?? []).length) {
    return { ...base, intent: 'offer_slots', reply: `[Testmodus – regelbasierte Antwort, keine KI] ${sie ? 'Gern schlage ich Ihnen freie Termine vor:' : 'Gern schlage ich dir freie Termine vor:'}`, phase: 'appointment', extracted };
  }
  return { ...base, reply: `[Testmodus – regelbasierte Antwort, keine KI] ${sie ? 'Vielen Dank für Ihre Nachricht! Eine Kollegin bzw. ein Kollege meldet sich bei Bedarf.' : 'Danke für deine Nachricht! Eine Kollegin bzw. ein Kollege meldet sich bei Bedarf.'}`, extracted };
}

// ---------------------------------------------------------------- Testbilder

function escapeXml(s: string) {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

export class SandboxImageProvider implements ImageProvider {
  readonly id = 'sandbox' as const;
  readonly mode = 'sandbox' as const;

  async generate(req: ImageRequest): Promise<ImageResult> {
    const m = /^(\d+)x(\d+)$/.exec(req.size);
    const [w, h] = m ? [Number(m[1]), Number(m[2])] : [1024, 1024];
    const label = escapeXml((req.previewText ?? req.prompt).slice(0, 80));
    // Schriftgröße so wählen, dass der Text in die Breite passt (Testbild)
    const fontSize = Math.round(Math.min(w / 18, (w * 1.7) / Math.max(label.length, 1)));
    const headline = req.previewText ? `<text x="50%" y="${Math.round(h * 0.42)}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="800" font-size="${fontSize}" fill="#F5F6F7">${label}</text>` : '';
    const images = Array.from({ length: req.count }, (_, k) => {
      const hue = (24 + k * 37) % 360;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><radialGradient id="g" cx="70%" cy="30%" r="80%"><stop offset="0" stop-color="hsl(${hue},100%,50%)" stop-opacity=".9"/><stop offset=".55" stop-color="#16181B"/><stop offset="1" stop-color="#080A0D"/></radialGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<path d="M0 ${h * 0.72} C ${w * 0.3} ${h * 0.55}, ${w * 0.6} ${h * 0.9}, ${w} ${h * 0.6}" stroke="#FF7900" stroke-width="6" fill="none" opacity=".8"/>
${headline}
<text x="50%" y="${h - 48}" text-anchor="middle" font-family="Inter, sans-serif" font-size="28" fill="#F5F6F7" opacity=".75">TESTBILD – kein KI-Bild (Testmodus)</text>
<text x="50%" y="${h - 16}" text-anchor="middle" font-family="Inter, sans-serif" font-size="18" fill="#9CA3AF" opacity=".75">${req.previewText ? `${(req.referenceImages?.length ?? 0) + (req.baseImage ? 1 : 0)} Vorlage(n) übergeben` : label}</text>
</svg>`;
      return { data: Buffer.from(svg, 'utf8'), mimeType: 'image/svg+xml', width: w, height: h };
    });
    return { images, model: SANDBOX_MODEL, isSandbox: true };
  }
}

export class SandboxTranscriptionProvider implements TranscriptionProvider {
  readonly id = 'sandbox' as const;
  readonly mode = 'sandbox' as const;

  async transcribe(): Promise<{ text: string; model: string; isSandbox: boolean }> {
    throw new ExternalServiceError(
      'sandbox_ai',
      'not_configured',
      'Die Transkription ist nicht verfügbar, weil kein Transkriptionsanbieter (OpenAI gpt-transcribe) verbunden ist. Bitte nutze die Texteingabe.',
      false,
    );
  }
}
