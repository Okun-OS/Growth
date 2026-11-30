/** Hilfsfunktionen der E2E-Tests: echte API-Aufrufe über den Web-Proxy (gleiche Cookies wie der Browser). */
import { expect, type APIRequestContext, type BrowserContext } from '@playwright/test';

export const PASSWORD = 'Sicheres-Passwort-2026!';
const H = { 'x-okun-request': '1' };

export function uniqueEmail(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
}

/** Liest einen Bestätigungslink aus der Entwicklungs-Outbox (nur Test/Entwicklung, keine echten E-Mails). */
export async function mailToken(request: APIRequestContext, email: string, pathPart = '/auth/verify'): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const res = await request.get('/api/dev/mail');
    const body = (await res.json()) as { mails: { to: string; text: string }[] };
    const m = body.mails.find((x) => x.to === email && x.text.includes(pathPart))?.text.match(/token=([A-Za-z0-9_-]+)/);
    if (m?.[1]) return m[1];
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Keine E-Mail an ${email} gefunden`);
}

/** Verifiziertes Konto mit eigenem Unternehmen; der Browser-Kontext ist danach angemeldet. */
export async function createAccount(context: BrowserContext, opts: { company?: string; name?: string; tour?: boolean } = {}) {
  const request = context.request;
  const email = uniqueEmail('e2e');
  let res = await request.post('/api/auth/register', { headers: H, data: { email, password: PASSWORD, displayName: opts.name ?? 'E2E Testperson', acceptTerms: true, acceptPrivacy: true } });
  expect(res.ok(), await res.text()).toBeTruthy();
  res = await request.post('/api/auth/verify', { headers: H, data: { token: await mailToken(request, email) } });
  expect(res.ok(), await res.text()).toBeTruthy();
  res = await request.post('/api/auth/login', { headers: H, data: { email, password: PASSWORD } });
  expect(res.ok(), await res.text()).toBeTruthy();
  res = await request.post('/api/workspaces', { headers: H, data: { name: opts.company ?? `E2E Firma ${Date.now().toString(36)}` } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { tenantId, access } = (await res.json()) as { tenantId: string; access?: string };
  // Neue Unternehmen erhalten Zugang erst nach Tarif oder Demo – hier per Testtarif (Testmodus, keine Zahlung)
  if (access === 'pending') await bookSandboxTariff(context);
  // Produkttour nur in Tests zeigen, die sie prüfen (sonst überdeckt sie die Seite beim ersten Aufruf)
  if (!opts.tour) {
    const t = await request.post('/api/me/tour', { headers: H, data: { completed: true } });
    expect(t.ok(), await t.text()).toBeTruthy();
  }
  return { email, tenantId };
}

/** Tarif im Testmodus buchen (Rechnungsdaten, Testzahlungsmethode, verbindliche Bestätigung) */
export async function bookSandboxTariff(context: BrowserContext, tariff: 'subscription' | 'performance' = 'performance') {
  await action(context, 'billing.saveDetails', { companyName: 'E2E Testfirma GmbH', street: 'Teststraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' });
  const start = await action<{ sessionId: string }>(context, 'billing.startTariffSelection', { tariff, acceptTerms: true, returnPath: '/access' });
  const res = await context.request.post('/api/sandbox/payments/complete', { headers: H, data: { sessionId: start.data.sessionId } });
  expect(res.ok(), await res.text()).toBeTruthy();
  await action(context, 'billing.confirmTariff', { tariff, sessionId: start.data.sessionId });
}

/** Führt eine Aktion über das Aktionsregister aus (wie die Web-App). */
export async function action<T = unknown>(context: BrowserContext, name: string, input: unknown): Promise<{ data: T; summary: string }> {
  const res = await context.request.post(`/api/actions/${name}`, { headers: { ...H, 'idempotency-key': crypto.randomUUID() }, data: input as Record<string, unknown> });
  if (!res.ok()) throw new Error(`${name}: ${res.status()} ${await res.text()}`);
  return (await res.json()) as { data: T; summary: string };
}

/** 1×1-PNG für Upload-Tests (gültige Signatur, keine echten Inhalte). */
export const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
