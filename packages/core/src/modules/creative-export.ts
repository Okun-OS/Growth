/**
 * Export ausgewählter Creatives (S21, S22, S33): Motive als Bilddateien, Werbetexte separat als CSV (Semikolon,
 * UTF-8 mit BOM, für Tabellenprogramme). Rein lesend im Mandantenkontext (RLS). Ohne gerendertes Motiv wird das
 * Grundbild exportiert und als „ohne Textebenen“ gekennzeichnet – nichts wird nachträglich verändert.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { assets, campaigns, creatives, creativeVersions, withTenant } from '@okun/db';
import type { CoreDeps } from '../deps.js';
import { invalid, notFound, precondition } from '../errors.js';
import { COMPRESSED_MIME, MIME_EXT, safeFileName, ZipWriter } from '../zip.js';
import { readAsset } from './assets.js';

export const CREATIVE_EXPORT_LIMITS = { maxCreatives: 50, maxBytes: 150 * 1024 * 1024 } as const;

const ROLE_LABEL: Record<string, string> = { headline: 'Überschrift', subline: 'Unterzeile', body: 'Text', cta: 'Button', price: 'Preis', badge: 'Hinweis' };
const STATUS_LABEL: Record<string, string> = { draft: 'Entwurf', generating: 'wird erstellt', ready: 'bereit', approved: 'freigegeben', active: 'aktiv', archived: 'archiviert', failed: 'fehlgeschlagen' };
const cell = (v: string) => `"${v.replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;

export async function exportCreatives(deps: CoreDeps, scope: { tenantId: string; userId: string }, campaignId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) throw invalid('Bitte mindestens ein Creative auswählen.');
  if (unique.length > CREATIVE_EXPORT_LIMITS.maxCreatives) throw invalid(`Höchstens ${CREATIVE_EXPORT_LIMITS.maxCreatives} Creatives je Export.`);
  const { campaign, rows, sizes } = await withTenant(deps.db.app, scope, async (tx) => {
    const [campaign] = await tx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.id, campaignId));
    if (!campaign) throw notFound('Kampagne');
    const rows = await tx
      .select({ c: creatives, v: creativeVersions })
      .from(creatives)
      .leftJoin(creativeVersions, eq(creativeVersions.id, creatives.currentVersionId))
      .where(and(eq(creatives.campaignId, campaignId), inArray(creatives.id, unique)));
    const assetIds = rows.map((r) => r.v?.renderAssetId ?? r.v?.baseAssetId).filter((x): x is string => Boolean(x));
    const sizes = assetIds.length ? await tx.select({ id: assets.id, size: assets.sizeBytes }).from(assets).where(inArray(assets.id, assetIds)) : [];
    return { campaign, rows, sizes };
  });
  if (rows.length !== unique.length) throw notFound('Mindestens ein ausgewähltes Creative');
  if (sizes.reduce((s, a) => s + Number(a.size ?? 0), 0) > CREATIVE_EXPORT_LIMITS.maxBytes) throw precondition('Die Auswahl ist für einen Export zu groß – bitte in mehreren Teilen exportieren.');

  const zip = new ZipWriter();
  const lines = ['Datei;Name;Format;Version;Status;Motiv;Überschrift;Primärtext;Beschreibung;Button;Texte im Motiv'];
  const sorted = [...rows].sort((a, b) => a.c.name.localeCompare(b.c.name, 'de'));
  let n = 0;
  for (const { c, v } of sorted) {
    n++;
    const assetId = v?.renderAssetId ?? v?.baseAssetId ?? null;
    let file = '';
    let motive = 'kein Bild';
    if (assetId) {
      const { row, buffer } = await readAsset(deps, scope, assetId);
      file = `motive/${String(n).padStart(2, '0')}_${safeFileName(c.name)}_${c.format.replace(':', 'x')}_v${v?.versionNo ?? 0}.${MIME_EXT[row.mimeType] ?? 'bin'}`;
      zip.binary(file, buffer, !COMPRESSED_MIME.test(row.mimeType));
      const baked = v?.generation?.mode === 'complete';
      motive = v?.renderAssetId
        ? baked
          ? 'fertiges KI-Werbemotiv mit zusätzlichen Ebenen'
          : 'fertiges Motiv mit Textebenen'
        : baked
          ? 'fertiges KI-Werbemotiv (Text und Logo im Bild)'
          : 'Grundbild ohne Textebenen (im Editor noch nicht gespeichert)';
      if (v?.checks.some((x) => x.key === 'rights' && x.message.includes('Testbild'))) motive += ' – Testbild (Testmodus)';
    }
    // Von der KI ins Bild gesetzte Texte (Stand der Generierung) und Textebenen
    const imageText = v?.generation?.mode === 'complete' && v.generation.imageText ? v.generation.imageText : null;
    const baked = imageText
      ? [
          ['Überschrift', imageText.headline],
          ['Unterzeile', imageText.subline],
          ['Button', imageText.cta],
        ]
          .filter(([, t]) => t?.trim())
          .map(([k, t]) => `${k}: ${t!.trim()} (im Bild)`)
      : [];
    const overlay = [
      ...baked,
      ...(v?.layers ?? []).filter((l) => !l.hidden && l.text?.trim() && (l.kind === 'text' || l.kind === 'cta' || l.kind === 'price')).map((l) => `${ROLE_LABEL[l.role ?? ''] ?? 'Text'}: ${l.text!.trim()}`),
    ].join(' | ');
    lines.push([file, c.name, c.format, String(v?.versionNo ?? ''), STATUS_LABEL[c.status] ?? c.status, motive, v?.copy.headline ?? '', v?.copy.primaryText ?? '', v?.copy.description ?? '', v?.copy.cta ?? '', overlay].map(cell).join(';'));
  }
  zip.text('werbetexte.csv', `﻿${lines.join('\r\n')}\r\n`);
  zip.text(
    'LIESMICH.txt',
    [
      `OKUN Growth – Creative-Export „${campaign.name}“`,
      `Erstellt: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      '',
      'motive/          Bilddateien der ausgewählten Creatives (aktuelle Version)',
      'werbetexte.csv   Werbetexte je Creative (Semikolon-getrennt, UTF-8) inkl. Texte im Motiv',
      '',
      'Ein Export ist keine Veröffentlichung. Prüfe Rechte an Bildern und Aussagen, bevor du Motive außerhalb von OKUN Growth verwendest.',
    ].join('\r\n'),
  );
  return { filename: `creatives_${safeFileName(campaign.name)}_${new Date().toISOString().slice(0, 10)}.zip`, buffer: zip.finish(), count: rows.length };
}
