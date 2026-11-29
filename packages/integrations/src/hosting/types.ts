/**
 * Kundendomains über Cloudflare for SaaS (API13, L31): Custom Hostnames mit DNS-Verifizierung und TLS.
 */
import type { AdapterMode } from '../types.js';

export interface CustomHostnameStatus {
  id: string;
  hostname: string;
  status: 'pending' | 'active' | 'error';
  sslStatus: 'pending' | 'active' | 'error';
  verification: { type: 'txt' | 'http'; name: string; value: string } | null;
  error: string | null;
}

export interface DomainProvider {
  readonly mode: AdapterMode;
  createHostname(hostname: string): Promise<CustomHostnameStatus>;
  getHostname(id: string): Promise<CustomHostnameStatus>;
  deleteHostname(id: string): Promise<void>;
}
