/**
 * Eingehende Webhooks für Abrechnung und E-Mail-Zustellung (Livebetrieb).
 *
 * Stripe (B07, SA03): Rechnungen, die Stripe für Abo (199 €/Monat) und Performance-Leads (50 €/Lead) erzeugt, werden in
 * `invoices` gespiegelt (Rechnungsliste des Kunden, Umsätze im Superadmin). Fehlgeschlagene Zahlungen und vom Anbieter
 * beendete Abos werden gemeldet; ein beendetes Abo beendet den Tarifvertrag. Weitergehende Folgen (Mahnwesen, Sperren)
 * sind kommerzielle Regeln und werden nicht erfunden – Kunde und OKUN werden benachrichtigt.
 *
 * Resend: Harte Bounces und Beschwerden sperren die Adresse für weitere E-Mails (`email_suppressions`) und markieren die
 * betroffene Nachricht.
 *
 * Ablauf wie bei den Lead-Webhooks: Signatur prüfen → Ereignis mit externer ID speichern (Duplikate fallen weg) →
 * Verarbeitung im Worker bzw. ohne Mandantenbezug direkt. Die Systemrolle dient nur der Zuordnung zum Unternehmen.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { emailOutbox, emailSuppressions, inboundWebhookEvents, invoices, tariffContracts, withTenant } from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { AppError } from '../errors.js';
import { enqueueJob } from '../jobs.js';
import { writeAudit } from '../audit.js';
import { registerJobHandlers } from '../worker/handlers.js';
import { notify } from './notifications.js';

// ---------------------------------------------------------------- Stripe

export const STRIPE_WEBHOOK_EVENTS = [
  'invoice.finalized',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.voided',
  'invoice.marked_uncollectible',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const;
type StripeEventType = (typeof STRIPE_WEBHOOK_EVENTS)[number];

type InvoiceStatus = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
/** Reihenfolge der Rechnungszustände – ein verspätet zugestelltes älteres Ereignis darf keinen Rückschritt auslösen. */
const STATUS_RANK: Record<InvoiceStatus | 'refunded', number> = { draft: 0, open: 1, uncollectible: 2, paid: 3, void: 3, refunded: 4 };

interface StripeInvoiceLine {
  amount?: number;
  quantity?: number | null;
  period?: { start?: number; end?: number } | null;
  price?: { id?: string } | string | null;
  pricing?: { price_details?: { price?: string | { id?: string } } } | null;
}
interface StripeInvoice {
  id: string;
  number?: string | null;
  customer?: string | { id: string } | null;
  status?: string | null;
  currency?: string | null;
  subtotal?: number | null;
  total?: number | null;
  total_excluding_tax?: number | null;
  tax?: number | null;
  total_taxes?: { amount?: number }[] | null;
  amount_due?: number | null;
  attempt_count?: number | null;
  period_start?: number | null;
  period_end?: number | null;
  invoice_pdf?: string | null;
  status_transitions?: { finalized_at?: number | null; paid_at?: number | null } | null;
  lines?: { data?: StripeInvoiceLine[] } | null;
}
interface StripeSubscription {
  id: string;
  customer?: string | { id: string } | null;
  status?: string | null;
  ended_at?: number | null;
  canceled_at?: number | null;
}

const idOf = (v: string | { id?: string } | null | undefined) => (typeof v === 'string' ? v : (v?.id ?? null));
const priceOf = (l: StripeInvoiceLine) => idOf(l.price as string | { id?: string } | null) ?? idOf(l.pricing?.price_details?.price ?? null);
const toDate = (unix: number | null | undefined) => (typeof unix === 'number' && unix > 0 ? new Date(unix * 1000) : null);

