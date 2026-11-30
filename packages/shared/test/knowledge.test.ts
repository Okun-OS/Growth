import { describe, expect, it } from 'vitest';
import { contentFingerprint, describeTone, diffLines, extractMoneyAmounts, formatEuroCents, normalizeText } from '../src/knowledge.js';

describe('Wissensbasis-Hilfen', () => {
  it('erkennt Euro-Beträge in üblichen Schreibweisen', () => {
    expect(extractMoneyAmounts('Paket ab 1.490 € netto, Premium EUR 2.990,00 und Wartung 99,50 Euro im Monat.')).toEqual([9950, 149000, 299000]);
    expect(extractMoneyAmounts('Einrichtung 1.490,- € einmalig')).toEqual([149000]);
    expect(extractMoneyAmounts('€ 199 pro Monat')).toEqual([19900]);
    expect(extractMoneyAmounts('20 % Rabatt, 3 Jahre Garantie, 1490 Teile')).toEqual([]);
    expect(formatEuroCents(149000)).toBe('1.490 €');
    expect(formatEuroCents(9950)).toBe('99,50 €');
  });
  it('normalisiert Texte und bildet stabile Fingerabdrücke', () => {
    expect(normalizeText('Über  uns – Straße!')).toBe('uber uns strasse');
    expect(contentFingerprint('Über uns')).toBe(contentFingerprint('über   UNS'));
    expect(contentFingerprint('a')).not.toBe(contentFingerprint('b'));
  });
  it('vergleicht Versionen zeilenweise', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'removed', text: 'b' },
      { type: 'added', text: 'x' },
      { type: 'same', text: 'c' },
    ]);
  });
  it('beschreibt die Tonalität verständlich', () => {
    expect(describeTone({ address: 'sie', language: 'de', style: 'sachlich', length: 'short', emoji: 'none', terms: ['Erstgespräch'], avoidTerms: ['billig'] })).toBe('Ansprache: Sie · Sprache: de · Stil: sachlich · Länge: kurz · Emojis: keine Emojis · Bevorzugte Begriffe: Erstgespräch · Vermeiden: billig');
  });
});
