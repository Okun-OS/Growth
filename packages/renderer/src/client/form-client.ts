/**
 * Browser-Skript des OKUN-Webformulars – live und als Builder-Vorschau. Wird serverseitig mit esbuild
 * gebündelt und nutzt dieselbe Ablauflogik wie der Server (@okun/shared/forms).
 * Sicherheit: keine Fremdbibliotheken, kein innerHTML – alle Inhalte über textContent/setAttribute;
 * Links nur mit https; Vorschau-Nachrichten nur vom eigenen Ursprung.
 */
import { contactStepIndex, nextTransition, resolveEnding, stepAnswerErrors, type FormAnswers, type FormDefinition, type FormEndKey, type FormQuestion, type FormStep } from '@okun/shared/forms';
import type { PublicTrackingConfig } from '@okun/shared/tracking';
import { initTracking, newEventId, passiveTracking } from './consent';

interface Config {
  /** Tracking des Unternehmens (Einwilligungsbanner, Pixel, Google-Tag); null = keins */
  tracking?: PublicTrackingConfig | null;
  mode: 'live' | 'preview';
  formId: string;
  definition: FormDefinition;
  renderToken?: string;
  company?: string;
  submitUrl?: string;
  eventUrl?: string;
  assetBase: string;
  testToken?: string | null;
}

interface EndingView {
  key: FormEndKey;
  title: string;
  text: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
}

const PRIVACY = '__privacy';

const root = document.getElementById('okun-form');
const cfgEl = document.getElementById('okun-form-config');
if (root && cfgEl?.textContent) start(JSON.parse(cfgEl.textContent) as Config, root);

