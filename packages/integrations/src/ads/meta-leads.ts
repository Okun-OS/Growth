/**
 * Meta Lead Ads (API02): Abruf eines Leads per leadgen_id nach Eingang des leadgen-Webhooks.
 * Graph-Version per Konfiguration (META_GRAPH_VERSION, vor Release prüfen).
 * Nicht gegen die echte Meta-API getestet: App Review (leads_retrieval) und Seitenrechte stehen aus.
 * Signaturprüfung des Webhooks: verifyMetaSignature (whatsapp/cloud.ts, gleiches Verfahren).
 */
import { ExternalServiceError, fetchJson } from '../types.js';

export interface MetaLead {
  id: string;
  createdTime: string;
  adId: string | null;
  formId: string | null;
  campaignId: string | null;
  isOrganic: boolean;
  fields: { name: string; values: string[] }[];
}

export interface MetaLeadRetrieval {
  readonly mode: 'live' | 'sandbox';
  fetchLead(accessToken: string, leadgenId: string): Promise<MetaLead>;
}

export class MetaGraphLeadRetrieval implements MetaLeadRetrieval {
  readonly mode = 'live' as const;
  constructor(private readonly graphVersion: string) {}

  async fetchLead(accessToken: string, leadgenId: string): Promise<MetaLead> {
    if (!/^\d{1,30}$/.test(leadgenId)) throw new ExternalServiceError('meta', 'invalid_id', 'Ungültige Lead-ID.', false);
    const url = `https://graph.facebook.com/${this.graphVersion}/${leadgenId}?fields=${encodeURIComponent('created_time,field_data,ad_id,form_id,campaign_id,is_organic')}`;
    const res = await fetchJson<{ id: string; created_time: string; ad_id?: string; form_id?: string; campaign_id?: string; is_organic?: boolean; field_data?: { name: string; values?: string[] }[] }>('meta', url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeoutMs: 15_000,
    });
    return {
      id: res.id,
      createdTime: res.created_time,
      adId: res.ad_id ?? null,
      formId: res.form_id ?? null,
      campaignId: res.campaign_id ?? null,
      isOrganic: Boolean(res.is_organic),
      fields: (res.field_data ?? []).map((f) => ({ name: String(f.name), values: (f.values ?? []).map(String) })),
    };
  }
}
