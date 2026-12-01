/**
 * Einwilligungsbanner und Tracking im Browser (L04, L33, I22): Meta-Pixel und Google-Tag werden erst nach
 * Einwilligung geladen (§ 25 TDDDG). „Alle akzeptieren“ und „Nur notwendige“ sind gleichwertig dargestellt; die Auswahl
 * ist jederzeit über „Cookie-Einstellungen“ änderbar. Google erhält den Einwilligungsstatus über Consent Mode v2.
 * Gespeichert wird nur die Auswahl selbst (localStorage, je Unternehmen). Kein innerHTML, keine Inline-Skripte.
 */
import type { ConsentDecision, PublicTrackingConfig } from '@okun/shared/tracking';

type Fn = (...args: unknown[]) => void;
interface TrackingWindow {
  fbq?: Fn & { callMethod?: Fn; queue?: unknown[]; push?: unknown; loaded?: boolean; version?: string };
  _fbq?: unknown;
  dataLayer?: unknown[];
  gtag?: Fn;
}

export interface Tracking {
  decision(): ConsentDecision | null;
  /** Anfrage abgeschickt: Pixel-/Google-Ereignis mit derselben Ereignis-ID wie die Conversions API */
  lead(eventId: string): void;
  /** Angaben für die Einreichung (nur mit Einwilligung) */
  submission(eventId: string, pageUrl?: string): { eventId: string; statistics: boolean; marketing: boolean; version: number; fbp?: string; fbc?: string; url?: string } | undefined;
  open(): void;
}

