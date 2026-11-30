/**
 * Lead Center (LC21–LC28, LC39): Lead manuell anlegen, Notiz und Anhang, Datenauskunft als Download,
 * zulässige Löschung mit Bestätigung; Register unter Einstellungen → Datenschutz & Aufbewahrung.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PNG, createAccount } from './support';

test('Lead anlegen, Datei anhängen, Datenauskunft herunterladen und Daten löschen', async ({ page, context }) => {
  await createAccount(context, { company: 'Lead Test GmbH' });
  await page.goto('/leads');
  await page.getByRole('button', { name: 'Lead anlegen' }).click();
  const modal = page.getByRole('dialog', { name: 'Lead manuell anlegen' });
  await modal.getByLabel('Vorname').fill('Mia');
  await modal.getByLabel('Nachname').fill('Beispiel');
  await modal.getByLabel('E-Mail').fill(`mia.${Date.now()}@example.test`);
  await modal.getByLabel('Telefon').fill('+49 160 5550199');
  await modal.getByLabel('Notiz (optional)').fill('Wünscht Rückruf nach 17 Uhr');
  await modal.getByRole('button', { name: 'Lead anlegen' }).click();
  await expect(modal).toBeHidden();

  await page.getByText('Mia Beispiel').first().click();
  const panel = page.getByRole('dialog', { name: 'Mia Beispiel' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Notizen & Dateien' }).click();
  await expect(panel.getByText('Wünscht Rückruf nach 17 Uhr')).toBeVisible();
  await panel.locator('input[type=file]').setInputFiles({ name: 'grundriss.png', mimeType: 'image/png', buffer: PNG });
  await expect(panel.getByRole('link', { name: 'grundriss.png' })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: /Datenauskunft/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/^okun-datenauskunft-.*\.json$/);
  const auskunft = JSON.parse(readFileSync((await download.path())!, 'utf8')) as { kontakt: { vorname: string }; dateien: unknown[]; notizen: unknown[] };
  expect(auskunft.kontakt.vorname).toBe('Mia');
  expect(auskunft.dateien).toHaveLength(1);
  expect(auskunft.notizen).toHaveLength(1);

  await panel.getByRole('button', { name: 'Personenbezogene Daten löschen' }).click();
  const confirm = page.getByRole('dialog', { name: 'Personenbezogene Daten löschen' });
  await expect(confirm.getByRole('button', { name: 'Endgültig löschen' })).toBeDisabled();
  await confirm.getByLabel(/Zur Bestätigung/).fill('LÖSCHEN');
  await confirm.getByRole('button', { name: 'Endgültig löschen' }).click();
  const done = page.getByRole('dialog', { name: 'Daten gelöscht' });
  await expect(done.getByText(/Personenbezogene Daten gelöscht \(1 Anfrage\)/)).toBeVisible();
  await done.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await expect(page.getByRole('dialog', { name: 'Gelöschter Kontakt' })).toBeVisible();
  await expect(page.getByText(/Personenbezogene Daten gelöscht am/)).toBeVisible();

  await page.goto('/settings/privacy');
  const register = page.getByRole('table');
  await expect(register.getByText('Löschung')).toBeVisible();
  await expect(register.getByText('Datenauskunft')).toBeVisible();
  await expect(register.getByText('Löschanfrage der betroffenen Person')).toBeVisible();
});
