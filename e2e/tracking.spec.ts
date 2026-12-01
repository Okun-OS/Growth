/**
 * Einwilligungsbanner auf OKUN-Formularen (L04, L33, I22): Vor der Einwilligung wird nichts von Meta oder Google
 * geladen; „Nur notwendige“ und „Alle akzeptieren“ sind gleichwertig; die Auswahl bleibt gespeichert und ist über
 * „Cookie-Einstellungen“ änderbar. Anfragen von Meta/Google werden im Test abgefangen – es geht nichts ins Internet.
 */
import { expect, test } from '@playwright/test';
import { action, createAccount } from './support';

interface FormDetail {
  form: { draft: { settings: { privacyUrl: string } } };
}

const TRACKERS = /^https:\/\/(connect\.facebook\.net|www\.facebook\.com|www\.googletagmanager\.com|[^/]*google-analytics\.com)\//;

test('Banner: ohne Einwilligung keine Dienste, Auswahl änderbar, Anfrage trägt die Einwilligung', async ({ context, browser }) => {
  await createAccount(context, { company: 'Tracking Test GmbH' });
  const c = await action<{ campaignId: string }>(context, 'campaign.createDraft', { name: 'Tracking-Aktion', goalType: 'leads' });
  const f = await action<{ formId: string }>(context, 'form.create', { campaignId: c.data.campaignId, type: 'contact', name: 'Kostenloser Check' });
  const detail = (await (await context.request.get(`/api/forms/${f.data.formId}`)).json()) as FormDetail;
  await action(context, 'form.save', { formId: f.data.formId, definition: { ...detail.form.draft, settings: { ...detail.form.draft.settings, privacyUrl: 'https://example.test/datenschutz' } } });
  const pub = await action<{ url: string }>(context, 'form.publishWeb', { formId: f.data.formId });
  await action(context, 'tracking.save', { enabled: true, metaPixelId: '123456789012345', googleTagId: 'G-ABC123DEF4' });

  // Besucher in eigenem Browser-Kontext; Meta/Google werden abgefangen und protokolliert
  const visitor = await browser.newContext();
  const trackerRequests: string[] = [];
  await visitor.route(TRACKERS, (route) => {
    trackerRequests.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  });
  const page = await visitor.newPage();
  await page.goto(pub.data.url);
  const banner = page.getByRole('dialog', { name: 'Datenschutz-Einstellungen' });
  await expect(banner).toBeVisible();
  await expect(banner.getByRole('button', { name: 'Alle akzeptieren' })).toBeVisible();
  await expect(banner.getByRole('button', { name: 'Nur notwendige' })).toBeVisible();
  await expect(banner.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveAttribute('href', 'https://example.test/datenschutz');
  await page.waitForTimeout(500);
  expect(trackerRequests).toEqual([]);

  // Ablehnen: Banner weg, weiterhin nichts geladen, auch nach Neuladen nicht
  await banner.getByRole('button', { name: 'Nur notwendige' }).click();
  await expect(banner).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Cookie-Einstellungen' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Datenschutz-Einstellungen' })).toBeHidden();
  await page.waitForTimeout(500);
  expect(trackerRequests).toEqual([]);

  // Auswahl ändern: Kategorien sichtbar, dann alles akzeptieren → Pixel und Google-Tag werden geladen
  await page.getByRole('button', { name: 'Cookie-Einstellungen' }).click();
  const again = page.getByRole('dialog', { name: 'Datenschutz-Einstellungen' });
  await again.getByRole('button', { name: 'Einstellungen' }).click();
  await expect(again.getByLabel(/Statistik/)).not.toBeChecked();
  await expect(again.getByLabel(/Marketing/)).not.toBeChecked();
  await again.getByRole('button', { name: 'Alle akzeptieren' }).click();
  await expect.poll(() => trackerRequests.some((u) => u.includes('connect.facebook.net/en_US/fbevents.js'))).toBe(true);
  await expect.poll(() => trackerRequests.some((u) => u.includes('googletagmanager.com/gtag/js?id=G-ABC123DEF4'))).toBe(true);

  // Anfrage absenden: Einwilligung und Ereignis-ID werden mitgeschickt (für Pixel/Conversions API)
  await page.getByRole('button', { name: 'Los geht’s' }).click();
  await page.getByLabel('Vor- und Nachname').fill('Nora Beispiel');
  await page.getByLabel('E-Mail').fill(`nora.${Date.now()}@example.test`);
  await page.waitForTimeout(3200);
  await page.getByRole('checkbox').first().check();
  const submitted = page.waitForRequest((r) => r.url().endsWith('/submit') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Absenden' }).click();
  const body = (await submitted).postDataJSON() as { tracking?: { marketing: boolean; statistics: boolean; eventId: string; version: number } };
  expect(body.tracking).toMatchObject({ marketing: true, statistics: true, version: 1 });
  expect(body.tracking!.eventId).toMatch(/^ev_[0-9a-f]{32}$/);
  await expect(page.getByText('Vielen Dank!')).toBeVisible();

  // Widerruf: danach lädt die Seite keine Dienste mehr
  await page.getByRole('button', { name: 'Cookie-Einstellungen' }).click();
  await Promise.all([page.waitForEvent('load'), page.getByRole('dialog', { name: 'Datenschutz-Einstellungen' }).getByRole('button', { name: 'Nur notwendige' }).click()]);
  const before = trackerRequests.length;
  await page.waitForTimeout(800);
  expect(trackerRequests.length).toBe(before);
  await visitor.close();

  const leads = (await (await context.request.get('/api/leads')).json()) as { total: number };
  expect(leads.total).toBe(1);
});
