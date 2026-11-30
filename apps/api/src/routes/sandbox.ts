/**
 * Nur Testmodus: simuliert die gehostete Zahlungsseite des Zahlungsdienstleisters, damit der Tarif-Ablauf
 * (O09–O13) ohne echte Zahlung geprüft werden kann. Wird nur registriert, wenn kein echter
 * Zahlungsdienstleister konfiguriert ist und die Anwendung nicht in Produktion läuft.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, type CoreDeps } from '@okun/core';
import { SandboxPayments } from '@okun/integrations';
import { roleHas } from '@okun/shared';
import { requireTenant } from '../server.js';

export async function registerSandboxRoutes(app: FastifyInstance, deps: CoreDeps) {
  const payments = deps.external.payments;
  if (!(payments instanceof SandboxPayments) || deps.config.NODE_ENV === 'production') return;
  app.post('/api/sandbox/payments/complete', async (req) => {
    const auth = requireTenant(req, { allowPending: true });
    if (!roleHas(auth.role, 'billing:manage')) throw new AppError('forbidden', 'Dafür fehlen dir die Berechtigungen.');
    const { sessionId } = z.object({ sessionId: z.string().regex(/^sbx_cs_[a-z0-9-]+$/) }).parse(req.body);
    const result = await payments.getSetupResult(sessionId);
    if (result.status === 'expired') throw new AppError('precondition_failed', 'Die Test-Zahlungssitzung ist abgelaufen. Bitte die Tarifwahl neu starten.');
    payments.completeSandboxSession(sessionId);
    return { ok: true, sandbox: true };
  });
}
