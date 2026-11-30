import { describe, expect, it } from 'vitest';
import { diffSnapshots, OFFER_VERSION_FIELDS, PROFILE_VERSION_FIELDS } from '../src/versions.js';

describe('Versionsvergleich (U37)', () => {
  it('erkennt Text-, Listen- und Aussagenänderungen', () => {
    const a = { legalName: 'Muster GmbH', description: 'Alt', usps: [{ title: 'Schnell', text: 'In 48 h', confirmed: true }], references: [] };
    const b = { legalName: 'Muster GmbH', description: 'Neu', usps: [{ title: 'Schnell', text: 'In 24 h', confirmed: true }], references: [{ title: 'Bäckerei Korn', text: 'PV-Anlage 30 kWp' }] };
    const d = diffSnapshots(a, b, PROFILE_VERSION_FIELDS);
    expect(d.map((c) => c.key)).toEqual(['description', 'usps', 'references']);
    expect(d[0]).toMatchObject({ before: 'Alt', after: 'Neu' });
    expect(d[1]).toMatchObject({ added: ['Schnell: In 24 h'], removed: ['Schnell: In 48 h'] });
    expect(d[2]).toMatchObject({ added: ['Bäckerei Korn: PV-Anlage 30 kWp'], removed: [] });
  });

  it('ohne Vorgänger gelten belegte Felder als neu; unveränderte Stände ergeben keine Änderungen', () => {
    const o = { name: 'Check', services: ['Analyse', 'Bericht'], priceText: '' };
    expect(diffSnapshots(null, o, OFFER_VERSION_FIELDS).map((c) => c.key)).toEqual(['name', 'services']);
    expect(diffSnapshots(o, { ...o }, OFFER_VERSION_FIELDS)).toEqual([]);
  });
});
