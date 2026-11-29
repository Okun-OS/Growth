/** DOMAIN-TESTADAPTER – keine echte DNS-/TLS-Einrichtung. Verifizierung nach erstem Statusabruf. */
import { randomUUID } from 'node:crypto';
import type { CustomHostnameStatus, DomainProvider } from './types.js';

export class SandboxDomains implements DomainProvider {
  readonly mode = 'sandbox' as const;
  private readonly hosts = new Map<string, CustomHostnameStatus>();

  async createHostname(hostname: string): Promise<CustomHostnameStatus> {
    const id = `sbx_ch_${randomUUID().slice(0, 10)}`;
    const s: CustomHostnameStatus = { id, hostname, status: 'pending', sslStatus: 'pending', verification: { type: 'txt', name: `_cf-custom-hostname.${hostname}`, value: randomUUID() }, error: null };
    this.hosts.set(id, s);
    return s;
  }

  async getHostname(id: string): Promise<CustomHostnameStatus> {
    const s = this.hosts.get(id);
    if (!s) return { id, hostname: '', status: 'error', sslStatus: 'error', verification: null, error: 'Unbekannter Hostname' };
    s.status = 'active';
    s.sslStatus = 'active';
    return s;
  }

  async deleteHostname(id: string): Promise<void> {
    this.hosts.delete(id);
  }
}
