/**
 * Komplettexport der Unternehmensdaten (SA39, U39): Inhalt der ZIP-Datei, keine Geheimnisse, keine Daten
 * anderer Mandanten, Rechte (nur Owner/Admin, nicht Growth AI), protokollierter Download, Ablauf und Bereinigung.
 */
import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { auditLog, integrationConnections, tenantExports, webhookEndpoints, withTenant, type Tx } from '@okun/db';
import { buildJobHandlers, buildTenantExport, downloadTenantExport, listTenantExports, runAction, storeLeadAttachment, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore, uniqueEmail } from './helpers.js';

const deps = testCore();
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: (x: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId: u.tenantId, userId: u.userId }, fn);
  return { ...u, run, tx, actor };
}

function unzip(buf: Buffer) {
  const files = unzipSync(new Uint8Array(buf));
  return { names: Object.keys(files), text: (n: string) => strFromU8(files[n]!), raw: files };
}

describe('Komplettexport (SA39, U39)', () => {
  it('exportiert alle Mandantendaten mit Dateien, ohne Geheimnisse und ohne Daten anderer Mandanten', async () => {
    const t = await setup();
    const other = await setup();
    await other.run('lead.createManual', { firstName: 'Fremdkontakt', lastName: 'Zyxwvu', email: uniqueEmail('fremd'), phone: '+49 151 99887766' });

    const lead = await t.run<{ leadId: string }>('lead.createManual', { firstName: 'Erika', lastName: 'Exportfrau', email: uniqueEmail('erika'), phone: '+49 151 12312399', note: 'Ruft am Montag zurück' });
    await storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'grundriss.png', declaredMime: 'image/png' }).then((a) => t.run('lead.attachFile', { leadId: lead.data.leadId, assetId: a.id }));
    const key = await t.run('apiKey.create', { name: 'CRM-Anbindung', scopes: ['leads:read'] });
    const plainKey = String((key as { ephemeral?: { key?: string } }).ephemeral?.key ?? '');
    expect(plainKey).toMatch(/^okg_/);
    const secret = deps.crypto.encrypt('whsec_geheim_export_123');
    const creds = deps.crypto.encrypt(JSON.stringify({ accessToken: 'tok-geheim-export-456' }));
    await t.tx(async (x) => {
      await x.insert(webhookEndpoints).values({ tenantId: t.tenantId, url: 'https://hooks.example.test/okun', events: ['lead.created'], secretEncrypted: secret });
      await x.insert(integrationConnections).values({ tenantId: t.tenantId, provider: 'hubspot', mode: 'sandbox', status: 'connected', credentialsEncrypted: creds });
    });

    // Rechte: Growth AI und Betrachter dürfen keinen Export anfordern
    await expect(t.run('privacy.requestTenantExport', {}, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('privacy.requestTenantExport', {}, { type: 'user', userId: t.userId, role: 'viewer' })).rejects.toMatchObject({ code: 'forbidden' });

    const req = await t.run<{ exportId: string }>('privacy.requestTenantExport', { includeFiles: true });
    await expect(t.run('privacy.requestTenantExport', {})).rejects.toThrow(/bereits ein Export/);
    let list = await t.tx((x) => listTenantExports(x));
    expect(list[0]).toMatchObject({ id: req.data.exportId, status: 'queued', includeFiles: true });

    // Worker-Handler erzeugt die Datei
    const handlers = buildJobHandlers(deps);
    await handlers['privacy.tenantExport']!({ tenantId: t.tenantId, payload: { exportId: req.data.exportId } } as never, { fatal: (m: string) => { throw new Error(m); } } as never);
    list = await t.tx((x) => listTenantExports(x));
    expect(list[0]).toMatchObject({ status: 'ready', expired: false, downloadCount: 0 });
    expect(list[0]!.files).toMatchObject({ included: 1, skipped: 0 });
    expect(list[0]!.rows).toBeGreaterThan(5);

    const dl = await downloadTenantExport(deps, { tenantId: t.tenantId, userId: t.userId }, req.data.exportId);
    const z = unzip(dl.buffer);
    expect(z.names).toEqual(expect.arrayContaining(['uebersicht.json', 'LIESMICH.txt', 'daten/_unternehmenskonto.json', 'daten/_mitglieder.json', 'daten/leads.json', 'daten/contacts.json', 'daten/api_keys.json', 'daten/audit_log.json']));
    expect(z.names.some((n) => n.startsWith('dateien/') && n.endsWith('grundriss.png'))).toBe(true);
    const png = z.names.find((n) => n.startsWith('dateien/'))!;
    expect(Buffer.from(z.raw[png]!).equals(PNG)).toBe(true);
    const contactsJson = JSON.parse(z.text('daten/contacts.json')) as { first_name: string; last_name: string }[];
    expect(contactsJson.map((c) => c.last_name)).toContain('Exportfrau');
    const manifest = JSON.parse(z.text('uebersicht.json'));
    expect(manifest.tenant.id).toBe(t.tenantId);
    expect(manifest.tables.find((x: { name: string }) => x.name === 'api_keys').omittedColumns).toContain('key_hash');
    expect(manifest.tables.find((x: { name: string }) => x.name === 'integration_connections').omittedColumns).toContain('credentials_encrypted');
    expect(manifest.tables.find((x: { name: string }) => x.name === 'webhook_endpoints').omittedColumns).toContain('secret_encrypted');
    expect(z.names).not.toContain('daten/jobs.json');
    expect(z.names).not.toContain('daten/support_access_sessions.json');
    const members = JSON.parse(z.text('daten/_mitglieder.json'));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ email: t.email, role: 'owner' });

    // Keine Geheimnisse und keine Fremddaten – über den gesamten Inhalt aller Textdateien geprüft
    const all = z.names.filter((n) => !n.startsWith('dateien/')).map((n) => z.text(n)).join('\n');
    for (const forbidden of [plainKey, secret, creds, 'tok-geheim-export-456', 'whsec_geheim_export_123', 'Zyxwvu', other.tenantId, other.email]) {
      expect(all.includes(forbidden), `Export enthält ${forbidden.slice(0, 24)}`).toBe(false);
    }
    // Geheimnis-Spalten fehlen in allen Datendateien (die Übersicht nennt sie nur als ausgelassen)
    const data = z.names.filter((n) => n.startsWith('daten/')).map((n) => z.text(n)).join('\n');
    for (const col of ['"key_hash"', '"credentials_encrypted"', '"secret_encrypted"', '"token_hash"', '"storage_key"', '"verification_token"']) {
      expect(data.includes(col), `Datendateien enthalten ${col}`).toBe(false);
    }

    // Download ist protokolliert; anderer Mandant sieht den Export nicht
    list = await t.tx((x) => listTenantExports(x));
    expect(list[0]!.downloadCount).toBe(1);
    const audit = await t.tx((x) => x.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.targetId, req.data.exportId))));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['privacy.export.ready', 'privacy.export.downloaded']));
    await expect(downloadTenantExport(deps, { tenantId: other.tenantId, userId: other.userId }, req.data.exportId)).rejects.toMatchObject({ code: 'not_found' });
    expect(await other.tx((x) => listTenantExports(x))).toHaveLength(0);

    // Nach Ablauf: kein Download mehr, Bereinigung löscht die Datei
    await t.tx((x) => x.update(tenantExports).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(tenantExports.id, req.data.exportId)));
    await expect(downloadTenantExport(deps, { tenantId: t.tenantId, userId: t.userId }, req.data.exportId)).rejects.toThrow(/abgelaufen/);
    await handlers['privacy.exportCleanup']!({ payload: {} } as never, {} as never);
    const [row] = await t.tx((x) => x.select({ key: tenantExports.storageKey }).from(tenantExports).where(eq(tenantExports.id, req.data.exportId)));
    expect(row!.key).toBe(`purged/${req.data.exportId}`);
    await expect(deps.storage.get(`exports/${t.tenantId}/${req.data.exportId}.zip`)).rejects.toThrow();
    list = await t.tx((x) => listTenantExports(x));
    expect(list[0]).toMatchObject({ status: 'ready', expired: true });
  });

  it('Export ohne Dateien; erneute Ausführung des Jobs erzeugt nichts doppelt; höchstens drei pro Tag', async () => {
    const t = await setup();
    const a = await storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'skizze.png', declaredMime: 'image/png' });
    expect(a.id).toBeTruthy();
    const req = await t.run<{ exportId: string }>('privacy.requestTenantExport', { includeFiles: false });
    await buildTenantExport(deps, t.tenantId, req.data.exportId);
    expect(await buildTenantExport(deps, t.tenantId, req.data.exportId)).toEqual({ skipped: true });
    const dl = await downloadTenantExport(deps, { tenantId: t.tenantId, userId: t.userId }, req.data.exportId);
    const z = unzip(dl.buffer);
    expect(z.names.some((n) => n.startsWith('dateien/'))).toBe(false);
    expect(z.text('LIESMICH.txt')).toMatch(/ohne Dateien/);
    for (let i = 0; i < 2; i++) {
      const r = await t.run<{ exportId: string }>('privacy.requestTenantExport', { includeFiles: false });
      await buildTenantExport(deps, t.tenantId, r.data.exportId);
    }
    await expect(t.run('privacy.requestTenantExport', {})).rejects.toThrow(/höchstens 3/);
  });
});
