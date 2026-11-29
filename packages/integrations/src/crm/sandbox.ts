/** CRM-TESTADAPTER – speichert Kontakte/Deals im Speicher; Fehler können für Retry-Tests erzwungen werden. */
import { randomUUID } from 'node:crypto';
import type { CrmContext, CrmProvider } from './types.js';
import { ExternalServiceError } from '../types.js';

export class SandboxCrm implements CrmProvider {
  readonly mode = 'sandbox' as const;
  readonly contacts = new Map<string, Record<string, unknown>>();
  readonly deals = new Map<string, Record<string, unknown>>();
  failNext = 0;

  async upsertContact(_ctx: CrmContext, input: { externalId: string | null; fields: Record<string, string | number | null> }) {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new ExternalServiceError('sandbox_crm', 'temporarily_unavailable', 'Testmodus: CRM vorübergehend nicht erreichbar.', true);
    }
    const id = input.externalId ?? `sbx_crm_c_${randomUUID().slice(0, 10)}`;
    this.contacts.set(id, { ...(this.contacts.get(id) ?? {}), ...input.fields });
    return { externalId: id };
  }

  async upsertDeal(_ctx: CrmContext, input: { externalId: string | null; contactExternalId: string; stage: string; valueCents: number | null; title: string }) {
    const id = input.externalId ?? `sbx_crm_d_${randomUUID().slice(0, 10)}`;
    this.deals.set(id, { contact: input.contactExternalId, stage: input.stage, value: input.valueCents, title: input.title });
    return { externalId: id };
  }
}
