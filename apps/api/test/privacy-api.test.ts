/**
 * Datenschutz-Endpunkte (SA39, LC25, LC28, LC39): Rollen, Auskunft als Download, Anhang-Upload mit Typprüfung,
 * Fristen-Vorschau und Löschung über das Aktionsregister.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { emailOutbox, tenants } from '@okun/db';
import { buildServer } from '../src/server.js';
import { createUserWithTenant, latestMailLink, testCore, uniqueEmail, TEST_PASSWORD } from '../../../packages/core/test/helpers.js';
import { buildTenantExport, registerUser, verifyEmail } from '../../../packages/core/src/index.js';

const deps = testCore();
let app: FastifyInstance;
const H = { 'x-okun-request': '1', 'content-type': 'application/json' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

beforeAll(async () => {
  app = await buildServer(deps);
});

async function loginCookie(email: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email, password: TEST_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

const action = (cookie: string, name: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/actions/${name}`, headers: { ...H, cookie, 'idempotency-key': crypto.randomUUID() }, payload: payload as object });

function multipart(filename: string, mime: string, data: Buffer) {
  const boundary = `----okun${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`);
  return { payload: Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)]), contentType: `multipart/form-data; boundary=${boundary}` };
}

describe('Datenschutz-API', () => {
  it('Inhaber: Auskunft als JSON-Download, Anhang hochladen, Vorschau, Löschung; Vertrieb ohne Datenschutzrechte', async () => {
    const owner = await createUserWithTenant(deps);
    const cookie = await loginCookie(owner.email);
    const created = await action(cookie, 'lead.createManual', { firstName: 'Paula', lastName: 'Probe', email: uniqueEmail('paula'), phone: '+49 160 5550123' });
    expect(created.statusCode).toBe(200);
    const leadId = (created.json() as { data: { leadId: string } }).data.leadId;

    let res = await app.inject({ method: 'GET', url: `/api/leads/${leadId}/privacy-export`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="okun-datenauskunft-/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ format: 'okun-growth/datenauskunft', kontakt: { vorname: 'Paula', nachname: 'Probe' } });

    // Anhang: erlaubter Typ wird angehängt, unzulässiger abgelehnt
    const ok = multipart('angebot.png', 'image/png', PNG);
    res = await app.inject({ method: 'POST', url: `/api/leads/${leadId}/attachments`, headers: { 'x-okun-request': '1', cookie, 'content-type': ok.contentType }, payload: ok.payload });
    expect(res.statusCode).toBe(200);
    const bad = multipart('skript.sh', 'application/x-sh', Buffer.from('#!/bin/sh\necho hallo\n'));
    res = await app.inject({ method: 'POST', url: `/api/leads/${leadId}/attachments`, headers: { 'x-okun-request': '1', cookie, 'content-type': bad.contentType }, payload: bad.payload });
    expect(res.statusCode).toBe(422);
    res = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    const detail = res.json() as { attachments: { assetId: string; name: string }[] };
    expect(detail.attachments.map((a) => a.name)).toEqual(['angebot.png']);
    res = await app.inject({ method: 'GET', url: `/api/assets/${detail.attachments[0]!.assetId}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');

    res = await app.inject({ method: 'POST', url: '/api/privacy/preview', headers: { ...H, cookie }, payload: { leadRetentionMonths: 24, excludeCustomers: true, messageRetentionMonths: null, importRetentionMonths: null } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ contacts: 0 });

    // Vertriebsrolle: Leads ja, Datenschutzverwaltung nein
    const salesEmail = uniqueEmail('sales');
    await action(cookie, 'team.invite', { email: salesEmail, role: 'sales' });
    const [mail] = await deps.db.system.select().from(emailOutbox).where(eq(emailOutbox.toEmail, salesEmail));
    const token = mail!.bodyText.match(/token=([A-Za-z0-9_-]+)/)![1]!;
    await registerUser(deps, { email: salesEmail, password: TEST_PASSWORD, displayName: 'Sam Sales', acceptTerms: true, acceptPrivacy: true });
    await verifyEmail(deps, await latestMailLink(deps, salesEmail, '/auth/verify'));
    const salesCookie = await loginCookie(salesEmail);
    res = await app.inject({ method: 'POST', url: '/api/invitations/accept', headers: { ...H, cookie: salesCookie }, payload: { token } });
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: salesCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/privacy', headers: { cookie: salesCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/leads/${leadId}/privacy-export`, headers: { cookie: salesCookie } })).statusCode).toBe(403);
    expect((await action(salesCookie, 'privacy.eraseContact', { leadId, reason: 'subject_request', keepSuppression: true, confirm: true })).statusCode).toBe(403);

    // Inhaber löscht; Übersicht zeigt Auskunft und Löschung im Register
    res = await action(cookie, 'privacy.eraseContact', { leadId, reason: 'subject_request', keepSuppression: true, confirm: true });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    expect(res.json()).toMatchObject({ lead: { erasedAt: expect.any(String) }, contact: { firstName: '', email: null }, attachments: [] });
    res = await app.inject({ method: 'GET', url: '/api/privacy', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { requests: { kind: string }[] }).requests.map((r) => r.kind).sort()).toEqual(['access', 'erasure']);
  });

  it('Komplettexport: anfordern, Liste, ZIP-Download mit sicheren Headern; fremder Mandant erhält 404', async () => {
    const owner = await createUserWithTenant(deps);
    const cookie = await loginCookie(owner.email);
    let res = await action(cookie, 'privacy.requestTenantExport', { includeFiles: false });
    expect(res.statusCode).toBe(200);
    const exportId = (res.json() as { data: { exportId: string } }).data.exportId;
    res = await app.inject({ method: 'GET', url: `/api/privacy/exports/${exportId}/download`, headers: { cookie } });
    expect(res.statusCode).toBe(412);
    await buildTenantExport(deps, owner.tenantId, exportId);
    res = await app.inject({ method: 'GET', url: '/api/privacy/exports', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([expect.objectContaining({ id: exportId, status: 'ready', expired: false })]);
    res = await app.inject({ method: 'GET', url: `/api/privacy/exports/${exportId}/download`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="okun-growth-komplettexport-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.rawPayload.subarray(0, 2).toString()).toBe('PK');

    const stranger = await createUserWithTenant(deps);
    const strangerCookie = await loginCookie(stranger.email);
    expect((await app.inject({ method: 'GET', url: `/api/privacy/exports/${exportId}/download`, headers: { cookie: strangerCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/privacy/exports', headers: { cookie: strangerCookie } })).json()).toEqual([]);
  });

  it('Kontoschließung: Antrag über die Aktionsroute, Status, Rücknahme; geschlossenes Konto sperrt den Kundenbereich', async () => {
    const owner = await createUserWithTenant(deps);
    const cookie = await loginCookie(owner.email);
    const [t] = await deps.db.system.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, owner.tenantId));
    let res = await action(cookie, 'account.requestClosure', { reason: 'too_expensive', comment: '', confirmName: t!.name, acknowledge: true });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: '/api/account/closure', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ current: { status: 'requested', reason: 'too_expensive' }, blockers: [], graceDays: deps.config.TENANT_PURGE_GRACE_DAYS });
    expect((await action(cookie, 'account.withdrawClosure', {})).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/account/closure', headers: { cookie } })).json()).toMatchObject({ current: null });

    await deps.db.system.update(tenants).set({ status: 'cancelled' }).where(eq(tenants.id, owner.tenantId));
    res = await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { details: { reason: 'tenant_suspended' } } });
  });
});
