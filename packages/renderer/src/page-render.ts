/**
 * Isomorpher Seiten-Renderer (L01, L02, L17–L22, L32): erzeugt aus dem strukturierten Seitendokument HTML.
 * Läuft im Browser (Editor-Leinwand, sandboxed iframe ohne Skripte) und auf dem Server (Live-Seite).
 * Sicherheit: jeder Text wird maskiert, Links nur https bzw. interne Anker, keine Inline-Skripte/-Handler.
 */
import type { CtaAction, PageDocument, PageIcon, PageSection } from '@okun/shared/pages';

export interface PageRenderOptions {
  mode: 'public' | 'editor' | 'preview';
  /** URL eines Bildes (live: öffentliche Seiten-Assets, Editor: angemeldete Asset-Route) */
  assetUrl: (assetId: string) => string;
  /** Live: Einbettungs-URL des veröffentlichten Formulars (mit durchgereichten Zuordnungsparametern) */
  formEmbedUrl?: (formId: string) => string;
  formNames?: Record<string, string>;
  companyName?: string;
  now?: Date;
}

export function esc(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function httpsUrl(u: string | undefined | null): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

const ICON_PATHS: Record<PageIcon, string> = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-5"/><path d="M12 16V8"/><path d="M17 16V7"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/>',
  spark: '<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
};

function icon(name: PageIcon, size = 24) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ICON_PATHS.check}</svg>`;
}

function paragraphs(text: string) {
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return blocks
    .map((b) => {
      const lines = b.split('\n');
      if (lines.every((l) => /^\s*[-•]\s+/.test(l))) return `<ul class="list">${lines.map((l) => `<li>${esc(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`;
      return `<p>${lines.map(esc).join('<br>')}</p>`;
    })
    .join('');
}

function firstFormSectionId(doc: PageDocument) {
  return doc.sections.find((s) => s.kind === 'form')?.id ?? null;
}

function ctaHref(doc: PageDocument, cta: CtaAction): { href: string; external: boolean } | null {
  if (cta.type === 'form') {
    const id = firstFormSectionId(doc);
    return id ? { href: `#${id}`, external: false } : null;
  }
  if (cta.type === 'scroll') return doc.sections.some((s) => s.id === cta.target) ? { href: `#${cta.target}`, external: false } : null;
  const url = httpsUrl(cta.url);
  return url ? { href: url, external: true } : null;
}

function button(doc: PageDocument, label: string, cta: CtaAction, sectionId: string, cls = 'btn') {
  if (!label.trim()) return '';
  const t = ctaHref(doc, cta);
  if (!t) return `<span class="${cls} btn--disabled">${esc(label)}</span>`;
  return `<a class="${cls}" href="${esc(t.href)}" data-cta="${esc(sectionId)}"${t.external ? ' rel="noopener noreferrer"' : ''}>${esc(label)} <span aria-hidden="true">→</span></a>`;
}

