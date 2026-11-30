/**
 * Startseite für nicht angemeldete Besucher: Platzhalter mit Anmeldung und Registrierung; angemeldete Personen landen
 * direkt im Kundenbereich bzw. auf der Zugangsseite.
 */
import { expect, test } from '@playwright/test';
import { createAccount } from './support';

test('Besucher sehen die Startseite mit Anmeldung und Registrierung; Angemeldete gehen weiter', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'OKUN Growth', level: 1 })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Konto erstellen' }).click();
  await expect(page).toHaveURL(/\/register$/);
  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name: 'Anmelden' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await createAccount(context);
  await page.goto('/');
  await expect(page).toHaveURL(/\/overview$/);
});
