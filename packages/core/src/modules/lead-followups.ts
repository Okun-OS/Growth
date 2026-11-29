/**
 * Folgeprozesse nach Lead-Eingang (LC33, LC35, S-Modul): CRM-Synchronisierung und Setter-Start.
 * Beide laufen im Worker mandantengebunden (withTenant/RLS) und melden nur tatsächlich Erfolgtes.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  campaigns,
  contacts,
  externalRefs,
  fieldMappings,
  integrationConnections,
  integrationLogs,
  leadEvents,
  leads,
  setterConfigs,
  withTenant,
  type Tx,
} from '@okun/db';
import { ExternalServiceError, type CrmContext, type CrmProvider } from '@okun/integrations';
import { PIPELINE_STAGE_LABEL } from '@okun/shared';
import type { CoreDeps } from '../deps.js';
import { registerJobHandlers } from '../worker/handlers.js';

export const CRM_PROVIDERS = ['okun_crm', 'hubspot', 'pipedrive'] as const;
type CrmProviderName = (typeof CRM_PROVIDERS)[number];

/** Standard-Feldzuordnung, solange im Integrationscenter keine eigene gepflegt ist. */
const DEFAULT_CONTACT_MAPPING: { source: string; target: string }[] = [
  { source: 'firstName', target: 'firstname' },
  { source: 'lastName', target: 'lastname' },
  { source: 'email', target: 'email' },
  { source: 'phone', target: 'phone' },
  { source: 'company', target: 'company' },
  { source: 'jobTitle', target: 'jobtitle' },
  { source: 'city', target: 'city' },
];

async function log(tx: Tx, tenantId: string, connectionId: string, provider: string, status: 'success' | 'failure' | 'info', message: string, refId: string) {
  await tx.insert(integrationLogs).values({ tenantId, connectionId, provider, level: status === 'failure' ? 'error' : 'info', action: 'crm.syncLead', status, message, actorType: 'system', refType: 'lead', refId });
}

function resolveCrm(deps: CoreDeps, conn: { provider: string; mode: string }): CrmProvider | null {
  if (conn.mode === 'sandbox') return deps.external.crm.sandbox;
  return deps.external.crm.live[conn.provider as CrmProviderName] ?? null;
}

class CrmSyncFailure extends Error {
  constructor(
    readonly connectionId: string,
    readonly provider: string,
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export async function syncLeadToCrm(deps: CoreDeps, tenantId: string, leadId: string) {
  try {
    return await withTenant(deps.db.app, { tenantId, userId: null }, (tx) => syncInTx(deps, tx, tenantId, leadId));
  } catch (err) {
    if (!(err instanceof CrmSyncFailure)) throw err;
    // Fehlerzustand in eigener Transaktion sichern – die Sync-Transaktion wurde zurückgerollt
    const retryable = err.cause instanceof ExternalServiceError ? err.cause.retryable : true;
    await withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
      await tx.update(leads).set({ crmSyncStatus: 'error' }).where(eq(leads.id, leadId));
      await tx
        .update(integrationConnections)
        .set({ lastError: { code: err.cause instanceof ExternalServiceError ? err.cause.code : 'error', message: err.message, at: new Date().toISOString() } })
        .where(eq(integrationConnections.id, err.connectionId));
      await log(tx, tenantId, err.connectionId, err.provider, 'failure', err.message, leadId);
    });
    if (retryable) throw err.cause instanceof Error ? err.cause : new Error(err.message);
    return { failed: err.message };
  }
}

