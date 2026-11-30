import { describe, expect, it } from 'vitest';
import { applyRewrite, rewritableTexts, type PageSection } from '../src/index.js';

const hero: PageSection = { id: 'h', kind: 'hero', props: { eyebrow: '', headline: 'Alte Überschrift', highlight: 'jetzt', subline: 'Unterzeile', bullets: ['Eins', 'Zwei'], ctaLabel: 'Anfragen', cta: { type: 'form' }, imageAlt: 'Bild', layout: 'split' } };
const faq: PageSection = { id: 'f', kind: 'faq', props: { title: 'FAQ', items: [{ q: 'Was kostet es?', a: 'Das hängt ab.' }] } };
const quotes: PageSection = { id: 't', kind: 'testimonials', props: { title: 'Stimmen', items: [{ quote: 'Super', author: 'A', role: '', source: '', confirmed: true }] } };

describe('KI-Bearbeitung von Abschnitten (L24)', () => {
  it('liefert nur Textfelder mit stabilen Pfaden; Kundenstimmen sind ausgenommen', () => {
    expect(rewritableTexts(hero).map((t) => t.path)).toEqual(['headline', 'highlight', 'subline', 'bullets.0', 'bullets.1', 'ctaLabel']);
    expect(rewritableTexts(faq).map((t) => `${t.path}=${t.label}`)).toEqual(['title=Titel', 'items.0.q=Frage 1', 'items.0.a=Antwort 1']);
    expect(rewritableTexts(quotes)).toEqual([]);
  });

  it('ändert nur die angegebenen Pfade; unbekannte Pfade werden abgewiesen', () => {
    const next = applyRewrite(hero, [{ path: 'headline', text: 'Neue Überschrift' }, { path: 'bullets.1', text: 'Zwei, kürzer' }]);
    expect(next.props).toMatchObject({ headline: 'Neue Überschrift', bullets: ['Eins', 'Zwei, kürzer'], subline: 'Unterzeile', cta: { type: 'form' } });
    expect(hero.props.headline).toBe('Alte Überschrift');
    expect(() => applyRewrite(hero, [{ path: 'cta.type', text: 'link' }])).toThrow(/nicht umformulierbar/);
    expect(() => applyRewrite(hero, [{ path: 'imageAlt', text: 'x' }])).toThrow();
  });
});
