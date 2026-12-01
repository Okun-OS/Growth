/**
 * Serverseitiges HTML-Gerüst des OKUN-Webformulars (F25, F26, F29). Inhalte werden ausschließlich als
 * JSON-Daten eingebettet und im Browser per textContent gerendert; das Gerüst selbst enthält keine
 * Nutzertexte außer dem maskierten Seitentitel. CSP mit Nonce, keine Inline-Skripte.
 */
import type { FormDefinition } from '@okun/shared/forms';
import type { PublicTrackingConfig } from '@okun/shared/tracking';
import { CONSENT_CSS } from './tracking.js';

export interface FormDocumentInput {
  mode: 'live' | 'preview';
  formId: string;
  definition: FormDefinition;
  company: string;
  renderToken?: string;
  submitUrl?: string;
  eventUrl?: string;
  /** Präfix für Bild-URLs (live: öffentliche Formular-Assets, Vorschau: angemeldete Asset-Route) */
  assetBase: string;
  scriptSrc: string;
  nonce: string;
  testToken?: string | null;
  embed?: boolean;
  /** Tracking des Unternehmens (nur live); eingebettet zeigt die umgebende Seite den Banner */
  tracking?: PublicTrackingConfig | null;
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** JSON sicher in <script type="application/json"> einbetten. */
export function embedJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Content-Security-Policy für Formularseiten. Live darf eingebettet werden (Landingpages, Websites), die Vorschau nur in der App. */
export function formCsp(nonce: string, opts: { preview: boolean }) {
  return [
    "default-src 'none'",
    `script-src 'self'`,
    `style-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    opts.preview ? "frame-ancestors 'self'" : 'frame-ancestors *',
  ].join('; ');
}

function primaryOf(def: FormDefinition) {
  return /^#[0-9a-fA-F]{6}$/.test(def.design.primaryColor) ? def.design.primaryColor : '#FF7900';
}

export function renderFormDocument(i: FormDocumentInput) {
  const def = i.definition;
  const title = def.steps[0]?.title?.trim() || 'Formular';
  const config = {
    mode: i.mode,
    formId: i.formId,
    definition: def,
    renderToken: i.renderToken,
    company: i.company,
    submitUrl: i.submitUrl,
    eventUrl: i.eventUrl,
    assetBase: i.assetBase,
    testToken: i.testToken ?? null,
    tracking: i.mode === 'live' ? (i.tracking ?? null) : null,
  };
  const theme = def.design.theme === 'dark' ? 'dark' : 'light';
  return `<!doctype html>
<html lang="${escapeHtml(def.settings.language || 'de')}" data-theme="${theme}"${i.embed ? ' data-embed="1"' : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${escapeHtml(i.company ? `${title} – ${i.company}` : title)}</title>
<style nonce="${escapeHtml(i.nonce)}">:root{--primary:${primaryOf(def)};--on-primary:#111114}${FORM_CSS}${config.tracking && !i.embed ? CONSENT_CSS : ''}</style>
</head>
<body>
<div id="okun-form" class="wrap"><main class="card"><p class="desc">Formular wird geladen …</p></main></div>
<noscript><div class="wrap"><main class="card"><p class="desc">Bitte aktiviere JavaScript, um dieses Formular auszufüllen.</p></main></div></noscript>
<script type="application/json" id="okun-form-config">${embedJson(config)}</script>
<script src="${escapeHtml(i.scriptSrc)}" defer></script>
</body>
</html>`;
}

export function renderMessagePage(opts: { title: string; message: string; nonce: string }) {
  return `<!doctype html>
<html lang="de" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(opts.title)}</title>
<style nonce="${escapeHtml(opts.nonce)}">:root{--primary:#FF7900;--on-primary:#111114}${FORM_CSS}</style>
</head>
<body><div class="wrap"><main class="card"><h1 class="title">${escapeHtml(opts.title)}</h1><p class="desc">${escapeHtml(opts.message)}</p></main></div></body>
</html>`;
}

const FORM_CSS = `
:root{--radius:14px;--font:Inter,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color-scheme:light}
html[data-theme=light]{--bg:#F4F5F7;--surface:#FFFFFF;--text:#16161A;--muted:#5B5D66;--border:#DCDFE5;--field:#FFFFFF;--soft:#F1F2F5;--danger:#B42318}
html[data-theme=dark]{--bg:#0A0A0B;--surface:#141416;--text:#F4F4F5;--muted:#A6A6B0;--border:#2A2A2F;--field:#1B1B1E;--soft:#1E1E22;--danger:#FF8A80;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{min-height:100vh;background:var(--bg) center/cover no-repeat fixed;color:var(--text);font:16px/1.5 var(--font);-webkit-font-smoothing:antialiased}
html[data-embed="1"] body{min-height:0;background:transparent}
.wrap{display:flex;justify-content:center;padding:32px 16px}
html[data-embed="1"] .wrap{padding:0}
.card{width:100%;max-width:580px;background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:28px 28px 20px;box-shadow:0 18px 50px rgba(0,0,0,.08)}
html[data-theme=dark] .card{box-shadow:0 0 0 1px rgba(255,255,255,.02),0 24px 60px rgba(0,0,0,.5)}
@media (max-width:520px){.wrap{padding:16px 12px}.card{padding:20px 16px 16px;border-radius:16px}}
.head{display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:18px}
.logo{max-height:44px;max-width:180px;object-fit:contain}
.progress{display:flex;align-items:center;gap:0;width:100%;max-width:280px;justify-content:space-between;position:relative}
.progress::before{content:"";position:absolute;left:6px;right:6px;top:50%;height:2px;background:var(--border);transform:translateY(-50%)}
.dot{position:relative;width:12px;height:12px;border-radius:50%;background:var(--border);border:2px solid var(--surface)}
.dot--on{background:var(--primary)}
.step-count{margin:0;color:var(--muted);font-size:14px}
.banner{margin:0 0 16px;padding:10px 12px;border-radius:10px;background:var(--soft);border:1px dashed var(--border);color:var(--muted);font-size:14px}
.step{display:flex;flex-direction:column;gap:16px}
.hero{width:100%;max-height:240px;object-fit:cover;border-radius:12px}
.title{margin:0;font-size:clamp(22px,4.6vw,28px);line-height:1.2;font-weight:750;letter-spacing:-.01em;outline:none}
.desc{margin:0;color:var(--muted)}
.q{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;min-width:0}
.q__label{font-weight:650;font-size:17px;padding:0}
.q__desc{margin:-4px 0 0;color:var(--muted);font-size:14px}
.req{color:var(--primary)}
.opts{display:grid;gap:10px}
.opts input{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.opt{display:flex;align-items:center;gap:12px;min-height:52px;padding:12px 14px;border:1.5px solid var(--border);border-radius:12px;background:var(--field);cursor:pointer;transition:border-color .15s,box-shadow .15s,background .15s}
.opt:hover{border-color:color-mix(in srgb,var(--primary) 55%,var(--border))}
.opt__img{width:44px;height:44px;object-fit:cover;border-radius:8px}
.opt__box{flex:none;width:22px;height:22px;border-radius:6px;border:2px solid var(--border);display:grid;place-items:center;background:var(--surface)}
.opts input[type=radio]+.opt .opt__box{border-radius:50%}
.opts input:checked+.opt{border-color:var(--primary);background:color-mix(in srgb,var(--primary) 9%,var(--field));box-shadow:0 0 0 3px color-mix(in srgb,var(--primary) 18%,transparent)}
.opts input:checked+.opt .opt__box{background:var(--primary);border-color:var(--primary)}
.opts input:checked+.opt .opt__box::after{content:"";width:6px;height:11px;border:solid var(--on-primary);border-width:0 2.5px 2.5px 0;transform:translateY(-1px) rotate(45deg)}
.opts input:focus-visible+.opt{outline:3px solid color-mix(in srgb,var(--primary) 60%,transparent);outline-offset:2px}
.field{width:100%;min-height:50px;padding:12px 14px;border:1.5px solid var(--border);border-radius:12px;background:var(--field);color:var(--text);font:inherit}
textarea.field{min-height:110px;resize:vertical}
.field:focus{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary) 20%,transparent)}
.q--invalid .field,.q--invalid .opt{border-color:var(--danger)}
.err{margin:0;color:var(--danger);font-size:14px;font-weight:600}
.err-summary{margin:0;padding:10px 12px;border-radius:10px;border:1px solid var(--danger);color:var(--danger);font-size:14px;font-weight:600}
.consent{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:12px;background:var(--soft)}
.consent__row{display:flex;gap:10px;align-items:flex-start}
.check{flex:none;width:20px;height:20px;margin:2px 0 0;accent-color:var(--primary)}
.consent__label{font-size:14px;color:var(--muted)}
.consent__label a,.foot a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.hp{position:absolute!important;left:-10000px!important;width:1px!important;height:1px!important;overflow:hidden!important}
.nav{display:flex;gap:10px;justify-content:space-between;align-items:stretch;margin-top:4px}
.nav .btn--ghost{flex:none;white-space:nowrap}
.nav .btn--primary{margin-left:auto;text-align:center}
@media (max-width:520px){.nav .btn--primary{flex:1}}
.step--intro .nav .btn--primary{flex:1}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;padding:12px 22px;border-radius:12px;border:1.5px solid transparent;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}
.btn--primary{background:var(--primary);color:var(--on-primary);box-shadow:0 8px 24px color-mix(in srgb,var(--primary) 35%,transparent)}
.btn--primary:hover{filter:brightness(1.05)}
.btn--primary[disabled]{opacity:.7;cursor:progress}
.btn--ghost{background:transparent;border-color:var(--border);color:var(--text)}
.btn:focus-visible{outline:3px solid color-mix(in srgb,var(--primary) 60%,transparent);outline-offset:2px}
.step--end{align-items:center;text-align:center}
.check-badge{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;background:var(--primary);color:var(--on-primary);font-size:28px;font-weight:800}
.foot{display:flex;justify-content:center;gap:14px;flex-wrap:wrap;margin-top:22px;padding-top:14px;border-top:1px solid var(--border);color:var(--muted);font-size:13px}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;
