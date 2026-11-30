/**
 * Widerspruchserkennung in der Wissensbasis (U28, U36, U40): Abweichende Preisangaben zwischen Angebot und
 * Wissenseinträgen bzw. zwischen Einträgen zum selben Angebot sowie abweichende Doppeleinträge.
 * Widersprüche werden angezeigt und nie still aufgelöst. Ein Widerspruch gilt als erledigt, sobald die Daten
 * nicht mehr widersprüchlich sind; vom Nutzer als geprüft markierte Fälle bleiben ruhig, bis sich Werte ändern.
 */
import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { knowledgeConflicts, knowledgeEntries, offers, type Tx } from '@okun/db';
import { contentFingerprint, extractMoneyAmounts, formatEuroCents, normalizeText, type KnowledgeConflictKind, type KnowledgeConflictRef } from '@okun/shared';

interface Found {
  kind: KnowledgeConflictKind;
  subject: string;
  detail: string;
  refs: KnowledgeConflictRef[];
}

function containsName(haystack: string, name: string): boolean {
  const n = normalizeText(name);
  if (n.length < 4) return false;
  return ` ${haystack} `.includes(` ${n} `);
}

const fmt = (cents: number[]) => cents.map(formatEuroCents);

export function findConflicts(
  offerRows: { id: string; name: string; priceText: string }[],
  entryRows: { id: string; title: string; body: string; offerId: string | null; categoryId: string | null; contentHash: string | null; status: string }[],
): Found[] {
  const found: Found[] = [];
  const norm = new Map(entryRows.map((e) => [e.id, normalizeText(`${e.title} ${e.body}`)]));
  const amounts = new Map(entryRows.map((e) => [e.id, extractMoneyAmounts(`${e.title}\n${e.body}`)]));
  // Einträge, die genau ein Angebot namentlich nennen, werden diesem zugeordnet (Preislisten mit mehreren Angeboten nicht)
  const mentions = new Map<string, string[]>();
  for (const e of entryRows) {
    const hits = offerRows.filter((o) => containsName(norm.get(e.id)!, o.name)).map((o) => o.id);
    mentions.set(e.id, hits);
  }
  for (const o of offerRows) {
    const offerAmounts = extractMoneyAmounts(o.priceText);
    const related = entryRows.filter((e) => e.offerId === o.id || (!e.offerId && mentions.get(e.id)!.length === 1 && mentions.get(e.id)![0] === o.id));
    const priced = related.filter((e) => amounts.get(e.id)!.length > 0);
    if (offerAmounts.length) {
      for (const e of priced) {
        const extra = amounts.get(e.id)!.filter((a) => !offerAmounts.includes(a));
        if (!extra.length) continue;
        found.push({
          kind: 'price',
          subject: o.name,
          detail: `Im Angebot „${o.name}“ steht ${fmt(offerAmounts).join(' / ')}, im Eintrag „${e.title}“ ${fmt(amounts.get(e.id)!).join(' / ')}.`,
          refs: [
            { type: 'offer', id: o.id, label: o.name, values: fmt(offerAmounts) },
            { type: 'entry', id: e.id, label: e.title, values: fmt(amounts.get(e.id)!) },
          ],
        });
      }
    } else {
      for (let i = 0; i < priced.length; i++) {
        for (let j = i + 1; j < priced.length; j++) {
          const a = amounts.get(priced[i]!.id)!;
          const b = amounts.get(priced[j]!.id)!;
          if (a.some((x) => b.includes(x))) continue;
          found.push({
            kind: 'price',
            subject: o.name,
            detail: `Zum Angebot „${o.name}“ nennen „${priced[i]!.title}“ (${fmt(a).join(' / ')}) und „${priced[j]!.title}“ (${fmt(b).join(' / ')}) unterschiedliche Preise. Im Angebot ist kein Preis hinterlegt.`,
            refs: [
              { type: 'entry', id: priced[i]!.id, label: priced[i]!.title, values: fmt(a) },
              { type: 'entry', id: priced[j]!.id, label: priced[j]!.title, values: fmt(b) },
            ],
          });
        }
      }
    }
  }
  // Abweichende Doppeleinträge: gleicher Titel in gleicher Kategorie, unterschiedlicher Inhalt
  const groups = new Map<string, typeof entryRows>();
  for (const e of entryRows) {
    const key = `${e.categoryId ?? ''}|${normalizeText(e.title)}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const hashes = new Set(list.map((e) => e.contentHash ?? contentFingerprint(`${e.title}\n${e.body}`)));
    if (hashes.size < 2 || !list.some((e) => e.status === 'confirmed')) continue;
    found.push({
      kind: 'duplicate',
      subject: list[0]!.title,
      detail: `${list.length} Einträge mit dem Titel „${list[0]!.title}“ haben unterschiedliche Inhalte. Bitte zusammenführen oder einen archivieren.`,
      refs: list.slice(0, 6).map((e) => ({ type: 'entry' as const, id: e.id, label: e.title, values: [] })),
    });
  }
  return found;
}

function fingerprintOf(f: Found): string {
  const refs = [...f.refs].sort((a, b) => `${a.type}${a.id}`.localeCompare(`${b.type}${b.id}`));
  return `${f.kind}:${contentFingerprint(refs.map((r) => `${r.type}:${r.id}:${r.values.join(',')}`).join('|'))}`;
}

/** Erkennt Widersprüche neu, öffnet neue Fälle und schließt nicht mehr bestehende. */
export async function detectKnowledgeConflicts(tx: Tx, tenantId: string): Promise<{ opened: number; resolved: number; open: number }> {
  const offerRows = await tx.select({ id: offers.id, name: offers.name, priceText: offers.priceText }).from(offers).where(ne(offers.status, 'archived'));
  const entryRows = await tx
    .select({ id: knowledgeEntries.id, title: knowledgeEntries.title, body: knowledgeEntries.body, offerId: knowledgeEntries.offerId, categoryId: knowledgeEntries.categoryId, contentHash: knowledgeEntries.contentHash, status: knowledgeEntries.status })
    .from(knowledgeEntries)
    .where(inArray(knowledgeEntries.status, ['draft', 'confirmed']))
    .limit(3000);
  const found = findConflicts(offerRows, entryRows);
  const fps = found.map(fingerprintOf);
  let opened = 0;
  for (const [i, f] of found.entries()) {
    const [row] = await tx
      .insert(knowledgeConflicts)
      .values({ tenantId, kind: f.kind, fingerprint: fps[i]!, subject: f.subject.slice(0, 200), detail: f.detail.slice(0, 1000), refs: f.refs })
      .onConflictDoUpdate({
        target: [knowledgeConflicts.tenantId, knowledgeConflicts.fingerprint],
        set: { status: sql`case when ${knowledgeConflicts.status} = 'dismissed' then 'dismissed' else 'open' end`, detail: f.detail.slice(0, 1000), refs: f.refs, updatedAt: new Date() },
        setWhere: sql`${knowledgeConflicts.status} <> 'open'`,
      })
      .returning({ id: knowledgeConflicts.id, status: knowledgeConflicts.status, createdAt: knowledgeConflicts.createdAt, updatedAt: knowledgeConflicts.updatedAt });
    if (row && row.status === 'open') opened++;
  }
  const resolved = await tx
    .update(knowledgeConflicts)
    .set({ status: 'resolved', resolvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(knowledgeConflicts.status, 'open'), fps.length ? notInArray(knowledgeConflicts.fingerprint, fps) : undefined))
    .returning({ id: knowledgeConflicts.id });
  const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeConflicts).where(eq(knowledgeConflicts.status, 'open'));
  return { opened, resolved: resolved.length, open: open?.n ?? 0 };
}