function placeholder(title: string, text: string) {
  return `<div class="ph"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;
}

function renderSection(doc: PageDocument, s: PageSection, o: PageRenderOptions): string {
  const editor = o.mode === 'editor';
  switch (s.kind) {
    case 'hero': {
      const p = s.props;
      const img = p.imageAssetId ? `<img class="hero__img" src="${esc(o.assetUrl(p.imageAssetId))}" alt="${esc(p.imageAlt)}" loading="eager">` : '';
      const bullets = p.bullets.filter((b) => b.trim()).length ? `<ul class="checks">${p.bullets.filter((b) => b.trim()).map((b) => `<li>${icon('check', 18)}<span>${esc(b)}</span></li>`).join('')}</ul>` : '';
      const text = `<div class="hero__text">${p.eyebrow ? `<span class="eyebrow">${esc(p.eyebrow)}</span>` : ''}<h1>${esc(p.headline)}${p.highlight ? ` <span class="hl">${esc(p.highlight)}</span>` : ''}</h1>${p.subline ? `<p class="lead">${esc(p.subline)}</p>` : ''}${bullets}${button(doc, p.ctaLabel, p.cta, s.id, 'btn btn--lg')}</div>`;
      // Keine style-Attribute (CSP ohne 'unsafe-inline'): Hintergrundbild als absolut positioniertes Bild
      if (p.layout === 'background' && p.imageAssetId) return `<div class="hero hero--bg"><img class="hero__bgimg" src="${esc(o.assetUrl(p.imageAssetId))}" alt="${esc(p.imageAlt)}"><div class="hero__overlay" aria-hidden="true"></div><div class="wrap">${text}</div></div>`;
      return `<div class="hero hero--${p.layout === 'centered' || !img ? 'centered' : 'split'}"><div class="wrap">${text}${img ? `<div class="hero__media">${img}</div>` : ''}</div></div>`;
    }
    case 'benefits':
      return `<div class="wrap">${heading(s.props.title, s.props.subtitle)}<div class="grid3">${s.props.items.map((i) => `<div class="feature"><span class="feature__icon">${icon(i.icon)}</span><h3>${esc(i.title)}</h3><p>${esc(i.text)}</p></div>`).join('')}</div></div>`;
    case 'process':
      return `<div class="wrap">${heading(s.props.title, s.props.subtitle)}<ol class="steps">${s.props.steps.map((st, i) => `<li class="step"><span class="step__num">${i + 1}</span><h3>${esc(st.title)}</h3><p>${esc(st.text)}</p></li>`).join('')}</ol></div>`;
    case 'testimonials': {
      const items = s.props.items.filter((t) => editor || (t.confirmed && t.source.trim() && t.author.trim()));
      if (!items.length && !editor) return '';
      return `<div class="wrap">${heading(s.props.title, '')}${items.length ? `<div class="grid3">${items.map((t) => `<figure class="quote"><blockquote>„${esc(t.quote)}“</blockquote><figcaption><strong>${esc(t.author)}</strong>${t.role ? `<span>${esc(t.role)}</span>` : ''}${editor && !t.confirmed ? '<em class="warn">nicht bestätigt – wird nicht veröffentlicht</em>' : ''}</figcaption></figure>`).join('')}</div>` : placeholder('Noch keine Referenzen', 'Nur echte, belegbare Referenzen mit Quelle hinzufügen.')}</div>`;
    }
    case 'faq':
      return `<div class="wrap wrap--narrow">${heading(s.props.title, '')}<div class="faq">${s.props.items.map((i) => `<details><summary>${esc(i.q)}</summary><div>${paragraphs(i.a)}</div></details>`).join('')}</div></div>`;
    case 'cta':
      return `<div class="wrap wrap--narrow center"><h2>${esc(s.props.headline)}</h2>${s.props.text ? `<p class="lead">${esc(s.props.text)}</p>` : ''}${button(doc, s.props.ctaLabel, s.props.cta, s.id, 'btn btn--lg')}</div>`;
    case 'form': {
      const name = s.props.formId ? (o.formNames?.[s.props.formId] ?? 'Formular') : null;
      const head = `${s.props.title ? `<h2 class="center">${esc(s.props.title)}</h2>` : ''}${s.props.text ? `<p class="lead center">${esc(s.props.text)}</p>` : ''}`;
      if (!s.props.formId) return `<div class="wrap wrap--narrow">${head}${placeholder('Kein Formular ausgewählt', 'Im Bereich „Inhalt“ ein veröffentlichtes Formular der Kampagne wählen.')}</div>`;
      const src = o.mode !== 'editor' && o.formEmbedUrl ? o.formEmbedUrl(s.props.formId) : '';
      if (!src) return `<div class="wrap wrap--narrow">${head}${placeholder(`Formular: ${name}`, o.mode === 'editor' ? 'Wird auf der Seite eingebettet. Bearbeiten und testen im Formular-Builder.' : 'Das Formular ist noch nicht veröffentlicht.')}</div>`;
      return `<div class="wrap wrap--narrow">${head}<iframe class="embed-form" src="${esc(src)}" title="${esc(name ?? 'Formular')}" loading="lazy" data-form-id="${esc(s.props.formId)}"></iframe></div>`;
    }
    case 'text':
      return `<div class="wrap wrap--narrow ${s.props.align === 'center' ? 'center' : ''}">${s.props.title ? `<h2>${esc(s.props.title)}</h2>` : ''}<div class="prose">${paragraphs(s.props.body)}</div></div>`;
    case 'image':
      if (!s.props.assetId) return editor ? `<div class="wrap">${placeholder('Bild', 'Noch kein Bild ausgewählt.')}</div>` : '';
      return `<div class="${s.props.width === 'full' ? '' : 'wrap'}"><figure class="figure"><img src="${esc(o.assetUrl(s.props.assetId))}" alt="${esc(s.props.alt)}" loading="lazy">${s.props.caption ? `<figcaption>${esc(s.props.caption)}</figcaption>` : ''}</figure></div>`;
    case 'video': {
      const valid = s.props.provider === 'vimeo' ? /^\d{6,12}$/.test(s.props.videoId) : /^[A-Za-z0-9_-]{6,20}$/.test(s.props.videoId);
      if (!valid) return editor ? `<div class="wrap">${placeholder('Video', 'Video-ID eintragen (YouTube oder Vimeo).')}</div>` : '';
      const src = s.props.provider === 'vimeo' ? `https://player.vimeo.com/video/${s.props.videoId}?dnt=1` : `https://www.youtube-nocookie.com/embed/${s.props.videoId}`;
      return `<div class="wrap wrap--narrow"><div class="video" data-video-src="${esc(src)}" data-video-title="${esc(s.props.title)}"><p><strong>${esc(s.props.title)}</strong></p><p class="small">Beim Abspielen werden Daten an ${s.props.provider === 'vimeo' ? 'Vimeo' : 'YouTube'} übertragen.</p><button type="button" class="btn" data-video-load>Video laden und abspielen</button></div></div>`;
    }
    case 'countdown': {
      const end = new Date(s.props.endsAt);
      if (Number.isNaN(end.getTime())) return editor ? `<div class="wrap">${placeholder('Timer', 'Enddatum festlegen.')}</div>` : '';
      if (end <= (o.now ?? new Date()) && s.props.hideWhenEnded && !editor) return '';
      const label = end.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
      return `<div class="wrap center"><p class="eyebrow">${esc(s.props.title)}</p><p class="countdown" data-ends="${esc(end.toISOString())}">bis ${esc(label)} Uhr</p></div>`;
    }
    case 'booking':
      return editor ? `<div class="wrap wrap--narrow">${placeholder(s.props.title || 'Terminbuchung', 'Erscheint nur mit verbundenem Kalender und echter Verfügbarkeit.')}</div>` : '';
    case 'divider':
      return '<div class="wrap"><hr class="divider"></div>';
    case 'spacer':
      return `<div class="spacer spacer--${s.props.size}" aria-hidden="true"></div>`;
    case 'footer': {
      const imprint = httpsUrl(doc.legal.imprintUrl);
      const privacy = httpsUrl(doc.legal.privacyUrl);
      return `<div class="wrap footer"><span>${esc(s.props.text || (o.companyName ? `© ${new Date().getFullYear()} ${o.companyName}` : ''))}</span><nav aria-label="Rechtliches">${imprint ? `<a href="${esc(imprint)}" rel="noopener noreferrer">Impressum</a>` : ''}${privacy ? `<a href="${esc(privacy)}" rel="noopener noreferrer">Datenschutz</a>` : ''}</nav></div>`;
    }
  }
}

