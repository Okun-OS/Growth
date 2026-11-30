/**
 * Datenschutz & Lebenszyklus (SA39, LC25, LC28, LC39, WA39, U39): Datenauskunft, zulässige Löschung
 * (Anonymisierung mit erhaltenem Abrechnungsnachweis), Aufbewahrungsfristen, Lead-Anhänge,
 * Datensparsamkeit im Audit-Log, Rollen und Mandantentrennung.
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  actionExecutions,
  aiConversations,
  aiMessages,
  assets,
  auditLog,
  billingLeadRecords,
  contactConsents,
  contacts,
  conversations,
  leadAttachments,
  leadDisputes,
  leadEvents,
  leadNotes,
  leads,
  messages,
  notifications,
  privacyRequests,
  suppressionList,
  webhookDeliveries,
  webhookEndpoints,
  withTenant,
  type Tx,
} from '@okun/db';
import { applyRetention, buildJobHandlers, exportContactData, getLeadDetail, readAsset, retentionPreview, runAction, storeLeadAttachment, type Actor } from '../src/index.js';
import { createUserWithTenant, testCore, uniqueEmail } from './helpers.js';

const deps = testCore();
// 1×1-PNG (gültige Signatur)
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

async function setup() {
  const u = await createUserWithTenant(deps);
  const actor: Actor = { type: 'user', userId: u.userId, role: 'owner' };
  const run = <T = any>(name: string, input: unknown, a: Actor = actor) => runAction<T>(deps, deps.registry, { tenantId: u.tenantId, actor: a, name, input });
  const tx = <T>(fn: (x: Tx) => Promise<T>) => withTenant(deps.db.app, { tenantId: u.tenantId, userId: u.userId }, fn);
  const lead = async (over: Record<string, unknown> = {}) => {
    const email = uniqueEmail('erika');
    const phone = `+49 151 ${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;
    const res = await run<{ leadId: string; contactId: string }>('lead.createManual', { firstName: 'Erika', lastName: 'Musterfrau', email, phone, city: 'Köln', note: 'Möchte ein Angebot für das Dach', ...over });
    return { ...res.data, email };
  };
  return { ...u, run, tx, lead, actor };
}

describe('Datenauskunft und Löschung (LC25, LC39, SA39)', () => {
  it('Auskunft enthält alle Daten; Löschung anonymisiert vollständig, Abrechnungsnachweis bleibt, Nacharbeit wird ausgewiesen', async () => {
    const t = await setup();
    // Webhook-Ziel (direkt angelegt, kein Versand im Test) – Zustellung mit Lead-Daten wird beim Anlegen eingeplant
    await t.tx((x) => x.insert(webhookEndpoints).values({ tenantId: t.tenantId, url: 'https://hooks.example.test/okun', events: ['lead.created'], secretEncrypted: 'x' }));
    const l = await t.lead();
    await t.run('lead.addNote', { leadId: l.leadId, body: 'Erika Musterfrau ruft am Montag zurück' });
    const att = await storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'grundriss.png', declaredMime: 'image/png' });
    await t.run('lead.attachFile', { leadId: l.leadId, assetId: att.id });
    const convId = await t.tx(async (x) => {
      await x.insert(contactConsents).values({ tenantId: t.tenantId, contactId: l.contactId, channel: 'whatsapp', status: 'granted', source: 'okun_form', scope: 'Terminabstimmung', textVersion: 'v1', evidence: { ip: '203.0.113.5' }, grantedAt: new Date() });
      const [c] = await x.insert(conversations).values({ tenantId: t.tenantId, leadId: l.leadId, contactId: l.contactId, lastMessagePreview: 'Hallo Erika', collected: { budget: '10.000 €' }, source: 'okun' }).returning();
      await x.insert(messages).values([
        { tenantId: t.tenantId, conversationId: c!.id, direction: 'in', author: 'lead', body: 'Hallo, hier ist Erika Musterfrau', status: 'delivered' },
        { tenantId: t.tenantId, conversationId: c!.id, direction: 'out', author: 'ai', body: 'Hallo Erika, wann passt es dir?', status: 'queued', scheduledFor: new Date(Date.now() + 3600_000) },
      ]);
      const [ac] = await x.insert(aiConversations).values({ tenantId: t.tenantId, userId: t.userId, contextType: 'lead_center' }).returning();
      await x.insert(aiMessages).values({ tenantId: t.tenantId, conversationId: ac!.id, role: 'user', content: `Fasse den Lead ${l.email} zusammen` });
      return c!.id;
    });

    // Auskunft
    const exp = await t.tx((x) => exportContactData(x, t.tenantId, t.userId, l.leadId));
    expect(exp.data.kontakt).toMatchObject({ vorname: 'Erika', nachname: 'Musterfrau', email: l.email, ort: 'Köln' });
    expect(exp.data.notizen).toHaveLength(2);
    expect(exp.data.gespraeche[0]!.nachrichten).toHaveLength(2);
    expect(exp.data.einwilligungenJeKanal[0]).toMatchObject({ kanal: 'whatsapp', status: 'granted' });
    expect(exp.data.dateien).toEqual([expect.objectContaining({ name: 'grundriss.png' })]);
    const [accessAudit] = await deps.db.system.select().from(auditLog).where(and(eq(auditLog.tenantId, t.tenantId), eq(auditLog.action, 'privacy.access_export')));
    expect(JSON.stringify(accessAudit!.changes)).not.toContain(l.email);

    const [billingBefore] = await t.tx((x) => x.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, l.leadId)));
    const res = await t.run<{ counts: Record<string, number>; manualFollowUps: { system: string }[] }>('privacy.eraseContact', { leadId: l.leadId, reason: 'subject_request', keepSuppression: true, confirm: true });
    expect(res.data.counts).toMatchObject({ leads: 1, notes: 2, files: 1, cancelledMessages: 1 });

    await t.tx(async (x) => {
      const [c] = await x.select().from(contacts).where(eq(contacts.id, l.contactId));
      expect(c).toMatchObject({ firstName: '', lastName: '', email: null, phone: null, emailNormalized: null, city: '' });
      expect(c!.erasedAt).toBeInstanceOf(Date);
      const [ld] = await x.select().from(leads).where(eq(leads.id, l.leadId));
      expect(ld).toMatchObject({ answers: [], contactStop: true });
      expect(ld!.erasedAt).toBeInstanceOf(Date);
      expect(ld!.archivedAt).toBeInstanceOf(Date);
      expect(await x.select().from(leadNotes).where(eq(leadNotes.leadId, l.leadId))).toHaveLength(0);
      const msgs = await x.select().from(messages).where(eq(messages.conversationId, convId));
      expect(msgs.every((m) => m.body === '[gelöscht]')).toBe(true);
      expect(msgs.find((m) => m.direction === 'out')!.status).toBe('cancelled');
      const [conv] = await x.select().from(conversations).where(eq(conversations.id, convId));
      expect(conv).toMatchObject({ status: 'closed', aiState: 'stopped', lastMessagePreview: '', collected: {} });
      expect(await x.select().from(notifications).where(eq(notifications.linkPath, `/leads?lead=${l.leadId}`))).toHaveLength(0);
      const [cons] = await x.select().from(contactConsents).where(eq(contactConsents.contactId, l.contactId));
      expect(cons).toMatchObject({ status: 'revoked', evidence: {} });
      const supp = await x.select().from(suppressionList);
      expect(supp.map((s) => s.channel).sort()).toEqual(['email', 'whatsapp']);
      const [billing] = await x.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, l.leadId));
      expect(billing).toMatchObject({ id: billingBefore!.id, status: billingBefore!.status, priceCents: billingBefore!.priceCents });
      const [ai] = await x.select().from(aiMessages);
      expect(ai!.content).not.toContain(l.email);
      expect(await x.select().from(leadAttachments)).toHaveLength(0);
      const [asset] = await x.select().from(assets).where(eq(assets.id, att.id));
      expect(asset!.storageKey.startsWith('purged/')).toBe(true);
      const deliveries = await x.select().from(webhookDeliveries);
      expect(deliveries.length).toBeGreaterThan(0);
      expect(deliveries.every((d) => d.payload === null && d.status === 'failed')).toBe(true);
      const events = await x.select().from(leadEvents).where(eq(leadEvents.leadId, l.leadId));
      expect(events.some((e) => e.type === 'privacy')).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/Erika|Musterfrau|Dach/);
      const [reqRow] = await x.select().from(privacyRequests).where(eq(privacyRequests.kind, 'erasure'));
      expect(reqRow).toMatchObject({ reason: 'subject_request', trigger: 'manual' });
      expect(reqRow!.subjectHint).toMatch(/^e\*\*\*@e\*\*\*\.test$/);
    });
    await expect(readAsset(deps, { tenantId: t.tenantId, userId: t.userId }, att.id)).rejects.toThrow(/nicht gefunden/);

    // Datensparsamkeit: kein Klartext im Audit-Log oder Ausführungsprotokoll
    const audits = await deps.db.system.select({ changes: auditLog.changes }).from(auditLog).where(eq(auditLog.tenantId, t.tenantId));
    expect(JSON.stringify(audits)).not.toContain(l.email);
    expect(JSON.stringify(audits)).not.toContain('Musterfrau');
    const execs = await t.tx((x) => x.select({ input: actionExecutions.input, result: actionExecutions.result }).from(actionExecutions));
    expect(JSON.stringify(execs)).not.toMatch(/Musterfrau|ruft am Montag/);

    // Danach: keine Bearbeitung, Auskunft zeigt Löschung, keine zweite Löschung
    await expect(t.run('lead.update', { leadId: l.leadId, firstName: 'Neu' })).rejects.toThrow(/gelöscht/);
    await expect(t.run('lead.addNote', { leadId: l.leadId, body: 'Noch etwas' })).rejects.toThrow(/gelöscht/);
    const after = await t.tx((x) => exportContactData(x, t.tenantId, t.userId, l.leadId));
    expect(after.data.kontakt.email).toBeNull();
    expect(after.data.geloeschtAm).not.toBeNull();
    await expect(t.run('privacy.eraseContact', { leadId: l.leadId, reason: 'subject_request', keepSuppression: true, confirm: true })).rejects.toThrow(/bereits gelöscht/);
    const detail = await t.tx((x) => getLeadDetail(x, l.leadId));
    expect(detail.attachments).toHaveLength(0);
  });

  it('nur Inhaber/Admin, nie Growth AI; offene Reklamation verhindert die Löschung; fremde Mandanten ohne Zugriff', async () => {
    const t = await setup();
    const other = await setup();
    const l = await t.lead();
    const input = { leadId: l.leadId, reason: 'objection', keepSuppression: false, confirm: true };
    await expect(t.run('privacy.eraseContact', input, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('privacy.eraseContact', input, { type: 'user', userId: t.userId, role: 'sales' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.run('privacy.eraseContact', { ...input, confirm: false })).rejects.toMatchObject({ code: 'validation' });
    await expect(other.run('privacy.eraseContact', input)).rejects.toThrow(/nicht gefunden/);
    await expect(other.tx((x) => exportContactData(x, other.tenantId, other.userId, l.leadId))).rejects.toThrow(/nicht gefunden/);
    await t.tx(async (x) => {
      const [rec] = await x.select().from(billingLeadRecords).where(eq(billingLeadRecords.leadId, l.leadId));
      await x.insert(leadDisputes).values({ tenantId: t.tenantId, leadId: l.leadId, recordId: rec!.id, reason: 'duplicate', description: 'Doppelter Eintrag derselben Person', status: 'open' });
    });
    await expect(t.run('privacy.eraseContact', input)).rejects.toThrow(/Reklamation/);
    await t.tx((x) => x.update(leadDisputes).set({ status: 'rejected', decidedAt: new Date() }).where(eq(leadDisputes.leadId, l.leadId)));
    const ok = await t.run('privacy.eraseContact', input);
    expect(ok.summary).toContain('gelöscht');
    // ohne Sperrvermerk: keine Einträge in der Sperrliste
    expect(await t.tx((x) => x.select().from(suppressionList))).toHaveLength(0);
  });
});

describe('Aufbewahrungsfristen (SA39, WA39, U39)', () => {
  it('Vorschau und Lauf anonymisieren nur inaktive Kontakte; Kunden optional ausgenommen; Nachrichteninhalte nach Frist entfernt', async () => {
    const t = await setup();
    const old = await t.lead();
    const customer = await t.lead({ firstName: 'Karl' });
    const fresh = await t.lead({ firstName: 'Frieda' });
    const past = new Date(Date.now() - 400 * 86400_000);
    const convId = await t.tx(async (x) => {
      for (const id of [old.leadId, customer.leadId]) {
        await x.update(leads).set({ receivedAt: past, submittedAt: past, updatedAt: past }).where(eq(leads.id, id));
        await x.update(leadEvents).set({ occurredAt: past }).where(eq(leadEvents.leadId, id));
      }
      await x.update(leads).set({ pipelineStage: 'customer' }).where(eq(leads.id, customer.leadId));
      const [c] = await x.insert(conversations).values({ tenantId: t.tenantId, leadId: fresh.leadId, contactId: fresh.contactId, source: 'okun' }).returning();
      await x.insert(messages).values({ tenantId: t.tenantId, conversationId: c!.id, direction: 'in', author: 'lead', body: 'Alte Nachricht mit Inhalt', status: 'delivered', createdAt: past });
      return c!.id;
    });
    // ohne Festlegung: nichts
    expect(await applyRetention(deps, t.tenantId)).toMatchObject({ contacts: 0, messageBodies: 0 });
    await expect(t.run('privacy.saveSettings', { leadRetentionMonths: 7, excludeCustomers: true, messageRetentionMonths: null, importRetentionMonths: null })).rejects.toMatchObject({ code: 'validation' });
    const settings = { leadRetentionMonths: 12, excludeCustomers: true, messageRetentionMonths: 12, importRetentionMonths: null };
    expect(await t.tx((x) => retentionPreview(x, settings))).toMatchObject({ contacts: 1, messageBodies: 1 });
    expect(await t.tx((x) => retentionPreview(x, { ...settings, excludeCustomers: false }))).toMatchObject({ contacts: 2 });
    await expect(t.run('privacy.saveSettings', settings, { type: 'ai', userId: t.userId, role: 'owner' })).rejects.toMatchObject({ code: 'forbidden' });
    await t.run('privacy.saveSettings', settings);
    const r = await applyRetention(deps, t.tenantId);
    expect(r).toMatchObject({ contacts: 1, messageBodies: 1 });
    await t.tx(async (x) => {
      const rows = await x.select({ id: contacts.id, erasedAt: contacts.erasedAt }).from(contacts);
      expect(rows.find((c) => c.id === old.contactId)!.erasedAt).toBeInstanceOf(Date);
      expect(rows.find((c) => c.id === customer.contactId)!.erasedAt).toBeNull();
      expect(rows.find((c) => c.id === fresh.contactId)!.erasedAt).toBeNull();
      const [m] = await x.select().from(messages).where(eq(messages.conversationId, convId));
      expect(m!.body).toContain('Aufbewahrungsfrist');
      const [run] = await x.select().from(privacyRequests).where(eq(privacyRequests.trigger, 'retention'));
      expect(run!.result.counts).toMatchObject({ contacts: 1, messageBodies: 1 });
    });
    // zweiter Lauf: nichts mehr zu tun; täglicher Job verarbeitet Mandanten mit Fristen
    expect(await applyRetention(deps, t.tenantId)).toMatchObject({ contacts: 0, messageBodies: 0 });
    const job = await buildJobHandlers(deps)['privacy.retention']!({ id: 0, queue: 'privacy.retention', tenantId: null, payload: {}, attempts: 1 } as never, {} as never);
    expect(job).toMatchObject({ tenants: expect.any(Number) });
  });
});

describe('Lead-Anhänge (LC28)', () => {
  it('nur erlaubte Typen; Anhängen, Anzeigen, Entfernen mit endgültiger Löschung; Rollen und Mandanten', async () => {
    const t = await setup();
    const other = await setup();
    const l = await t.lead();
    await expect(storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: Buffer.from('MZ\x90\x00binary'), filename: 'tool.exe', declaredMime: 'application/octet-stream' })).rejects.toThrow(/erlaubt/);
    const a = await storeLeadAttachment(deps, { tenantId: t.tenantId, userId: t.userId }, { buffer: PNG, filename: 'foto.png', declaredMime: 'image/png' });
    await expect(t.run('lead.attachFile', { leadId: l.leadId, assetId: a.id }, { type: 'user', userId: t.userId, role: 'viewer' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(other.run('lead.attachFile', { leadId: l.leadId, assetId: a.id })).rejects.toThrow(/nicht gefunden/);
    const res = await t.run<{ attachmentId: string }>('lead.attachFile', { leadId: l.leadId, assetId: a.id });
    await expect(t.run('lead.attachFile', { leadId: l.leadId, assetId: a.id })).rejects.toThrow(/bereits/);
    const detail = await t.tx((x) => getLeadDetail(x, l.leadId));
    expect(detail.attachments).toEqual([expect.objectContaining({ name: 'foto.png', mimeType: 'image/png' })]);
    expect((await readAsset(deps, { tenantId: t.tenantId, userId: t.userId }, a.id)).buffer.equals(PNG)).toBe(true);
    await expect(readAsset(deps, { tenantId: other.tenantId, userId: other.userId }, a.id)).rejects.toThrow(/nicht gefunden/);
    await expect(other.run('lead.removeFile', { attachmentId: res.data.attachmentId })).rejects.toThrow(/nicht gefunden/);
    await t.run('lead.removeFile', { attachmentId: res.data.attachmentId });
    await expect(readAsset(deps, { tenantId: t.tenantId, userId: t.userId }, a.id)).rejects.toThrow(/nicht gefunden/);
    const purge = await buildJobHandlers(deps)['maintenance.purge']!({ id: 0, queue: 'maintenance.purge', tenantId: null, payload: {}, attempts: 1 } as never, {} as never);
    expect((purge as { purgedFiles: number }).purgedFiles).toBeGreaterThanOrEqual(1);
    const [row] = await t.tx((x) => x.select().from(assets).where(eq(assets.id, a.id)));
    expect(row!.storageKey).toBe(`purged/${a.id}`);
    expect(await t.tx((x) => x.select().from(leadEvents).where(and(eq(leadEvents.leadId, l.leadId), eq(leadEvents.type, 'file'))))).toHaveLength(2);
  });
});
