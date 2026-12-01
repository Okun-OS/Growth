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
import { liveConnectActions } from '../modules/live-connect.js';
import { accessActions } from '../modules/access.js';
import { adActions } from '../modules/ads.js';
import { publishingActions } from '../modules/publishing.js';
import { creativeActions } from '../modules/creatives.js';
import { formActions } from '../modules/forms.js';
import { leadWebhookActions } from '../modules/lead-webhooks.js';
import { pageActions } from '../modules/pages.js';
import { knowledgeActions } from '../modules/knowledge.js';
import { setterActions } from '../modules/setter.js';
import { setterReengageActions } from '../modules/setter-reengage.js';
import { whatsappConnectActions } from '../modules/whatsapp-connect.js';
import { trackingActions } from '../modules/tracking.js';
import { customerListActions } from '../modules/customer-lists.js';
import { setterSimActions } from '../modules/setter-sim.js';
import { optimizationActions } from '../modules/optimization.js';
import { leadCenterActions } from '../modules/lead-center.js';
import { apiAccessActions } from '../modules/api-access.js';
import { knowledgeImportActions } from '../modules/knowledge-import.js';
import { aiProfileActions } from '../modules/ai-profiles.js';
import { privacyActions } from '../modules/privacy.js';
import { tenantExportActions } from '../modules/tenant-export.js';
import { tenantClosureActions } from '../modules/tenant-closure.js';
import { campaignChangeActions } from '../modules/campaign-changes.js';
import { guidanceAction } from '../modules/guidance.js';
import { proposeTemplateRevision, setterWeakPointsAction } from '../modules/setter-insights.js';
import { explainBillingAction } from '../modules/billing-explain.js';
import { integrationCenterActions } from '../modules/integration-center.js';

export function buildRegistry(): ActionRegistry {
  const registry = new ActionRegistry();
  registry.register(markNotificationsRead, ...companyActions, ...campaignActions, ...leadActions, ...billingActions, ...insightActions, ...onboardingActions, ...teamActions, ...integrationActions, ...liveConnectActions, ...whatsappConnectActions, ...trackingActions, ...customerListActions, ...accessActions, ...adActions, ...publishingActions, ...creativeActions, ...formActions, ...leadWebhookActions, ...pageActions, ...knowledgeActions, ...setterActions, ...setterReengageActions, ...setterSimActions, ...optimizationActions, ...leadCenterActions, ...apiAccessActions, ...knowledgeImportActions, ...aiProfileActions, ...integrationCenterActions, ...privacyActions, ...tenantExportActions, ...tenantClosureActions, ...campaignChangeActions, guidanceAction, setterWeakPointsAction, proposeTemplateRevision, explainBillingAction, ...extraActions());
  return registry;
}