/** Abrechnungsrelevante Felder einer Stripe-Rechnung (ohne Kundenname/-adresse). */
export function summarizeStripeInvoice(inv: StripeInvoice, prices: { subscription?: string; performance?: string }) {
  const lines = inv.lines?.data ?? [];
  const perfLines = prices.performance ? lines.filter((l) => priceOf(l) === prices.performance) : [];
  const subLines = prices.subscription ? lines.filter((l) => priceOf(l) === prices.subscription) : [];
  const kind: 'performance' | 'subscription' | null = perfLines.length ? 'performance' : subLines.length ? 'subscription' : null;
  const relevant = kind === 'performance' ? perfLines : subLines;
  const starts = relevant.map((l) => l.period?.start).filter((n): n is number => typeof n === 'number');
  const ends = relevant.map((l) => l.period?.end).filter((n): n is number => typeof n === 'number');
  const tax = typeof inv.tax === 'number' ? inv.tax : Array.isArray(inv.total_taxes) ? inv.total_taxes.reduce((s, t) => s + (t.amount ?? 0), 0) : null;
  return {
    invoiceId: inv.id,
    customerId: idOf(inv.customer ?? null),
    kind,
    number: inv.number ?? null,
    status: (['draft', 'open', 'paid', 'void', 'uncollectible'].includes(inv.status ?? '') ? inv.status : 'open') as InvoiceStatus,
    currency: (inv.currency ?? 'eur').toUpperCase(),
    quantity: kind === 'performance' ? perfLines.reduce((s, l) => s + (l.quantity ?? 0), 0) : 1,
    netCents: inv.total_excluding_tax ?? inv.subtotal ?? 0,
    taxCents: tax,
    grossCents: inv.total ?? null,
    amountDueCents: inv.amount_due ?? null,
    attempt: inv.attempt_count ?? null,
    periodStart: (starts.length ? Math.min(...starts) : inv.period_start) ?? null,
    periodEnd: (ends.length ? Math.max(...ends) : inv.period_end) ?? null,
    // Nur HTTPS-Links des Anbieters übernehmen (wird im Kundenbereich als Link angezeigt)
    pdfUrl: inv.invoice_pdf && /^https:\/\/[^\s]+$/.test(inv.invoice_pdf) ? inv.invoice_pdf.slice(0, 1000) : null,
    finalizedAt: inv.status_transitions?.finalized_at ?? null,
    paidAt: inv.status_transitions?.paid_at ?? null,
  };
}
export type StripeInvoiceSummary = ReturnType<typeof summarizeStripeInvoice>;

/**
 * Stripe-Webhook entgegennehmen: Signatur prüfen, Ereignis dem Unternehmen zuordnen (über die Stripe-Kunden-ID des
 * Tarifvertrags), speichern und die Verarbeitung im Worker einplanen. Antwortet schnell; Duplikate werden erkannt.
 */
export async function receiveStripeWebhook(deps: CoreDeps, rawBody: string, signature: string | undefined) {
  if (!signature) throw new AppError('unauthenticated', 'Signatur fehlt.');
  let event: { id: string; type: string; data: Record<string, unknown> };
  try {
    event = deps.external.payments.verifyWebhook(rawBody, signature);
  } catch {
    throw new AppError('unauthenticated', 'Ungültige Signatur.');
  }
  if (!(STRIPE_WEBHOOK_EVENTS as readonly string[]).includes(event.type)) return { status: 'ignored' as const };
  const obj = (event.data?.object ?? {}) as StripeInvoice & StripeSubscription;
  const customerId = idOf(obj.customer ?? null);
  const [route] = customerId
    ? await deps.db.system.select({ tenantId: tariffContracts.tenantId }).from(tariffContracts).where(eq(tariffContracts.providerCustomerId, customerId)).limit(1)
    : [];
  const payload = event.type.startsWith('invoice.')
    ? { invoice: summarizeStripeInvoice(obj, { subscription: deps.config.STRIPE_PRICE_SUBSCRIPTION, performance: deps.config.STRIPE_PRICE_PERFORMANCE }) }
    : { subscription: { id: obj.id, customerId, status: obj.status ?? null, endedAt: obj.ended_at ?? obj.canceled_at ?? null } };
  const [ev] = await deps.db.system
    .insert(inboundWebhookEvents)
    .values({
      provider: 'stripe',
      externalEventId: event.id,
      tenantId: route?.tenantId ?? null,
      eventType: event.type,
      signatureValid: true,
      status: route ? 'received' : 'ignored',
      error: route ? null : 'Stripe-Kunde keinem Unternehmen zugeordnet',
      payloadRedacted: payload,
    })
    .onConflictDoNothing()
    .returning({ id: inboundWebhookEvents.id });
  if (!ev) return { status: 'duplicate' as const };
  if (!route) return { status: 'ignored' as const };
  await enqueueJob(deps.db.system, 'billing.stripeEvent', { tenantId: route.tenantId, payload: { eventId: ev.id }, singletonKey: `stripe-event:${event.id}`, maxAttempts: 8 });
  return { status: 'accepted' as const };
}

const eur = (cents: number | null) => (cents === null ? '' : (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));

