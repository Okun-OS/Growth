/**
 * Verbindliche Lead-Abrechnungsregel (S. 99–101, B01–B06) als reine, testbare Funktion.
 *
 * Abrechenbar ist eine echte, einer über OKUN Growth verwalteten Werbeanzeige zurechenbare aktive
 * Eintragung mit vollständigen, gültigen Pflichtkontaktdaten – unabhängig von Erreichbarkeit, Bedarf,
 * Budget, Zielgruppenpassung, Termin oder Abschluss. Ein hoher Lead-Score ist niemals Voraussetzung.
 *
 * Ausgeschlossen: Dubletten, unvollständige Pflichtkontakte, nachweislich falsche Daten, Spam/Bots/
 * Testleads (Detailvorschlag), nicht zuordenbare oder nicht verwaltete Eintragungen.
 * Unklare Fälle → Prüfstatus. Konkrete Pflichtfelder und Fristen sind parametrisiert (noch freizugeben).
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type { BillableStatus, ExclusionReason, LeadSource, Tariff } from '@okun/shared';
import { TARIFF_PRICES_CENTS } from '@okun/shared';

export interface BillingRuleSettings {
  requiredContactFields: string[][];
  requireName: boolean;
}

export interface BillingCandidate {
  source: LeadSource;
  campaignId: string | null;
  campaignManaged: boolean;
  /** Nachweis der Anzeigenherkunft: Plattform-Payload (native Formulare), Anzeigen-ID, Klick-ID oder UTM-Quelle */
  attributionEvidence: boolean;
  isTest: boolean;
  duplicateOfLeadId: string | null;
  contact: { firstName: string; lastName: string; email: string | null; phone: string | null };
  spamSignals: string[];
}

export interface BillingDecision {
  status: BillableStatus;
  exclusionReason: ExclusionReason | null;
  priceCents: number;
  validation: { check: string; result: 'pass' | 'fail' | 'review'; detail: string }[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
/** Quellen, die einer über OKUN Growth verwalteten Werbeanzeige zugeordnet werden können */
const AD_SOURCES: LeadSource[] = ['meta_form', 'google_form', 'okun_form', 'okun_page', 'external_site'];

export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase();
  return v ? v : null;
}

export function normalizePhone(raw: string | null | undefined, defaultCountry: 'DE' | 'AT' | 'CH' = 'DE'): { e164: string | null; valid: boolean } {
  const v = raw?.trim();
  if (!v) return { e164: null, valid: false };
  const p = parsePhoneNumberFromString(v, defaultCountry);
  if (!p) return { e164: null, valid: false };
  return { e164: p.number, valid: p.isValid() };
}

export function decideBilling(c: BillingCandidate, settings: BillingRuleSettings, tariff: Tariff | 'none'): BillingDecision {
  const validation: BillingDecision['validation'] = [];
  const exclude = (reason: ExclusionReason, check: string, detail: string): BillingDecision => {
    validation.push({ check, result: 'fail', detail });
    return { status: 'excluded', exclusionReason: reason, priceCents: 0, validation };
  };

  if (c.isTest) return exclude('test', 'testlead', 'Als Testkontakt markiert – wird nie abgerechnet.');
  validation.push({ check: 'testlead', result: 'pass', detail: 'Kein Testkontakt' });

  if (!AD_SOURCES.includes(c.source)) {
    return exclude('not_managed_ad', 'herkunft', `Quelle „${c.source}“ ist keine über OKUN Growth verwaltete Werbeanzeige (manuell/Import werden nicht automatisch abgerechnet).`);
  }
  if (!c.campaignId || !c.campaignManaged) {
    return exclude('not_attributable', 'zuordnung', 'Keiner über OKUN Growth verwalteten (veröffentlichten) Kampagne zuordenbar.');
  }
  if (!c.attributionEvidence) {
    return exclude('not_attributable', 'zuordnung', 'Kein Nachweis, dass die Eintragung auf eine Anzeige zurückgeht (keine Anzeigen-ID, Klick-ID oder UTM-Quelle).');
  }
  validation.push({ check: 'zuordnung', result: 'pass', detail: 'Einer über OKUN Growth verwalteten Anzeige nachweisbar zugeordnet' });

  // Pflichtkontaktdaten: vollständig und gültig
  const name = `${c.contact.firstName} ${c.contact.lastName}`.trim();
  if (settings.requireName && !name) return exclude('incomplete_contact', 'pflichtfelder', 'Name fehlt.');
  const email = normalizeEmail(c.contact.email);
  const phone = normalizePhone(c.contact.phone);
  const present = (f: string) => (f === 'email' ? Boolean(email) : f === 'phone' ? Boolean(c.contact.phone?.trim()) : false);
  const valid = (f: string) => (f === 'email' ? Boolean(email && EMAIL_RE.test(email)) : f === 'phone' ? phone.valid : false);
  const completeGroup = settings.requiredContactFields.find((group) => group.every(present));
  if (!completeGroup) {
    return exclude('incomplete_contact', 'pflichtfelder', `Pflichtkontakt fehlt (erforderlich: ${settings.requiredContactFields.map((g) => g.join(' + ')).join(' oder ')}).`);
  }
  const validGroup = settings.requiredContactFields.find((group) => group.every((f) => present(f) && valid(f)));
  if (!validGroup) {
    return exclude('invalid_data', 'gueltigkeit', 'Die angegebenen Pflichtkontaktdaten sind formal ungültig (nachweislich falsche Daten).');
  }
  validation.push({ check: 'pflichtfelder', result: 'pass', detail: `Vollständig und gültig: ${validGroup.join(' + ')}` });

  if (c.duplicateOfLeadId) return exclude('duplicate', 'dublette', 'Derselbe Kontakt hat bereits eine gültige Eintragung (Dublettenregel).');
  validation.push({ check: 'dublette', result: 'pass', detail: 'Keine Dublette' });

  if (c.spamSignals.length) {
    validation.push({ check: 'spam', result: 'review', detail: `Auffälligkeiten: ${c.spamSignals.join(', ')} – manuelle Prüfung erforderlich.` });
    return { status: 'in_review', exclusionReason: null, priceCents: 0, validation };
  }
  validation.push({ check: 'spam', result: 'pass', detail: 'Keine Spam-/Bot-Signale' });
  validation.push({ check: 'vertrieb', result: 'pass', detail: 'Erreichbarkeit, Bedarf, Budget, Qualifizierung, Termin und Abschluss sind keine Abrechnungsvoraussetzung.' });

  const price = tariff === 'performance' ? TARIFF_PRICES_CENTS.performance.amountCents : 0;
  return { status: 'billable', exclusionReason: null, priceCents: price, validation };
}
