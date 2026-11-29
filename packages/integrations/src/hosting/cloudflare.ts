/**
 * Cloudflare for SaaS – Custom Hostnames API. Nicht live getestet (kein Zugang).
 */
import type { CustomHostnameStatus, DomainProvider } from './types.js';
import { fetchJson } from '../types.js';

interface CfHostname {
  id: string;
  hostname: string;
  status: string;
  ssl?: { status?: string; validation_errors?: { message: string }[] };
  ownership_verification?: { type: string; name: string; value: string };
  verification_errors?: string[];
}

export class CloudflareDomains implements DomainProvider {
  readonly mode = 'live' as const;
  constructor(private readonly apiToken: string, private readonly zoneId: string) {}

  private headers() {
    return { Authorization: `Bearer ${this.apiToken}`, 'Content-Type': 'application/json' };
  }

  private map(h: CfHostname): CustomHostnameStatus {
    const ssl = h.ssl?.status === 'active' ? 'active' : h.ssl?.validation_errors?.length ? 'error' : 'pending';
    return {
      id: h.id,
      hostname: h.hostname,
      status: h.status === 'active' ? 'active' : h.verification_errors?.length ? 'error' : 'pending',
      sslStatus: ssl,
      verification: h.ownership_verification ? { type: h.ownership_verification.type === 'txt' ? 'txt' : 'http', name: h.ownership_verification.name, value: h.ownership_verification.value } : null,
      error: h.verification_errors?.[0] ?? h.ssl?.validation_errors?.[0]?.message ?? null,
    };
  }

  async createHostname(hostname: string) {
    const res = await fetchJson<{ result: CfHostname }>('cloudflare', `https://api.cloudflare.com/client/v4/zones/${this.zoneId}/custom_hostnames`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ hostname, ssl: { method: 'http', type: 'dv' } }),
    });
    return this.map(res.result);
  }

  async getHostname(id: string) {
    const res = await fetchJson<{ result: CfHostname }>('cloudflare', `https://api.cloudflare.com/client/v4/zones/${this.zoneId}/custom_hostnames/${id}`, { headers: this.headers() });
    return this.map(res.result);
  }

  async deleteHostname(id: string) {
    await fetchJson('cloudflare', `https://api.cloudflare.com/client/v4/zones/${this.zoneId}/custom_hostnames/${id}`, { method: 'DELETE', headers: this.headers() });
  }
}