/** Verarbeitung eines gespeicherten Stripe-Ereignisses im Mandantenkontext (RLS). */
export async function processStripeEvent(deps: CoreDeps, eventRowId: string) {
  const [row] = await deps.db.system.select().from(inboundWebhookEvents).where(eq(inboundWebhookEvents.id, eventRowId));
  if (!row || row.provider !== 'stripe' || !row.tenantId) return { skipped: 'not_found' };
  if (row.status === 'processed' || row.status === 'ignored') return { skipped: row.status };
  const tenantId = row.tenantId;
  const type = row.eventType as StripeEventType;
  const payload = row.payloadRedacted as { invoice?: StripeInvoiceSummary; subscription?: { id: string; status: string | null; endedAt: number | null } };
  let outcome: 'processed' | 'ignored' = 'processed';
  let note: string | null = null;

  await withTenant(deps.db.app, { tenantId }, async (tx) => {
    if (payload.invoice) {
      const inv = payload.invoice;
      if (!inv.kind) {
        outcome = 'ignored';
        note = 'Rechnung ohne OKUN-Tarifposition (Preis-ID unbekannt)';
        return;
      }
      const key = `stripe:${inv.invoiceId}`;
      const values = {
        number: inv.number,
        kind: inv.kind,
        periodStart: toDate(inv.periodStart) ?? new Date(),
        periodEnd: toDate(inv.periodEnd) ?? toDate(inv.periodStart) ?? new Date(),
        quantity: inv.quantity,
        netCents: inv.netCents,
        taxCents: inv.taxCents,
        grossCents: inv.grossCents,
        currency: inv.currency,
        providerInvoiceId: inv.invoiceId,
        pdfUrl: inv.pdfUrl,
        issuedAt: toDate(inv.finalizedAt),
        paidAt: toDate(inv.paidAt),
      };
      const [existing] = await tx.select({ id: invoices.id, status: invoices.status }).from(invoices).where(eq(invoices.idempotencyKey, key)).for('update');
      if (!existing) {
        await tx.insert(invoices).values({ tenantId, provider: 'stripe', idempotencyKey: key, status: inv.status, ...values });
      } else {
        // Verspätete ältere Ereignisse setzen den Status nicht zurück; fehlende Angaben werden ergänzt
        const keep = STATUS_RANK[existing.status] > STATUS_RANK[inv.status];
        await tx
          .update(invoices)
          .set({ ...values, status: keep ? existing.status : inv.status, ...(keep ? { paidAt: undefined } : {}) })
          .where(eq(invoices.id, existing.id));
      }
      if (type === 'invoice.payment_failed') {
        const label = inv.number ? `Rechnung ${inv.number}` : 'deine aktuelle Rechnung';
        await notify(tx, {
          tenantId,
          type: 'billing',
          title: 'Zahlung fehlgeschlagen',
          body: `Die Zahlung für ${label}${inv.amountDueCents !== null ? ` über ${eur(inv.amountDueCents)}` : ''} konnte nicht eingezogen werden. Bitte prüfe deine Zahlungsmethode.`,
          linkPath: '/settings/billing',
          dedupeKey: `stripe-payment-failed:${inv.invoiceId}:${inv.attempt ?? 0}`,
        });
        await writeAudit(tx, { tenantId, actorType: 'system', actorId: null, action: 'billing.payment_failed', targetType: 'invoice', targetId: null, changes: { invoice: inv.number ?? inv.invoiceId, attempt: inv.attempt } });
      }
      return;
    }
    if (payload.subscription) {
      const sub = payload.subscription;
      const [contract] = await tx
        .select({ id: tariffContracts.id, status: tariffContracts.status, tariff: tariffContracts.tariff })
        .from(tariffContracts)
        .where(eq(tariffContracts.providerSubscriptionId, sub.id))
        .limit(1);
      if (!contract) {
        outcome = 'ignored';
        note = 'Abo keinem Tarifvertrag zugeordnet';
        return;
      }
      if (type === 'customer.subscription.deleted') {
        if (!['active', 'pending_payment_method'].includes(contract.status)) {
          outcome = 'ignored';
          note = 'Tarifvertrag bereits beendet';
          return;
        }
        // Das Abo existiert beim Zahlungsanbieter nicht mehr – der Vertrag endet tatsächlich
        await tx
          .update(tariffContracts)
          .set({ status: 'ended', effectiveTo: toDate(sub.endedAt) ?? new Date() })
          .where(and(eq(tariffContracts.id, contract.id), inArray(tariffContracts.status, ['active', 'pending_payment_method'])));
        await notify(tx, {
          tenantId,
          type: 'billing',
          title: 'Tarif beim Zahlungsanbieter beendet',
          body: 'Dein Tarif wurde bei Stripe beendet. Bitte wähle unter Abrechnung erneut einen Tarif, damit Kampagnen weiterlaufen können.',
          linkPath: '/settings/billing',
          dedupeKey: `stripe-subscription-ended:${sub.id}`,
        });
        await writeAudit(tx, { tenantId, actorType: 'system', actorId: null, action: 'billing.subscription_ended_by_provider', targetType: 'tariff_contract', targetId: contract.id, changes: { providerStatus: sub.status } });
        return;
      }
      if (sub.status === 'past_due' || sub.status === 'unpaid') {
        await notify(tx, {
          tenantId,
          type: 'billing',
          title: 'Zahlung offen',
          body: 'Für deinen Tarif ist eine Zahlung offen. Bitte prüfe deine Zahlungsmethode unter Abrechnung.',
          linkPath: '/settings/billing',
          dedupeKey: `stripe-subscription-${sub.status}:${sub.id}`,
        });
        await writeAudit(tx, { tenantId, actorType: 'system', actorId: null, action: 'billing.subscription_payment_issue', targetType: 'tariff_contract', targetId: contract.id, changes: { providerStatus: sub.status } });
        return;
      }
      outcome = 'ignored';
      note = `Abo-Status ${sub.status ?? 'unbekannt'} ohne Handlungsbedarf`;
    }
  });
  await deps.db.system.update(inboundWebhookEvents).set({ status: outcome, error: note, processedAt: new Date() }).where(eq(inboundWebhookEvents.id, eventRowId));
  return { outcome };
}

