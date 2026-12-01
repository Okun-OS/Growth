/**
 * Lokaler Nachbau der Meta Graph API für Tests (keine echten Zugänge, keine Kosten, keine echten Daten).
 * Bildet nur die Endpunkte ab, die OKUN nutzt, prüft appsecret_proof und protokolliert jeden Aufruf.
 */
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_META = { appId: '1234567890', appSecret: 'test-app-geheimnis', version: 'v27.0', configId: '555000111' };
export const FAKE_SYSTEM_TOKEN = 'SYSTEM_USER_TOKEN_TEST';
export const FAKE_PAGE_TOKEN = 'PAGE_TOKEN_TEST';
/** Business-Token aus dem WhatsApp Embedded Signup (Code „wa-code-gueltig“) */
export const FAKE_WA_TOKEN = 'WA_BUSINESS_TOKEN_TEST';
export const FAKE_WABA = { id: '4400000001', phoneId: '1060000001', phoneDisplay: '+49 30 1234567' };
/** Zugriffsschlüssel der Conversions API (vom Kunden im Events Manager erzeugt – gehört nicht zur OKUN-App) */
export const FAKE_CAPI_TOKEN = 'CAPI_TOKEN_TEST_abcdefghijklmnop';

export interface FakeCall {
  method: string;
  path: string;
  params: Record<string, string>;
}

interface Obj {
  id: string;
  edge: string;
  name: string;
  status: string;
  params: Record<string, string>;
}