async function syncInTx(deps: CoreDeps, tx: Tx, tenantId: string, leadId: string) {
  const [conn] = await tx
    .select()
    .from(integrationConnections)
    .where(and(inArray(integrationConnections.provider, [...CRM_PROVIDERS]), eq(integrationConnections.status, 'connected')))
    .orderBy(asc(integrationConnections.connectedAt))
    .limit(1);
  const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId));
  if (!lead) return { skipped: 'lead_not_found' };
  if (!conn) {
    if (lead.crmSyncStatus !== 'not_connected') await tx.update(leads).set({ crmSyncStatus: 'not_connected' }).where(eq(leads.id, lead.id));
    return { skipped: 'no_crm_connected' };
  }
  // Testleads nur in Testverbindungen übertragen – nie in ein produktives CRM
  if (lead.isTest && conn.mode !== 'sandbox') return { skipped: 'test_lead' };
  const provider = resolveCrm(deps, conn);
  if (!provider) {
    await tx.update(leads).set({ crmSyncStatus: 'error' }).where(eq(leads.id, lead.id));
    await log(tx, tenantId, conn.id, conn.provider, 'failure', 'CRM-Adapter für diesen Anbieter ist nicht konfiguriert.', lead.id);
    return { skipped: 'adapter_not_configured' };
  }
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, lead.contactId));
  if (!contact) return { skipped: 'contact_not_found' };
  const [mapping] = await tx.select().from(fieldMappings).where(and(eq(fieldMappings.connectionId, conn.id), eq(fieldMappings.object, 'contact')));
  const rules = mapping?.mappings.length ? mapping.mappings.filter((m) => m.leading === 'okun') : DEFAULT_CONTACT_MAPPING;
  const fields: Record<string, string | number | null> = {};
  for (const r of rules) {
    const v = (contact as Record<string, unknown>)[r.source];
    fields[r.target] = typeof v === 'string' || typeof v === 'number' ? v : null;
  }
  let accessToken: string | null = null;
  if (conn.credentialsEncrypted) {
    try {
      accessToken = (JSON.parse(deps.crypto.decrypt(conn.credentialsEncrypted)) as { accessToken?: string }).accessToken ?? null;
    } catch {
      accessToken = null;
    }
  }
  const ctx: CrmContext = { connectionId: conn.id, provider: conn.mode === 'sandbox' ? 'sandbox' : (conn.provider as CrmProviderName), mode: conn.mode === 'sandbox' ? 'sandbox' : 'live', accessToken };
  const hash = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  const [contactRef] = await tx.select().from(externalRefs).where(and(eq(externalRefs.connectionId, conn.id), eq(externalRefs.objectType, 'contact'), eq(externalRefs.localId, contact.id)));
  const [dealRef] = await tx.select().from(externalRefs).where(and(eq(externalRefs.connectionId, conn.id), eq(externalRefs.objectType, 'deal'), eq(externalRefs.localId, lead.id)));
  const stage = mapping?.statusMapping[lead.pipelineStage] ?? lead.pipelineStage;
  const dealHash = createHash('sha256').update(JSON.stringify({ stage, value: lead.revenueCents })).digest('hex');
  try {
    let contactExternalId = contactRef?.externalId ?? null;
    if (!contactRef || contactRef.lastSyncedHash !== hash) {
      const res = await provider.upsertContact(ctx, { externalId: contactExternalId, fields, idempotencyKey: `crm:${conn.id}:contact:${contact.id}:${hash.slice(0, 16)}` });
      contactExternalId = res.externalId;
      await tx
        .insert(externalRefs)
        .values({ tenantId, connectionId: conn.id, objectType: 'contact', localId: contact.id, externalId: res.externalId, lastSyncedHash: hash, lastDirection: 'out' })
        .onConflictDoUpdate({ target: [externalRefs.connectionId, externalRefs.objectType, externalRefs.localId], set: { externalId: res.externalId, lastSyncedHash: hash, lastDirection: 'out', updatedAt: new Date() } });
    }
    if (!dealRef || dealRef.lastSyncedHash !== dealHash) {
      const title = `${[contact.firstName, contact.lastName].filter(Boolean).join(' ') || contact.email || 'Lead'} – ${PIPELINE_STAGE_LABEL[lead.pipelineStage]}`;
      const res = await provider.upsertDeal(ctx, { externalId: dealRef?.externalId ?? null, contactExternalId: contactExternalId!, stage, valueCents: lead.revenueCents, title, idempotencyKey: `crm:${conn.id}:deal:${lead.id}:${dealHash.slice(0, 16)}` });
      await tx
        .insert(externalRefs)
        .values({ tenantId, connectionId: conn.id, objectType: 'deal', localId: lead.id, externalId: res.externalId, lastSyncedHash: dealHash, lastDirection: 'out' })
        .onConflictDoUpdate({ target: [externalRefs.connectionId, externalRefs.objectType, externalRefs.localId], set: { externalId: res.externalId, lastSyncedHash: dealHash, lastDirection: 'out', updatedAt: new Date() } });
    }
  } catch (err) {
    throw new CrmSyncFailure(conn.id, conn.provider, err);
  }
  await tx.update(leads).set({ crmSyncStatus: 'synced' }).where(eq(leads.id, lead.id));
  await tx.update(integrationConnections).set({ lastSuccessAt: new Date(), lastError: null }).where(eq(integrationConnections.id, conn.id));
  await tx.insert(leadEvents).values({ tenantId, leadId: lead.id, type: 'crm_sync', actorType: 'integration', summary: `Mit CRM synchronisiert${conn.mode === 'sandbox' ? ' (Testmodus)' : ''}`, payload: { connectionId: conn.id } });
  await log(tx, tenantId, conn.id, conn.provider, 'success', 'Lead synchronisiert', lead.id);
  return { synced: true, mode: conn.mode };
}

