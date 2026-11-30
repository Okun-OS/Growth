import type { SetterDefinition } from '@okun/db';

/**
 * Startkonfiguration des Setters (Entwurf, inaktiv). Alle Werte sind editierbare Vorschläge,
 * keine Versandfreigabe. Follow-ups nach 24 und 72 Stunden entsprechen dem Beispiel in WA20.
 */
export function defaultSetterDefinition(companyName: string): SetterDefinition {
  return {
    identity: {
      name: 'Growth AI Setter',
      role: 'Digitaler Assistent für Lead-Qualifizierung und Terminvereinbarung',
      address: 'du',
      language: 'de',
      emoji: 'sparse',
      maxLength: 400,
      style: 'professionell, lösungsorientiert, freundlich',
      discloseAi: true,
    },
    firstMessage: {
      mode: 'fixed',
      templateId: null,
      text: `Hallo {{vorname}}, danke für dein Interesse an {{angebot}}! Ich bin der digitale Assistent von ${companyName}. Darf ich dir kurz ein paar Fragen stellen, damit wir das Gespräch optimal vorbereiten können?`,
      fallbacks: { vorname: '', angebot: 'unserem Angebot' },
    },
    // Speed-to-Lead: Erstnachricht sofort nach Eingang – auch abends, nie in der Nachtruhe (22–7 Uhr)
    timing: { mode: 'immediate', delayMinutes: 0, businessHours: { days: [1, 2, 3, 4, 5], from: '08:00', to: '19:00' }, timezone: 'Europe/Berlin', dailyLimit: 200, firstMessageAnyTime: true },
    triggers: { sources: ['meta', 'google', 'okun'] },
    phases: [
      { key: 'greeting', label: 'Begrüßung', goal: 'Kontakt herstellen und Erlaubnis für Fragen einholen', enabled: true },
      { key: 'needs', label: 'Bedarf', goal: 'Konkreten Bedarf verstehen', enabled: true },
      { key: 'qualification', label: 'Qualifizierung', goal: 'Pflichtkriterien klären, ohne bekannte Antworten erneut zu erfragen', enabled: true },
      { key: 'objections', label: 'Einwände', goal: 'Einwände mit freigegebenen Antworten behandeln', enabled: true },
      { key: 'appointment', label: 'Termin', goal: 'Freien Termin anbieten und nach Bestätigung buchen', enabled: true },
      { key: 'closing', label: 'Abschluss', goal: 'Zusammenfassung und Übergabe', enabled: true },
    ],
    rules: {
      mustAsk: [],
      allowed: ['Informationen aus der bestätigten Wissensbasis'],
      forbidden: ['Preise, Rabatte oder Garantien, die nicht freigegeben sind', 'Erfundene Referenzen oder Kundenzahlen'],
      priceLimits: 'Keine Preiszusagen ohne Freigabe.',
      abortConditions: ['Opt-out', 'Beschwerde', 'Wunsch nach einem Menschen'],
      escalation: ['Fehlendes Wissen', 'Ausdrücklicher Wunsch nach Mensch', 'Beschwerde', 'Sonderfall'],
    },
    qualification: { questions: [], qualifiedThreshold: 60 },
    objections: [],
    followups: [
      { afterHours: 24, templateId: null, text: 'Hallo {{vorname}}, ich wollte nur kurz nachhaken – hast du noch Fragen zu {{angebot}}?' },
      { afterHours: 72, templateId: null, text: 'Hallo {{vorname}}, falls das Thema aktuell nicht passt, ist das völlig in Ordnung. Melde dich gern jederzeit.' },
    ],
    booking: {
      enabled: false,
      connectionId: null,
      durationMinutes: 30,
      bufferMinutes: 15,
      leadTimeHours: 12,
      businessHours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' },
      requireQualified: true,
      staffUserId: null,
      // Zwei konkrete Terminvorschläge statt einer langen Liste
      slotsToOffer: 2,
    },
    handoff: { atScore: null, notifyHotLeads: true },
    noShow: {
      enabled: false,
      delayHours: 2,
      templateId: null,
      text: 'Hallo {{vorname}}, schade, dass es mit unserem Termin nicht geklappt hat. Sollen wir einen neuen Termin finden?',
    },
  };
}
