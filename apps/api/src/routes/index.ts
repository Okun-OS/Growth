/**
 * Lesende Endpunkte der Kundenoberfläche (Abfragen). Schreibende Vorgänge laufen über /api/actions.
 */
import type { FastifyInstance } from 'fastify';
import type { CoreDeps } from '@okun/core';
import { registerNotificationRoutes } from './notifications.js';

export async function registerAppRoutes(app: FastifyInstance, deps: CoreDeps) {
  await registerNotificationRoutes(app, deps);
}
