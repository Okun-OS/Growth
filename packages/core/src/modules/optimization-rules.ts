/**
 * Regelbasierte Signale der Growth Optimization Engine (A02, A09) – reine Funktionen, keine Datenbank.
 * Reihenfolge nach A09: zuerst Tracking/Datenqualität, dann Werbemittel, Zielgruppe/Funnel, Vertrieb.
 * Mindestdatenmenge und Lernphase werden geprüft; ohne ausreichende Daten entsteht keine Empfehlung.
 * Alle Schwellen sind Betriebsparameter (OFFENE_PUNKTE: Messintervalle/Grenzen noch festzulegen).
 */
import type { RecommendationRationale } from '@okun/db';
import { formatDateTimeDe } from '@okun/shared';

export const RULES = {
  staleHours: 48,
  trackingMinClicks3d: 50,
  trackingMinPrevLeads: 3,
  cplRiseFactor: 1.3,
  qualityDropFactor: 0.7,
  qualityMinPrevShare: 0.2,
  adMinImpressions: 1000,
  adWeakCtrFactor: 0.5,
  funnelMinSessions: 50,
  funnelDropRate: 0.5,
  setterMinConversations: 20,
  setterLowResponse: 0.15,
  appointmentsMinQualified: 10,
} as const;

export interface WindowStats {
  from: string;
  to: string;
  spendCents: number | null;
  impressions: number | null;
  clicks: number | null;
  leads: number;
  qualified: number;
}

export interface AdStats {
  adId: string;
  name: string;
  status: string;
  impressions: number;
  clicks: number;
  spendCents: number;
}

export interface CampaignSnapshot {
  campaignId: string;
  name: string;
  status: string;
  now: Date;
  liveSince: Date | null;
  sandboxOnly: boolean;
  policy: { minClicks: number; minLeads: number; learningPhaseDays: number } | null;
  metricsSyncedAt: Date | null;
  hasPlatformMetrics: boolean;
  cur7: WindowStats;
  prev7: WindowStats;
  cur3: { spendCents: number | null; clicks: number | null; leads: number };
  cur14: { leads: number; qualified: number };
  prev14: { leads: number; qualified: number };
  ads: AdStats[];
  funnels: { formId: string; name: string; steps: { key: string; sessions: number }[] }[];
  setter: { conversations: number; responded: number };
  appointments14: number;
}

export type SignalCategory = 'budget' | 'creative' | 'audience' | 'conversion_path' | 'form' | 'landing_page' | 'tracking' | 'setter' | 'sales' | 'data_quality';

export interface Signal {
  key: string;
  subjectId: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: SignalCategory;
  title: string;
  summary: string;
  metrics: RecommendationRationale['metrics'];
  dataBasis: string[];
  hypotheses: string[];
  assumptions: string[];
  uncertainty: string;
  alternatives: string[];
  expectedImpact: string;
  risks: string[];
  proposedAction: { actionName: string; input: Record<string, unknown>; currentState: Record<string, unknown>; proposedState: Record<string, unknown> } | null;
  /** Automatische Änderungen bis zur Klärung aussetzen (A04: fehlerhafte/veraltete Daten) */
  pausesAutomation: boolean;
}

export interface Evaluation {
  status: 'ok' | 'insufficient_data' | 'stale_data';
  notes: string[];
  signals: Signal[];
}

