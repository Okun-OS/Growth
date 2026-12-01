/**
 * Browser-Skript veröffentlichter Landingpages: anonyme Funnel-Ereignisse (Aufruf, CTA-Klick), Höhe
 * eingebetteter OKUN-Formulare, Video erst nach Klick (Datenübertragung an Anbieter), Countdown.
 * Ohne Einwilligung keine Fremdskripte und keine Cookies; Sitzungs-ID nur in sessionStorage. Hat das Unternehmen
 * Tracking eingerichtet, fragt der Einwilligungsbanner zuerst (Meta-Pixel/Google-Tag erst danach).
 */
import type { PublicTrackingConfig } from '@okun/shared/tracking';
import { initTracking } from './consent';

interface PageConfig {
  pageId: string;
  versionId: string;
  eventUrl: string;
  testToken?: string | null;
  tracking?: PublicTrackingConfig | null;
}

const cfgEl = document.getElementById('okun-page-config');
init(cfgEl?.textContent ? (JSON.parse(cfgEl.textContent) as PageConfig) : null);

function init(cfg: PageConfig | null) {
  const device = window.innerWidth < 768 ? 'mobile' : window.innerWidth < 1100 ? 'tablet' : 'desktop';
  const query = new URLSearchParams(location.search);
  const utmSource = query.get('utm_source')?.slice(0, 200);
  // Nur ob eine Klick-ID vorlag (Quellenzuordnung) – der Wert selbst wird nicht an das Tracking gesendet
  const fbclid = query.has('fbclid') || undefined;
  const gclid = query.has('gclid') || query.has('wbraid') || query.has('gbraid') || undefined;
  // Anzeigenbezug (Parameter `oa` = Anzeigen-ID aus OKUN); der Server prüft ihn gegen die Kampagne
  const oa = query.get('oa');
  const adRef = oa && /^[0-9a-f-]{36}$/i.test(oa) ? oa : undefined;
  const session = cfg ? sessionId(cfg.pageId) : '';
  const tracking = cfg?.tracking ? initTracking(cfg.tracking, { banner: true }) : null;
  // Ereignisse nur auf veröffentlichten Seiten (nicht in der Vorschau)
  const send = (type: 'page_view' | 'cta_click', stepKey?: string) => {
    if (!cfg) return;
    const entry = type === 'page_view' ? { utmSource, fbclid, gclid, adRef } : {};
    const body = JSON.stringify({ sessionId: session, type, stepKey, device, ...entry, versionId: cfg.versionId, testToken: cfg.testToken ?? undefined });
    fetch(cfg.eventUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true, credentials: 'omit' }).catch(() => undefined);
  };
  send('page_view');

  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    const cta = t?.closest('[data-cta]') as HTMLElement | null;
    if (cta) send('cta_click', cta.dataset.cta);
    const load = t?.closest('[data-video-load]') as HTMLElement | null;
    if (load) loadVideo(load.closest('[data-video-src]') as HTMLElement | null);
  });

  // Höhe eingebetteter Formulare (nur eigene Formulare desselben Ursprungs); abgeschickte Anfrage → Tracking-Ereignis
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin) return;
    const d = ev.data as { type?: string; formId?: string; height?: number; eventId?: string };
    if (d?.type === 'okun-form:lead' && tracking && typeof d.eventId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(d.eventId)) {
      const fromOwnForm = Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe.embed-form')).some((f) => ev.source === f.contentWindow);
      if (fromOwnForm) tracking.lead(d.eventId);
      return;
    }
    if (d?.type !== 'okun-form:height' || typeof d.height !== 'number' || !d.formId) return;
    document.querySelectorAll<HTMLIFrameElement>('iframe.embed-form').forEach((f) => {
      if (f.dataset.formId === d.formId && ev.source === f.contentWindow) {
        // Ab der ersten Höhenmeldung bestimmt das Formular die Höhe (kein Weißraum durch die Mindesthöhe)
        f.style.minHeight = '0';
        f.style.height = `${Math.min(Math.max(d.height!, 200), 4000)}px`;
      }
    });
  });

  const counters = Array.from(document.querySelectorAll<HTMLElement>('[data-ends]'));
  if (counters.length) {
    const tick = () => {
      for (const c of counters) {
        const ms = new Date(c.dataset.ends!).getTime() - Date.now();
        if (ms <= 0) {
          c.textContent = 'Abgelaufen';
          continue;
        }
        const d = Math.floor(ms / 86400000);
        const h = Math.floor((ms % 86400000) / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        c.textContent = `${d > 0 ? `${d} T ` : ''}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }
    };
    tick();
    window.setInterval(tick, 1000);
  }
}

function loadVideo(box: HTMLElement | null) {
  if (!box) return;
  const src = box.dataset.videoSrc ?? '';
  if (!/^https:\/\/(www\.youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/)[A-Za-z0-9_?=&.-]+$/.test(src)) return;
  const f = document.createElement('iframe');
  f.src = `${src}${src.includes('?') ? '&' : '?'}autoplay=1`;
  f.title = box.dataset.videoTitle || 'Video';
  f.allow = 'autoplay; fullscreen; picture-in-picture';
  f.setAttribute('allowfullscreen', '');
  box.replaceChildren(f);
}

function sessionId(pageId: string) {
  const key = `okun-page-session:${pageId}`;
  try {
    const v = sessionStorage.getItem(key);
    if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v;
  } catch {
    /* ohne Speicher */
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  const id = `p_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
  try {
    sessionStorage.setItem(key, id);
  } catch {
    /* ohne Speicher */
  }
  return id;
}
