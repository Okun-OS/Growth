/**
 * Creative Studio wie im Bild-Chat: Creative-Idee aus der Strategie übernehmen, frei beschreiben, Ergebnis im Verlauf
 * sehen und per Anweisung anpassen (neue Version). Testmodus: Testbilder statt KI-Bilder, keine Kosten, nichts wird
 * veröffentlicht.
 */
import { expect, test } from '@playwright/test';
import { action, createAccount } from './support';

test('Creative aus Strategie-Idee und eigener Beschreibung erstellen und per Anweisung anpassen', async ({ page, context }) => {
  await createAccount(context, { company: 'Creative Chat GmbH' });
  const offer = await action<{ id: string }>(context, 'offer.create', { name: 'Digitale Auftragsmappe', description: 'Software, die Handwerksbetrieben den Papierkram abnimmt.', activate: true });
  const c = await action<{ campaignId: string }>(context, 'campaign.createDraft', { name: 'Papierkram-Kampagne', goalType: 'leads' });
  const campaignId = c.data.campaignId;
  await action(context, 'campaign.updateDraft', { campaignId, offerId: offer.data.id, platforms: ['meta'] });
  const st = await action<{ strategyId: string }>(context, 'campaign.generateStrategy', { campaignId });
  await action(context, 'campaign.acceptStrategy', { campaignId, strategyId: st.data.strategyId });

  // Strategie zeigt Creative-Ideen mit Motiv, Headline und Aufbau
  await page.goto(`/campaigns/${campaignId}/strategy`);
  await expect(page.getByText('Creative-Ideen', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Im Creative Studio umsetzen' }).first().click();
  await expect(page).toHaveURL(/studio=generate&idea=0/);

  // Idee ist im Eingabefeld ausgewählt; eigene Ergänzung wie im Chat
  await expect(page.locator('.composer .chat-chip--active', { hasText: 'Idee:' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ausgewählt' })).toBeVisible();
  await page.getByLabel('Beschreibung des Creatives').fill('Heller, mit Werkbank im Hintergrund.');
  await page.getByRole('button', { name: '2 Creatives erstellen' }).click();

  // Verlauf: Anfrage und Ergebnis (Testbild, klar gekennzeichnet)
  await expect(page.locator('.studio-msg--user').getByText('Heller, mit Werkbank im Hintergrund.')).toBeVisible();
  await expect(page.locator('.studio-msg--ai').getByText('Fertig')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Testmodus – Testbilder').first()).toBeVisible();
  const results = page.locator('.chat-result');
  await expect(results).toHaveCount(2);

  // Ergebnis per Anweisung anpassen → neue Version
  await results.first().getByRole('button', { name: 'Anpassen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Was soll sich ändern?').fill('Button in Orange, Headline größer');
  await dialog.getByRole('button', { name: 'Anpassen' }).click();
  await expect(page.locator('.studio-msg--user').getByText(/Anpassung von „.+“: Button in Orange, Headline größer/)).toBeVisible();
  await expect(page.locator('.chat-turn').last().getByText('Fertig')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.chat-turn').last().getByText(/· v2/)).toBeVisible();

  // Nichts veröffentlicht: Creatives sind Entwürfe zur Prüfung
  await page.getByRole('button', { name: /Meine Creatives/ }).click();
  await expect(page.locator('.creative-card').getByText('Zu prüfen').first()).toBeVisible();
  await expect(page.locator('.creative-card')).toHaveCount(2);
});