/**
 * Setter-Start nach Lead-Eingang. Startet nur bei aktivem Setter, gültigem WhatsApp-Opt-in, ohne
 * Kontaktstopp und nie für Testleads (Simulation erfolgt isoliert). Gründe werden protokolliert.
 */
export async function evaluateSetterStart(deps: CoreDeps, tenantId: string, leadId: string) {
  return withTenant(deps.db.app, { tenantId, userId: null }, async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId));
    if (!lead) return { started: false, reason: 'lead_not_found' };
    const [campaign] = lead.campaignId ? await tx.select({ leadProcess: campaigns.leadProcess }).from(campaigns).where(eq(campaigns.id, lead.campaignId)) : [];
    if (!campaign?.leadProcess.setterEnabled) return { started: false, reason: 'setter_disabled' };
    let reason: string;
    if (lead.isTest) reason = 'test_lead';
    else if (lead.contactStop) reason = 'contact_stop';
    else if (!lead.consent.whatsapp?.granted) reason = 'no_opt_in';
    else {
      const configs = await tx.select({ status: setterConfigs.status }).from(setterConfigs);
      reason = configs.some((c) => c.status === 'active') ? 'setter_runtime_unavailable' : 'setter_not_active';
    }
    const text: Record<string, string> = {
      test_lead: 'WhatsApp-Setter nicht gestartet: Testlead (nur isolierte Simulation).',
      contact_stop: 'WhatsApp-Setter nicht gestartet: Kontaktstopp aktiv.',
      no_opt_in: 'WhatsApp-Setter nicht gestartet: kein WhatsApp-Opt-in vorhanden.',
      setter_not_active: 'WhatsApp-Setter nicht gestartet: kein aktiver Setter eingerichtet.',
      setter_runtime_unavailable: 'WhatsApp-Setter nicht gestartet: Versand ist in diesem Entwicklungsstand noch nicht verfügbar – keine Nachricht gesendet.',
    };
    await tx.insert(leadEvents).values({ tenantId, leadId, type: 'message', actorType: 'system', summary: text[reason]!, payload: { reason } });
    return { started: false, reason };
  });
}

registerJobHandlers((deps) => ({
  'crm.syncLead': async (job) => syncLeadToCrm(deps, String(job.tenantId), String(job.payload.leadId)),
  'setter.leadReceived': async (job) => evaluateSetterStart(deps, String(job.tenantId), String(job.payload.leadId)),
}));
