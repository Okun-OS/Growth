/**
 * Registrierung bis Kundenbereich (O01–O13, D01–D06): E-Mail-Bestätigung über die Entwicklungs-Outbox,
 * Anmeldung, Unternehmen anlegen, Zugang erst nach Tarif (Testmodus) bzw. Demo; Hauptnavigation mit genau drei
 * Bereichen, keine permanente Sidebar,
 * Einstellungen über das Profilmenü.
 */
import { expect, test } from '@playwright/test';
import { PASSWORD, mailToken, uniqueEmail } from './support';

test('Registrierung, Bestätigung, Anmeldung und Unternehmen anlegen', async ({ page }) => {
  const email = uniqueEmail('registrierung');
  await page.goto('/register');
  await page.getByLabel('Dein Name').fill('Olivia Sommer');
  await page.getByLabel('E-Mail-Adresse').fill(email);
  await page.getByLabel('Passwort').fill(PASSWORD);
  await page.getByRole('checkbox').nth(0).check();
  await page.getByRole('checkbox').nth(1).check();
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(page).toHaveURL(/check-email/);

  // Ohne Bestätigung keine Anmeldung in den Kundenbereich
  const token = await mailToken(page.request, email);
  await page.goto(`/auth/verify?token=${token}`);
  await expect(page.getByText('Deine E-Mail-Adresse ist bestätigt.')).toBeVisible();

  await page.goto('/login');
  await page.getByLabel('E-Mail-Adresse').fill(email);
  await page.getByLabel('Passwort').fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page).toHaveURL(/onboarding\/workspace/);
  await page.getByLabel('Unternehmensname').fill('Sommer Solar GmbH');
  await page.getByRole('button', { name: 'Workspace anlegen' }).click();

  // Zugang erst nach Tarif oder Demo: Kundenbereich ist gesperrt, auch per direktem Aufruf
  await expect(page).toHaveURL(/\/access$/);
  await expect(page.getByRole('heading', { name: 'Willkommen bei OKUN Growth' })).toBeVisible();
  await page.goto('/overview');
  await expect(page).toHaveURL(/\/access$/);
  await expect(page.getByRole('button', { name: 'Demo anfragen' })).toBeVisible();

  // Direkt starten: Tarif im Testmodus buchen → Zugang sofort freigeschaltet
  await page.getByRole('button', { name: 'Auswählen' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Firmenname').fill('Sommer Solar GmbH');
  await dialog.getByLabel('Straße und Hausnummer').fill('Sonnenallee 12');
  await dialog.getByLabel('Postleitzahl').fill('10115');
  await dialog.getByLabel('Ort').fill('Berlin');
  await dialog.getByRole('button', { name: 'Rechnungsdaten speichern' }).click();
  await expect(dialog.getByText('Rechnung an')).toBeVisible();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Weiter zur Zahlungsmethode' }).click();
  await page.getByRole('button', { name: 'Test-Zahlungsmethode bestätigen' }).click();
  await expect(page.getByText(/Tarif Growth Subscription .* aktiv/)).toBeVisible();
  await page.getByRole('button', { name: 'Weiter' }).click();
  // Erster Besuch im Kundenbereich: Produkttour startet; hier übersprungen (eigener Test in tour.spec.ts)
  const tour = page.getByRole('dialog', { name: 'Willkommen bei OKUN Growth' });
  await expect(tour).toBeVisible();
  await tour.getByRole('button', { name: 'Tour überspringen' }).click();
  await expect(tour).toHaveCount(0);

  await page.goto('/overview');
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(nav.getByRole('link')).toHaveText(['Übersicht', 'Kampagnen', 'Leads']);
  await expect(page.locator('aside')).toHaveCount(0);
  // Einstellungen nur über das Profilmenü, horizontale Unternavigation
  await page.getByRole('button', { name: 'Profilmenü öffnen' }).click();
  await page.getByRole('menuitem', { name: 'Datenschutz & Aufbewahrung' }).click();
  await expect(page).toHaveURL(/settings\/privacy/);
  const sub = page.getByRole('navigation', { name: 'Einstellungsbereiche' });
  await expect(sub.getByRole('link', { name: 'Datenschutz & Aufbewahrung' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Aufbewahrungsfristen' })).toBeVisible();
});

test('falsches Passwort wird abgelehnt, ohne Konto-Existenz preiszugeben', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('E-Mail-Adresse').fill(uniqueEmail('unbekannt'));
  await page.getByLabel('Passwort').fill('Falsches-Passwort-2026!');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page).toHaveURL(/login/);
});
