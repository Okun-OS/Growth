/**
 * Mandantentrennung im Browser (MASTER_PROMPT §6): Ein zweites Unternehmen sieht Leads, Dateien und
 * Auskünfte des ersten weder in der Oberfläche noch über die API.
 */
import { expect, test } from '@playwright/test';
import { PNG, action, createAccount } from './support';

test('fremde Leads, Anhänge und Datenauskünfte sind nicht erreichbar', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  await createAccount(a, { company: 'Mandant A GmbH' });
  await createAccount(b, { company: 'Mandant B GmbH' });
  const lead = await action<{ leadId: string }>(a, 'lead.createManual', { firstName: 'Anna', lastName: 'Andersen', email: `anna.${Date.now()}@example.test` });
  const leadId = lead.data.leadId;
  const up = await a.request.post(`/api/leads/${leadId}/attachments`, { headers: { 'x-okun-request': '1' }, multipart: { file: { name: 'vertrag.png', mimeType: 'image/png', buffer: PNG } } });
  expect(up.ok(), await up.text()).toBeTruthy();
  const detail = (await (await a.request.get(`/api/leads/${leadId}`)).json()) as { attachments: { assetId: string }[] };
  const assetId = detail.attachments[0]!.assetId;

  // Mandant B: API verweigert (nicht gefunden statt Daten)
  expect((await b.request.get(`/api/leads/${leadId}`)).status()).toBe(404);
  expect((await b.request.get(`/api/assets/${assetId}`)).status()).toBe(404);
  expect((await b.request.get(`/api/leads/${leadId}/privacy-export`)).status()).toBe(404);
  const erase = await b.request.post('/api/actions/privacy.eraseContact', { headers: { 'x-okun-request': '1', 'idempotency-key': crypto.randomUUID() }, data: { leadId, reason: 'other', keepSuppression: true, confirm: true } });
  expect(erase.status()).toBe(404);

  // Mandant B: Oberfläche zeigt weder Liste noch Detail
  const pageB = await b.newPage();
  await pageB.goto('/leads');
  await expect(pageB.getByText('Anna Andersen')).toHaveCount(0);
  await pageB.goto(`/leads?lead=${leadId}`);
  await expect(pageB.getByText('Der Lead konnte nicht geladen werden.')).toBeVisible();

  // Mandant A sieht seinen Lead weiterhin
  const pageA = await a.newPage();
  await pageA.goto('/leads');
  await expect(pageA.getByText('Anna Andersen').first()).toBeVisible();
  await a.close();
  await b.close();
});
