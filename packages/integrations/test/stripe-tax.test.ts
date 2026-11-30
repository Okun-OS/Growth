/**
 * Stripe-Adapter gegen einen minimalen lokalen Nachbau der Stripe-API (keine echten Zugänge): automatische
 * Umsatzsteuer im Abo, Rechnungsadresse mit sofortiger Steuerort-Prüfung, Austausch der USt-IdNr.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StripePayments, stripeTaxIdType } from '../src/index.js';

const calls: { method: string; path: string; body: URLSearchParams }[] = [];
let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]!;
      calls.push({ method: req.method!, path, body: new URLSearchParams(raw) });
      const send = (obj: unknown) => res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_test' }).end(JSON.stringify(obj));
      if (req.method === 'GET' && path.endsWith('/tax_ids')) return send({ object: 'list', data: [{ id: 'txi_alt', object: 'tax_id', type: 'eu_vat', value: 'DE111111111' }, { id: 'txi_gleich', object: 'tax_id', type: 'eu_vat', value: 'DE 123 456 789' }], has_more: false, url: path });
      if (req.method === 'DELETE') return send({ id: path.split('/').pop(), object: 'tax_id', deleted: true });
      if (path.endsWith('/tax_ids')) return send({ id: 'txi_neu', object: 'tax_id' });
      if (path.startsWith('/v1/customers/')) return send({ id: 'cus_test', object: 'customer' });
      if (path === '/v1/subscriptions') return send({ id: 'sub_test', object: 'subscription', status: 'active' });
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'unbekannt' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const adapter = (automaticTax: boolean) =>
  new StripePayments({ secretKey: 'sk_test_platzhalter', webhookSecret: 'whsec_platzhalter', priceSubscription: 'price_abo', pricePerformance: 'price_lead', meterEventName: 'okun_billable_lead', automaticTax, apiHost: { host: '127.0.0.1', port, protocol: 'http' } });

describe('Stripe Tax', () => {
  it('Abo mit automatischer Umsatzsteuer (abschaltbar)', async () => {
    calls.length = 0;
    await adapter(true).createSubscription({ customerId: 'cus_test', tariff: 'subscription', paymentMethodId: 'pm_test', idempotencyKey: 'sub-1' });
    const sub = calls.find((c) => c.path === '/v1/subscriptions')!;
    expect(sub.body.get('automatic_tax[enabled]')).toBe('true');
    expect(sub.body.get('items[0][price]')).toBe('price_abo');
    calls.length = 0;
    await adapter(false).createSubscription({ customerId: 'cus_test', tariff: 'performance', paymentMethodId: 'pm_test', idempotencyKey: 'sub-2' });
    expect(calls.find((c) => c.path === '/v1/subscriptions')!.body.get('automatic_tax[enabled]')).toBeNull();
  });

  it('Rechnungsadresse mit Steuerort-Prüfung; abweichende USt-IdNr. wird ersetzt, gleiche bleibt', async () => {
    calls.length = 0;
    await adapter(true).updateCustomerBilling({ customerId: 'cus_test', name: 'Sommer Solar GmbH', email: 'rechnung@example.test', address: { line1: 'Sonnenallee 12', postalCode: '10115', city: 'Berlin', country: 'DE' }, vatId: 'DE123456789' });
    const update = calls.find((c) => c.method === 'POST' && c.path === '/v1/customers/cus_test')!;
    expect(update.body.get('address[country]')).toBe('DE');
    expect(update.body.get('address[postal_code]')).toBe('10115');
    expect(update.body.get('tax[validate_location]')).toBe('immediately');
    expect(update.body.get('name')).toBe('Sommer Solar GmbH');
    const deleted = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deleted).toEqual(['/v1/customers/cus_test/tax_ids/txi_alt']);
    // Gleiche Nummer (nur anders formatiert) ist schon vorhanden → nicht erneut anlegen
    expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/tax_ids'))).toHaveLength(0);

    calls.length = 0;
    await adapter(true).updateCustomerBilling({ customerId: 'cus_test', name: 'Bergwerk AG', email: null, address: { line1: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH' }, vatId: 'CHE123456789MWST' });
    const created = calls.find((c) => c.method === 'POST' && c.path.endsWith('/tax_ids'))!;
    expect(created.body.get('type')).toBe('ch_vat');
    expect(created.body.get('value')).toBe('CHE123456789MWST');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);
  });

  it('Steuernummern-Typ je Land', () => {
    expect(stripeTaxIdType('DE')).toBe('eu_vat');
    expect(stripeTaxIdType('CH')).toBe('ch_vat');
    expect(stripeTaxIdType('US')).toBeNull();
  });
});
