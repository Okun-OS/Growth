/**
 * Zentrales Aktionsregister. Jede Domäne registriert hier ihre Aktionen; UI-Routen und
 * Growth AI greifen ausschließlich über dieses Register auf Schreiboperationen zu.
 */
import { ActionRegistry } from './framework.js';
import { markNotificationsRead } from '../modules/notifications.js';
import { companyActions } from '../modules/company.js';
import { campaignActions } from '../modules/campaigns.js';
import { leadActions } from '../modules/leads.js';
import { billingActions } from '../modules/billing.js';
import { extraActions } from './extra.js';
import { insightActions } from '../modules/insights.js';
import { onboardingActions } from '../modules/onboarding.js';
import { teamActions } from '../modules/team.js';
import { integrationActions } from '../modules/integrations.js';
import { adActions } from '../modules/ads.js';
import { publishingActions } from '../modules/publishing.js';
import { creativeActions } from '../modules/creatives.js';
import { formActions } from '../modules/forms.js';
import { leadWebhookActions } from '../modules/lead-webhooks.js';
import { pageActions } from '../modules/pages.js';

export function buildRegistry(): ActionRegistry {
  const registry = new ActionRegistry();
  registry.register(markNotificationsRead, ...companyActions, ...campaignActions, ...leadActions, ...billingActions, ...insightActions, ...onboardingActions, ...teamActions, ...integrationActions, ...adActions, ...publishingActions, ...creativeActions, ...formActions, ...leadWebhookActions, ...pageActions, ...extraActions());
  return registry;
}