export function newEventId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return `ev_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Welche Kategorie die Dienste brauchen: GA4 → Statistik, Meta und Google Ads → Marketing */
function needs(cfg: PublicTrackingConfig) {
  const tag = cfg.google?.tagId ?? '';
  const statisticsTag = /^(G|GT)-/.test(tag) ? tag : null;
  const adsTag = /^AW-/.test(tag) ? tag : cfg.google?.adsSendTo ? cfg.google.adsSendTo.split('/')[0]! : null;
  return { statistics: Boolean(statisticsTag), marketing: Boolean(cfg.meta || adsTag), statisticsTag, adsTag };
}

function storageKey(cfg: PublicTrackingConfig) {
  return `okun-consent:${cfg.key}`;
}

export function readDecision(cfg: PublicTrackingConfig): ConsentDecision | null {
  try {
    const raw = localStorage.getItem(storageKey(cfg));
    if (!raw) return null;
    const d = JSON.parse(raw) as ConsentDecision;
    return d && d.v === cfg.version && typeof d.statistics === 'boolean' && typeof d.marketing === 'boolean' ? d : null;
  } catch {
    return null;
  }
}

function cookie(name: string) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]!) : undefined;
}

/** Bei Widerruf: Cookies der Dienste auf dieser Domain entfernen */
function clearTrackerCookies() {
  const names = document.cookie.split('; ').map((c) => c.split('=')[0]!).filter((n) => /^(_fbp|_fbc|_ga|_ga_.+|_gid|_gcl_.+)$/.test(n));
  const host = location.hostname;
  const domains = ['', host, `.${host.split('.').slice(-2).join('.')}`];
  for (const n of names) for (const d of domains) document.cookie = `${n}=; Max-Age=0; path=/${d ? `; domain=${d}` : ''}`;
}

export function initTracking(cfg: PublicTrackingConfig, opts: { banner: boolean }): Tracking {
  const w = window as unknown as TrackingWindow;
  const need = needs(cfg);
  let decided = readDecision(cfg);
  const loaded = { meta: false, google: false };
  let box: HTMLElement | null = null;

  const loadScript = (src: string) => {
    const s = document.createElement('script');
    s.async = true;
    s.src = src;
    document.head.appendChild(s);
  };

  const loadMeta = (pixelId: string) => {
    if (loaded.meta) return;
    loaded.meta = true;
    // Entspricht dem offiziellen Pixel-Code – als Teil dieses Skripts statt inline
    const n = function (...args: unknown[]) {
      if (n.callMethod) n.callMethod(...args);
      else n.queue!.push(args);
    } as NonNullable<TrackingWindow['fbq']>;
    w.fbq = n;
    if (!w._fbq) w._fbq = n;
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    loadScript('https://connect.facebook.net/en_US/fbevents.js');
    n('init', pixelId);
    n('track', 'PageView');
  };

  const loadGoogle = (d: ConsentDecision) => {
    const configure = [d.statistics ? need.statisticsTag : null, d.marketing ? need.adsTag : null].filter((x): x is string => Boolean(x));
    if (!configure.length) return;
    w.dataLayer = w.dataLayer || [];
    if (!w.gtag) {
      // gtag erwartet das arguments-Objekt
      w.gtag = function gtag() {
        // eslint-disable-next-line prefer-rest-params
        w.dataLayer!.push(arguments);
      };
    }
    const g = w.gtag;
    if (!loaded.google) {
      g('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' });
    }
    g('consent', 'update', { analytics_storage: d.statistics ? 'granted' : 'denied', ad_storage: d.marketing ? 'granted' : 'denied', ad_user_data: d.marketing ? 'granted' : 'denied', ad_personalization: d.marketing ? 'granted' : 'denied' });
    if (!loaded.google) {
      loaded.google = true;
      g('js', new Date());
      loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(configure[0]!)}`);
    }
    for (const id of configure) g('config', id);
  };

  const apply = (d: ConsentDecision) => {
    if (d.marketing && cfg.meta) loadMeta(cfg.meta.pixelId);
    if (cfg.google) loadGoogle(d);
  };

  const save = (statistics: boolean, marketing: boolean) => {
    const prev = decided;
    decided = { v: cfg.version, statistics: statistics && need.statistics, marketing: marketing && need.marketing, at: Date.now() };
    try {
      localStorage.setItem(storageKey(cfg), JSON.stringify(decided));
    } catch {
      /* ohne Speicher gilt die Auswahl nur für diese Seite */
    }
    close();
    // Widerruf nach geladenen Diensten: Dienste informieren, Cookies entfernen, ohne Dienste neu laden
    const revoked = prev && ((prev.marketing && !decided.marketing) || (prev.statistics && !decided.statistics));
    if (revoked && (loaded.meta || loaded.google)) {
      if (w.gtag) w.gtag('consent', 'update', { analytics_storage: decided.statistics ? 'granted' : 'denied', ad_storage: decided.marketing ? 'granted' : 'denied', ad_user_data: decided.marketing ? 'granted' : 'denied', ad_personalization: decided.marketing ? 'granted' : 'denied' });
      if (w.fbq && !decided.marketing) w.fbq('consent', 'revoke');
      clearTrackerCookies();
      location.reload();
      return;
    }
    if (revoked) clearTrackerCookies();
    apply(decided);
  };

  const close = () => {
    box?.remove();
    box = null;
  };

  const el = (tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    for (const c of children) e.append(c);
    return e;
  };

  const open = () => {
    if (box) return;
    const services = [cfg.meta ? 'Meta-Pixel und Meta Conversions API' : null, need.adsTag ? 'Google Ads' : null, need.statisticsTag ? 'Google Analytics' : null].filter(Boolean).join(', ');
    const privacy = /^https:\/\//.test(cfg.privacyUrl) ? el('a', { href: cfg.privacyUrl, target: '_blank', rel: 'noopener' }, 'Datenschutzerklärung') : null;
    const text = el(
      'p',
      {},
      `${cfg.company || 'Wir'} ${cfg.company ? 'möchte' : 'möchten'} mit deiner Einwilligung ${services} einsetzen, um zu messen, wie gut die Werbung funktioniert, und dir passende Werbung zu zeigen. Dabei werden Daten wie Seitenaufrufe und – wenn du eine Anfrage sendest – verschlüsselte (gehashte) Kontaktdaten an Meta bzw. Google übermittelt, auch in die USA. Du kannst deine Auswahl jederzeit über „Cookie-Einstellungen“ ändern.`,
      ...(privacy ? [' Mehr in der ', privacy, '.'] : []),
    );
    const cats = el('div', { class: 'okc__cats', hidden: '' });
    const cat = (id: string, label: string, desc: string, checked: boolean, disabled = false) => {
      const input = el('input', { type: 'checkbox', id, ...(checked ? { checked: '' } : {}), ...(disabled ? { disabled: '' } : {}) }) as HTMLInputElement;
      cats.append(el('div', { class: 'okc__cat' }, input, el('label', { for: id }, el('strong', {}, label), el('span', {}, ` – ${desc}`))));
      return input;
    };
    cat('okc-n', 'Notwendig', 'speichert nur deine Auswahl', true, true);
    const st = need.statistics ? cat('okc-s', 'Statistik', 'Google Analytics: Nutzung der Seite messen', decided?.statistics ?? false) : null;
    const mk = need.marketing ? cat('okc-m', 'Marketing', `${[cfg.meta ? 'Meta-Pixel und Conversions API' : null, need.adsTag ? 'Google Ads' : null].filter(Boolean).join(', ')}: Werbeerfolg messen und passende Werbung zeigen`, decided?.marketing ?? false) : null;
    const accept = el('button', { type: 'button', class: 'okc__btn' }, 'Alle akzeptieren');
    const reject = el('button', { type: 'button', class: 'okc__btn' }, 'Nur notwendige');
    const saveSel = el('button', { type: 'button', class: 'okc__btn', hidden: '' }, 'Auswahl speichern');
    const more = el('button', { type: 'button', class: 'okc__link', 'aria-expanded': 'false' }, 'Einstellungen');
    accept.addEventListener('click', () => save(true, true));
    reject.addEventListener('click', () => save(false, false));
    saveSel.addEventListener('click', () => save(Boolean(st?.checked), Boolean(mk?.checked)));
    more.addEventListener('click', () => {
      cats.toggleAttribute('hidden');
      saveSel.toggleAttribute('hidden');
      more.setAttribute('aria-expanded', cats.hasAttribute('hidden') ? 'false' : 'true');
    });
    box = el('div', { class: 'okc', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'okc-t' }, el('h2', { id: 'okc-t' }, 'Datenschutz-Einstellungen'), text, cats, el('div', { class: 'okc__btns' }, reject, accept, saveSel), el('div', { class: 'okc__more' }, more));
    document.body.append(box);
    (accept as HTMLButtonElement).focus({ preventScroll: true });
  };

  if (decided) apply(decided);
  if (opts.banner) {
    if (!decided) open();
    const reopen = el('button', { type: 'button', class: 'okc-open' }, 'Cookie-Einstellungen');
    reopen.addEventListener('click', open);
    document.body.append(reopen);
  }

  return {
    decision: () => decided,
    open,
    lead(eventId) {
      const d = decided;
      if (!d) return;
      if (d.marketing && cfg.meta && w.fbq) w.fbq('track', 'Lead', {}, { eventID: eventId });
      if (w.gtag && loaded.google) {
        if (d.statistics && need.statisticsTag) w.gtag('event', 'generate_lead', { event_id: eventId });
        if (d.marketing && cfg.google?.adsSendTo) w.gtag('event', 'conversion', { send_to: cfg.google.adsSendTo, transaction_id: eventId });
      }
    },
    submission: (eventId, pageUrl) => submissionOf(cfg, decided, eventId, pageUrl),
  };
}

