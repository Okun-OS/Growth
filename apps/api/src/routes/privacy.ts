/**
 * Datenschutz & Lebenszyklus (SA39, LC25, LC28, LC39): Datenauskunft als Download, Übersicht mit Register,
 * Vorschau der Aufbewahrungsfristen sowie Upload von Lead-Anhängen. Löschen und Fristen speichern laufen
 * über das Aktionsregister (/api/actions/privacy.*).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { assets, withTenant, type Tx } from '@okun/db';
import { AppError, closureOverview, downloadTenantExport, exportContactData, listTenantExports, privacyOverview, privacySettingsInput, retentionPreview, runAction, storeLeadAttachment, type CoreDeps } from '@okun/core';
import { roleHas, type Permission } from '@okun/shared';
import { requireTenant, type TenantAuth } from '../server.js';

function scoped<T>(deps: CoreDeps, req: FastifyRequest, permission: Permission, fn: (tx: Tx, auth: TenantAuth) => Promise<T>): Promise<T> {
  const auth = requireTenant(req);
  if (!roleHas(auth.role, permission)) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
  return withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => fn(tx, auth));
}

const idParam = z.object({ id: z.uuid() });

export async function registerPrivacyRoutes(app: FastifyInstance, deps: CoreDeps) {
  app.get('/api/privacy', async (req) => scoped(deps, req, 'privacy:manage', (tx) => privacyOverview(tx)));

  app.post('/api/privacy/preview', async (req) => {
    const input = privacySettingsInput.parse(req.body ?? {});
    return scoped(deps, req, 'privacy:manage', (tx) => retentionPreview(tx, input));
  });

  /** Datenauskunft (Art. 15/20 DSGVO) – maschinenlesbar, protokolliert ohne Kopie der Daten. */
  app.get('/api/leads/:id/privacy-export', { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const out = await scoped(deps, req, 'privacy:manage', (tx, auth) => exportContactData(tx, auth.tenantId, auth.userId, id));
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="okun-datenauskunft-${new Date().toISOString().slice(0, 10)}-${out.requestId.slice(0, 8)}.json"`)
      .header('cache-control', 'no-store')
      .send(JSON.stringify(out.data, null, 2));
  });

  /** Komplettexport der Unternehmensdaten (SA39, U39): Liste der Aufträge und befristeter, protokollierter Download. */
  app.get('/api/privacy/exports', async (req) => scoped(deps, req, 'privacy:manage', (tx) => listTenantExports(tx)));

  app.get('/api/privacy/exports/:id/download', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const auth = requireTenant(req);
    if (!roleHas(auth.role, 'privacy:manage')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const out = await downloadTenantExport(deps, { tenantId: auth.tenantId, userId: auth.userId }, id);
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="okun-growth-komplettexport-${out.createdAt.toISOString().slice(0, 10)}.zip"`)
      .header('cache-control', 'no-store')
      .send(out.buffer);
  });

  /** Kontoschließung (SA39): Status des Antrags und Voraussetzungen. Antrag/Rücknahme über account.* (nur Owner). */
  app.get('/api/account/closure', async (req) => scoped(deps, req, 'privacy:manage', (tx) => closureOverview(deps, tx)));

  /** Lead-Anhang hochladen und anhängen (LC28): Typ- und Schadsoftwareprüfung, dann Aktion lead.attachFile. */
  app.post('/api/leads/:id/attachments', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const auth = requireTenant(req);
    if (!roleHas(auth.role, 'lead:write')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const file = await req.file();
    if (!file) throw new AppError('validation', 'Keine Datei empfangen.');
    const buffer = await file.toBuffer();
    const asset = await storeLeadAttachment(deps, { tenantId: auth.tenantId, userId: auth.userId }, { buffer, filename: file.filename, declaredMime: file.mimetype });
    try {
      return await runAction(deps, deps.registry, { tenantId: auth.tenantId, actor: { type: 'user', userId: auth.userId, role: auth.role }, name: 'lead.attachFile', input: { leadId: id, assetId: asset.id }, requestId: req.id });
    } catch (err) {
      // Nicht zugeordnete Datei nicht liegen lassen – der Bereinigungsjob löscht sie endgültig
      await withTenant(deps.db.app, { tenantId: auth.tenantId, userId: auth.userId }, (tx) => tx.update(assets).set({ archivedAt: new Date(), purgeAt: new Date() }).where(eq(assets.id, asset.id)));
      throw err;
    }
  });
}