function start(cfg: Config, root: HTMLElement) {
  let def = cfg.definition;
  let index = firstIndex(def);
  let history: number[] = [];
  let answers: FormAnswers = {};
  const consent = { privacy: false, whatsapp: false, ads: false };
  let honeypot = '';
  let phase: 'step' | 'sending' | 'done' | 'failed' = 'step';
  let ending: EndingView | null = null;
  let previewNote: string | null = null;
  let failure: { message: string; reload: boolean } | null = null;
  let errors: Record<string, string> = {};
  let started = false;
  const live = cfg.mode === 'live';
  const session = sessionId(cfg.formId);
  const params = new URLSearchParams(location.search);
  const pick = (k: string) => {
    const v = params.get(k);
    return v ? v.slice(0, 200) : undefined;
  };
  const utm = { utm_source: pick('utm_source'), utm_medium: pick('utm_medium'), utm_campaign: pick('utm_campaign'), utm_content: pick('utm_content'), utm_term: pick('utm_term') };
  const clickIds = { fbclid: params.get('fbclid')?.slice(0, 500) || undefined, gclid: params.get('gclid')?.slice(0, 500) || undefined, wbraid: params.get('wbraid')?.slice(0, 500) || undefined, gbraid: params.get('gbraid')?.slice(0, 500) || undefined };
  const adRef = pick('oa');
  const pg = params.get('pg');
  const pageRef = pg && /^[0-9a-f-]{36}$/i.test(pg) ? pg : undefined;
  const device = deviceClass();
  // Eingebettet (Landingpage): Banner und Ereignis übernimmt die Seite; eigenständig: Banner hier
  const embedded = document.documentElement.dataset.embed === '1';
  const ownTracking = live && cfg.tracking && !embedded ? initTracking(cfg.tracking, { banner: true }) : null;
  const tracking = ownTracking ?? (live && cfg.tracking && embedded ? passiveTracking(cfg.tracking) : null);
  const pageUrl = () => {
    if (!embedded) return location.href;
    try {
      return document.referrer && new URL(document.referrer).origin === location.origin ? document.referrer : undefined;
    } catch {
      return undefined;
    }
  };

  applyDesign(def, cfg.assetBase);
  render(false);
  if (live) {
    track('page_view');
    track('step_view', def.steps[index]?.id);
    watchHeight(cfg.formId);
  } else {
    window.addEventListener('message', onPreviewMessage);
    postPreviewState();
  }

  // ------------------------------------------------------------------ Ereignisse & Versand

  function track(type: 'page_view' | 'form_start' | 'step_view' | 'form_error', stepKey?: string) {
    if (!live || !cfg.eventUrl) return;
    const entry =
      type === 'page_view'
        ? { utmSource: utm.utm_source, fbclid: Boolean(clickIds.fbclid) || undefined, gclid: Boolean(clickIds.gclid || clickIds.wbraid || clickIds.gbraid) || undefined, adRef: adRef && /^[0-9a-f-]{36}$/i.test(adRef) ? adRef : undefined }
        : {};
    const body = JSON.stringify({ sessionId: session, type, stepKey, device, testToken: cfg.testToken ?? undefined, ...entry, pageRef });
    fetch(cfg.eventUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true, credentials: 'omit' }).catch(() => undefined);
  }

  async function submit() {
    phase = 'sending';
    render(false);
    // Gemeinsame Ereignis-ID für Pixel und Conversions API (Meta zählt die Anfrage einmal)
    const eventId = newEventId();
    const trackingInfo = tracking?.submission(eventId, pageUrl());
    try {
      const res = await fetch(cfg.submitUrl!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({ renderToken: cfg.renderToken, sessionId: session, answers, consent, utm: compact(utm), clickIds: compact(clickIds), adRef, pageRef, hp: honeypot || undefined, testToken: cfg.testToken ?? undefined, device, ...(trackingInfo ? { tracking: trackingInfo } : {}) }),
      });
      const data = (await res.json().catch(() => null)) as { ending?: EndingView; test?: boolean; duplicate?: boolean; error?: { code: string; message: string; details?: { fields?: Record<string, string> } } } | null;
      if (res.ok && data?.ending) {
        ending = data.ending;
        phase = 'done';
        render(true);
        // Nur echte, neue Anfragen zählen als Conversion (keine Test- oder Doppeleinreichungen)
        if (trackingInfo && !data.test && !data.duplicate) {
          if (embedded) window.parent.postMessage({ type: 'okun-form:lead', formId: cfg.formId, eventId }, location.origin);
          else ownTracking?.lead(eventId);
        }
        return;
      }
      const fields = data?.error?.details?.fields;
      if (res.status === 422 && fields && Object.keys(fields).length) {
        errors = fields;
        const target = def.steps.findIndex((s) => s.questions.some((q) => fields[q.id]));
        if (target >= 0 && target !== index) {
          const pos = history.indexOf(target);
          history = pos >= 0 ? history.slice(0, pos) : history;
          index = target;
        }
        phase = 'step';
        render(true);
        return;
      }
      phase = 'failed';
      failure =
        res.status === 412
          ? { message: 'Das Formular ist abgelaufen. Bitte lade die Seite neu – deine Angaben musst du dann erneut eingeben.', reload: true }
          : res.status === 429
            ? { message: 'Zu viele Versuche in kurzer Zeit. Bitte warte einen Moment und versuche es dann erneut.', reload: false }
            : { message: data?.error?.message ?? 'Das Absenden hat nicht geklappt. Bitte versuche es erneut.', reload: false };
      render(true);
    } catch {
      phase = 'failed';
      failure = { message: 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.', reload: false };
      render(true);
    }
  }

  // ------------------------------------------------------------------ Navigation

  function next() {
    const step = def.steps[index];
    if (!step) return;
    const errs = stepAnswerErrors(step, answers);
    if (index === contactStepIndex(def) && !consent.privacy) errs[PRIVACY] = 'Bitte bestätige die Datenschutzhinweise.';
    errors = errs;
    if (Object.keys(errs).length) {
      render(false);
      focusFirstError();
      track('form_error', step.id);
      return;
    }
    if (!started) {
      started = true;
      track('form_start');
    }
    const t = nextTransition(def, index, answers);
    if (t.kind === 'step') {
      history.push(index);
      index = t.index;
      render(true);
      track('step_view', def.steps[index]!.id);
      postPreviewState();
      return;
    }
    const contactIdx = contactStepIndex(def);
    const contactDone = contactIdx >= 0 && (contactIdx === index || history.includes(contactIdx));
    if (!live) {
      // Vorschau: Ergebnis lokal mit vollständiger Definition (inkl. Punkte) berechnen – nichts wird gesendet
      const visited = [...history, index];
      const r = resolveEnding(def, answers, t.endKey, visited);
      ending = { key: r.ending.key, title: r.ending.title, text: r.ending.text, ctaLabel: r.ending.ctaLabel ?? null, ctaUrl: r.ending.ctaUrl ?? null };
      previewNote = [
        contactDone ? 'Vorschau: Es wurde nichts gesendet.' : 'Vorschau: Das Formular endet vor den Kontaktdaten – es entstünde kein Lead.',
        r.score ? `Score ${r.score.points} Punkte (qualifiziert ab ${r.score.threshold}).` : 'Kein Scoring aktiv.',
        `Endseite: ${r.ending.title}.`,
      ].join(' ');
      phase = 'done';
      render(true);
      postPreviewState();
      return;
    }
    if (!contactDone) {
      // Ausschluss vor den Kontaktdaten (Regel): kein Versand, alternative Endseite
      const e = def.endings.find((x) => x.key === (t.endKey ?? 'default')) ?? def.endings.find((x) => x.key === 'default') ?? def.endings[0];
      ending = { key: e?.key ?? 'default', title: e?.title ?? 'Vielen Dank!', text: e?.text ?? '', ctaLabel: e?.ctaLabel ?? null, ctaUrl: e?.ctaUrl ?? null };
      phase = 'done';
      render(true);
      return;
    }
    void submit();
  }

  function back() {
    const prev = history.pop();
    if (prev === undefined) return;
    index = prev;
    errors = {};
    render(true);
    postPreviewState();
  }

  // ------------------------------------------------------------------ Vorschau (Builder)

  function onPreviewMessage(ev: MessageEvent) {
    if (ev.origin !== location.origin || ev.source !== window.parent) return;
    handlePreview(ev.data as { type?: string; definition?: FormDefinition; stepId?: string });
  }

  function handlePreview(msg: { type?: string; definition?: FormDefinition; stepId?: string }) {
    if (msg?.type === 'okun-form:preview-update' && msg.definition) {
      def = msg.definition;
      if (index >= def.steps.length || def.steps[index]?.kind === 'end') index = firstIndex(def);
      history = history.filter((h) => h < def.steps.length && h < index);
      applyDesign(def, cfg.assetBase);
      if (phase !== 'done') render(false);
    } else if (msg?.type === 'okun-form:preview-goto' && msg.stepId) {
      const i = def.steps.findIndex((s) => s.id === msg.stepId);
      if (i < 0) return;
      phase = 'step';
      ending = null;
      previewNote = null;
      errors = {};
      history = [];
      index = def.steps[i]!.kind === 'end' ? firstIndex(def) : i;
      if (def.steps[i]!.kind === 'end') {
        const e = def.endings.find((x) => x.key === 'default') ?? def.endings[0];
        ending = e ? { key: e.key, title: e.title, text: e.text, ctaLabel: e.ctaLabel ?? null, ctaUrl: e.ctaUrl ?? null } : null;
        previewNote = 'Vorschau der Standard-Endseite.';
        phase = 'done';
      }
      render(false);
    } else if (msg?.type === 'okun-form:preview-reset') {
      answers = {};
      consent.privacy = false;
      consent.whatsapp = false;
      consent.ads = false;
      phase = 'step';
      ending = null;
      previewNote = null;
      errors = {};
      history = [];
      index = firstIndex(def);
      render(false);
    }
    postPreviewState();
  }

  function postPreviewState() {
    if (live || window.parent === window) return;
    window.parent.postMessage({ type: 'okun-form:preview-state', stepId: def.steps[index]?.id ?? null, done: phase === 'done', endingKey: ending?.key ?? null, answers }, location.origin);
  }

  // ------------------------------------------------------------------ Darstellung

  function render(moveFocus: boolean) {
    const frag = document.createDocumentFragment();
    const card = el('main', { class: 'card' });
    frag.append(card);
    card.append(header());
    if (cfg.testToken && live) card.append(el('p', { class: 'banner', role: 'note' }, 'Testmodus: Diese Einreichung wird als Testlead gespeichert und nie abgerechnet.'));
    if (phase === 'done' && ending) card.append(endingView(ending));
    else if (phase === 'failed' && failure) card.append(failureView(failure));
    else card.append(stepView(def.steps[index]!));
    card.append(footer());
    root!.replaceChildren(frag);
    if (moveFocus) (root!.querySelector('[data-focus]') as HTMLElement | null)?.focus();
  }

  function header() {
    const h = el('header', { class: 'head' });
    if (def.design.logoAssetId) h.append(el('img', { class: 'logo', src: cfg.assetBase + def.design.logoAssetId, alt: cfg.company || 'Logo' }));
    const steps = def.steps.filter((s) => s.kind !== 'end');
    const pos = phase === 'done' ? steps.length : Math.max(0, steps.indexOf(def.steps[index]!));
    if (steps.length > 1) {
      const bar = el('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(steps.length), 'aria-valuenow': String(Math.min(pos + 1, steps.length)), 'aria-label': 'Fortschritt' });
      steps.forEach((_, i) => bar.append(el('span', { class: i <= pos ? 'dot dot--on' : 'dot' })));
      h.append(bar);
      if (phase !== 'done') h.append(el('p', { class: 'step-count' }, `Schritt ${pos + 1} von ${steps.length}`));
    }
    return h;
  }

  function stepView(step: FormStep) {
    const form = el('form', { class: step.kind === 'intro' ? 'step step--intro' : 'step', novalidate: '' }) as HTMLFormElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (phase === 'step') next();
    });
    if (step.imageAssetId) form.append(el('img', { class: 'hero', src: cfg.assetBase + step.imageAssetId, alt: '' }));
    form.append(el(step.kind === 'intro' ? 'h1' : 'h2', { class: 'title', tabindex: '-1', 'data-focus': '' }, step.title || ' '));
    if (step.description) form.append(el('p', { class: 'desc' }, step.description));
    const errList = Object.keys(errors).filter((k) => k === PRIVACY || step.questions.some((q) => q.id === k));
    if (errList.length) form.append(el('p', { class: 'err-summary', role: 'alert' }, errList.length === 1 ? 'Bitte prüfe die markierte Angabe.' : `Bitte prüfe die ${errList.length} markierten Angaben.`));
    for (const q of step.questions) form.append(questionView(q));
    if (index === contactStepIndex(def)) {
      form.append(consentView());
      // Honeypot: für Menschen unsichtbar, nicht fokussierbar
      const hp = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', class: 'hp', value: honeypot }) as HTMLInputElement;
      hp.addEventListener('input', () => (honeypot = hp.value));
      form.append(hp);
    }
    const nav = el('div', { class: 'nav' });
    if (history.length) {
      const b = el('button', { type: 'button', class: 'btn btn--ghost' }, '← Zurück');
      b.addEventListener('click', back);
      nav.append(b);
    }
    const t = nextTransition(def, index, answers);
    const contactIdx = contactStepIndex(def);
    const submits = t.kind === 'end' && contactIdx >= 0 && (contactIdx === index || history.includes(contactIdx));
    const label = step.ctaLabel?.trim() || (step.kind === 'intro' ? 'Los geht’s' : submits ? 'Absenden' : 'Weiter');
    const primary = el('button', { type: 'submit', class: 'btn btn--primary' }, phase === 'sending' ? 'Wird gesendet …' : step.kind === 'intro' ? label : `${label} →`);
    if (phase === 'sending') primary.setAttribute('disabled', '');
    nav.append(primary);
    form.append(nav);
    return form;
  }

  function questionView(q: FormQuestion) {
    const id = `q_${q.id}`;
    const err = errors[q.id];
    const errId = `${id}_err`;
    const reqMark = () => (q.required ? el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : document.createTextNode(''));
    if (q.type === 'single_choice' || q.type === 'multi_choice') {
      const fs = el('fieldset', { class: err ? 'q q--invalid' : 'q', ...(err ? { 'aria-describedby': errId } : {}) });
      const legend = el('legend', { class: 'q__label' }, q.label);
      legend.append(reqMark());
      fs.append(legend);
      if (q.description) fs.append(el('p', { class: 'q__desc' }, q.description));
      const opts = el('div', { class: 'opts' });
      const current = answers[q.id];
      const sel = Array.isArray(current) ? current : current ? [current] : [];
      q.options.forEach((o, i) => {
        const input = el('input', { type: q.type === 'single_choice' ? 'radio' : 'checkbox', name: id, value: o.id, id: `${id}_${i}`, ...(q.required && q.type === 'single_choice' ? { required: '' } : {}) }) as HTMLInputElement;
        input.checked = sel.includes(o.id);
        if (i === 0 && err) input.setAttribute('data-invalid', '');
        input.addEventListener('change', () => {
          if (q.type === 'single_choice') answers[q.id] = o.id;
          else {
            const cur = new Set(Array.isArray(answers[q.id]) ? (answers[q.id] as string[]) : []);
            if (input.checked) cur.add(o.id);
            else cur.delete(o.id);
            answers[q.id] = q.options.filter((x) => cur.has(x.id)).map((x) => x.id);
          }
          if (errors[q.id]) {
            delete errors[q.id];
            fs.classList.remove('q--invalid');
            fs.querySelector('.err')?.remove();
            refreshErrorSummary();
          }
          refreshNav();
          postPreviewState();
        });
        const label = el('label', { class: 'opt', for: `${id}_${i}` });
        if (o.imageAssetId) label.append(el('img', { class: 'opt__img', src: cfg.assetBase + o.imageAssetId, alt: '' }));
        label.append(el('span', { class: 'opt__box', 'aria-hidden': 'true' }), el('span', { class: 'opt__text' }, o.label));
        opts.append(input, label);
      });
      fs.append(opts);
      if (err) fs.append(el('p', { class: 'err', id: errId }, err));
      return fs;
    }
    const wrap = el('div', { class: err ? 'q q--invalid' : 'q' });
    const label = el('label', { class: 'q__label', for: id }, q.label);
    label.append(reqMark());
    wrap.append(label);
    if (q.description) wrap.append(el('p', { class: 'q__desc', id: `${id}_desc` }, q.description));
    const attrs: Record<string, string> = { id, name: q.key, class: 'field' };
    if (q.required) attrs['aria-required'] = 'true';
    if (err) {
      attrs['aria-invalid'] = 'true';
      attrs['aria-describedby'] = errId;
      attrs['data-invalid'] = '';
    }
    let input: HTMLInputElement | HTMLTextAreaElement;
    if (q.type === 'long_text') input = el('textarea', { ...attrs, rows: '4', maxlength: '2000' }) as HTMLTextAreaElement;
    else {
      const t = q.type === 'contact' ? CONTACT_INPUT[q.contactField ?? 'full_name'] : q.type === 'number' ? { type: 'text', inputmode: 'decimal' } : q.type === 'date' ? { type: 'date' } : { type: 'text' };
      input = el('input', { ...attrs, maxlength: q.type === 'short_text' ? '300' : '254', ...t }) as HTMLInputElement;
    }
    input.value = typeof answers[q.id] === 'string' ? (answers[q.id] as string) : '';
    input.addEventListener('input', () => {
      answers[q.id] = input.value;
      if (errors[q.id]) {
        delete errors[q.id];
        wrap.classList.remove('q--invalid');
        input.removeAttribute('aria-invalid');
        wrap.querySelector('.err')?.remove();
        refreshErrorSummary();
      }
    });
    input.addEventListener('blur', () => postPreviewState());
    wrap.append(input);
    if (err) wrap.append(el('p', { class: 'err', id: errId }, err));
    return wrap;
  }

  function consentView() {
    const box = el('div', { class: 'consent' });
    const err = errors[PRIVACY];
    const p = el('input', { type: 'checkbox', id: 'consent_privacy', class: 'check', ...(err ? { 'aria-invalid': 'true', 'aria-describedby': 'consent_err', 'data-invalid': '' } : {}) }) as HTMLInputElement;
    p.checked = consent.privacy;
    p.addEventListener('change', () => {
      consent.privacy = p.checked;
      if (errors[PRIVACY]) {
        delete errors[PRIVACY];
        box.querySelector('.err')?.remove();
        p.removeAttribute('aria-invalid');
        refreshErrorSummary();
      }
    });
    const pl = el('label', { for: 'consent_privacy', class: 'consent__label' }, `${def.settings.consentText} `);
    const href = safeUrl(def.settings.privacyUrl);
    if (href) pl.append(el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Datenschutzhinweise'));
    box.append(el('div', { class: 'consent__row' }, p, pl));
    if (err) box.append(el('p', { class: 'err', id: 'consent_err' }, err));
    if (def.settings.whatsappOptInEnabled && def.settings.whatsappOptInText.trim()) {
      const w = el('input', { type: 'checkbox', id: 'consent_whatsapp', class: 'check' }) as HTMLInputElement;
      w.checked = consent.whatsapp;
      w.addEventListener('change', () => (consent.whatsapp = w.checked));
      box.append(el('div', { class: 'consent__row' }, w, el('label', { for: 'consent_whatsapp', class: 'consent__label' }, `${def.settings.whatsappOptInText} (freiwillig)`)));
    }
    // Werbe-Einwilligung: freiwillig, nicht vorausgewählt, keine Voraussetzung für die Anfrage
    if (def.settings.adConsentEnabled && def.settings.adConsentText?.trim()) {
      const a = el('input', { type: 'checkbox', id: 'consent_ads', class: 'check' }) as HTMLInputElement;
      a.checked = consent.ads;
      a.addEventListener('change', () => (consent.ads = a.checked));
      box.append(el('div', { class: 'consent__row' }, a, el('label', { for: 'consent_ads', class: 'consent__label' }, `${def.settings.adConsentText} (freiwillig)`)));
    }
    return box;
  }

  function endingView(e: EndingView) {
    const s = el('section', { class: 'step step--end', 'aria-live': 'polite' });
    s.append(el('div', { class: 'check-badge', 'aria-hidden': 'true' }, '✓'));
    s.append(el('h2', { class: 'title', tabindex: '-1', 'data-focus': '' }, e.title));
    if (e.text) s.append(el('p', { class: 'desc' }, e.text));
    const href = safeUrl(e.ctaUrl);
    if (href && e.ctaLabel) s.append(el('a', { class: 'btn btn--primary', href, target: live ? '_top' : '_blank', rel: 'noopener noreferrer' }, e.ctaLabel));
    if (previewNote) s.append(el('p', { class: 'banner' }, previewNote));
    if (!live) {
      const again = el('button', { type: 'button', class: 'btn btn--ghost' }, 'Vorschau neu starten');
      again.addEventListener('click', () => handlePreview({ type: 'okun-form:preview-reset' }));
      s.append(again);
    }
    return s;
  }

  function failureView(f: { message: string; reload: boolean }) {
    const s = el('section', { class: 'step', role: 'alert' });
    s.append(el('h2', { class: 'title', tabindex: '-1', 'data-focus': '' }, 'Das hat nicht geklappt'));
    s.append(el('p', { class: 'desc' }, f.message));
    const b = el('button', { type: 'button', class: 'btn btn--primary' }, f.reload ? 'Seite neu laden' : 'Erneut versuchen');
    b.addEventListener('click', () => {
      if (f.reload) location.reload();
      else void submit();
    });
    s.append(b);
    return s;
  }

  function footer() {
    const f = el('footer', { class: 'foot' });
    if (cfg.company) f.append(el('span', {}, cfg.company));
    const href = safeUrl(def.settings.privacyUrl);
    if (href) f.append(el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Datenschutz'));
    return f;
  }

  function refreshNav() {
    // Beschriftung „Weiter“/„Absenden“ hängt von Antworten (Regeln) ab
    const btn = root!.querySelector('.nav .btn--primary');
    const step = def.steps[index];
    if (!btn || !step || step.ctaLabel?.trim() || step.kind === 'intro') return;
    const t = nextTransition(def, index, answers);
    const contactIdx = contactStepIndex(def);
    const submits = t.kind === 'end' && contactIdx >= 0 && (contactIdx === index || history.includes(contactIdx));
    btn.textContent = `${submits ? 'Absenden' : 'Weiter'} →`;
  }

  /** Nach dem Korrigieren einer Angabe: Zusammenfassung aktualisieren oder entfernen. */
  function refreshErrorSummary() {
    const step = def.steps[index];
    const summary = root!.querySelector('.err-summary');
    if (!step || !summary) return;
    const open = Object.keys(errors).filter((k) => k === PRIVACY || step.questions.some((q) => q.id === k)).length;
    if (!open) summary.remove();
    else summary.textContent = open === 1 ? 'Bitte prüfe die markierte Angabe.' : `Bitte prüfe die ${open} markierten Angaben.`;
  }

  function focusFirstError() {
    (root!.querySelector('[data-invalid]') as HTMLElement | null)?.focus();
  }
}

// ------------------------------------------------------------------ Hilfsfunktionen

const CONTACT_INPUT: Record<string, Record<string, string>> = {
  first_name: { type: 'text', autocomplete: 'given-name' },
  last_name: { type: 'text', autocomplete: 'family-name' },
  full_name: { type: 'text', autocomplete: 'name' },
  email: { type: 'email', autocomplete: 'email', inputmode: 'email', spellcheck: 'false' },
  phone: { type: 'tel', autocomplete: 'tel', inputmode: 'tel' },
  company: { type: 'text', autocomplete: 'organization' },
  job_title: { type: 'text', autocomplete: 'organization-title' },
  city: { type: 'text', autocomplete: 'address-level2' },
  zip: { type: 'text', autocomplete: 'postal-code', inputmode: 'numeric' },
};

function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

function firstIndex(def: FormDefinition) {
  const i = def.steps.findIndex((s) => s.kind !== 'end');
  return i < 0 ? 0 : i;
}

function safeUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function compact<T extends Record<string, string | undefined>>(o: T) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>;
}

