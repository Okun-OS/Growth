/**
 * Lesende Endpunkte der Kundenoberfläche (Abfragen). Schreibende Vorgänge laufen über /api/actions.
 */
import type { FastifyInstance } from 'fastify';
import type { CoreDeps } from '@okun/core';
import { registerNotificationRoutes } from './notifications.js';
import { registerQueryRoutes } from './app-queries.js';
import { registerAiRoutes } from './ai.js';
import { registerSandboxRoutes } from './sandbox.js';
import { registerPublicFormRoutes } from './public-forms.js';
import { registerWebhookRoutes } from './webhooks.js';
import { registerPublicPageRoutes } from './public-pages.js';
import { registerSetterRoutes } from './setter.js';
import { registerLeadCenterRoutes } from './lead-center.js';
import { registerKnowledgeRoutes } from './knowledge.js';
import { registerIntegrationRoutes } from './integrations.js';
import { registerPrivacyRoutes } from './privacy.js';

export async function registerAppRoutes(app: FastifyInstance, deps: CoreDeps) {
  await registerNotificationRoutes(app, deps);
  await registerQueryRoutes(app, deps);
  await registerAiRoutes(app, deps);
  await registerSandboxRoutes(app, deps);
  await registerPublicFormRoutes(app, deps);
  await registerWebhookRoutes(app, deps);
  await registerPublicPageRoutes(app, deps);
  await registerSetterRoutes(app, deps);
  await registerLeadCenterRoutes(app, deps);
  await registerKnowledgeRoutes(app, deps);
  await registerIntegrationRoutes(app, deps);
  await registerPrivacyRoutes(app, deps);
}