registerJobHandlers((deps) => ({
  'billing.stripeEvent': async (job) => processStripeEvent(deps, String(job.payload.eventId ?? '')),
}));

// ---------------------------------------------------------------- Resend (Svix-Signatur)

/** Prüft eine Svix-Signatur (Resend): HMAC-SHA256 über „id.zeitstempel.körper“, höchstens 5 Minuten alt. */
export function verifySvixSignature(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, rawBody: string, nowMs = Date.now()): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return false;
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64'));
  return signature.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

interface ResendEvent {
  type?: string;
  data?: { email_id?: string; to?: string[] | string; bounce?: { type?: string } | null };
}

/**
 * Resend-Webhook: harte Bounces und Beschwerden sperren die Empfängeradresse; die Nachricht im Postausgang wird markiert.
 * Vorübergehende Bounces (z. B. Postfach voll) sperren nicht.
 */
export async function receiveResendWebhook(deps: CoreDeps, rawBody: string, headers: { id?: string; timestamp?: string; signature?: string }) {
  const secret = deps.config.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new AppError('not_configured', 'Resend-Webhooks sind nicht konfiguriert.');
  if (!verifySvixSignature(secret, headers, rawBody)) throw new AppError('unauthenticated', 'Ungültige Signatur.');
  let event: ResendEvent;
  try {
    event = JSON.parse(rawBody) as ResendEvent;
  } catch {
    throw new AppError('validation', 'Unbekanntes Webhook-Format.');
  }
  const type = String(event.type ?? '');
  const transient = /transient|temporary|soft/i.test(String(event.data?.bounce?.type ?? ''));
  const relevant = (type === 'email.bounced' && !transient) || type === 'email.complained';
  const [ev] = await deps.db.system
    .insert(inboundWebhookEvents)
    .values({
      provider: 'resend',
      externalEventId: headers.id!.slice(0, 200),
      tenantId: null,
      eventType: type.slice(0, 60) || 'unbekannt',
      signatureValid: true,
      status: relevant ? 'received' : 'ignored',
      payloadRedacted: { type, emailId: event.data?.email_id ?? null, bounceType: event.data?.bounce?.type ?? null },
    })
    .onConflictDoNothing()
    .returning({ id: inboundWebhookEvents.id });
  if (!ev) return { status: 'duplicate' as const };
  if (!relevant) return { status: 'ignored' as const };
  const recipients = (Array.isArray(event.data?.to) ? event.data.to : [event.data?.to]).filter((x): x is string => typeof x === 'string' && x.includes('@')).map((x) => x.trim().toLowerCase().slice(0, 254));
  const reason = type === 'email.complained' ? ('complaint' as const) : ('bounce' as const);
  for (const email of recipients) await deps.db.system.insert(emailSuppressions).values({ email, reason }).onConflictDoNothing();
  if (event.data?.email_id) {
    await deps.db.system
      .update(emailOutbox)
      .set({ status: reason === 'complaint' ? 'complained' : 'bounced' })
      .where(eq(emailOutbox.providerMessageId, String(event.data.email_id).slice(0, 200)));
  }
  await deps.db.system.update(inboundWebhookEvents).set({ status: 'processed', processedAt: new Date() }).where(eq(inboundWebhookEvents.id, ev.id));
  return { status: 'processed' as const, suppressed: recipients.length };
}