function sessionId(formId: string) {
  const key = `okun-form-session:${formId}`;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  } catch {
    /* Speicher gesperrt – neue Sitzung */
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = `s_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  try {
    sessionStorage.setItem(key, id);
  } catch {
    /* ohne Speicher */
  }
  return id;
}

function deviceClass(): 'mobile' | 'tablet' | 'desktop' {
  const w = Math.min(window.screen?.width || window.innerWidth, window.innerWidth || 9999);
  return w < 768 ? 'mobile' : w < 1100 ? 'tablet' : 'desktop';
}

function applyDesign(def: FormDefinition, assetBase: string) {
  const s = document.documentElement.style;
  const primary = /^#[0-9a-fA-F]{6}$/.test(def.design.primaryColor) ? def.design.primaryColor : '#FF7900';
  s.setProperty('--primary', primary);
  s.setProperty('--on-primary', contrastText(primary));
  document.documentElement.dataset.theme = def.design.theme === 'dark' ? 'dark' : 'light';
  if (def.design.backgroundAssetId && /^[0-9a-f-]{36}$/i.test(def.design.backgroundAssetId)) document.body.style.backgroundImage = `linear-gradient(rgba(0,0,0,.35), rgba(0,0,0,.35)), url("${assetBase}${def.design.backgroundAssetId}")`;
  else document.body.style.backgroundImage = '';
}

function contrastText(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  // Höherer Kontrast gewinnt (WCAG): Schnittpunkt bei relativer Leuchtdichte ≈ 0,179
  return lum > 0.179 ? '#111114' : '#FFFFFF';
}

function watchHeight(formId: string) {
  if (window.parent === window || typeof ResizeObserver === 'undefined') return;
  let last = 0;
  new ResizeObserver(() => {
    // Inhaltshöhe messen (scrollHeight wäre nie kleiner als die aktuelle iframe-Höhe)
    const h = Math.ceil(document.body.getBoundingClientRect().height);
    if (h === last) return;
    last = h;
    window.parent.postMessage({ type: 'okun-form:height', formId, height: h }, '*');
  }).observe(document.body);
}
