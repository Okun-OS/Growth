/**
 * Einwilligungsbanner und Tracking: Gestaltung des Banners (im Nonce-Style-Block) und CSP-Freigaben für Meta-Pixel
 * bzw. Google-Tag – nur, wenn das Unternehmen Tracking eingerichtet hat. Ohne Tracking bleibt die strenge CSP unverändert.
 */
import type { PublicTrackingConfig } from '@okun/shared/tracking';

export const CONSENT_CSS =
  '.okc{position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:720px;margin:0 auto;background:#fff;color:#1d1d1f;border:1px solid #d7d7dc;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.18);padding:18px 18px 12px;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-height:calc(100vh - 32px);overflow:auto}' +
  '.okc h2{margin:0 0 6px;font-size:16px;line-height:1.3}.okc p{margin:0 0 10px}.okc a{color:inherit;text-decoration:underline}' +
  '.okc__cats{display:grid;gap:8px;margin:4px 0 12px}.okc__cats[hidden]{display:none}.okc__cat{display:flex;gap:10px;align-items:flex-start}.okc__cat input{margin-top:3px;width:18px;height:18px;flex:none}' +
  '.okc__btns{display:flex;flex-wrap:wrap;gap:8px}.okc__btn{flex:1 1 180px;min-height:44px;border-radius:10px;border:1px solid #1d1d1f;background:#1d1d1f;color:#fff;font:600 14px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;padding:10px 14px}.okc__btn[hidden]{display:none}' +
  '.okc__btn:focus-visible,.okc__link:focus-visible,.okc-open:focus-visible{outline:3px solid #FF7900;outline-offset:2px}' +
  '.okc__more{margin-top:8px}.okc__link{background:none;border:0;padding:4px 0;color:inherit;text-decoration:underline;cursor:pointer;font:inherit}' +
  '.okc-open{position:fixed;left:12px;bottom:12px;z-index:2147482999;background:rgba(255,255,255,.94);color:#1d1d1f;border:1px solid #d7d7dc;border-radius:999px;padding:6px 12px;font:12px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer}';

const META = { script: ['https://connect.facebook.net'], img: ['https://www.facebook.com'], connect: ['https://www.facebook.com', 'https://connect.facebook.net'], frame: [] as string[] };
const GOOGLE = {
  script: ['https://www.googletagmanager.com'],
  img: ['https://*.google-analytics.com', 'https://*.googletagmanager.com', 'https://*.g.doubleclick.net', 'https://www.google.com', 'https://www.google.de', 'https://googleads.g.doubleclick.net', 'https://www.googleadservices.com'],
  connect: ['https://*.google-analytics.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com', 'https://*.g.doubleclick.net', 'https://www.google.com', 'https://www.google.de', 'https://www.googleadservices.com', 'https://pagead2.googlesyndication.com'],
  frame: ['https://td.doubleclick.net', 'https://www.googletagmanager.com'],
};

/** Erweitert eine CSP um die Ziele der eingerichteten Dienste (Skripte laden erst nach Einwilligung) */
export function trackingCsp(csp: string, tracking: PublicTrackingConfig | null | undefined): string {
  if (!tracking) return csp;
  const add: Record<string, string[]> = { 'script-src': [], 'img-src': [], 'connect-src': [], 'frame-src': [] };
  for (const s of [tracking.meta ? META : null, tracking.google ? GOOGLE : null]) {
    if (!s) continue;
    add['script-src']!.push(...s.script);
    add['img-src']!.push(...s.img);
    add['connect-src']!.push(...s.connect);
    add['frame-src']!.push(...s.frame);
  }
  const parts = csp.split(';').map((p) => p.trim());
  for (const [dir, hosts] of Object.entries(add)) {
    if (!hosts.length) continue;
    const i = parts.findIndex((p) => p.startsWith(`${dir} `) || p === dir);
    if (i >= 0) parts[i] = `${parts[i]} ${[...new Set(hosts)].join(' ')}`;
    else parts.push(`${dir} 'self' ${[...new Set(hosts)].join(' ')}`);
  }
  return parts.join('; ');
}
