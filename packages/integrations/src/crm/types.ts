/**
 * CRM-Adapter (API15, LC35, I20): OKUN CRM (API-Vertrag ausstehend), HubSpot, Pipedrive.
 * Externe IDs und Sync-Hashes im Core verhindern Dubletten und Sync-Schleifen.
 */
import type { AdapterMode } from '../types.js';

export interface CrmContext {
  connectionId: string;
  provider: 'okun_crm' | 'hubspot' | 'pipedrive' | 'sandbox';
  mode: AdapterMode;
  accessToken: string | null;
}

export interface CrmProvider {
  readonly mode: AdapterMode;
  upsertContact(ctx: CrmContext, input: { externalId: string | null; fields: Record<string, string | number | null>; idempotencyKey: string }): Promise<{ externalId: string }>;
  upsertDeal(ctx: CrmContext, input: { externalId: string | null; contactExternalId: string; stage: string; valueCents: number | null; title: string; idempotencyKey: string }): Promise<{ externalId: string }>;
}
