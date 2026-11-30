/**
 * KI-Setter im Vertrieb: Kennzahlen (Speed-to-Lead, Hot Leads, Setting-/Show-Rate), Hot-Lead-Filter, Einstellungen für
 * Speed-to-Lead, Übergabepunkt und No-Show sowie die Reaktivierung von Bestandsleads (Vorschau ohne Versand).
 * Testverbindung: Es werden keine echten WhatsApp-Nachrichten gesendet.
 */
import { expect, test } from '@playwright/test';
import { action, createAccount } from './support';

test('KI-Setter: Vertriebskennzahlen, Hot Leads, Übergabepunkt, No-Show und Reaktivierung', async ({ page, context }) => {
  await createAccount(context, { company: 'Setter Vertrieb GmbH' });
  await action(context, 'integration.connectSandbox', { provider: 'whatsapp' });

  await page.goto('/leads/setter');
  const kpis = page.getByRole('region', { name: 'Setter-Kennzahlen' });
  for (const label of ['Bearbeitete Leads', 'Speed-to-Lead (Median)', 'Hot Leads ohne Termin', 'Termine gebucht', 'Setting-Rate', 'Show-Rate']) {
    await expect(kpis.getByText(label, { exact: false }).first()).toBeVisible();
  }
  await page.getByRole('button', { name: 'Hot Leads' }).click();
  await expect(page.getByText('Aktuell keine Hot Leads')).toBeVisible();

  await page.goto('/leads/setter/automation');
  await expect(page.getByText('Speed-to-Lead: Erstnachricht sofort – auch abends und am Wochenende').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No-Show-Nachfassen' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Übergabe an den Vertrieb & Abbruch' })).toBeVisible();
  await expect(page.getByLabel('Übergabepunkt: Vertrieb übernimmt ab Score')).toBeVisible();

  const reactivation = page.locator('section', { has: page.getByRole('heading', { name: 'Reaktivierung von Bestandsleads' }) });
  await expect(reactivation).toBeVisible();
  await reactivation.getByRole('button', { name: 'Ohne Termin' }).click();
  await expect(reactivation.getByText(/0\s*Leads würden angeschrieben/)).toBeVisible();
  await expect(reactivation.getByRole('button', { name: 'Reaktivierung starten' })).toBeDisabled();
});
