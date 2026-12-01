/**
 * Kampagnenentwurf manuell (E01–E20): Schritt-für-Schritt-Assistent mit Ziel, Angebot & Zielgruppe,
 * Plattform & Budget, Strategie (ohne Sprachmodell ausdrücklich als Testmodus gekennzeichnet),
 * Leadprozess und Startprüfung. Es wird nichts veröffentlicht und kein Budget ausgegeben.
 */
import { expect, test } from '@playwright/test';
import { createAccount } from './support';

test('Kampagne Schritt für Schritt als Entwurf vorbereiten', async ({ page, context }) => {
  await createAccount(context, { company: 'Kampagnen Test GmbH' });
  await page.goto('/campaigns/new');
  await page.getByRole('button', { name: /Schritt für Schritt/ }).click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}\/setup/);
  const campaignId = page.url().match(/campaigns\/([0-9a-f-]{36})/)![1]!;
  const next = () => page.getByRole('button', { name: 'Weiter', exact: true }).click();

  // 1. Ziel
  await expect(page.getByRole('heading', { name: 'Was möchtest du erreichen?' })).toBeVisible();
  await page.getByRole('radiogroup', { name: 'Kampagnenziel' }).getByRole('radio').first().click();
  await next();

  // 2. Angebot & Zielgruppe
  await expect(page.getByRole('heading', { name: 'Angebot & Zielgruppe' })).toBeVisible();
  await page.getByRole('button', { name: 'Neues Angebot erfassen' }).click();
  await page.getByLabel('Name des Angebots').fill('Wärmepumpen-Check');
  await page.getByLabel('Beschreibung').fill('Kostenlose Vor-Ort-Prüfung, ob sich eine Wärmepumpe im Bestandsgebäude lohnt.');
  await page.getByRole('button', { name: 'Angebot speichern und übernehmen' }).click();
  await expect(page.getByRole('radiogroup', { name: 'Angebot' }).getByRole('radio', { name: /Wärmepumpen-Check/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Entscheider / Rollen').fill('Hausbesitzer, Vermieter');
  await page.getByLabel('Region').fill('Nordrhein-Westfalen');
  await next();

  // 3. Plattformen & Budget
  await expect(page.getByRole('heading', { name: 'Wo möchtest du werben?' })).toBeVisible();
  await page.getByRole('switch', { name: 'Meta Ads verwenden' }).click();
  await page.getByLabel('Geplantes Tagesbudget (€)').fill('40');
  await page.getByLabel('Start').fill('2026-12-07');
  await next();

  // 4. Strategie – ohne Sprachmodell als Testmodus gekennzeichnet
  await expect(page.getByRole('heading', { name: 'Deine Kampagnenstrategie' })).toBeVisible();
  await page.getByRole('button', { name: 'Strategie erstellen' }).click();
  await expect(page.getByText('Testmodus-Entwurf').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Strategie übernehmen' }).click();
  await next();

  // 5. Leadprozess
  await expect(page.getByRole('heading', { name: 'Was passiert mit neuen Leads?' })).toBeVisible();
  await page.getByRole('radio').first().click();
  await next();

  // 6. Prüfen: ehrliche Startprüfung (ohne verbundenes Werbekonto blockiert)
  await expect(page.getByRole('heading', { name: /Fast geschafft – noch offene Punkte|Deine Kampagne ist vorbereitet\./ })).toBeVisible();

  // Entwurf in der Kampagnenliste, nicht live
  await page.goto('/campaigns');
  await expect(page.getByRole('link', { name: 'Neue Kampagne', exact: true })).toBeVisible();
  await expect(page.getByText('Meta Ads').first()).toBeVisible();
  await expect(page.getByText('Entwurf', { exact: true }).first()).toBeVisible();
  const detail = (await (await context.request.get(`/api/campaigns/${campaignId}`)).json()) as { campaign: { status: string; platforms: string[]; budget: { amountCents?: number } | null } };
  expect(detail.campaign.status).toBe('draft');
  expect(detail.campaign.platforms).toContain('meta');

  // Retargeting auf Meta: Anteil und Quellen einstellen – wirkt erst mit der nächsten freigegebenen Veröffentlichung
  await page.goto(`/campaigns/${campaignId}/settings`);
  const rt = page.locator('section, .card', { has: page.getByRole('heading', { name: 'Retargeting auf Meta' }) }).first();
  await expect(rt).toBeVisible();
  await rt.getByRole('switch', { name: 'Retargeting einschalten' }).click();
  await rt.getByLabel('Anteil am Meta-Budget').selectOption('30');
  await expect(rt.getByText(/12,00\s€ pro Tag für Retargeting · 28,00\s€ pro Tag für neue Interessenten/)).toBeVisible();
  await expect(rt.getByText('Formular geöffnet, aber nicht abgeschickt')).toBeVisible();
  await rt.getByRole('button', { name: 'Retargeting speichern' }).click();
  await expect(rt.getByText(/mit der nächsten Veröffentlichung an Meta übertragen/)).toBeVisible();
  const after = (await (await context.request.get(`/api/campaigns/${campaignId}`)).json()) as { retargeting: { settings: { enabled: boolean; sharePercent: number }; pending: boolean } };
  expect(after.retargeting.settings).toMatchObject({ enabled: true, sharePercent: 30 });
  expect(after.retargeting.pending).toBe(true);
});