function heading(title: string, subtitle: string) {
  if (!title && !subtitle) return '';
  return `<div class="head">${title ? `<h2>${esc(title)}</h2>` : ''}${subtitle ? `<p class="lead">${esc(subtitle)}</p>` : ''}</div>`;
}

const NAV_KINDS = new Set(['benefits', 'process', 'testimonials', 'faq']);

export function renderPageBody(doc: PageDocument, o: PageRenderOptions): string {
  const hero = doc.sections.find((s) => s.kind === 'hero');
  const logo = doc.theme.logoAssetId ? `<img class="logo" src="${esc(o.assetUrl(doc.theme.logoAssetId))}" alt="${esc(o.companyName ?? 'Logo')}">` : `<span class="logo-text">${esc(o.companyName ?? '')}</span>`;
  const nav = doc.sections
    .filter((s) => NAV_KINDS.has(s.kind) && (s.props as { title?: string }).title)
    .slice(0, 4)
    .map((s) => `<a href="#${esc(s.id)}">${esc((s.props as { title: string }).title.split(' ').slice(0, 3).join(' '))}</a>`)
    .join('');
  const headerCta = hero && hero.kind === 'hero' ? button(doc, hero.props.ctaLabel, hero.props.cta, hero.id, 'btn btn--sm') : '';
  const top = `<header class="topbar"><div class="wrap topbar__inner">${logo}<nav class="topnav" aria-label="Seitenbereiche">${nav}</nav>${headerCta}</div></header>`;
  const sections = doc.sections
    .map((s) => {
      const html = renderSection(doc, s, o);
      if (!html) return '';
      const cls = ['sec', `sec--${s.kind}`, `bg--${s.background ?? (s.kind === 'footer' ? 'alt' : 'default')}`, s.hidden?.mobile ? 'hide-mobile' : '', s.hidden?.desktop ? 'hide-desktop' : ''].filter(Boolean).join(' ');
      return `<section id="${esc(s.id)}" class="${cls}" data-section-id="${esc(s.id)}" data-kind="${esc(s.kind)}">${html}</section>`;
    })
    .join('');
  return `${top}<main id="inhalt">${sections}</main>`;
}

function contrastText(hex: string) {
  const ch = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  return l > 0.179 ? '#111114' : '#FFFFFF';
}

