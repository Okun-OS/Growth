/**
 * Produkttour beim ersten Login: startet einmal automatisch, führt über Übersicht, Kampagnen und Leads, hebt die
 * jeweiligen Knöpfe hervor, lässt sich per Tastatur bedienen, erscheint nach Abschluss nicht erneut und ist über
 * das Profilmenü wieder startbar.
 */
import { expect, test } from '@playwright/test';
import { createAccount } from './support';

const STEPS: { title: string; target?: string; url?: RegExp }[] = [
  { title: 'Willkommen bei OKUN Growth', url: /\/overview$/ },
  { title: 'Drei Bereiche – mehr braucht es nicht', target: 'nav' },
  { title: 'Growth AI', target: 'growth-ai' },
  { title: 'Schnellaktionen', target: 'quick-actions' },
  { title: 'Dein Wachstum', target: 'kpis' },
  { title: 'Neue Kampagne starten', target: 'new-campaign', url: /\/campaigns$/ },
  { title: 'Kampagnen mit Growth AI', target: 'campaign-ai' },
  { title: 'Leads an einem Ort', target: 'lead-actions', url: /\/leads$/ },
  { title: 'Lead Center', target: 'lead-sections' },
  { title: 'Benachrichtigungen', target: 'notifications' },
  { title: 'Dein Profilmenü', target: 'profile-menu' },
  { title: 'Bereit für den Start' },
];

test('Tour hebt die Bereiche nacheinander hervor, erscheint nur einmal und ist erneut startbar', async ({ page, context }) => {
  await createAccount(context, { tour: true });
  await page.goto('/overview');
  for (const [i, s] of STEPS.entries()) {
    const dialog = page.getByRole('dialog', { name: s.title });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(`Schritt ${i + 1} von ${STEPS.length}`)).toBeVisible();
    if (s.url) await expect(page).toHaveURL(s.url);
    if (s.target) {
      // Hervorhebung gleitet animiert an ihren Platz und liegt dann genau über dem echten Element
      await expect(page.locator('.tour__spot')).toBeVisible();
      await expect
        .poll(async () => {
          const target = await page.locator(`[data-tour="${s.target}"]`).first().boundingBox();
          const spot = await page.locator('.tour__spot').boundingBox();
          if (!target || !spot) return Infinity;
          return Math.max(Math.abs(spot.x + 8 - target.x), Math.abs(spot.y + 8 - target.y), Math.abs(spot.width - 16 - target.width));
        }, { timeout: 3000 })
        .toBeLessThan(2);
    }
    if (i < STEPS.length - 1) {
      // abwechselnd per Knopf und per Tastatur weiter
      if (i % 2) await page.keyboard.press('ArrowRight');
      else await dialog.getByRole('button', { name: 'Weiter' }).click();
    }
  }
  await page.getByRole('dialog', { name: 'Bereit für den Start' }).getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Nach Abschluss nicht erneut
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Willkommen bei OKUN Growth' })).toHaveCount(0);

  // Über das Profilmenü erneut startbar; Esc beendet
  await page.getByRole('button', { name: 'Profilmenü öffnen' }).click();
  await page.getByRole('menuitem', { name: 'Produkttour starten' }).click();
  await expect(page.getByRole('dialog', { name: 'Willkommen bei OKUN Growth' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
