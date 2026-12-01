/**
 * Retargeting-Bausteine des Meta-Adapters: Regel der Interaktionszielgruppe (Quellen, Zeitfenster, Ausschluss der
 * Absender, Höchstdauer für Formular-Interaktionen) und verständlicher Zustand der Zielgruppe laut Meta.
 */
import { describe, expect, it } from 'vitest';
import { metaAudienceStatus, metaRetargetingRule } from '../src/index.js';

describe('Regel der Retargeting-Zielgruppe', () => {
  it('Formular-Interaktionen höchstens 90 Tage, Seite/Instagram im gewählten Fenster; Absender ausgeschlossen', () => {
    const rule = metaRetargetingRule({ sources: ['lead_form', 'facebook_page', 'instagram'], windowDays: 180, pageId: '9001', instagramId: '178', formId: 'form_1' });
    expect(rule.inclusions.rules.map((r) => [r.event_sources[0]!.type, r.filter.filters[0]!.value, r.retention_seconds / 86400])).toEqual([
      ['lead', 'lead_generation_dropoff', 90],
      ['page', 'page_engaged', 180],
      ['ig_business', 'ig_business_profile_engaged', 180],
    ]);
    expect(rule.exclusions!.rules[0]).toMatchObject({ event_sources: [{ id: 'form_1', type: 'lead' }], retention_seconds: 90 * 86400 });
    // Keine Messaging-Ereignisse (in Europa teils nicht verfügbar)
    expect(JSON.stringify(rule)).not.toMatch(/messag/);
  });

  it('ohne Sofortformular kein Formular-Teil und kein Ausschluss; ohne Instagram-Konto keine Instagram-Regel', () => {
    const rule = metaRetargetingRule({ sources: ['lead_form', 'facebook_page', 'instagram'], windowDays: 30, pageId: '9001', instagramId: null, formId: null });
    expect(rule.inclusions.rules.map((r) => r.event_sources[0]!.type)).toEqual(['page']);
    expect('exclusions' in rule).toBe(false);
    expect(metaRetargetingRule({ sources: ['instagram'], windowDays: 30, pageId: '9001', instagramId: null, formId: null }).inclusions.rules).toHaveLength(0);
  });
});

describe('Website-Besucher (Meta-Pixel)', () => {
  it('Besucher der OKUN-Seiten höchstens 180 Tage, Pixel-Ereignis „Lead“ ausgeschlossen', () => {
    const rule = metaRetargetingRule({ sources: ['website'], windowDays: 365, pageId: '9001', instagramId: null, formId: null, website: { pixelId: '123456789012345', paths: ['/p/sommer/solar', '/p/f/abc'] } });
    expect(rule.inclusions.rules).toEqual([
      { event_sources: [{ id: '123456789012345', type: 'pixel' }], retention_seconds: 180 * 86400, filter: { operator: 'or', filters: [{ field: 'url', operator: 'i_contains', value: '/p/sommer/solar' }, { field: 'url', operator: 'i_contains', value: '/p/f/abc' }] } },
    ]);
    expect(rule.exclusions!.rules[0]).toMatchObject({ event_sources: [{ id: '123456789012345', type: 'pixel' }], filter: { filters: [{ field: 'event', operator: 'eq', value: 'Lead' }] } });
    // Ohne Pixel bzw. ohne Seiten bleibt die Quelle leer
    expect(metaRetargetingRule({ sources: ['website'], windowDays: 30, pageId: '9001', instagramId: null, formId: null, website: null }).inclusions.rules).toHaveLength(0);
  });
});

describe('Zustand der Zielgruppe', () => {
  it('200 bereit, 300 zu klein, ab 400 nicht nutzbar, 441 wird befüllt; unbekannte Größe bleibt leer', () => {
    expect(metaAudienceStatus({ approximate_count_lower_bound: 1200, approximate_count_upper_bound: 1400, delivery_status: { code: 200 } })).toMatchObject({ status: 'ready', sizeLower: 1200, sizeUpper: 1400 });
    expect(metaAudienceStatus({ approximate_count_lower_bound: -1, delivery_status: { code: 300 } })).toMatchObject({ status: 'too_small', sizeLower: null });
    expect(metaAudienceStatus({ delivery_status: { code: 400, description: 'Policy' } })).toMatchObject({ status: 'blocked', detail: 'Nicht nutzbar laut Meta: Policy' });
    expect(metaAudienceStatus({ operation_status: { code: 441 } })).toMatchObject({ status: 'building' });
    expect(metaAudienceStatus({})).toMatchObject({ status: 'unknown', sizeLower: null, sizeUpper: null });
  });
});
