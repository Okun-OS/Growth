/**
 * Integrationscenter – lesende Endpunkte für Übersicht mit Zustand je Verbindung, Synchronisierungsläufe,
 * Feldzuordnung und Einstellungen (I01–I40). Schreibend ausschließlich über /api/actions.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant, type Tx } from '@okun/db';
import { createHash, randomBytes } from 'node:crypto';
import { AppError, fieldMappingView, integrationCenterOverview, integrationSettingsFor, isAppError, LIVE_PROVIDERS, listSyncRuns, readOauthState, runAction, trackingView, customerListsView, type CoreDeps, type LiveProvider } from '@okun/core';
import { roleHas, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

export async function registerIntegrationRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/integrations/center', async (req) => scoped(deps, req, 'integration:read', (tx) => integrationCenterOverview(deps, tx)));
  app.get('/api/integrations/sync-runs', async (req) => {
    const q = z.object({ connectionId: z.uuid().optional() }).parse(req.query);
    return scoped(deps, req, 'integration:read', (tx) => listSyncRuns(tx, q.connectionId ?? null));
  });
  app.get('/api/integrations/settings', async (req) => scoped(deps, req, 'integration:read', (tx) => integrationSettingsFor(tx)));
  // Tracking auf OKUN-Seiten (Meta-Pixel/Conversions API, Google-Tag) – ohne Schlüssel
  app.get('/api/tracking/settings', async (req) => scoped(deps, req, 'integration:read', (tx) => trackingView(tx)));
  // Kundenlisten (nur Leads mit Werbe-Einwilligung) – ohne Hashes
  app.get('/api/customer-lists', async (req) => scoped(deps, req, 'integration:read', (tx) => customerListsView(tx)));
  /**
   * Rückleitung nach der Anmeldung beim Anbieter (OAuth). Als Browser-Navigation ohne CSRF-Header – geschützt durch den
   * signierten, befristeten state, der an Unternehmen und Person der angemeldeten Sitzung gebunden ist. Der Code wird
   * sofort über das Aktionsregister eingelöst und nie protokolliert.
   */
  app.get<{ Params: { provider: string } }>('/api/integrations/:provider/callback', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const provider = LIVE_PROVIDERS.includes(req.params.provider as LiveProvider) ? (req.params.provider as LiveProvider) : null;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const back = (result: 'ok' | 'failed' | 'cancelled', reason?: string) => {
      const u = new URL('/settings/integrations', deps.config.APP_BASE_URL);
      if (provider) u.searchParams.set('provider', provider);
      u.searchParams.set('connect', result);
      if (reason) u.searchParams.set('reason', reason);
      return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').redirect(u.toString(), 303);
    };
    if (!provider) return back('failed', 'provider');
    const state = typeof q.state === 'string' ? readOauthState(deps, q.state) : null;
    if (!state || state.provider !== provider) return back('failed', 'state');
    const auth = req.auth;
    if (!auth || !auth.role || auth.tenantId !== state.tenantId || auth.session.userId !== state.userId) return back('failed', 'session');
    if (typeof q.error === 'string' || typeof q.error_reason === 'string') return back('cancelled');
    const code = typeof q.code === 'string' && q.code.length <= 4000 ? q.code : null;
    if (!code) return back('failed', 'code');
    try {
      const r = await runAction<{ ok: boolean; reason?: string }>(deps, deps.registry, {
        tenantId: auth.tenantId,
        actor: { type: 'user', userId: auth.session.userId, role: auth.role },
        name: 'integration.completeLiveConnect',
        input: { provider, code },
        // Doppelter Aufruf derselben Rückleitung (Neuladen) löst den Code nicht zweimal ein
        idempotencyKey: `oauth:${createHash('sha256').update(code).digest('hex').slice(0, 40)}`,
        requestId: req.id,
      });
      return r.data.ok ? back('ok') : back('failed', r.data.reason ?? 'external');
    } catch (err) {
      req.log.warn({ code: isAppError(err) ? err.code : (err as { code?: string }).code, provider }, 'Live-Verbindung konnte nicht abgeschlossen werden');
      return back('failed', isAppError(err) ? err.code : 'external');
    }
  });

  /**
   * WhatsApp Embedded Signup: eigene Anmeldeseite mit Metas JavaScript-SDK. Die strenge CSP der Web-App bleibt
   * unverändert – nur diese Seite lädt connect.facebook.net und öffnet das Meta-Fenster. Signierter Status wie bei OAuth.
   */
  const whatsappBack = (reply: import('fastify').FastifyReply, result: 'ok' | 'failed', reason?: string) => {
    const u = new URL('/settings/integrations', deps.config.APP_BASE_URL);
    u.searchParams.set('provider', 'whatsapp');
    u.searchParams.set('connect', result);
    if (reason) u.searchParams.set('reason', reason);
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').redirect(u.toString(), 303);
  };
  app.get('/api/integrations/whatsapp/signup', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const state = typeof q.state === 'string' && q.state.length <= 2000 ? q.state : '';
    const st = state ? readOauthState(deps, state) : null;
    if (!st || st.provider !== 'whatsapp') return whatsappBack(reply, 'failed', 'state');
    const auth = req.auth;
    if (!auth || !auth.role || auth.tenantId !== st.tenantId || auth.session.userId !== st.userId) return whatsappBack(reply, 'failed', 'session');
    const appId = deps.config.META_APP_ID;
    const configId = deps.config.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID;
    if (!deps.external.whatsappSignup || !appId || !configId || !deps.config.META_GRAPH_VERSION) return whatsappBack(reply, 'failed', 'not_configured');
    const nonce = randomBytes(16).toString('base64');
    return reply
      .header('content-security-policy', whatsappSignupCsp(nonce))
      // Das Meta-Fenster meldet sich über window.opener zurück – das braucht diese Lockerung nur auf dieser Seite
      .header('cross-origin-opener-policy', 'same-origin-allow-popups')
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .type('text/html; charset=utf-8')
      .send(renderWhatsAppSignupPage({ nonce, appId, configId, version: deps.config.META_GRAPH_VERSION, state }));
  });
  app.post('/api/integrations/whatsapp/signup', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const auth = requireTenant(req);
    const body = z
      .object({ code: z.string().min(10).max(4000), state: z.string().min(10).max(2000), wabaId: z.string().regex(/^\d{3,30}$/).nullable().optional(), phoneNumberId: z.string().regex(/^\d{3,30}$/).nullable().optional() })
      .parse(req.body);
    const r = await runAction<{ ok: boolean; reason?: string; message?: string }>(deps, deps.registry, {
      tenantId: auth.tenantId,
      actor: { type: 'user', userId: auth.userId, role: auth.role },
      name: 'integration.completeWhatsAppSignup',
      input: body,
      // Doppelte Übermittlung desselben Codes löst ihn nicht zweimal ein
      idempotencyKey: `wa-signup:${createHash('sha256').update(body.code).digest('hex').slice(0, 40)}`,
      requestId: req.id,
    });
    const target = new URLSearchParams({ provider: 'whatsapp', connect: r.data.ok ? 'ok' : 'failed', ...(r.data.ok ? {} : { reason: r.data.reason ?? 'external' }) });
    return { ok: r.data.ok, message: r.data.ok ? r.summary : (r.data.message ?? r.summary), redirect: `/settings/integrations?${target.toString()}` };
  });

  app.get<{ Params: { id: string } }>('/api/integrations/:id/field-mapping', async (req) => {
    const id = z.uuid().parse(req.params.id);
    return scoped(deps, req, 'integration:read', (tx) => fieldMappingView(tx, id));
  });
}

