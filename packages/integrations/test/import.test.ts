/** Import-Adapter: robots.txt (RFC 9309), HTML-Auszug, Schutz vor internen Adressen, Dokumentprüfung (U10, U11). */
import { describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import { checkTargetUrl, detectDocumentType, extractHtml, isAllowedByRobots, isPrivateAddress, listZip, parseRobots, robotsCrawlDelay } from '../src/index.js';
import { buildZip } from './fixtures.js';

describe('robots.txt', () => {
  const groups = parseRobots(`# Kommentar
User-agent: *
Disallow: /intern
Allow: /intern/oeffentlich
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: OKUNGrowthBot
Disallow: /preise
`);
  it('eigene Gruppe hat Vorrang, längste Regel gewinnt, Platzhalter und Ende', () => {
    const own = { kind: 'rules' as const, groups };
    expect(isAllowedByRobots(own, 'okungrowthbot', '/preise/liste')).toBe(false);
    expect(isAllowedByRobots(own, 'okungrowthbot', '/intern')).toBe(true); // eigene Gruppe gilt allein
    const other = { kind: 'rules' as const, groups: groups.filter((g) => g.agents.includes('*')) };
    expect(isAllowedByRobots(other, 'okungrowthbot', '/intern/x')).toBe(false);
    expect(isAllowedByRobots(other, 'okungrowthbot', '/intern/oeffentlich/a')).toBe(true);
    expect(isAllowedByRobots(other, 'okungrowthbot', '/a/b.pdf')).toBe(false);
    expect(isAllowedByRobots(other, 'okungrowthbot', '/a/b.pdf?x=1')).toBe(true);
    expect(isAllowedByRobots(other, 'okungrowthbot', '/robots.txt')).toBe(true);
    expect(robotsCrawlDelay(other, 'okungrowthbot')).toBe(2);
    expect(isAllowedByRobots({ kind: 'disallow_all', reason: 'x' }, 'okungrowthbot', '/')).toBe(false);
  });
});

describe('HTML-Auszug', () => {
  it('Überschriften und Text in Reihenfolge, ohne Skripte, Navigation, versteckte Elemente und Cookie-Hinweise', () => {
    const p = extractHtml(
      `<html lang="de"><head><title>Titel &amp; Mehr</title><meta name="description" content="Beschreibung"><meta name="robots" content="index"><script>var x = 'geheim'</script></head>
      <body><nav><a href="/leistungen">Leistungen</a></nav><h1>Haupt</h1><p>Erster <b>Absatz</b>.</p><div hidden>Versteckt</div><div class="cookie-notice">Cookies!</div>
      <ul><li>Punkt eins</li><li>Punkt zwei</li></ul><a href="mailto:info@firma.example">Mail</a><a href="tel:+49 40 123">Tel</a><a href="https://andere.example/x#frag">Extern</a></body></html>`,
      'https://firma.example/',
    );
    expect(p.title).toBe('Titel & Mehr');
    expect(p.description).toBe('Beschreibung');
    expect(p.lang).toBe('de');
    expect(p.blocks.slice(0, 4)).toEqual([
      { kind: 'heading', level: 1, text: 'Haupt' },
      { kind: 'text', text: 'Erster Absatz.' },
      { kind: 'text', text: 'Punkt eins' },
      { kind: 'text', text: 'Punkt zwei' },
    ]);
    expect(JSON.stringify(p.blocks)).not.toMatch(/geheim|Versteckt|Cookies|Leistungen/);
    expect(p.links).toEqual(expect.arrayContaining(['https://firma.example/leistungen', 'https://andere.example/x']));
    expect(p.emails).toEqual(['info@firma.example']);
    expect(p.phones).toEqual(['+4940123']);
  });
});

describe('Schutz vor internen Adressen (SSRF)', () => {
  it('blockiert private, lokale und Sonderadressen inkl. eingebetteter IPv4', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.1.1', '::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'fd12::1', 'fe80::1']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2a00:1450:4001:80b::200e']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it('prüft Schema, Zugangsdaten, Ports und interne Hostnamen', () => {
    expect(() => checkTargetUrl('ftp://example.org/')).toThrow(/http/);
    expect(() => checkTargetUrl('https://a:b@example.org/')).toThrow(/Zugangsdaten/);
    expect(() => checkTargetUrl('https://example.org:22/')).toThrow(/Standardports/);
    expect(() => checkTargetUrl('https://intranet/')).toThrow(/Interne Hostnamen/);
    expect(() => checkTargetUrl('https://server.local/')).toThrow(/Interne Hostnamen/);
    expect(() => checkTargetUrl('http://[::1]/')).toThrow(/private/);
    expect(() => checkTargetUrl('http://example.org/', { requireHttps: true })).toThrow(/HTTPS/);
    expect(checkTargetUrl('https://www.example.org/pfad').hostname).toBe('www.example.org');
    expect(checkTargetUrl('http://127.0.0.1:4567/', { allowPrivate: true }).port).toBe('4567');
  });
});

describe('Dokumentprüfung', () => {
  it('lehnt Makros, unbekannte Archive, HTML und ZIP-Bomben ab', () => {
    expect(detectDocumentType(buildZip({ '[Content_Types].xml': '<Types macroEnabled/>', 'word/document.xml': '<x/>' }), 'a.docm')).toMatchObject({ error: expect.stringMatching(/Makros/) });
    expect(detectDocumentType(buildZip({ 'a.txt': 'x' }), 'a.zip')).toMatchObject({ error: expect.stringMatching(/nicht unterstützt/) });
    expect(detectDocumentType(Buffer.from('<!doctype html><p>x</p>'), 'seite.txt')).toMatchObject({ error: expect.stringMatching(/Website/) });
    expect(detectDocumentType(Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]), 'x.bin')).toMatchObject({ error: expect.any(String) });
    expect(detectDocumentType(Buffer.from('# Titel\nText'), 'notiz.md')).toMatchObject({ type: 'text' });
    // 40 MiB Nullen, stark komprimiert → als Bombe erkannt
    const bomb = buildZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': Buffer.alloc(40 * 1024 * 1024) });
    expect(() => listZip(bomb)).toThrow(/zu groß|Kompressionsverhältnis/);
    expect(zlib.deflateRawSync(Buffer.alloc(10)).length).toBeGreaterThan(0);
  });
});
