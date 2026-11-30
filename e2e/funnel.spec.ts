/**
 * Eigener Funnel (F01, F29–F31, F36, LC33, LC34): Ein veröffentlichtes OKUN-Webformular wird öffentlich
 * ausgefüllt; der Lead erscheint mit Quelle im Lead Center, eine zweite Eintragung derselben Person
 * wird als Dublette erkannt. Ohne Datenschutzhinweis wird nicht abgesendet.
 */
import { expect, test, type Page } from '@playwright/test';
import { action, createAccount } from './support';

interface FormDetail {
  form: { draft: { settings: { privacyUrl: string } } };
}

async function fillAndSubmit(page: Page, url: string, name: string, email: string) {
  await page.goto(url);
  await page.getByRole('button', { name: 'Los geht’s' }).click();
  await page.getByLabel('Vor- und Nachname').fill(name);
  await page.getByLabel('E-Mail').fill(email);
  // Mindestausfüllzeit des Spam-Schutzes (3 s) einhalten
  await page.waitForTimeout(3200);
  await page.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Absenden' }).click();
  await expect(page.getByText('Vielen Dank!')).toBeVisible();
}

test('öffentliche Eintragung erscheint im Lead Center; Dublette wird erkannt', async ({ page, context, browser }) => {
  await createAccount(context, { company: 'Funnel Test GmbH' });
  const c = await action<{ campaignId: string }>(context, 'campaign.createDraft', { name: 'Frühjahrsaktion Wärmepumpe', goalType: 'leads' });
  const f = await action<{ formId: string }>(context, 'form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Kostenloser Heizungs-Check' });
  const detail = (await (await context.request.get(`/api/forms/${f.data.formId}`)).json()) as FormDetail;
  const definition = { ...detail.form.draft, settings: { ...detail.form.draft.settings, privacyUrl: 'https://example.test/datenschutz' } };
  await action(context, 'form.save', { formId: f.data.formId, definition });
  const pub = await action<{ url: string }>(context, 'form.publishWeb', { formId: f.data.formId });
  expect(pub.data.url).toMatch(/\/p\/f\//);

  // Besucher ohne Anmeldung (eigener Browser-Kontext je Sitzung)
  const email = `lena.${Date.now()}@example.test`;
  const first = await browser.newContext();
  const fp = await first.newPage();
  await fillAndSubmit(fp, pub.data.url, 'Lena Hartmann', email);
  // Erneutes Absenden in derselben Sitzung erzeugt keinen zweiten Lead (Doppelklick-/Reload-Schutz)
  await fillAndSubmit(fp, pub.data.url, 'Lena Hartmann', email);
  await first.close();
  let leads = (await (await context.request.get('/api/leads')).json()) as { total: number };
  expect(leads.total).toBe(1);
  // Neue Sitzung derselben Person: eigene Anfrage, als Dublette gekennzeichnet
  const second = await browser.newContext();
  await fillAndSubmit(await second.newPage(), pub.data.url, 'Lena Hartmann', email);
  await second.close();
  leads = (await (await context.request.get('/api/leads')).json()) as { total: number };
  expect(leads.total).toBe(2);

  await page.goto('/leads');
  await expect(page.getByText('Lena Hartmann')).toHaveCount(2);
  await page.getByText('Lena Hartmann').first().click();
  const panel = page.getByRole('dialog', { name: 'Lena Hartmann' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Dublette', { exact: true })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Frühjahrsaktion Wärmepumpe' })).toBeVisible();
  await expect(panel.getByText('OKUN-Formular')).toBeVisible();
});

test('ohne Bestätigung des Datenschutzhinweises wird nicht abgesendet', async ({ context, browser }) => {
  await createAccount(context, { company: 'Funnel Pflicht GmbH' });
  const c = await action<{ campaignId: string }>(context, 'campaign.createDraft', { name: 'Pflichtfelder', goalType: 'leads' });
  const f = await action<{ formId: string }>(context, 'form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Rückruf anfordern' });
  const detail = (await (await context.request.get(`/api/forms/${f.data.formId}`)).json()) as FormDetail;
  await action(context, 'form.save', { formId: f.data.formId, definition: { ...detail.form.draft, settings: { ...detail.form.draft.settings, privacyUrl: 'https://example.test/datenschutz' } } });
  const pub = await action<{ url: string }>(context, 'form.publishWeb', { formId: f.data.formId });
  const visitor = await browser.newContext();
  const vp = await visitor.newPage();
  await vp.goto(pub.data.url);
  await vp.getByRole('button', { name: 'Los geht’s' }).click();
  await vp.getByLabel('Vor- und Nachname').fill('Ohne Zustimmung');
  await vp.getByLabel('E-Mail').fill(`ohne.${Date.now()}@example.test`);
  await vp.waitForTimeout(3200);
  await vp.getByRole('button', { name: 'Absenden' }).click();
  await vp.waitForTimeout(1500);
  await expect(vp.getByText('Vielen Dank!')).toHaveCount(0);
  await expect(vp.getByRole('button', { name: 'Absenden' })).toBeVisible();
  await visitor.close();
  const leads = (await (await context.request.get('/api/leads')).json()) as { total: number };
  expect(leads.total).toBe(0);
});
