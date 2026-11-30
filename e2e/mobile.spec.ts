/**
 * Mobile Darstellung (responsive Prüfung): Hauptnavigation sichtbar, kein horizontales Überlaufen
 * der Seite, Lead-Profil und Datenschutzseite bedienbar.
 */
import { expect, test, type Page } from '@playwright/test';
import { action, createAccount } from './support';

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('Kundenbereich auf dem Smartphone', async ({ page, context }) => {
  await createAccount(context, { company: 'Mobil Test GmbH' });
  const lead = await action<{ leadId: string }>(context, 'lead.createManual', { firstName: 'Tom', lastName: 'Mobil', email: `tom.${Date.now()}@example.test` });
  const pages = [
    '/overview',
    '/campaigns',
    '/leads',
    '/leads/qualification',
    '/leads/appointments',
    '/leads/crm',
    '/leads/automation',
    '/leads/settings',
    '/leads/setter',
    '/settings/account',
    '/settings/company',
    '/settings/company/knowledge',
    '/settings/integrations',
    '/settings/integrations/api',
    '/settings/team',
    '/settings/billing',
    '/settings/privacy',
    '/settings/notifications',
  ];
  for (const path of pages) {
    await page.goto(path);
    await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await noHorizontalOverflow(page).catch((err: Error) => {
      throw new Error(`${path}: ${err.message}`);
    });
  }
  await page.goto(`/leads?lead=${lead.data.leadId}`);
  const panel = page.getByRole('dialog', { name: 'Tom Mobil' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Personenbezogene Daten löschen' })).toBeVisible();
  await panel.getByRole('button', { name: 'Notizen & Dateien' }).click();
  await expect(panel.getByRole('button', { name: 'Datei anhängen' })).toBeVisible();
});

test('Creative Studio auf dem Smartphone: Verlauf und Eingabe bedienbar, kein Überlaufen', async ({ page, context }) => {
  await createAccount(context, { company: 'Mobil Creative GmbH' });
  const offer = await action<{ id: string }>(context, 'offer.create', { name: 'Fensterreinigung', description: 'Regelmäßige Fensterreinigung für Büros.', activate: true });
  const c = await action<{ campaignId: string }>(context, 'campaign.createDraft', { name: 'Fenster-Kampagne', goalType: 'leads' });
  await action(context, 'campaign.updateDraft', { campaignId: c.data.campaignId, offerId: offer.data.id, platforms: ['meta'] });
  await action(context, 'creative.generate', { campaignId: c.data.campaignId, prompt: 'Saubere Glasfassade im Abendlicht', variants: 2, format: '4:5' });
  await page.goto(`/campaigns/${c.data.campaignId}/creatives`);
  await expect(page.locator('.studio-msg--ai').getByText('Fertig')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Creatives? erstellen/ })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await noHorizontalOverflow(page);
});