export interface FakeMetaGraph {
  url: string;
  calls: FakeCall[];
  objects: Map<string, Obj>;
  /** Empfangene Conversions-API-Anfragen (JSON) */
  capi: { pixelId: string; body: any }[];
  /** Kundenlisten: gehashte Einträge („email|phone“) je Custom Audience */
  audienceMembers: Map<string, Set<string>>;
  /** Nächsten Aufruf auf diesen Pfad mit Graph-Fehler beantworten */
  failNext(path: string, error: { code: number; message: string; status?: number; is_transient?: boolean }): void;
  /** Kontodaten überschreiben (z. B. Währung, Status) */
  account: { currency: string; account_status: number };
  adStatus: string;
  /** System-User und Business-Portfolio hinter dem Token (je Test eindeutig setzbar) */
  systemUserId: string;
  businessId: string;
  /** WhatsApp: App am WABA abonniert, Status der Rufnummer */
  readonly waSubscribed: boolean;
  waPhoneStatus: string;
  /** Retargeting: Nutzungsbedingungen für Custom Audiences akzeptiert, Größe/Status der Zielgruppen */
  customAudienceTos: boolean;
  audience: { lower: number; upper: number; deliveryCode: number };
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeMetaGraph(): Promise<FakeMetaGraph> {
  const calls: FakeCall[] = [];
  const objects = new Map<string, Obj>();
  const capi: { pixelId: string; body: any }[] = [];
  const audienceMembers = new Map<string, Set<string>>();
  const failures = new Map<string, { code: number; message: string; status?: number; is_transient?: boolean }>();
  let seq = 0;
  const state = { account: { currency: 'EUR', account_status: 1 }, adStatus: 'PENDING_REVIEW', systemUserId: 'su_100', businessId: '880000111', waSubscribed: false, waPhoneStatus: 'PENDING', customAudienceTos: true, audience: { lower: 1200, upper: 1400, deliveryCode: 200 } };
  const proof = (token: string) => createHmac('sha256', FAKE_META.appSecret).update(token).digest('hex');

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const params: Record<string, string> = Object.fromEntries(url.searchParams);
      if ((req.method === 'POST' || req.method === 'DELETE') && !String(req.headers['content-type'] ?? '').includes('json')) Object.assign(params, Object.fromEntries(new URLSearchParams(raw)));
      // /v27.0/<pfad> bzw. /v27.0/dialog/oauth
      const path = url.pathname.replace(/^\/v\d+\.\d+\/?/, '');
      calls.push({ method: req.method!, path, params });
      const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const graphError = (code: number, message: string, status = 400, extra: Record<string, unknown> = {}) => send(status, { error: { message, type: code === 190 ? 'OAuthException' : 'GraphMethodException', code, fbtrace_id: 'TEST', ...extra } });

      const fail = failures.get(path);
      if (fail) {
        failures.delete(path);
        return graphError(fail.code, fail.message, fail.status ?? 400, fail.is_transient ? { is_transient: true } : {});
      }
      // ---- Conversions API: JSON, Schlüssel des Kunden, ohne appsecret_proof
      if (req.method === 'POST' && /^\d{5,20}\/events$/.test(path)) {
        const body = raw ? JSON.parse(raw) : {};
        capi.push({ pixelId: path.split('/')[0]!, body });
        if (body.access_token !== FAKE_CAPI_TOKEN) return graphError(190, 'Invalid OAuth access token - Cannot parse access token');
        if (params.appsecret_proof || body.appsecret_proof) return graphError(100, 'Invalid appsecret_proof provided in the API argument');
        if (!Array.isArray(body.data) || !body.data.every((e: any) => e.event_name && e.event_time && e.action_source && e.user_data)) return graphError(100, 'Invalid parameter');
        return send(200, { events_received: body.data.length, messages: [], fbtrace_id: 'TRACE_TEST' });
      }
      if (params.access_token && !params.access_token.includes('|') && params.appsecret_proof !== proof(params.access_token)) {
        return graphError(100, 'Invalid appsecret_proof provided in the API argument');
      }
      const token = params.access_token ?? '';
      const userToken = token === FAKE_SYSTEM_TOKEN;
      const create = (edge: string, extra: Partial<Obj> = {}) => {
        const id = `${edge.split('/').pop()!.replace(/s$/, '')}_${++seq}`;
        objects.set(id, { id, edge, name: params.name ?? '', status: params.status ?? '', params: { ...params }, ...extra });
        return id;
      };
      const listEdge = (edge: string) => {
        let rows = [...objects.values()].filter((o) => o.edge === edge);
        if (params.filtering) {
          const f = JSON.parse(params.filtering) as { field: string; operator: string; value: string }[];
          for (const c of f) if (c.field === 'name' && c.operator === 'CONTAIN') rows = rows.filter((o) => o.name.includes(c.value));
        }
        return send(200, { data: rows.map((o) => ({ id: o.id, name: o.name })), paging: {} });
      };

      // ---- Anmeldung
      if (path === 'oauth/access_token') {
        if (params.client_id !== FAKE_META.appId || params.client_secret !== FAKE_META.appSecret) return graphError(1, 'Invalid client');
        if (params.code === 'abgelaufen') return graphError(100, 'This authorization code has expired.');
        if (params.code === 'wa-code-gueltig') return send(200, { access_token: FAKE_WA_TOKEN, token_type: 'bearer' });
        if (params.code !== 'gueltiger-code') return graphError(100, 'Invalid verification code format.');
        return send(200, { access_token: FAKE_SYSTEM_TOKEN, token_type: 'bearer' });
      }
      if (path === 'debug_token') {
        if (params.access_token !== `${FAKE_META.appId}|${FAKE_META.appSecret}`) return graphError(190, 'Invalid app token', 400);
        if (params.input_token === FAKE_WA_TOKEN) {
          return send(200, {
            data: {
              is_valid: true,
              type: 'SYSTEM_USER',
              user_id: 'su_wa_1',
              scopes: ['whatsapp_business_management', 'whatsapp_business_messaging', 'business_management'],
              granular_scopes: [
                { scope: 'whatsapp_business_management', target_ids: [FAKE_WABA.id] },
                { scope: 'whatsapp_business_messaging', target_ids: [FAKE_WABA.id] },
              ],
            },
          });
        }
        return send(200, { data: { is_valid: true, type: 'SYSTEM_USER', user_id: state.systemUserId, scopes: ['ads_management', 'ads_read', 'pages_show_list', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'leads_retrieval', 'business_management'] } });
      }
      if (!token) return graphError(104, 'An access token is required to request this resource.');
      if (token !== FAKE_SYSTEM_TOKEN && token !== FAKE_PAGE_TOKEN && token !== FAKE_WA_TOKEN) return graphError(190, 'Error validating access token: Session has expired', 400);

      // ---- WhatsApp Business (Embedded Signup)
      if (token === FAKE_WA_TOKEN) {
        if (req.method === 'GET' && path === FAKE_WABA.id) return send(200, { id: FAKE_WABA.id, name: 'Sommer Solar WhatsApp', currency: 'EUR', timezone_id: '123', account_review_status: 'APPROVED', business_verification_status: 'verified' });
        if (req.method === 'GET' && path === `${FAKE_WABA.id}/phone_numbers`) {
          return send(200, { data: [{ id: FAKE_WABA.phoneId, display_phone_number: FAKE_WABA.phoneDisplay, verified_name: 'Sommer Solar', quality_rating: 'GREEN', code_verification_status: 'VERIFIED', name_status: 'APPROVED', status: state.waPhoneStatus, platform_type: state.waPhoneStatus === 'CONNECTED' ? 'CLOUD_API' : 'NOT_APPLICABLE' }], paging: {} });
        }
        if (path === `${FAKE_WABA.id}/subscribed_apps` && req.method === 'POST') {
          state.waSubscribed = true;
          return send(200, { success: true });
        }
        if (path === `${FAKE_WABA.id}/subscribed_apps` && req.method === 'DELETE') {
          state.waSubscribed = false;
          return send(200, { success: true });
        }
        if (path === `${FAKE_WABA.phoneId}/register` && req.method === 'POST') {
          if (params.messaging_product !== 'whatsapp' || !/^\d{6}$/.test(params.pin ?? '')) return graphError(100, 'Invalid parameter');
          state.waPhoneStatus = 'CONNECTED';
          return send(200, { success: true });
        }
        return graphError(100, `Unsupported request ${req.method} ${path}`);
      }

      if (req.method === 'GET' && path === 'me') return params.fields === 'client_business_id' ? send(200, { id: state.systemUserId, client_business_id: state.businessId }) : send(200, { id: state.systemUserId, name: 'OKUN Growth Systemnutzer' });
      if (req.method === 'GET' && path === 'me/adaccounts') {
        return send(200, {
          data: [
            { id: 'act_111', account_id: '111', name: 'Sommer Solar Werbung', currency: state.account.currency, timezone_name: 'Europe/Berlin', account_status: state.account.account_status, business: { id: 'b_1', name: 'Sommer Solar GmbH' } },
            { id: 'act_222', account_id: '222', name: 'Altes Konto', currency: 'EUR', timezone_name: 'Europe/Berlin', account_status: 2 },
          ],
          paging: { cursors: { before: 'a', after: 'b' } },
        });
      }
      if (req.method === 'GET' && path === 'me/accounts') {
        const withToken = (params.fields ?? '').includes('access_token') ? { access_token: FAKE_PAGE_TOKEN } : {};
        return send(200, { data: [{ id: '9001', name: 'Sommer Solar', tasks: ['ADVERTISE', 'ANALYZE', 'CREATE_CONTENT', 'MANAGE', 'MODERATE'], ...withToken, instagram_business_account: { id: '17841400000000001', username: 'sommersolar' } }], paging: {} });
      }
      if (req.method === 'GET' && path === '9001' && params.fields === 'access_token') return send(200, { id: '9001', access_token: FAKE_PAGE_TOKEN });
      if (path === '9001/subscribed_apps' && req.method === 'POST') return token === FAKE_PAGE_TOKEN ? send(200, { success: true }) : graphError(210, 'A page access token is required');

      // ---- Werbekonto und Ortssuche
      if (req.method === 'GET' && path === 'act_111') {
        if ((params.fields ?? '').includes('tos_accepted')) return send(200, { id: 'act_111', tos_accepted: state.customAudienceTos ? { custom_audience_tos: 1, web_custom_audience_tos: 1 } : { web_custom_audience_tos: 1 } });
        return send(200, { id: 'act_111', name: 'Sommer Solar Werbung', ...state.account });
      }
      if (req.method === 'GET' && path === 'search') {
        const q = (params.q ?? '').toLowerCase();
        const geo: Record<string, unknown[]> = {
          deutschland: [{ key: 'DE', name: 'Deutschland', type: 'country', country_code: 'DE' }],
          bayern: [{ key: '3335', name: 'Bayern', type: 'region', country_code: 'DE' }],
          köln: [{ key: '531587', name: 'Köln', type: 'city', country_code: 'DE' }],
        };
        return send(200, { data: geo[q] ?? [] });
      }

      // ---- Objekte anlegen
      if (req.method === 'POST' && ['act_111/campaigns', 'act_111/adsets', 'act_111/adcreatives', 'act_111/ads', 'act_111/customaudiences'].includes(path)) {
        if (!userToken) return graphError(200, 'Permissions error');
        if (path === 'act_111/customaudiences') {
          if (!state.customAudienceTos) return graphError(2654, 'You must accept the Custom Audience Terms before creating an audience');
          // Kundenliste (subtype CUSTOM mit customer_file_source) bzw. Interaktionszielgruppe (Regel)
          if (params.subtype === 'CUSTOM' ? !params.customer_file_source : !params.rule) return graphError(100, 'Missing rule or customer_file_source');
        }
        return send(200, { id: create(path) });
      }
      if (req.method === 'POST' && path === '9001/leadgen_forms') {
        if (token !== FAKE_PAGE_TOKEN) return graphError(190, 'Page access token required');
        return send(200, { id: create(path) });
      }
      if (req.method === 'POST' && path === 'act_111/adimages') {
        if (!params.bytes) return graphError(100, 'Missing image bytes');
        return send(200, { images: { bytes: { hash: 'hash_7f3a', url: 'https://scontent.example/bild.png' } } });
      }
      if (req.method === 'GET' && ['act_111/campaigns', 'act_111/adsets', 'act_111/adcreatives', 'act_111/ads', 'act_111/customaudiences', '9001/leadgen_forms'].includes(path)) return listEdge(path);

      // ---- Status, Kennzahlen, Leads
      if (req.method === 'GET' && path === '' && params.ids) {
        const out: Record<string, unknown> = {};
        for (const id of params.ids.split(',')) {
          const o = objects.get(id);
          if (!o) continue;
          if (o.edge === 'act_111/customaudiences') {
            out[id] = { id, approximate_count_lower_bound: state.audience.lower, approximate_count_upper_bound: state.audience.upper, delivery_status: { code: state.audience.deliveryCode, description: state.audience.deliveryCode === 200 ? 'This audience is ready for use.' : 'Audience is too small.' }, operation_status: { code: 200, description: 'Normal' } };
            continue;
          }
          out[id] = { id, effective_status: state.adStatus, ...(state.adStatus === 'DISAPPROVED' ? { ad_review_feedback: { global: { Werberichtlinie: 'Unzulässige Aussage' } } } : {}) };
        }
        return send(200, out);
      }
      if (req.method === 'GET' && path.endsWith('/insights')) {
        // Eine Zeile je Anzeige (inkl. Retargeting-Anzeigen)
        const adsList = [...objects.values()].filter((o) => o.edge === 'act_111/ads');
        const row = (adId: string) => ({ date_start: '2026-11-28', date_stop: '2026-11-28', ad_id: adId, impressions: '1000', clicks: '25', spend: '12.34', actions: [{ action_type: 'link_click', value: '25' }, { action_type: 'lead', value: '3' }] });
        return send(200, { data: adsList.length ? adsList.map((a) => row(a.id)) : [row('ad_x')], paging: {} });
      }
      if (req.method === 'GET' && path === '777000111') {
        return send(200, { id: '777000111', created_time: '2026-11-29T10:00:00+0000', ad_id: 'ad_x', form_id: 'form_x', campaign_id: 'c_x', is_organic: false, field_data: [{ name: 'full_name', values: ['Erika Beispiel'] }, { name: 'email', values: ['erika@example.test'] }] });
      }
      // Kundenliste: Personen hinzufügen bzw. entfernen (gehashte E-Mail/Telefon)
      const users = /^(customaudience_\d+)\/users$/.exec(path);
      if (users && objects.has(users[1]!) && (req.method === 'POST' || req.method === 'DELETE')) {
        if (!userToken) return graphError(200, 'Permissions error');
        const payload = JSON.parse(params.payload ?? '{}') as { schema?: string[]; data?: string[][] };
        if (JSON.stringify(payload.schema) !== JSON.stringify(['EMAIL', 'PHONE']) || !Array.isArray(payload.data) || payload.data.some((r) => r.some((v) => v !== '' && !/^[0-9a-f]{64}$/.test(v)))) return graphError(100, 'Invalid payload: hashed EMAIL/PHONE expected');
        const set = audienceMembers.get(users[1]!) ?? new Set<string>();
        for (const row of payload.data) (req.method === 'POST' ? set.add(row.join('|')) : set.delete(row.join('|')));
        audienceMembers.set(users[1]!, set);
        return send(200, { audience_id: users[1], num_received: payload.data.length, num_invalid_entries: 0 });
      }
      const obj = objects.get(path);
      if (obj && req.method === 'DELETE') {
        objects.delete(path);
        audienceMembers.delete(path);
        return send(200, { success: true });
      }
      if (obj && req.method === 'POST') {
        if (params.status) obj.status = params.status;
        Object.assign(obj.params, params);
        return send(200, { success: true });
      }
      if (obj && req.method === 'GET' && obj.edge === 'act_111/ads' && (params.fields ?? '').includes('creative')) return send(200, { id: obj.id, creative: { id: (JSON.parse(obj.params.creative ?? '{}') as { creative_id?: string }).creative_id } });
      if (obj && req.method === 'GET') return send(200, { id: obj.id, effective_status: obj.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED', configured_status: obj.status });
      return graphError(100, `Unsupported request: ${req.method} ${path}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    objects,
    capi,
    audienceMembers,
    failNext: (path, error) => failures.set(path, error),
    get account() {
      return state.account;
    },
    set account(v) {
      state.account = v;
    },
    get adStatus() {
      return state.adStatus;
    },
    set adStatus(v) {
      state.adStatus = v;
    },
    get systemUserId() {
      return state.systemUserId;
    },
    set systemUserId(v) {
      state.systemUserId = v;
    },
    get businessId() {
      return state.businessId;
    },
    set businessId(v) {
      state.businessId = v;
    },
    get waSubscribed() {
      return state.waSubscribed;
    },
    get waPhoneStatus() {
      return state.waPhoneStatus;
    },
    set waPhoneStatus(v) {
      state.waPhoneStatus = v;
    },
    get customAudienceTos() {
      return state.customAudienceTos;
    },
    set customAudienceTos(v) {
      state.customAudienceTos = v;
    },
    get audience() {
      return state.audience;
    },
    set audience(v) {
      state.audience = v;
    },
    reset() {
      calls.length = 0;
      capi.length = 0;
      audienceMembers.clear();
      objects.clear();
      failures.clear();
      state.account = { currency: 'EUR', account_status: 1 };
      state.adStatus = 'PENDING_REVIEW';
      state.systemUserId = 'su_100';
      state.businessId = '880000111';
      state.waSubscribed = false;
      state.waPhoneStatus = 'PENDING';
      state.customAudienceTos = true;
      state.audience = { lower: 1200, upper: 1400, deliveryCode: 200 };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** signed_request wie von Meta (Deautorisierung, Datenlöschung) */
export function signedRequest(payload: Record<string, unknown>, secret = FAKE_META.appSecret) {
  const body = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', issued_at: Math.floor(Date.now() / 1000), ...payload })).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${sig}.${body}`;
}
