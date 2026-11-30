/**
 * Kontoschließung (SA39) im Kundenbereich: Antrag nur mit Bestätigung und korrektem Unternehmensnamen,
 * Status „beantragt“, Rücknahme. Ausführung und Sperre prüfen core/API-Tests (Superadmin).
 */
import { expect, test } from '@playwright/test';
import { createAccount } from './support';

test('Kontoschließung beantragen und zurückziehen', async ({ page, context }) => {
  const company = `Schließung Test ${Date.now().toString(36)}`;
  await createAccount(context, { company });
  await page.goto('/settings/privacy');
  const card = page.locator('.card', { hasText: 'Konto schließen' });
  await card.getByRole('button', { name: /Schließung beantragen/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Schließung des Kontos beantragen' });
  const submit = dlg.getByRole('button', { name: 'Schließung beantragen' });
  await expect(submit).toBeDisabled();
  await dlg.getByLabel('Grund').selectOption('too_expensive');
  await dlg.getByText('Ich habe meine Daten exportiert').click();
  await dlg.getByLabel(/Unternehmensnamen/).fill('Falscher Name');
  await submit.click();
  await expect(page.getByText(/Unternehmensnamen genau so ein/)).toBeVisible();
  await dlg.getByLabel(/Unternehmensnamen/).fill(company);
  await submit.click();
  await expect(dlg).toBeHidden();
  await expect(card.getByText('Schließung beantragt')).toBeVisible();
  await expect(card.getByText(/Grund: Zu teuer/)).toBeVisible();
  await card.getByRole('button', { name: 'Antrag zurückziehen' }).click();
  await expect(card.getByRole('button', { name: /Schließung beantragen/ })).toBeVisible();
});