/** Theme-Variablen + Basis-CSS. Editor ergänzt Auswahlrahmen. */
export function renderPageCss(doc: PageDocument, mode: PageRenderOptions['mode']) {
  const primary = /^#[0-9a-fA-F]{6}$/.test(doc.theme.primaryColor) ? doc.theme.primaryColor : '#FF7900';
  const radius = Math.max(0, Math.min(28, Math.round(doc.theme.radius || 0)));
  const vars = `:root{--primary:${primary};--on-primary:${contrastText(primary)};--radius:${radius}px}`;
  return `${vars}${PAGE_CSS}${mode === 'editor' ? EDITOR_CSS : ''}`;
}

const PAGE_CSS = `
:root{--font:Inter,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
html[data-theme=light]{--bg:#FFFFFF;--alt:#F4F5F7;--text:#14151A;--muted:#5A5E69;--border:#E2E4E9;--card:#FFFFFF;color-scheme:light}
html[data-theme=dark]{--bg:#0A0A0B;--alt:#121214;--text:#F4F4F5;--muted:#A7A7B1;--border:#26262B;--card:#161618;color-scheme:dark}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important}}
body{margin:0;background:var(--bg);color:var(--text);font:17px/1.6 var(--font);-webkit-font-smoothing:antialiased}
img{max-width:100%;display:block}
a{color:inherit}
h1,h2,h3{line-height:1.15;margin:0 0 .5em;letter-spacing:-.015em}
h1{font-size:clamp(34px,5.4vw,60px);font-weight:800}
h2{font-size:clamp(26px,3.4vw,40px);font-weight:750}
h3{font-size:19px;font-weight:700}
p{margin:0 0 1em}
.wrap{width:100%;max-width:1160px;margin:0 auto;padding:0 24px}
.wrap--narrow{max-width:760px}
.center{text-align:center}
.lead{font-size:clamp(17px,1.6vw,20px);color:var(--muted)}
.small{font-size:14px;color:var(--muted)}
.sec{padding:72px 0}
.sec--spacer,.sec--divider{padding:0}
.bg--alt{background:var(--alt)}
.bg--dark{background:#0E0F12;color:#F4F4F5;--muted:#B5B5BE;--card:#18191D;--border:#2A2B31}
.bg--primary{background:var(--primary);color:var(--on-primary);--muted:currentColor}
.bg--primary .btn{background:var(--on-primary);color:var(--primary)}
.topbar{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.topbar__inner{display:flex;align-items:center;gap:24px;min-height:68px}
.logo{max-height:38px;width:auto}
.logo-text{font-weight:800;font-size:19px}
.topnav{display:flex;gap:22px;margin-left:auto;font-size:15px}
.topnav a{text-decoration:none;color:var(--muted)}
.topnav a:hover{color:var(--text)}
.topbar .btn{white-space:nowrap}
@media (max-width:820px){.topnav{display:none}.topbar__inner .btn{margin-left:auto}}
@media (max-width:520px){.topbar__inner{gap:12px;min-height:60px}.logo-text{font-size:16px;line-height:1.2}.logo{max-height:30px}.topbar .btn--sm{padding:8px 12px;font-size:14px}}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:12px 24px;border-radius:var(--radius);background:var(--primary);color:var(--on-primary);font-weight:700;text-decoration:none;border:0;cursor:pointer;font:inherit;font-weight:700;box-shadow:0 10px 28px color-mix(in srgb,var(--primary) 32%,transparent)}
.btn:hover{filter:brightness(1.06)}
.btn:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid color-mix(in srgb,var(--primary) 65%,transparent);outline-offset:3px}
.btn--lg{min-height:56px;padding:14px 28px;font-size:18px}
.btn--sm{min-height:40px;padding:8px 16px;font-size:15px;box-shadow:none}
.btn--disabled{opacity:.5;cursor:not-allowed}
.eyebrow{display:inline-block;margin-bottom:14px;padding:6px 12px;border-radius:999px;border:1px solid var(--border);font-size:14px;font-weight:600;color:var(--muted)}
.hl{color:var(--primary)}
.hero{padding:24px 0}
.sec--hero{padding:56px 0 72px}
.hero--split .wrap{display:grid;grid-template-columns:1.05fr .95fr;gap:48px;align-items:center}
.hero--centered .wrap{text-align:center;max-width:860px}
.hero--centered .checks{align-items:center}
.hero__media img{width:100%;border-radius:calc(var(--radius) + 6px);box-shadow:0 30px 60px rgba(0,0,0,.18);object-fit:cover;max-height:560px}
.hero--bg{position:relative;overflow:hidden;padding:110px 0;color:#fff;--muted:#E4E4E7;border-radius:0}
.hero__bgimg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero__overlay{position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.72),rgba(0,0,0,.35))}
.hero--bg .wrap{position:relative}
.sec--hero:has(.hero--bg){padding:0}
@media (max-width:900px){.hero--split .wrap{grid-template-columns:1fr;gap:28px}.sec{padding:52px 0}}
.checks{list-style:none;padding:0;margin:0 0 26px;display:flex;flex-direction:column;gap:10px}
.checks li{display:flex;gap:10px;align-items:center;font-weight:500}
.checks .ic{flex:none;color:var(--on-primary);background:var(--primary);border-radius:50%;padding:3px}
.head{text-align:center;max-width:760px;margin:0 auto 40px}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:20px}
.feature{padding:26px;border-radius:calc(var(--radius) + 4px);background:var(--card);border:1px solid var(--border)}
.feature__icon{display:inline-grid;place-items:center;width:50px;height:50px;border-radius:var(--radius);background:color-mix(in srgb,var(--primary) 14%,transparent);color:var(--primary);margin-bottom:14px}
.feature p,.step p{color:var(--muted);margin:0}
.steps{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:22px;counter-reset:s}
.step{text-align:center;padding:10px}
.step__num{display:inline-grid;place-items:center;width:52px;height:52px;border-radius:50%;background:var(--primary);color:var(--on-primary);font-weight:800;font-size:20px;margin-bottom:12px}
.quote{margin:0;padding:24px;border-radius:calc(var(--radius) + 4px);background:var(--card);border:1px solid var(--border)}
.quote blockquote{margin:0 0 14px;font-size:17px}
.quote figcaption{display:flex;flex-direction:column;font-size:15px;color:var(--muted)}
.quote figcaption strong{color:var(--text)}
.warn{color:#B45309;font-style:normal;font-weight:600}
.faq{display:flex;flex-direction:column;gap:10px}
.faq details{border:1px solid var(--border);border-radius:var(--radius);background:var(--card);padding:0 18px}
.faq summary{cursor:pointer;padding:16px 0;font-weight:650;list-style:none}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";float:right;color:var(--primary);font-weight:800}
.faq details[open] summary::after{content:"–"}
.faq details>div{padding-bottom:12px;color:var(--muted)}
.prose{font-size:18px}
.list{padding-left:22px}
.figure{margin:0}
.figure img{width:100%;border-radius:calc(var(--radius) + 4px)}
.figure figcaption{margin-top:8px;font-size:14px;color:var(--muted);text-align:center}
.video{padding:32px;border-radius:calc(var(--radius) + 4px);border:1px dashed var(--border);text-align:center;background:var(--card)}
.video iframe{width:100%;aspect-ratio:16/9;border:0;border-radius:var(--radius)}
.countdown{font-size:clamp(26px,4vw,40px);font-weight:800;color:var(--primary);margin:0}
.divider{border:0;border-top:1px solid var(--border);margin:0}
.spacer--sm{height:24px}.spacer--md{height:56px}.spacer--lg{height:96px}
.embed-form{display:block;width:100%;min-height:560px;border:0;border-radius:calc(var(--radius) + 6px);background:transparent}
.ph{display:flex;flex-direction:column;gap:6px;align-items:center;justify-content:center;min-height:160px;padding:28px;border:2px dashed var(--border);border-radius:calc(var(--radius) + 4px);text-align:center;color:var(--muted);background:var(--card)}
.ph strong{color:var(--text)}
.footer{display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between;align-items:center;font-size:14px;color:var(--muted)}
.sec--footer{padding:28px 0}
.footer nav{display:flex;gap:18px}
@media (max-width:700px){.hide-mobile{display:none!important}body{font-size:16px}.wrap{padding:0 18px}}
@media (min-width:701px){.hide-desktop{display:none!important}}
`;

const EDITOR_CSS = `
html{scroll-behavior:auto}
[data-section-id]{position:relative;cursor:pointer}
[data-section-id]:hover{outline:2px dashed color-mix(in srgb,var(--primary) 70%,transparent);outline-offset:-2px}
[data-section-id].is-selected{outline:3px solid var(--primary);outline-offset:-3px}
[data-section-id].is-selected::before{content:attr(data-label);position:absolute;top:0;left:0;z-index:5;padding:3px 10px;background:var(--primary);color:var(--on-primary);font:600 12px/1.6 var(--font);border-bottom-right-radius:8px}
.hide-mobile,.hide-desktop{display:block!important;opacity:.45}
a{pointer-events:none}
.topbar{position:static}
`;
