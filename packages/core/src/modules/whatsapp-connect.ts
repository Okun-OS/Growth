/**
 * WhatsApp live verbinden (Embedded Signup, Tech Provider) – Voraussetzung, damit der KI-Setter echte Nachrichten sendet.
 *
 * Ablauf: Die Anmeldeseite öffnet das Meta-Fenster (FB.login mit Konfigurations-ID). Nach „Fertig“ liefert Meta einen
 * Code (5 Minuten gültig) und im Browser die Kennungen von WhatsApp-Business-Konto und Rufnummer. Der Server tauscht den
 * Code, prüft die Kennungen gegen die Freigaben des Tokens, abonniert die Webhooks am Konto, registriert die Rufnummer
 * und speichert den Zugriffsschlüssel verschlüsselt. Der signierte Status bindet den Vorgang an Unternehmen und Nutzer.
 */
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { integrationLogs, integrationResources } from '@okun/db';
import { ExternalServiceError, type DiscoveredResource, type LiveConnectResult } from '@okun/integrations';
import { defineAction, type ActionOutcome } from '../actions/framework.js';
import { writeAudit } from '../audit.js';
import { AppError, precondition } from '../errors.js';
import { liveConfigured } from './integrations.js';
import { applyConnectResult, readOauthState } from './live-connect.js';

export type CompleteWhatsAppResult =
  | { ok: true; connectionId: string; phoneNumber: string | null; warnings: string[] }
  | { ok: false; reason: string; message: string };

const input = z.object({
  code: z.string().min(10).max(4000),
  state: z.string().min(10).max(2000),
  /** Aus der Sitzungsinfo des Meta-Fensters (werden gegen die Freigaben des Tokens geprüft) */
  wabaId: z.string().regex(/^\d{3,30}$/).nullable().optional(),
  phoneNumberId: z.string().regex(/^\d{3,30}$/).nullable().optional(),
});

export const completeWhatsAppSignup = defineAction<typeof input, CompleteWhatsAppResult>({
  name: 'integration.completeWhatsAppSignup',
  title: 'WhatsApp-Rufnummer verbinden',
  description: 'Schließt die Anmeldung bei Meta (WhatsApp Embedded Signup) ab: übernimmt WhatsApp-Business-Konto und Rufnummer, abonniert Webhooks, registriert die Rufnummer und speichert den Zugriffsschlüssel verschlüsselt.',
  input,
  permission: 'integration:manage',
  effect: 'external',
  aiExposed: false,
  async handler(ctx, i): Promise<ActionOutcome<CompleteWhatsAppResult>> {
    const signup = ctx.deps.external.whatsappSignup;
    if (!signup || !liveConfigured(ctx.deps.config, 'whatsapp')) throw new AppError('not_configured', 'Die WhatsApp-Anmeldung ist noch nicht eingerichtet (Meta-App und Embedded-Signup-Konfiguration).');
    const st = readOauthState(ctx.deps, i.state);
    if (!st || st.provider !== 'whatsapp' || st.tenantId !== ctx.tenantId || st.userId !== ctx.actor.userId) throw precondition('Die Anmeldung ist abgelaufen oder gehört zu einer anderen Sitzung. Bitte erneut starten.');
    let result;
    try {
      result = await signup.complete(i.code, { wabaId: i.wabaId ?? null, phoneNumberId: i.phoneNumberId ?? null });
    } catch (err) {
      if (!(err instanceof ExternalServiceError)) throw err;
      const message = `Anmeldung bei WhatsApp fehlgeschlagen: ${err.message}`.slice(0, 1000);
      await ctx.tx.insert(integrationLogs).values({ tenantId: ctx.tenantId, provider: 'whatsapp', level: 'error', action: 'connect', status: 'failure', message, actorType: 'user' });
      return { data: { ok: false, reason: err.code, message: err.message }, summary: message };
    }
    const resources: DiscoveredResource[] = [
      {
        resourceType: 'waba',
        externalId: result.waba.id,
        name: result.waba.name,
        currency: result.waba.currency,
        timezone: null,
        capabilities: { reviewStatus: result.waba.reviewStatus ?? 'unknown' },
        paymentStatus: 'unknown',
        verificationStatus: result.waba.verification === 'verified' ? 'verified' : result.waba.verification ? 'pending' : 'unknown',
        permissionsOk: true,
      },
      ...result.phones.map(
        (p): DiscoveredResource => ({
          resourceType: 'wa_phone_number',
          externalId: p.id,
          name: `${p.display}${p.verifiedName ? ` (${p.verifiedName})` : ''}`,
          currency: null,
          timezone: null,
          capabilities: { status: p.status ?? 'unknown', quality: p.quality ?? 'unknown', nameStatus: p.nameStatus ?? 'unknown', wabaId: p.wabaId },
          paymentStatus: 'unknown',
          verificationStatus: p.nameStatus === 'APPROVED' ? 'verified' : 'pending',
          permissionsOk: p.status === 'CONNECTED',
        }),
      ),
    ];
    const connect: LiveConnectResult = {
      credentials: { accessToken: result.accessToken, ...(result.pin ? { pin: result.pin } : {}) },
      accountLabel: `${result.waba.name}${result.phone ? ` · ${result.phone.display}` : ''}`,
      externalAccountId: result.waba.id,
      scopes: result.scopes,
      tokenExpiresAt: null,
      resources,
      warnings: result.warnings,
      external: { wabaId: result.waba.id },
    };
    const applied = await applyConnectResult(ctx.tx, ctx.deps, ctx.tenantId, 'whatsapp', connect, { userId: ctx.actor.userId });
    // Die im Meta-Fenster gewählte Rufnummer verwenden
    if (result.phone) {
      await ctx.tx.update(integrationResources).set({ selected: 0 }).where(and(eq(integrationResources.connectionId, applied.connectionId), eq(integrationResources.resourceType, 'wa_phone_number')));
      await ctx.tx
        .update(integrationResources)
        .set({ selected: 1 })
        .where(and(eq(integrationResources.connectionId, applied.connectionId), eq(integrationResources.resourceType, 'wa_phone_number'), eq(integrationResources.externalId, result.phone.id)));
    }
    await writeAudit(ctx.tx, { tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.actor.userId, action: 'integration.live_connected', targetType: 'integration_connection', targetId: applied.connectionId, changes: { provider: 'whatsapp', phoneNumbers: applied.counts.phoneNumbers, warnings: result.warnings.length } });
    return {
      data: { ok: true, connectionId: applied.connectionId, phoneNumber: result.phone?.display ?? null, warnings: result.warnings },
      summary: `WhatsApp verbunden${result.phone ? ` – Rufnummer ${result.phone.display}` : ''}${result.warnings.length ? ` (${result.warnings.length} Hinweis${result.warnings.length > 1 ? 'e' : ''})` : ''}`,
      object: { type: 'integration_connection', id: applied.connectionId, linkPath: '/settings/integrations?provider=whatsapp' },
    };
  },
});

export const whatsappConnectActions = [completeWhatsAppSignup];
