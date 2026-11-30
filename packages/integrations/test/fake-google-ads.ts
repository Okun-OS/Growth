/**
 * Lokaler Nachbau von Google OAuth und der Google Ads API (REST v26) für Tests – keine echten Zugänge, keine Kosten.
 * Bildet nur die Abfragen und Änderungen ab, die OKUN nutzt, und protokolliert jeden Aufruf.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_GOOGLE = { clientId: 'test-client.apps.googleusercontent.com', clientSecret: 'test-client-geheimnis', version: 'v26', refreshToken: 'REFRESH_TOKEN_TEST' };
const SCOPE = 'https://www.googleapis.com/auth/adwords';

export interface GoogleCall {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string | undefined>;
}

interface Obj {
  resourceName: string;
  kind: 'budget' | 'campaign' | 'criterion' | 'adGroup' | 'keyword' | 'ad' | 'asset' | 'campaignAsset';
  data: any;
}

export interface FakeGoogleAds {
  url: string;
  calls: GoogleCall[];
  objects: Map<string, Obj>;
  state: {
    conversions: boolean;
    undeclared: boolean;
    leadTermsMissing: boolean;
    adApproval: 'REVIEW_IN_PROGRESS' | 'APPROVED' | 'DISAPPROVED';
    currency: string;
    expireNextAccess: boolean;
    revoked: string[];
  };
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeGoogleAds(): Promise<FakeGoogleAds> {
  const calls: GoogleCall[] = [];
  const objects = new Map<string, Obj>();
  const fresh = () => ({ conversions: false, undeclared: false, leadTermsMissing: false, adApproval: 'REVIEW_IN_PROGRESS' as const, currency: 'EUR', expireNextAccess: false, revoked: [] as string[] });
  const state: FakeGoogleAds['state'] = fresh();
  let seq = 1000;
  let access = 0;
  const validAccess = new Set<string>();

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ctype = req.headers['content-type'] ?? '';
      const body = ctype.includes('json') ? (raw ? JSON.parse(raw) : {}) : Object.fromEntries(new URLSearchParams(raw));
      calls.push({ method: req.method!, path: url.pathname, body, headers: { authorization: req.headers.authorization, 'login-customer-id': req.headers['login-customer-id'] as string | undefined, 'developer-token': req.headers['developer-token'] as string | undefined } });
      const send = (status: number, payload: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
      const adsError = (status: number, grpc: string, errorCode: Record<string, string>, message: string) =>
        send(status, { error: { code: status, message, status: grpc, details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: [{ errorCode, message }], requestId: 'req-test' }] } });

      // ---- OAuth
      if (url.pathname === '/token') {
        if (body.client_id !== FAKE_GOOGLE.clientId || body.client_secret !== FAKE_GOOGLE.clientSecret) return send(401, { error: 'invalid_client' });
        if (body.grant_type === 'authorization_code') {
          if (body.code === 'abgelaufen') return send(400, { error: 'invalid_grant', error_description: 'Bad Request' });
          const token = `ACCESS_${++access}`;
          validAccess.add(token);
          if (body.code === 'ohne-refresh') return send(200, { access_token: token, expires_in: 3599, scope: SCOPE, token_type: 'Bearer' });
          if (body.code !== 'gueltiger-code') return send(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' });
          return send(200, { access_token: token, expires_in: 3599, refresh_token: FAKE_GOOGLE.refreshToken, scope: SCOPE, token_type: 'Bearer' });
        }
        if (body.grant_type === 'refresh_token') {
          if (body.refresh_token !== FAKE_GOOGLE.refreshToken || state.revoked.includes(body.refresh_token)) return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          const token = `ACCESS_${++access}`;
          validAccess.add(token);
          return send(200, { access_token: token, expires_in: 3599, scope: SCOPE, token_type: 'Bearer' });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }
      if (url.pathname === '/revoke') {
        state.revoked.push(url.searchParams.get('token') ?? '');
        return send(200, {});
      }

      // ---- Google Ads API
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (state.expireNextAccess) {
        state.expireNextAccess = false;
        validAccess.delete(bearer);
      }
      if (!validAccess.has(bearer)) return send(401, { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } });
      const p = url.pathname.replace(/^\/v26\//, '');
      if (p === 'customers:listAccessibleCustomers') return send(200, { resourceNames: ['customers/1112223333', 'customers/9998887777'] });
      if (p === 'geoTargetConstants:suggest') {
        const known: Record<string, { resourceName: string; name: string; targetType: string }> = {
          deutschland: { resourceName: 'geoTargetConstants/2276', name: 'Deutschland', targetType: 'Country' },
          köln: { resourceName: 'geoTargetConstants/1004234', name: 'Köln', targetType: 'City' },
        };
        const names: string[] = body.locationNames?.names ?? [];
        return send(200, { geoTargetConstantSuggestions: names.filter((n) => known[n.toLowerCase()]).map((n) => ({ searchTerm: n, locale: 'de', geoTargetConstant: { ...known[n.toLowerCase()], status: 'ENABLED', countryCode: 'DE' } })) });
      }
      const m = /^customers\/(\d+)\/(.+)$/.exec(p);
      if (!m) return send(404, { error: { code: 404, message: 'Not found', status: 'NOT_FOUND' } });
      const [, cid, rest] = m;
      // Konto unter dem Verwaltungskonto nur mit login-customer-id erreichbar
      if (cid === '4445556666' && req.headers['login-customer-id'] !== '9998887777') return adsError(403, 'PERMISSION_DENIED', { authorizationError: 'USER_PERMISSION_DENIED' }, "User doesn't have permission to access customer.");
      const create = (kind: Obj['kind'], collection: string, data: any) => {
        const rn = kind === 'ad' ? `customers/${cid}/adGroupAds/${idOf(data.adGroup)}~${++seq}` : kind === 'keyword' ? `customers/${cid}/adGroupCriteria/${idOf(data.adGroup)}~${++seq}` : `customers/${cid}/${collection}/${++seq}`;
        objects.set(rn, { resourceName: rn, kind, data: structuredClone(data) });
        return rn;
      };

      if (rest === 'googleAds:search') {
        const q: string = body.query;
        const rows = (list: unknown[]) => send(200, { results: list, fieldMask: 'x' });
        const named = (kind: Obj['kind']) => {
          const like = /LIKE '%(.+?)%'/.exec(q)?.[1] ?? '';
          return [...objects.values()].filter((o) => o.kind === kind && String(o.data.name ?? '').includes(like));
        };
        if (q.includes('FROM customer_client')) return rows([{ customerClient: { id: '4445556666', descriptiveName: 'Kunde unter Verwaltungskonto', currencyCode: 'EUR', timeZone: 'Europe/Berlin', manager: false, testAccount: false, status: 'ENABLED', level: '1' } }]);
        if (q.includes('FROM customer')) {
          if (cid === '9998887777') return rows([{ customer: { id: cid, descriptiveName: 'Agentur MCC', currencyCode: 'EUR', timeZone: 'Europe/Berlin', manager: true, testAccount: false, status: 'ENABLED' } }]);
          return rows([{ customer: { id: cid, descriptiveName: cid === '1112223333' ? 'Sommer Solar Ads' : 'Kunde unter Verwaltungskonto', currencyCode: state.currency, timeZone: 'Europe/Berlin', manager: false, testAccount: false, status: 'ENABLED' } }]);
        }
        if (q.includes('FROM billing_setup')) return rows(cid === '1112223333' ? [{ billingSetup: { status: 'APPROVED' } }] : []);
        if (q.includes('missing_eu_political_advertising_declaration')) return rows(state.undeclared ? [{ campaign: { name: 'Altkampagne' } }] : []);
        if (q.includes('FROM conversion_action')) return rows(state.conversions ? [{ conversionAction: { id: '1' } }] : []);
        if (q.includes('campaign.campaign_budget')) {
          const camp = [...objects.values()].find((o) => o.kind === 'campaign');
          return rows([{ campaign: { campaignBudget: camp?.data.campaignBudget } }]);
        }
        if (q.includes('FROM campaign WHERE campaign.name LIKE')) return rows(named('campaign').map((o) => ({ campaign: { resourceName: o.resourceName, name: o.data.name } })));
        if (q.includes('FROM ad_group WHERE ad_group.name LIKE')) return rows(named('adGroup').map((o) => ({ adGroup: { resourceName: o.resourceName, name: o.data.name } })));
        if (q.includes('FROM asset WHERE')) return rows(named('asset').map((o) => ({ asset: { resourceName: o.resourceName, name: o.data.name } })));
        if (q.includes('FROM ad_group_ad WHERE ad_group.name LIKE')) return rows([...objects.values()].filter((o) => o.kind === 'ad').map((o) => ({ adGroupAd: { resourceName: o.resourceName, ad: { responsiveSearchAd: { headlines: o.data.ad.responsiveSearchAd.headlines } } } })));
        if (q.includes('SELECT campaign.status')) {
          const camp = [...objects.values()].find((o) => o.kind === 'campaign');
          return rows([{ campaign: { status: camp?.data.status ?? 'PAUSED', primaryStatus: camp?.data.status === 'ENABLED' ? 'ELIGIBLE' : 'PAUSED', primaryStatusReasons: [], servingStatus: 'SERVING' } }]);
        }
        if (q.includes('ad_group_ad.policy_summary')) {
          return rows([...objects.values()].filter((o) => o.kind === 'ad').map((o) => ({ adGroupAd: { resourceName: o.resourceName, status: o.data.status, policySummary: { approvalStatus: state.adApproval === 'REVIEW_IN_PROGRESS' ? 'UNKNOWN' : state.adApproval, reviewStatus: state.adApproval === 'REVIEW_IN_PROGRESS' ? 'REVIEW_IN_PROGRESS' : 'REVIEWED', policyTopicEntries: state.adApproval === 'DISAPPROVED' ? [{ topic: 'MISLEADING_CONTENT', type: 'PROHIBITED' }] : [] } } })));
        }
        if (q.includes('metrics.cost_micros')) {
          const ad = [...objects.values()].find((o) => o.kind === 'ad');
          return rows([{ segments: { date: '2026-11-28' }, adGroupAd: { resourceName: ad?.resourceName }, metrics: { impressions: '500', clicks: '40', costMicros: '23450000', conversions: 2 } }]);
        }
        return send(400, { error: { code: 400, message: `Unsupported query: ${q}`, status: 'INVALID_ARGUMENT' } });
      }

      if (rest === 'googleAds:mutate') {
        const temp = new Map<string, string>();
        const resolve = (v: string) => temp.get(v) ?? v;
        const responses: unknown[] = [];
        for (const op of body.mutateOperations ?? []) {
          if (op.campaignBudgetOperation) {
            const c = op.campaignBudgetOperation.create;
            const rn = create('budget', 'campaignBudgets', c);
            temp.set(c.resourceName, rn);
            responses.push({ campaignBudgetResult: { resourceName: rn } });
          } else if (op.campaignOperation) {
            const c = op.campaignOperation.create;
            if (!c.containsEuPoliticalAdvertising) return adsError(400, 'INVALID_ARGUMENT', { fieldError: 'REQUIRED' }, 'The required field was not present.');
            if ([...objects.values()].some((o) => o.kind === 'campaign' && o.data.name === c.name)) return adsError(400, 'INVALID_ARGUMENT', { campaignError: 'DUPLICATE_CAMPAIGN_NAME' }, 'A campaign with this name already exists.');
            const rn = create('campaign', 'campaigns', { ...c, campaignBudget: resolve(c.campaignBudget) });
            temp.set(c.resourceName, rn);
            responses.push({ campaignResult: { resourceName: rn } });
          } else if (op.campaignCriterionOperation) {
            const c = op.campaignCriterionOperation.create;
            responses.push({ campaignCriterionResult: { resourceName: create('criterion', 'campaignCriteria', { ...c, campaign: resolve(c.campaign) }) } });
          }
        }
        return send(200, { mutateOperationResponses: responses });
      }

      const mm = /^(\w+):mutate$/.exec(rest ?? '');
      if (mm) {
        const collection = mm[1]!;
        const results: unknown[] = [];
        const failures: { errorCode: Record<string, string>; message: string }[] = [];
        for (const op of body.operations ?? []) {
          if (op.update) {
            const o = objects.get(op.update.resourceName);
            if (!o) return adsError(400, 'INVALID_ARGUMENT', { mutateError: 'RESOURCE_NOT_FOUND' }, 'Resource was not found.');
            for (const f of String(op.updateMask).split(',')) {
              const key = f.replace(/_([a-z])/g, (_x, c: string) => c.toUpperCase());
              if (op.update[key] === undefined) delete o.data[key];
              else o.data[key] = op.update[key];
            }
            results.push({ resourceName: o.resourceName });
            continue;
          }
          const c = op.create;
          if (collection === 'adGroups') results.push({ resourceName: create('adGroup', 'adGroups', c) });
          else if (collection === 'adGroupCriteria') {
            const dup = [...objects.values()].some((o) => o.kind === 'keyword' && o.data.adGroup === c.adGroup && o.data.keyword.text === c.keyword.text && o.data.keyword.matchType === c.keyword.matchType && Boolean(o.data.negative) === Boolean(c.negative));
            if (dup) {
              results.push({});
              failures.push({ errorCode: { criterionError: 'DUPLICATE_KEYWORD' }, message: 'Keyword already exists.' });
            } else results.push({ resourceName: create('keyword', 'adGroupCriteria', c) });
          } else if (collection === 'adGroupAds') results.push({ resourceName: create('ad', 'adGroupAds', c) });
          else if (collection === 'assets') {
            if (state.leadTermsMissing && c.leadFormAsset) return adsError(400, 'INVALID_ARGUMENT', { assetError: 'LEAD_FORM_MISSING_AGREEMENT' }, 'Lead form terms of service not accepted.');
            results.push({ resourceName: create('asset', 'assets', c) });
          } else if (collection === 'campaignAssets') {
            if ([...objects.values()].some((o) => o.kind === 'campaignAsset' && o.data.campaign === c.campaign && o.data.fieldType === 'LEAD_FORM')) return adsError(400, 'INVALID_ARGUMENT', { campaignAssetError: 'DUPLICATE_ASSET' }, 'Duplicate asset.');
            results.push({ resourceName: create('campaignAsset', 'campaignAssets', c) });
          } else return send(400, { error: { code: 400, message: `Unsupported collection ${collection}`, status: 'INVALID_ARGUMENT' } });
        }
        return send(200, { results, ...(failures.length && body.partialFailure ? { partialFailureError: { code: 3, message: 'Partial failure', details: [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: failures }] } } : {}) });
      }
      return send(404, { error: { code: 404, message: `Unknown ${p}`, status: 'NOT_FOUND' } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    objects,
    state,
    reset() {
      calls.length = 0;
      objects.clear();
      Object.assign(state, fresh());
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function idOf(rn: string) {
  return String(rn).split('/').pop()!;
}

export function fakeGoogleOptions(fake: FakeGoogleAds) {
  return { clientId: FAKE_GOOGLE.clientId, clientSecret: FAKE_GOOGLE.clientSecret, version: FAKE_GOOGLE.version, apiBase: fake.url, authUrl: 'https://accounts.google.test/o/oauth2/v2/auth', tokenUrl: `${fake.url}/token` };
}