/** Angaben für die Einreichung: Einwilligung, Ereignis-ID und – nur mit Marketing-Einwilligung – die Pixel-Kennungen */
function submissionOf(cfg: PublicTrackingConfig, d: ConsentDecision | null, eventId: string, pageUrl?: string) {
  if (!d || (!d.statistics && !d.marketing)) return undefined;
  const fbclid = new URLSearchParams(location.search).get('fbclid');
  const fbp = d.marketing ? cookie('_fbp') : undefined;
  const fbc = d.marketing ? (cookie('_fbc') ?? (fbclid && /^[A-Za-z0-9_-]{1,400}$/.test(fbclid) ? `fb.1.${Date.now()}.${fbclid}` : undefined)) : undefined;
  return {
    eventId,
    statistics: d.statistics,
    marketing: d.marketing,
    version: cfg.version,
    ...(fbp && /^fb\.\d\.\d{10,16}\.\d{1,30}$/.test(fbp) ? { fbp } : {}),
    ...(fbc && /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,500}$/.test(fbc) ? { fbc } : {}),
    ...(pageUrl ? { url: pageUrl.slice(0, 2000) } : {}),
  };
}

/** Nur lesen (eingebettetes Formular: den Banner zeigt die umgebende Seite) */
export function passiveTracking(cfg: PublicTrackingConfig): Pick<Tracking, 'decision' | 'submission'> {
  return { decision: () => readDecision(cfg), submission: (eventId, pageUrl) => submissionOf(cfg, readDecision(cfg), eventId, pageUrl) };
}
