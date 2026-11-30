/**
 * Webhooks für den Livebetrieb: Stripe (Rechnungen, Zahlungsstatus, Abo-Ende) und Resend (Bounces, Beschwerden).
 * Stripe läuft im Test über den Sandbox-Adapter mit derselben Signaturprüfung (Zeitstempel + HMAC); keine echten Zugänge.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { auditLog, emailOutbox, emailSuppressions, inboundWebhookEvents, invoices, jobs, notifications, tariffContracts } from '@okun/db';
import { buildServer } from '../src/server.js';
import { buildJobHandlers, createCore, JobWorker, loadConfig, receiveResendWebhook, sendEmail, silentLogger, verifySvixSignature } from '../../../packages/core/src/index.js';
import { createUserWithTenant, uniqueEmail } from '../../../packages/core/test/helpers.js';

// Nur Testwerte
const RESEND_SECRET = `whsec_${Buffer.from('resend-testgeheimnis-0123456789abcdef').toString('base64')}`;
const deps = createCore(
  loadConfig({ ...process.env, RESEND_WEBHOOK_SECRET: RESEND_SECRET, STRIPE_PRICE_SUBSCRIPTION: 'price_abo_test', STRIPE_PRICE_PERFORMANCE: 'price_lead_test' }),
  { log: silentLogger },
);
const STRIPE_SECRET = deps.config.STRIPE_WEBHOOK_SECRET ?? 'sandbox-webhook-secret';
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer(deps);
});
afterAll(async () => {
  await app.close();
});

const stripeSig = (body: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', STRIPE_SECRET).update(`${t}.${body}`).digest('hex')}`;
const postStripe = (event: unknown, sig?: string) => {
  const body = JSON.stringify(event);
  return app.inject({ method: 'POST', url: '/api/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': sig ?? stripeSig(body) }, payload: body });
};
async function drain() {
  // Nur die Stripe-Ereignisse verarbeiten (andere Testdateien hinterlassen eigene Jobs in der gemeinsamen Datenbank)
  const worker = new JobWorker(deps.db.system, buildJobHandlers(deps), { workerId: 'stripe-test', pollIntervalMs: 10, batchSize: 50, queues: ['billing.stripeEvent', 'notifications.email'] });
  for (let i = 0; i < 5; i++) if (!(await worker.runOnce())) break;
}

async function stripeCustomer(tariff: 'performance' | 'subscription' = 'performance') {
  const t = await createUserWithTenant(deps);
  const customer = `cus_test_${randomUUID().slice(0, 8)}`;
  const subscription = `sub_test_${randomUUID().slice(0, 8)}`;
  const [c] = await deps.db.system
    .insert(tariffContracts)
    .values({
      tenantId: t.tenantId,
      tariff,
      status: 'active',
      priceCents: tariff === 'performance' ? 5000 : 19900,
      effectiveFrom: new Date(Date.now() - 30 * 86400_000),
      termsVersion: 'test',
      acceptedAt: new Date(),
      paymentProvider: 'stripe',
      providerCustomerId: customer,
      providerSubscriptionId: subscription,
    })
    .returning({ id: tariffContracts.id });
  return { ...t, customer, subscription, contractId: c!.id };
}

const now = Math.floor(Date.now() / 1000);
function invoiceEvent(type: string, inv: { id: string; customer: string; status: string; price?: string; quantity?: number; paidAt?: number | null }, eventId = `evt_${randomUUID()}`) {
  const qty = inv.quantity ?? 3;
  const net = qty * 5000;
  return {
    id: eventId,
    type,
    data: {
      object: {
        id: inv.id,
        object: 'invoice',
        customer: inv.customer,
        number: 'OKUN-2026-0001',
        status: inv.status,
        currency: 'eur',
        subtotal: net,
        total_excluding_tax: net,
        total: Math.round(net * 1.19),
        total_taxes: [{ amount: Math.round(net * 0.19) }],
        amount_due: Math.round(net * 1.19),
        attempt_count: 1,
        period_start: now - 86400,
        period_end: now,
        invoice_pdf: 'https://pay.stripe.com/invoice/test/pdf',
        status_transitions: { finalized_at: now - 60, paid_at: inv.paidAt ?? null },
        // neue API-Form (pricing.price_details.price) – die alte (price.id) wird ebenso verstanden
        lines: { data: [{ amount: net, quantity: qty, period: { start: now - 30 * 86400, end: now }, pricing: { price_details: { price: inv.price ?? 'price_lead_test' } } }] },
        customer_email: 'nicht-speichern@example.test',
      },
    },
  };
}

describe('Stripe-Webhook (Rechnungen und Abo-Status)', () => {
  it('lehnt fehlende oder falsche Signaturen ab', async () => {
    const ev = invoiceEvent('invoice.paid', { id: 'in_x', customer: 'cus_x', status: 'paid' });
    expect((await postStripe(ev, 't=1,v1=abc')).statusCode).toBe(401);
    const body = JSON.stringify(ev);
    expect((await app.inject({ method: 'POST', url: '/api/webhooks/stripe', headers: { 'content-type': 'application/json' }, payload: body })).statusCode).toBe(401);
    // Veraltete Signatur (Wiederholungsangriff)
    expect((await postStripe(ev, stripeSig(body, now - 3600))).statusCode).toBe(401);
  });

  it('spiegelt Rechnungen: offen → bezahlt; verspätete ältere Ereignisse setzen nichts zurück; Duplikate fallen weg', async () => {
    const c = await stripeCustomer();
    const invId = `in_${randomUUID().slice(0, 10)}`;
    const finalized = invoiceEvent('invoice.finalized', { id: invId, customer: c.customer, status: 'open' });
    let res = await postStripe(finalized);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ received: true, status: 'accepted' });
    await drain();
    let [inv] = await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, invId));
    expect(inv).toMatchObject({ tenantId: c.tenantId, kind: 'performance', status: 'open', quantity: 3, netCents: 15000, taxCents: 2850, grossCents: 17850, currency: 'EUR', provider: 'stripe', number: 'OKUN-2026-0001' });
    expect(inv!.issuedAt).toBeInstanceOf(Date);

    // Gleiches Ereignis erneut → Duplikat, keine zweite Verarbeitung
    res = await postStripe(finalized);
    expect(res.json().status).toBe('duplicate');

    await postStripe(invoiceEvent('invoice.paid', { id: invId, customer: c.customer, status: 'paid', paidAt: now }));
    await drain();
    [inv] = await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, invId));
    expect(inv!.status).toBe('paid');
    expect(inv!.paidAt).toBeInstanceOf(Date);

    // Verspätet zugestelltes „finalized“ (neue Ereignis-ID, alter Stand) → bleibt bezahlt
    await postStripe(invoiceEvent('invoice.finalized', { id: invId, customer: c.customer, status: 'open' }));
    await drain();
    [inv] = await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, invId));
    expect(inv!.status).toBe('paid');
    expect(inv!.paidAt).toBeInstanceOf(Date);
    expect(await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, invId))).toHaveLength(1);

    // Gespeichertes Ereignis enthält keine Kundendaten
    const [stored] = await deps.db.system.select().from(inboundWebhookEvents).where(eq(inboundWebhookEvents.externalEventId, finalized.id));
    expect(JSON.stringify(stored!.payloadRedacted)).not.toContain('example.test');
    expect(stored!.status).toBe('processed');
  });

  it('fehlgeschlagene Zahlung: Benachrichtigung und Audit; Abo-Rechnung wird als Abo erkannt', async () => {
    const c = await stripeCustomer('subscription');
    const invId = `in_${randomUUID().slice(0, 10)}`;
    await postStripe(invoiceEvent('invoice.payment_failed', { id: invId, customer: c.customer, status: 'open', price: 'price_abo_test', quantity: 1 }));
    await drain();
    const [inv] = await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, invId));
    expect(inv).toMatchObject({ kind: 'subscription', status: 'open', quantity: 1 });
    const notes = await deps.db.system.select().from(notifications).where(and(eq(notifications.tenantId, c.tenantId), eq(notifications.title, 'Zahlung fehlgeschlagen')));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain('OKUN-2026-0001');
    expect(notes[0]!.linkPath).toBe('/settings/billing');
    const audits = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.tenantId, c.tenantId), eq(auditLog.action, 'billing.payment_failed')));
    expect(audits).toHaveLength(1);
  });

  it('Abo beim Anbieter beendet → Tarifvertrag endet, Kunde wird informiert; offene Zahlung → Hinweis', async () => {
    const c = await stripeCustomer('subscription');
    await postStripe({ id: `evt_${randomUUID()}`, type: 'customer.subscription.updated', data: { object: { id: c.subscription, customer: c.customer, status: 'past_due' } } });
    await drain();
    expect(await deps.db.system.select().from(notifications).where(and(eq(notifications.tenantId, c.tenantId), eq(notifications.title, 'Zahlung offen')))).toHaveLength(1);
    let [contract] = await deps.db.system.select().from(tariffContracts).where(eq(tariffContracts.id, c.contractId));
    expect(contract!.status).toBe('active');

    await postStripe({ id: `evt_${randomUUID()}`, type: 'customer.subscription.deleted', data: { object: { id: c.subscription, customer: c.customer, status: 'canceled', ended_at: now } } });
    await drain();
    [contract] = await deps.db.system.select().from(tariffContracts).where(eq(tariffContracts.id, c.contractId));
    expect(contract!.status).toBe('ended');
    expect(contract!.effectiveTo).toBeInstanceOf(Date);
    expect(await deps.db.system.select().from(notifications).where(and(eq(notifications.tenantId, c.tenantId), eq(notifications.title, 'Tarif beim Zahlungsanbieter beendet')))).toHaveLength(1);

    // Erneutes Ende (andere Ereignis-ID) ändert nichts mehr
    const again = { id: `evt_${randomUUID()}`, type: 'customer.subscription.deleted', data: { object: { id: c.subscription, customer: c.customer, status: 'canceled' } } };
    await postStripe(again);
    await drain();
    const [ev] = await deps.db.system.select().from(inboundWebhookEvents).where(eq(inboundWebhookEvents.externalEventId, again.id));
    expect(ev).toMatchObject({ status: 'ignored', error: 'Tarifvertrag bereits beendet' });
  });

  it('unbekannte Kunden, fremde Preise und andere Ereignistypen werden nicht verbucht', async () => {
    const unknown = invoiceEvent('invoice.paid', { id: `in_${randomUUID().slice(0, 10)}`, customer: 'cus_unbekannt', status: 'paid' });
    expect((await postStripe(unknown)).json().status).toBe('ignored');
    const [ev] = await deps.db.system.select().from(inboundWebhookEvents).where(eq(inboundWebhookEvents.externalEventId, unknown.id));
    expect(ev).toMatchObject({ status: 'ignored', tenantId: null });

    expect((await postStripe({ id: `evt_${randomUUID()}`, type: 'customer.created', data: { object: { id: 'cus_neu' } } })).json().status).toBe('ignored');

    const c = await stripeCustomer();
    const foreign = invoiceEvent('invoice.finalized', { id: `in_${randomUUID().slice(0, 10)}`, customer: c.customer, status: 'open', price: 'price_einmalig' });
    await postStripe(foreign);
    await drain();
    expect(await deps.db.system.select().from(invoices).where(eq(invoices.providerInvoiceId, foreign.data.object.id))).toHaveLength(0);
    const [fe] = await deps.db.system.select().from(inboundWebhookEvents).where(eq(inboundWebhookEvents.externalEventId, foreign.id));
    expect(fe!.status).toBe('ignored');
    expect(await deps.db.system.select().from(jobs).where(and(eq(jobs.queue, 'billing.stripeEvent'), eq(jobs.status, 'queued')))).toHaveLength(0);
  });
});

describe('Resend-Webhook (Bounces und Beschwerden)', () => {
  const key = Buffer.from(RESEND_SECRET.slice(6), 'base64');
  const sign = (id: string, ts: string, body: string) => `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
  const postResend = (event: unknown, opts: { id?: string; ts?: number; sig?: string } = {}) => {
    const body = JSON.stringify(event);
    const id = opts.id ?? `msg_${randomUUID()}`;
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    return app.inject({ method: 'POST', url: '/api/webhooks/resend', headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': opts.sig ?? sign(id, ts, body) }, payload: body });
  };
  async function sentMail(to: string) {
    const { id } = await sendEmail(deps, { to, template: 'notification', data: { title: 'Test', body: 'Test', url: '' } });
    const providerId = `em_${randomUUID().slice(0, 12)}`;
    await deps.db.system.update(emailOutbox).set({ providerMessageId: providerId }).where(eq(emailOutbox.id, id));
    return { outboxId: id, providerId };
  }

  it('harter Bounce sperrt die Adresse; weitere E-Mails werden unterdrückt', async () => {
    const to = uniqueEmail('bounce');
    const m = await sentMail(to);
    const res = await postResend({ type: 'email.bounced', data: { email_id: m.providerId, to: [to.toUpperCase()], bounce: { type: 'Permanent' } } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'processed', suppressed: 1 });
    const [sup] = await deps.db.system.select().from(emailSuppressions).where(eq(emailSuppressions.email, to));
    expect(sup!.reason).toBe('bounce');
    const [row] = await deps.db.system.select({ status: emailOutbox.status }).from(emailOutbox).where(eq(emailOutbox.id, m.outboxId));
    expect(row!.status).toBe('bounced');
    expect((await sendEmail(deps, { to, template: 'notification', data: { title: 'Noch mal', body: 'x', url: '' } })).status).toBe('suppressed');
  });

  it('Beschwerde sperrt; vorübergehender Bounce sperrt nicht; Duplikate und andere Ereignisse bleiben folgenlos', async () => {
    const complainer = uniqueEmail('beschwerde');
    await postResend({ type: 'email.complained', data: { email_id: 'em_x', to: [complainer] } });
    const [sup] = await deps.db.system.select().from(emailSuppressions).where(eq(emailSuppressions.email, complainer));
    expect(sup!.reason).toBe('complaint');

    const soft = uniqueEmail('voll');
    expect((await postResend({ type: 'email.bounced', data: { email_id: 'em_y', to: [soft], bounce: { type: 'Transient' } } })).json().status).toBe('ignored');
    expect(await deps.db.system.select().from(emailSuppressions).where(eq(emailSuppressions.email, soft))).toHaveLength(0);

    const id = `msg_${randomUUID()}`;
    const ev = { type: 'email.delivered', data: { email_id: 'em_z', to: [soft] } };
    expect((await postResend(ev, { id })).json().status).toBe('ignored');
    expect((await postResend(ev, { id })).json().status).toBe('duplicate');
  });

  it('prüft Signatur und Alter; ohne Geheimnis nicht konfiguriert', async () => {
    const ev = { type: 'email.bounced', data: { email_id: 'em_a', to: [uniqueEmail('x')] } };
    expect((await postResend(ev, { sig: 'v1,ZmFsc2No' })).statusCode).toBe(401);
    expect((await postResend(ev, { ts: Math.floor(Date.now() / 1000) - 600 })).statusCode).toBe(401);
    // Mehrere Signaturen im Header (Schlüsselwechsel): eine gültige genügt
    const body = JSON.stringify(ev);
    const ts = String(Math.floor(Date.now() / 1000));
    expect(verifySvixSignature(RESEND_SECRET, { id: 'msg_1', timestamp: ts, signature: `v1,falsch ${sign('msg_1', ts, body)}` }, body)).toBe(true);
    const unconfigured = { ...deps, config: { ...deps.config, RESEND_WEBHOOK_SECRET: undefined } };
    await expect(receiveResendWebhook(unconfigured, body, { id: 'msg_2', timestamp: ts, signature: sign('msg_2', ts, body) })).rejects.toMatchObject({ code: 'not_configured' });
  });
});
