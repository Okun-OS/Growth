/** Reine Setter-Logik: Vorlagen, 24-h-Fenster, Geschäftszeiten (inkl. Zeitumstellung), Slots, Opt-out, Aussagenprüfung. */
import { describe, expect, it } from 'vitest';
import {
  clampMessage,
  computeFreeSlots,
  detectHumanRequest,
  detectOptOut,
  findUnapprovedClaims,
  nextBusinessTime,
  renderTemplate,
  serviceWindow,
  toPositionalTemplate,
  validateTemplate,
  withinBusinessHours,
  zonedTimeToUtc,
} from '../src/setter.js';

const TZ = 'Europe/Berlin';
const weekdays = { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' };

describe('Vorlagen (WA08, WA12)', () => {
  it('setzt Variablen ein und nutzt Fallbacks ohne Leerzeichenfehler', () => {
    const r = renderTemplate('Hallo {{vorname}}, danke für dein Interesse an {{angebot}}!', { vorname: '' }, { angebot: 'unserem Angebot', vorname: '' });
    expect(r.text).toBe('Hallo, danke für dein Interesse an unserem Angebot!');
    expect(r.missing).toEqual(['vorname', 'angebot']);
    expect(r.params).toEqual(['', 'unserem Angebot']);
  });
  it('wandelt benannte in positionsbasierte Variablen um (Reihenfolge, Wiederholung)', () => {
    expect(toPositionalTemplate('Hi {{vorname}} von {{unternehmen}} – {{vorname}}!')).toEqual({ body: 'Hi {{1}} von {{2}} – {{1}}!', variables: ['vorname', 'unternehmen'] });
  });
  it('prüft Name, unbekannte Variablen und Variablen am Rand', () => {
    expect(validateTemplate({ name: 'Ungültig Name', body: 'Text' }).map((i) => i.field)).toContain('name');
    expect(validateTemplate({ name: 'ok_name', body: 'Hallo {{kundennummer}}, Text' })[0]!.message).toContain('Unbekannte Variablen');
    expect(validateTemplate({ name: 'ok_name', body: '{{vorname}}, hallo' })[0]!.message).toContain('Anfang oder Ende');
    expect(validateTemplate({ name: 'ok_name', body: 'Hallo {{vorname}}, schön dich zu sehen.' })).toEqual([]);
  });
});

describe('24-Stunden-Servicefenster', () => {
  it('ist offen bis 24 h nach der letzten Nachricht des Kontakts', () => {
    const now = new Date('2026-05-12T12:00:00Z');
    expect(serviceWindow(null, now).open).toBe(false);
    expect(serviceWindow(new Date('2026-05-11T12:30:00Z'), now).open).toBe(true);
    expect(serviceWindow(new Date('2026-05-11T11:59:00Z'), now).open).toBe(false);
  });
});

describe('Geschäftszeiten in der Zeitzone (WA10)', () => {
  it('rechnet lokale Zeit DST-sicher in UTC um', () => {
    expect(zonedTimeToUtc(2026, 1, 15, 9, 0, TZ).toISOString()).toBe('2026-01-15T08:00:00.000Z');
    expect(zonedTimeToUtc(2026, 7, 15, 9, 0, TZ).toISOString()).toBe('2026-07-15T07:00:00.000Z');
    // Tag nach der Zeitumstellung (29.03.2026)
    expect(zonedTimeToUtc(2026, 3, 30, 9, 0, TZ).toISOString()).toBe('2026-03-30T07:00:00.000Z');
  });
  it('verschiebt auf den nächsten zulässigen Zeitpunkt (Wochenende, nach Feierabend)', () => {
    // Freitag 18:00 Berlin → Montag 09:00
    expect(nextBusinessTime(new Date('2026-05-15T16:00:00Z'), weekdays, TZ)!.toISOString()).toBe('2026-05-18T07:00:00.000Z');
    // Dienstag 07:30 Berlin → 09:00 am selben Tag
    expect(nextBusinessTime(new Date('2026-05-12T05:30:00Z'), weekdays, TZ)!.toISOString()).toBe('2026-05-12T07:00:00.000Z');
    // innerhalb → unverändert
    const inside = new Date('2026-05-12T10:00:00Z');
    expect(nextBusinessTime(inside, weekdays, TZ)).toEqual(inside);
    expect(withinBusinessHours(inside, weekdays, TZ)).toBe(true);
    expect(nextBusinessTime(inside, { days: [], from: '09:00', to: '17:00' }, TZ)).toBeNull();
  });
});

describe('Freie Terminslots (WA22–WA24)', () => {
  it('berücksichtigt Belegung, Puffer, Vorlaufzeit und verteilt auf Tage', () => {
    const now = new Date('2026-05-11T06:00:00Z'); // Montag 08:00 Berlin
    const slots = computeFreeSlots({
      busy: [{ start: '2026-05-11T09:00:00Z', end: '2026-05-11T10:00:00Z' }], // 11–12 Uhr Berlin belegt
      now,
      durationMinutes: 30,
      bufferMinutes: 15,
      leadTimeHours: 2,
      businessHours: weekdays,
      timezone: TZ,
      horizonDays: 7,
      max: 3,
    });
    expect(slots).toHaveLength(3);
    // Frühestens 10:00 Berlin (Vorlauf 2 h ab 08:00); 10:00–10:30 + 15 min Puffer kollidiert nicht mit 11:00? → 10:30+15 = 10:45 < 11:00 → frei
    expect(slots[0]!.start).toBe('2026-05-11T08:00:00.000Z');
    // je Tag ein Slot
    const days = new Set(slots.map((s) => s.start.slice(0, 10)));
    expect(days.size).toBe(3);
    // kein Slot überschneidet Belegung inkl. Puffer
    for (const s of slots) {
      const st = new Date(s.start).getTime();
      const en = new Date(s.end).getTime();
      expect(st < new Date('2026-05-11T10:00:00Z').getTime() + 15 * 60_000 && en > new Date('2026-05-11T09:00:00Z').getTime() - 15 * 60_000).toBe(false);
    }
  });
  it('liefert nichts, wenn alles belegt ist, und schließt bereits geprüfte Slots aus', () => {
    const now = new Date('2026-05-11T06:00:00Z');
    const busy = [{ start: '2026-05-01T00:00:00Z', end: '2026-06-30T00:00:00Z' }];
    expect(computeFreeSlots({ busy, now, durationMinutes: 30, bufferMinutes: 0, leadTimeHours: 0, businessHours: weekdays, timezone: TZ })).toEqual([]);
    const first = computeFreeSlots({ busy: [], now, durationMinutes: 30, bufferMinutes: 0, leadTimeHours: 0, businessHours: weekdays, timezone: TZ, max: 1 })[0]!;
    const next = computeFreeSlots({ busy: [], now, durationMinutes: 30, bufferMinutes: 0, leadTimeHours: 0, businessHours: weekdays, timezone: TZ, max: 1, exclude: [first.start] })[0]!;
    expect(next.start).not.toBe(first.start);
  });
});

describe('Opt-out und Übergabewunsch (WA19, WA21)', () => {
  it('erkennt eindeutige Abmeldungen', () => {
    for (const t of ['STOP', 'Stopp!', 'abmelden', 'Bitte keine Nachrichten mehr.', 'Schreiben Sie mir nicht mehr', 'Bitte löschen Sie meine Daten', 'Ich widerrufe meine Einwilligung']) expect(detectOptOut(t), t).toBe(true);
  });
  it('löst keinen Fehlalarm bei normalen Aussagen aus', () => {
    for (const t of ['Ich habe keine Nachrichten bekommen', 'Stop-Motion-Videos machen wir auch', 'Ja, gerne', 'Kein Problem']) expect(detectOptOut(t), t).toBe(false);
  });
  it('erkennt den Wunsch nach einem Menschen', () => {
    expect(detectHumanRequest('Kann ich mit einem Mitarbeiter sprechen?')).toBe(true);
    expect(detectHumanRequest('Rufen Sie mich bitte an')).toBe(true);
    expect(detectHumanRequest('Passt der Dienstag?')).toBe(false);
  });
});

describe('Nicht freigegebene Aussagen (WA18)', () => {
  it('blockiert erfundene Preise, Prozente und Zusagen, erlaubt freigegebene', () => {
    const approved = ['Das Paket kostet ab 199 € pro Monat.', 'Das Erstgespräch ist kostenlos.'];
    expect(findUnapprovedClaims('Das Paket kostet ab 199 € im Monat.', approved)).toEqual([]);
    expect(findUnapprovedClaims('Das Erstgespräch ist kostenlos.', approved)).toEqual([]);
    expect(findUnapprovedClaims('Für dich nur 149 €!', approved)[0]).toContain('149');
    expect(findUnapprovedClaims('Du bekommst 20 % Rabatt.', approved).length).toBeGreaterThanOrEqual(2);
    expect(findUnapprovedClaims('Wir garantieren Ergebnisse.', approved)[0]).toContain('garantieren');
  });
  it('kürzt auf die maximale Länge an einer Satzgrenze', () => {
    const t = 'Erster Satz ist hier. Zweiter Satz ist etwas länger und wird abgeschnitten.';
    expect(clampMessage(t, 40)).toBe('Erster Satz ist hier.');
  });
});