const cpl = (w: { spendCents: number | null; leads: number }) => (w.spendCents !== null && w.leads > 0 ? w.spendCents / w.leads : null);
const ctr = (w: { clicks: number | null; impressions: number | null }) => (w.clicks !== null && w.impressions ? w.clicks / w.impressions : null);
const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`;
const eur = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

function uncertaintyFor(n: number, min: number): string {
  if (n >= min * 4) return 'gering – ausreichend große Datenbasis';
  if (n >= min * 2) return 'mittel – Datenbasis knapp über der Mindestmenge';
  return 'hoch – Datenbasis nahe der Mindestmenge, Zufallsschwankungen möglich';
}

export function evaluateSignals(s: CampaignSnapshot): Evaluation {
  const notes: string[] = [];
  const signals: Signal[] = [];
  const minLeads = Math.max(1, s.policy?.minLeads ?? 10);
  const minClicks = Math.max(1, s.policy?.minClicks ?? 100);
  const learningDays = s.policy?.learningPhaseDays ?? 7;
  const period = `${s.cur7.from} bis ${s.cur7.to} gegenüber ${s.prev7.from} bis ${s.prev7.to}`;
  const metricsBasis = s.metricsSyncedAt ? `Plattformkennzahlen, letzter Abruf ${formatDateTimeDe(s.metricsSyncedAt)} Uhr` : 'keine Plattformkennzahlen';

  if (s.status !== 'active') return { status: 'insufficient_data', notes: ['Kampagne läuft nicht – kein Monitoring der Auslieferung.'], signals };
  if (s.sandboxOnly) return { status: 'insufficient_data', notes: ['Testmodus: Die Kampagne läuft nur über Testverbindungen. Testadapter liefern bewusst keine Kennzahlen – es werden keine Empfehlungen erzeugt.'], signals };

  // 1) Tracking & Datenaktualität zuerst (A09)
  const liveHours = s.liveSince ? (s.now.getTime() - s.liveSince.getTime()) / 3600_000 : 0;
  const staleHours = s.metricsSyncedAt ? (s.now.getTime() - s.metricsSyncedAt.getTime()) / 3600_000 : Infinity;
  if (liveHours >= RULES.staleHours && staleHours >= RULES.staleHours) {
    signals.push({
      key: 'tracking_stale',
      subjectId: null,
      severity: 'critical',
      category: 'data_quality',
      title: 'Kennzahlen fehlen oder sind veraltet',
      summary: s.metricsSyncedAt ? `Seit über ${Math.floor(staleHours)} Stunden wurden keine Plattformkennzahlen abgerufen. Automatische Änderungen sind bis zur Klärung ausgesetzt.` : 'Für die laufende Kampagne liegen keine Plattformkennzahlen vor. Automatische Änderungen sind ausgesetzt.',
      metrics: [{ name: 'Stunden seit letztem Abruf', current: Number.isFinite(staleHours) ? Math.floor(staleHours) : null, previous: null, unit: 'h' }],
      dataBasis: [metricsBasis, 'Status der Plattformverbindungen'],
      hypotheses: ['Verbindung zum Werbekonto unterbrochen oder Berechtigung abgelaufen', 'Plattform-API vorübergehend nicht erreichbar'],
      assumptions: ['Die Kampagne ist laut letztem Status aktiv.'],
      uncertainty: 'gering – die fehlende Aktualisierung ist direkt messbar',
      alternatives: ['Verbindung im Integrationscenter prüfen', 'Status manuell abgleichen'],
      expectedImpact: 'Stellt sicher, dass Entscheidungen auf aktuellen Daten beruhen.',
      risks: ['Ohne aktuelle Daten können Budgetprobleme unbemerkt bleiben.'],
      proposedAction: { actionName: 'campaign.syncStatus', input: { campaignId: s.campaignId }, currentState: { lastSync: s.metricsSyncedAt?.toISOString() ?? null }, proposedState: { lastSync: 'jetzt' } },
      pausesAutomation: true,
    });
  }
  if (s.cur3.clicks !== null && s.cur3.clicks >= RULES.trackingMinClicks3d && s.cur3.leads === 0 && s.prev7.leads >= RULES.trackingMinPrevLeads) {
    signals.push({
      key: 'tracking_no_leads',
      subjectId: null,
      severity: 'critical',
      category: 'tracking',
      title: 'Klicks ohne Leads – Tracking oder Formular prüfen',
      summary: `In den letzten 3 Tagen ${s.cur3.clicks} Klicks, aber kein Lead – in der Vorwoche ${s.prev7.leads} Leads. Möglicherweise ist das Formular, die Zielseite oder die Lead-Übertragung gestört. Automatische Änderungen sind ausgesetzt.`,
      metrics: [
        { name: 'Klicks (3 Tage)', current: s.cur3.clicks, previous: null, unit: 'Anzahl' },
        { name: 'Leads (3 Tage)', current: 0, previous: s.prev7.leads, unit: 'Anzahl' },
      ],
      dataBasis: [metricsBasis, 'Leads im Lead Center (gültige Eintragungen)'],
      hypotheses: ['Formular oder Landingpage nicht erreichbar', 'Webhook bzw. Lead-Abruf der Plattform gestört', 'Ziel-URL geändert'],
      assumptions: ['Leads werden nach Eingangszeitpunkt gezählt, Kosten nach Plattformdatum.'],
      uncertainty: 'mittel – auch eine starke Nachfrageschwankung ist möglich',
      alternatives: ['Formular und Zielseite selbst testen', 'Integrationsprotokoll prüfen'],
      expectedImpact: 'Verhindert Budgetausgaben ohne erfasste Leads.',
      risks: ['Laufende Ausgaben ohne messbares Ergebnis.'],
      proposedAction: null,
      pausesAutomation: true,
    });
  }
  if (staleHours >= RULES.staleHours && s.hasPlatformMetrics === false && !signals.length) notes.push('Noch keine Plattformkennzahlen vorhanden.');

  // Lernphase: außer Tracking keine Optimierungsvorschläge
  if (liveHours < learningDays * 24) {
    notes.push(`Lernphase (${learningDays} Tage): Optimierungsvorschläge erst danach.`);
    return { status: signals.some((x) => x.key === 'tracking_stale') ? 'stale_data' : 'insufficient_data', notes, signals };
  }

  // 2) Kosten je Lead steigt (A02)
  const cCur = cpl(s.cur7);
  const cPrev = cpl(s.prev7);
  if (cCur !== null && cPrev !== null && s.cur7.leads >= minLeads && s.prev7.leads >= minLeads && cCur >= cPrev * RULES.cplRiseFactor) {
    signals.push({
      key: 'cpl_rising',
      subjectId: null,
      severity: 'warn',
      category: 'creative',
      title: 'Kosten je Lead steigen – neue Werbeansätze prüfen',
      summary: `Der CPL liegt bei ${eur(cCur)} (Vorwoche ${eur(cPrev)}, +${Math.round((cCur / cPrev - 1) * 100)} %). Prüfe neue Werbeansätze und die Frequenz bestehender Anzeigen.`,
      metrics: [
        { name: 'CPL', current: Math.round(cCur), previous: Math.round(cPrev), unit: 'Cent' },
        { name: 'Leads', current: s.cur7.leads, previous: s.prev7.leads, unit: 'Anzahl' },
        { name: 'Ausgaben', current: s.cur7.spendCents, previous: s.prev7.spendCents, unit: 'Cent' },
      ],
      dataBasis: [metricsBasis, 'Leads im Lead Center (gültige Eintragungen)', `Zeitraum: ${period}`],
      hypotheses: ['Anzeigenermüdung (gleiche Motive zu lange)', 'Zielgruppe ausgeschöpft', 'Mehr Wettbewerb in der Auktion'],
      assumptions: ['Attribution: Leads nach Eingangsdatum, Kosten nach Plattformdatum (Verzug möglich).'],
      uncertainty: uncertaintyFor(Math.min(s.cur7.leads, s.prev7.leads), minLeads),
      alternatives: ['Budget vorübergehend reduzieren', 'Zielgruppe erweitern', 'Formular verkürzen'],
      expectedImpact: 'Kann die Kosten je Lead senken, wenn die Ursache bei den Werbemitteln liegt – keine Garantie.',
      risks: ['Neue Anzeigen durchlaufen eine erneute Lernphase.'],
      proposedAction: null,
      pausesAutomation: false,
    });
  }

  // 3) Schwache Anzeige (A03: pausieren nur innerhalb bestätigter Regeln)
  const eligibleAds = s.ads.filter((a) => a.impressions >= RULES.adMinImpressions && ['active', 'in_review'].includes(a.status));
  const totalClicks = eligibleAds.reduce((n, a) => n + a.clicks, 0);
  if (eligibleAds.length >= 2 && totalClicks >= minClicks) {
    for (const a of eligibleAds) {
      const others = eligibleAds.filter((o) => o.adId !== a.adId);
      const oImp = others.reduce((n, o) => n + o.impressions, 0);
      const oClk = others.reduce((n, o) => n + o.clicks, 0);
      const avg = oImp ? oClk / oImp : null;
      const own = a.impressions ? a.clicks / a.impressions : null;
      if (avg === null || own === null || avg === 0) continue;
      if (own < avg * RULES.adWeakCtrFactor) {
        signals.push({
          key: 'ad_underperforming',
          subjectId: a.adId,
          severity: 'warn',
          category: 'creative',
          title: `Schwache Anzeige „${a.name}“ pausieren`,
          summary: `Die Klickrate liegt bei ${pct(own)} gegenüber ${pct(avg)} bei den übrigen Anzeigen (7 Tage, je mindestens ${RULES.adMinImpressions} Impressionen). Budget fließt dann stärker in die besseren Anzeigen.`,
          metrics: [
            { name: 'CTR der Anzeige', current: Math.round(own * 10000) / 100, previous: null, unit: '%' },
            { name: 'CTR übrige Anzeigen', current: Math.round(avg * 10000) / 100, previous: null, unit: '%' },
            { name: 'Impressionen', current: a.impressions, previous: null, unit: 'Anzahl' },
          ],
          dataBasis: [metricsBasis, 'Kennzahlen je Anzeige der letzten 7 Tage'],
          hypotheses: ['Motiv oder Botschaft spricht die Zielgruppe weniger an'],
          assumptions: ['Die Anzeigen laufen in vergleichbaren Zielgruppen/Platzierungen.'],
          uncertainty: uncertaintyFor(totalClicks, minClicks),
          alternatives: ['Anzeige überarbeiten statt pausieren', 'Nur Budgetanteil reduzieren'],
          expectedImpact: 'Kann die durchschnittliche Klickrate verbessern – keine Garantie.',
          risks: ['Weniger Varianten im Test', 'Pausieren wirkt erst nach Plattformbestätigung'],
          proposedAction: { actionName: 'ad.setDelivery', input: { adId: a.adId, state: 'paused' }, currentState: { status: a.status }, proposedState: { status: 'paused' } },
          pausesAutomation: false,
        });
      }
    }
  } else if (s.ads.length >= 2) {
    notes.push(`Anzeigenvergleich: noch zu wenig Daten (mindestens ${minClicks} Klicks und ${RULES.adMinImpressions} Impressionen je Anzeige).`);
  }

  // 4) Leadqualität fällt (A02)
  const shareCur = s.cur14.leads ? s.cur14.qualified / s.cur14.leads : null;
  const sharePrev = s.prev14.leads ? s.prev14.qualified / s.prev14.leads : null;
  if (shareCur !== null && sharePrev !== null && s.cur14.leads >= minLeads && s.prev14.leads >= minLeads && sharePrev >= RULES.qualityMinPrevShare && shareCur <= sharePrev * RULES.qualityDropFactor) {
    signals.push({
      key: 'lead_quality_drop',
      subjectId: null,
      severity: 'warn',
      category: 'form',
      title: 'Leadqualität fällt – Qualifizierungsfragen und Anzeigenversprechen prüfen',
      summary: `Der Anteil qualifizierter Leads sank auf ${pct(shareCur)} (vorher ${pct(sharePrev)}, je 14 Tage).`,
      metrics: [
        { name: 'Anteil qualifiziert', current: Math.round(shareCur * 1000) / 10, previous: Math.round(sharePrev * 1000) / 10, unit: '%' },
        { name: 'Leads', current: s.cur14.leads, previous: s.prev14.leads, unit: 'Anzahl' },
      ],
      dataBasis: ['Qualifizierungsstatus im Lead Center (Formular, Setter, manuell)'],
      hypotheses: ['Anzeigenbotschaft weckt falsche Erwartungen', 'Zielgruppe zu breit', 'Formular filtert zu wenig'],
      assumptions: ['Noch offene Qualifizierungen können den Anteil nachträglich erhöhen (Verzug).'],
      uncertainty: uncertaintyFor(Math.min(s.cur14.leads, s.prev14.leads), minLeads),
      alternatives: ['Qualifizierungsfrage ergänzen', 'Zielgruppe eingrenzen'],
      expectedImpact: 'Kann den Anteil passender Leads erhöhen; die Leadanzahl kann dabei sinken.',
      risks: ['Strengere Filter reduzieren die Leadmenge.'],
      proposedAction: null,
      pausesAutomation: false,
    });
  }

  // 5) Funnel-Abbruch (A05, A06): Übergang = nächste Stufe / vorherige Stufe
  for (const f of s.funnels) {
    for (let i = 1; i < f.steps.length; i++) {
      const prev = f.steps[i - 1]!;
      const cur = f.steps[i]!;
      if (prev.sessions < RULES.funnelMinSessions) continue;
      const rate = cur.sessions / prev.sessions;
      if (rate < RULES.funnelDropRate) {
        signals.push({
          key: 'funnel_drop',
          subjectId: `${f.formId}:${cur.key}`,
          severity: 'warn',
          category: 'form',
          title: `Hoher Abbruch im Formular „${f.name}“`,
          summary: `Nur ${pct(rate)} der Sitzungen gelangen von „${prev.key}“ zu „${cur.key}“ (${prev.sessions} → ${cur.sessions}, 14 Tage). Ursache prüfen.`,
          metrics: [{ name: 'Übergangsquote', current: Math.round(rate * 1000) / 10, previous: null, unit: '%' }],
          dataBasis: ['Eigene Funnel-Ereignisse (ohne Testaufrufe, ohne Cookies)'],
          hypotheses: ['Frage zu aufwendig oder unklar', 'Technischer Fehler auf einem Gerätetyp'],
          assumptions: ['Sitzungen, die noch laufen, sind als Abbruch gezählt, wenn sie im Zeitraum nicht weiterkamen.'],
          uncertainty: uncertaintyFor(prev.sessions, RULES.funnelMinSessions),
          alternatives: ['Frage vereinfachen oder verschieben', 'Schritt auf Mobilgeräten testen'],
          expectedImpact: 'Kann mehr Leads aus demselben Budget ergeben.',
          risks: ['Weniger Fragen können die Qualifizierung schwächen.'],
          proposedAction: null,
          pausesAutomation: false,
        });
        break;
      }
    }
  }

  // 6) Setter: geringe Antwortquote
  if (s.setter.conversations >= RULES.setterMinConversations && s.setter.responded / s.setter.conversations < RULES.setterLowResponse) {
    const rate = s.setter.responded / s.setter.conversations;
    signals.push({
      key: 'setter_low_response',
      subjectId: null,
      severity: 'info',
      category: 'setter',
      title: 'Wenige Antworten auf die WhatsApp-Erstnachricht',
      summary: `Nur ${pct(rate)} der angeschriebenen Leads haben geantwortet (${s.setter.responded} von ${s.setter.conversations}, 14 Tage).`,
      metrics: [{ name: 'Antwortquote', current: Math.round(rate * 1000) / 10, previous: null, unit: '%' }],
      dataBasis: ['Setter-Gespräche mit gesendeter Erstnachricht'],
      hypotheses: ['Erstnachricht zu allgemein', 'Versandzeitpunkt ungünstig'],
      assumptions: ['Nichtantwort ist keine gesicherte Ursache (WA34).'],
      uncertainty: uncertaintyFor(s.setter.conversations, RULES.setterMinConversations),
      alternatives: ['Erstnachricht in der Simulation überarbeiten', 'Versandzeiten anpassen'],
      expectedImpact: 'Mehr Gespräche können zu mehr Terminen führen.',
      risks: ['Neue Vorlage muss erneut geprüft werden.'],
      proposedAction: null,
      pausesAutomation: false,
    });
  }

  // 7) Vertrieb: qualifizierte Leads ohne Termine
  if (s.cur14.qualified >= RULES.appointmentsMinQualified && s.appointments14 === 0) {
    signals.push({
      key: 'no_appointments',
      subjectId: null,
      severity: 'info',
      category: 'sales',
      title: 'Qualifizierte Leads ohne Termin',
      summary: `${s.cur14.qualified} qualifizierte Leads in 14 Tagen, aber kein gebuchter Termin. Prüfe die Strecke vom Lead zum Termin (Setter, Kalender, Nachfassen).`,
      metrics: [
        { name: 'Qualifizierte Leads', current: s.cur14.qualified, previous: s.prev14.qualified, unit: 'Anzahl' },
        { name: 'Termine', current: 0, previous: null, unit: 'Anzahl' },
      ],
      dataBasis: ['Lead Center und Termine'],
      hypotheses: ['Kein automatisches Nachfassen eingerichtet', 'Termine werden außerhalb von OKUN vereinbart'],
      assumptions: ['Termine werden erst gezählt, wenn sie in OKUN erfasst sind.'],
      uncertainty: 'mittel – Termine außerhalb von OKUN sind nicht sichtbar',
      alternatives: ['WhatsApp-Setter mit Terminbuchung einrichten', 'Termine manuell erfassen'],
      expectedImpact: 'Mehr Termine aus vorhandenen Leads.',
      risks: [],
      proposedAction: null,
      pausesAutomation: false,
    });
  }

  if (!s.hasPlatformMetrics) notes.push('Noch keine Plattformkennzahlen – nur Lead- und Funnel-Daten ausgewertet.');
  const status: Evaluation['status'] = signals.some((x) => x.key === 'tracking_stale') ? 'stale_data' : !s.hasPlatformMetrics && s.cur7.leads < minLeads ? 'insufficient_data' : 'ok';
  return { status, notes, signals };
}