/** CSP der WhatsApp-Anmeldeseite: eigenes Inline-Skript per Nonce, Meta-SDK und Meta-Fenster – sonst nichts */
export function whatsappSignupCsp(nonce: string) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://connect.facebook.net`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'self' https://*.facebook.com https://connect.facebook.net",
    'frame-src https://*.facebook.com',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Anmeldeseite für WhatsApp (Embedded Signup): Meta-Fenster öffnen, Code und Kennungen an OKUN übergeben */
export function renderWhatsAppSignupPage(o: { nonce: string; appId: string; configId: string; version: string; state: string }) {
  // JSON im Skript-Block: „<“ maskieren, damit kein </script> entstehen kann
  const config = JSON.stringify({ appId: o.appId, configId: o.configId, version: o.version, state: o.state }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>WhatsApp verbinden – OKUN Growth</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #080a0d; color: #f5f6f7; font: 16px/1.5 Inter, system-ui, -apple-system, Segoe UI, sans-serif; }
  main { width: min(520px, calc(100% - 32px)); padding: 28px; border-radius: 18px; background: #121418; border: 1px solid #23262c; box-sizing: border-box; }
  h1 { margin: 0 0 8px; font-size: 22px; }
  p { margin: 0 0 14px; color: #b7bcc4; }
  ol { margin: 0 0 18px; padding-left: 20px; color: #b7bcc4; }
  button { width: 100%; min-height: 46px; border: 0; border-radius: 999px; background: #ff7900; color: #080a0d; font: 600 16px/1 inherit; cursor: pointer; }
  button[disabled] { opacity: .5; cursor: wait; }
  #status { min-height: 24px; margin: 14px 0 0; font-size: 14px; }
  #status[data-tone="error"] { color: #f87171; }
  #status[data-tone="warn"] { color: #fbbf24; }
  a { color: #ff9a40; }
  .small { font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>WhatsApp mit OKUN verbinden</h1>
  <p>Im Fenster von Meta meldest du dich an und wählst:</p>
  <ol>
    <li>dein Unternehmensportfolio,</li>
    <li>dein WhatsApp-Business-Konto (oder legst eines an),</li>
    <li>die Rufnummer für den KI-Setter.</li>
  </ol>
  <button id="start" type="button" disabled>Mit Meta anmelden</button>
  <p id="status" role="status" aria-live="polite">Anmeldung wird vorbereitet …</p>
  <p class="small">Die Rufnummer darf nicht gleichzeitig in der normalen WhatsApp-App genutzt werden. Kosten für Vorlagennachrichten berechnet Meta direkt über dein WhatsApp-Business-Konto. <a href="/settings/integrations">Abbrechen</a></p>
</main>
<script type="application/json" id="wa-config">${config}</script>
<script nonce="${esc(o.nonce)}">
(function () {
  var cfg = JSON.parse(document.getElementById('wa-config').textContent);
  var btn = document.getElementById('start');
  var out = document.getElementById('status');
  var session = { wabaId: null, phoneNumberId: null };
  function show(text, tone) { out.textContent = text; out.setAttribute('data-tone', tone || 'info'); }
  window.addEventListener('message', function (event) {
    var host;
    try { host = new URL(event.origin).hostname; } catch (e) { return; }
    if (host !== 'facebook.com' && host.slice(-13) !== '.facebook.com') return;
    var data = event.data;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { return; } }
    if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;
    if (data.event === 'CANCEL') show('Anmeldung abgebrochen' + (data.data && data.data.current_step ? ' (Schritt: ' + data.data.current_step + ')' : '') + '. Du kannst es erneut versuchen.', 'warn');
    else if (data.event === 'ERROR') show('Meta meldet einen Fehler: ' + ((data.data && data.data.error_message) || 'unbekannt'), 'error');
    else if (String(data.event).indexOf('FINISH') === 0 && data.data) {
      session.wabaId = data.data.waba_id || (data.data.messaging_account_ids && data.data.messaging_account_ids[0]) || null;
      session.phoneNumberId = data.data.phone_number_id || null;
    }
  });
  function finish(code) {
    btn.disabled = true;
    show('Verbinde WhatsApp …');
    // Die Sitzungsinfo (Konto, Rufnummer) kommt per Nachricht – kurz abwarten
    setTimeout(function () {
      fetch('/api/integrations/whatsapp/signup', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-okun-request': '1' },
        body: JSON.stringify({ code: code, state: cfg.state, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId })
      })
        .then(function (r) { return r.json().catch(function () { return {}; }); })
        .then(function (b) {
          if (b && b.redirect) { window.location.replace(b.redirect); return; }
          show((b && b.error && b.error.message) || 'Die Verbindung konnte nicht abgeschlossen werden.', 'error');
          btn.disabled = false;
        })
        .catch(function () { show('Keine Verbindung zu OKUN – bitte erneut versuchen.', 'error'); btn.disabled = false; });
    }, 600);
  }
  window.fbAsyncInit = function () {
    FB.init({ appId: cfg.appId, autoLogAppEvents: true, xfbml: false, version: cfg.version });
    btn.disabled = false;
    show('');
  };
  btn.addEventListener('click', function () {
    show('Meta-Fenster geöffnet …');
    FB.login(function (response) {
      if (response && response.authResponse && response.authResponse.code) finish(response.authResponse.code);
      else show('Anmeldung nicht abgeschlossen. Du kannst es erneut versuchen.', 'warn');
    }, { config_id: cfg.configId, response_type: 'code', override_default_response_type: true, extras: { setup: {} } });
  });
})();
</script>
<script async defer crossorigin="anonymous" src="https://connect.facebook.net/de_DE/sdk.js" nonce="${esc(o.nonce)}"></script>
</body>
</html>`;
}
