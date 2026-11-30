/**
 * Dokumentextraktion für die Wissensbasis (U11): PDF, Präsentationen (PPTX), Textdokumente (DOCX, TXT, Markdown).
 * Prüft den tatsächlichen Dateityp, lehnt Makro-Dateien, verschlüsselte Archive und ZIP-Bomben ab und liefert Text
 * mit Quellenbezug (Seite, Folie, Abschnitt). Es wird nichts ausgeführt; PDF-Schriften werden nicht ausgewertet.
 */
import zlib from 'node:zlib';
import { Parser } from 'htmlparser2';

export type KnowledgeDocType = 'pdf' | 'docx' | 'pptx' | 'text';

export const KNOWLEDGE_DOC_MIME: Record<KnowledgeDocType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  text: 'text/plain',
};

export interface DocSection {
  ref: string;
  heading?: string;
  text: string;
}

export interface ExtractedDocument {
  type: KnowledgeDocType;
  title: string;
  sections: DocSection[];
  pageCount: number | null;
  truncated: boolean;
}

export class DocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentError';
  }
}

const MAX_TEXT = 400_000;

// ---------------------------------------------------------------- ZIP (nur Lesen, begrenzt)

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compSize: number;
  size: number;
  offset: number;
}

const ZIP_LIMITS = { maxEntries: 4000, maxEntryBytes: 30 * 1024 * 1024, maxTotalBytes: 120 * 1024 * 1024 };

export function listZip(buf: Buffer): ZipEntry[] {
  const minEocd = 22;
  if (buf.length < minEocd) throw new DocumentError('Die Datei ist beschädigt (kein gültiges Archiv).');
  let eocd = -1;
  for (let i = buf.length - minEocd; i >= Math.max(0, buf.length - minEocd - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new DocumentError('Die Datei ist beschädigt (Archivende fehlt).');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new DocumentError('ZIP64-Archive werden nicht unterstützt.');
  if (count > ZIP_LIMITS.maxEntries) throw new DocumentError('Das Dokument enthält zu viele Bestandteile.');
  if (cdOffset + cdSize > buf.length) throw new DocumentError('Die Datei ist beschädigt (Verzeichnis außerhalb der Datei).');
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new DocumentError('Die Datei ist beschädigt (Verzeichniseintrag).');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (flags & 0x1) throw new DocumentError('Verschlüsselte Dokumente werden nicht unterstützt.');
    total += size;
    if (size > ZIP_LIMITS.maxEntryBytes || total > ZIP_LIMITS.maxTotalBytes) throw new DocumentError('Das Dokument ist entpackt zu groß.');
    if (compSize > 0 && size / compSize > 200 && size > 1024 * 1024) throw new DocumentError('Das Dokument hat ein auffälliges Kompressionsverhältnis und wird nicht verarbeitet.');
    entries.push({ name, method, flags, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function readZipEntry(buf: Buffer, e: ZipEntry): Buffer {
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw new DocumentError('Die Datei ist beschädigt (Dateikopf).');
  const nameLen = buf.readUInt16LE(e.offset + 26);
  const extraLen = buf.readUInt16LE(e.offset + 28);
  const start = e.offset + 30 + nameLen + extraLen;
  if (start + e.compSize > buf.length) throw new DocumentError('Die Datei ist beschädigt (Daten außerhalb der Datei).');
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return Buffer.from(data);
  if (e.method === 8) {
    try {
      return zlib.inflateRawSync(data, { maxOutputLength: Math.min(ZIP_LIMITS.maxEntryBytes, Math.max(e.size, 1) + 1024) });
    } catch {
      throw new DocumentError('Ein Bestandteil des Dokuments konnte nicht entpackt werden.');
    }
  }
  throw new DocumentError('Nicht unterstütztes Kompressionsverfahren im Dokument.');
}

// ---------------------------------------------------------------- Typprüfung

/** Tatsächlichen Dokumenttyp anhand des Inhalts bestimmen (nicht anhand der Endung). */
export function detectDocumentType(buf: Buffer, filename = ''): { type: KnowledgeDocType; mime: string } | { error: string } {
  if (!buf.length) return { error: 'Die Datei ist leer.' };
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'pdf', mime: KNOWLEDGE_DOC_MIME.pdf };
  if (buf.readUInt32LE(0) === 0x04034b50) {
    let entries: ZipEntry[];
    try {
      entries = listZip(buf);
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Ungültiges Archiv.' };
    }
    const names = new Set(entries.map((e) => e.name));
    if ([...names].some((n) => /vbaProject\.bin$|\.bin$/i.test(n) && /vba|macro/i.test(n))) return { error: 'Dokumente mit Makros werden aus Sicherheitsgründen nicht verarbeitet.' };
    if (!names.has('[Content_Types].xml')) return { error: 'Dateityp nicht unterstützt. Erlaubt: PDF, DOCX, PPTX, TXT, Markdown.' };
    const ct = readZipEntry(buf, entries.find((e) => e.name === '[Content_Types].xml')!).toString('utf8');
    if (/macroEnabled/i.test(ct)) return { error: 'Dokumente mit Makros werden aus Sicherheitsgründen nicht verarbeitet.' };
    if (names.has('word/document.xml')) return { type: 'docx', mime: KNOWLEDGE_DOC_MIME.docx };
    if (names.has('ppt/presentation.xml')) return { type: 'pptx', mime: KNOWLEDGE_DOC_MIME.pptx };
    return { error: 'Dateityp nicht unterstützt. Erlaubt: PDF, DOCX, PPTX, TXT, Markdown.' };
  }
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return { error: 'Dateityp nicht unterstützt. Erlaubt: PDF, DOCX, PPTX, TXT, Markdown.' };
  if (/^\s*<(!doctype|html|svg|\?xml)/i.test(head.toString('latin1'))) return { error: 'HTML-, SVG- oder XML-Dateien bitte als Website importieren oder als PDF hochladen.' };
  if (/\.(txt|md|markdown|csv|text)$/i.test(filename) || !/\.[a-z0-9]{2,5}$/i.test(filename)) return { type: 'text', mime: KNOWLEDGE_DOC_MIME.text };
  return { error: 'Dateityp nicht unterstützt. Erlaubt: PDF, DOCX, PPTX, TXT, Markdown.' };
}

// ---------------------------------------------------------------- Office-XML

interface XmlParagraph {
  text: string;
  heading: boolean;
}

function parseOfficeXml(xml: string, kind: 'docx' | 'pptx'): XmlParagraph[] {
  const out: XmlParagraph[] = [];
  let cur = '';
  let heading = false;
  let inText = false;
  const textTag = kind === 'docx' ? 'w:t' : 'a:t';
  const paraTag = kind === 'docx' ? 'w:p' : 'a:p';
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === paraTag) {
          cur = '';
          if (kind === 'docx') heading = false;
        } else if (name === textTag) inText = true;
        else if (kind === 'docx' && name === 'w:pstyle') heading = /^(heading|berschrift|title|titel)/i.test(attrs['w:val'] ?? '');
        else if (kind === 'docx' && name === 'w:outlinelvl') heading = true;
        else if (name === 'w:tab' || name === 'a:tab') cur += ' ';
        else if (name === 'w:br' || name === 'a:br') cur += ' ';
      },
      ontext(t) {
        if (inText) cur += t;
      },
      onclosetag(name) {
        if (name === textTag) inText = false;
        else if (name === paraTag) {
          const text = cur.replace(/\s+/g, ' ').trim();
          if (text) out.push({ text, heading });
          cur = '';
        }
      },
    },
    { xmlMode: true, decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(xml);
  parser.end();
  return out;
}

function coreTitle(buf: Buffer, entries: ZipEntry[]): string {
  const core = entries.find((e) => e.name === 'docProps/core.xml');
  if (!core) return '';
  const xml = readZipEntry(buf, core).toString('utf8');
  return (/<dc:title>([^<]{1,300})<\/dc:title>/.exec(xml)?.[1] ?? '').trim();
}

function extractDocx(buf: Buffer): ExtractedDocument {
  const entries = listZip(buf);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new DocumentError('Das Word-Dokument enthält keinen Text.');
  const paras = parseOfficeXml(readZipEntry(buf, doc).toString('utf8'), 'docx');
  const sections: DocSection[] = [];
  let cur: DocSection | null = null;
  let total = 0;
  let truncated = false;
  for (const p of paras) {
    if (total > MAX_TEXT) {
      truncated = true;
      break;
    }
    total += p.text.length;
    if (p.heading || !cur) {
      cur = { ref: `Abschnitt ${sections.length + 1}`, heading: p.heading ? p.text.slice(0, 200) : undefined, text: p.heading ? '' : p.text };
      sections.push(cur);
    } else cur.text = cur.text ? `${cur.text}\n${p.text}` : p.text;
  }
  return { type: 'docx', title: coreTitle(buf, entries), sections: sections.filter((s) => s.text.trim() || s.heading), pageCount: null, truncated };
}

function extractPptx(buf: Buffer): ExtractedDocument {
  const entries = listZip(buf);
  const slides = entries
    .map((e) => ({ e, n: Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(e.name)?.[1] ?? NaN) }))
    .filter((x) => Number.isFinite(x.n))
    .sort((a, b) => a.n - b.n)
    .slice(0, 500);
  if (!slides.length) throw new DocumentError('Die Präsentation enthält keine Folien.');
  const sections: DocSection[] = [];
  let total = 0;
  let truncated = false;
  for (const [i, s] of slides.entries()) {
    const xml = readZipEntry(buf, s.e).toString('utf8');
    // Titelplatzhalter erkennen: erster Absatz im Shape mit <p:ph type="title|ctrTitle">
    const titleShape = /<p:sp>(?:(?!<\/p:sp>)[\s\S])*?<p:ph[^>]*type="(?:title|ctrTitle)"[\s\S]*?<\/p:sp>/.exec(xml)?.[0];
    const heading = titleShape ? parseOfficeXml(titleShape, 'pptx').map((p) => p.text).join(' ').slice(0, 200) : '';
    const paras = parseOfficeXml(xml, 'pptx').map((p) => p.text);
    const body = paras.filter((t) => t !== heading).join('\n');
    total += body.length + heading.length;
    if (total > MAX_TEXT) {
      truncated = true;
      break;
    }
    if (body || heading) sections.push({ ref: `Folie ${i + 1}`, heading: heading || undefined, text: body });
  }
  return { type: 'pptx', title: coreTitle(buf, entries), sections, pageCount: slides.length, truncated };
}

async function extractPdf(buf: Buffer): Promise<ExtractedDocument> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf), { useSystemFonts: false, stopAtErrors: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, useWasm: false, verbosity: 0 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/password/i.test(msg)) throw new DocumentError('Passwortgeschützte PDF-Dateien werden nicht unterstützt.');
    throw new DocumentError('Die PDF-Datei konnte nicht gelesen werden.');
  }
  try {
    if (pdf.numPages > 500) throw new DocumentError('Die PDF-Datei hat zu viele Seiten (max. 500).');
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [text];
    const sections: DocSection[] = [];
    let total = 0;
    let truncated = false;
    for (const [i, t] of pages.entries()) {
      const clean = t
        .replace(/[ \t ]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      total += clean.length;
      if (total > MAX_TEXT) {
        truncated = true;
        break;
      }
      if (clean) sections.push({ ref: `Seite ${i + 1}`, text: clean });
    }
    let title = '';
    try {
      const meta = await pdf.getMetadata();
      const info = meta.info as { Title?: unknown } | undefined;
      title = typeof info?.Title === 'string' ? info.Title.slice(0, 300) : '';
    } catch {
      /* ohne Metadaten */
    }
    return { type: 'pdf', title, sections, pageCount: pdf.numPages, truncated };
  } finally {
    await (pdf as unknown as { loadingTask?: { destroy(): Promise<void> } }).loadingTask?.destroy().catch(() => undefined);
  }
}

function extractPlainText(buf: Buffer): ExtractedDocument {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('windows-1252').decode(buf);
  }
  text = text.replace(/^﻿/, '').slice(0, MAX_TEXT);
  const sections: DocSection[] = [];
  let cur: DocSection | null = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      cur = { ref: `Abschnitt ${sections.length + 1}`, heading: h[1]!.slice(0, 200), text: '' };
      sections.push(cur);
      continue;
    }
    if (!cur) {
      cur = { ref: `Abschnitt ${sections.length + 1}`, text: '' };
      sections.push(cur);
    }
    cur.text += `${line}\n`;
  }
  for (const s of sections) s.text = s.text.replace(/\n{3,}/g, '\n\n').trim();
  return { type: 'text', title: '', sections: sections.filter((s) => s.text || s.heading), pageCount: null, truncated: buf.length > MAX_TEXT };
}

export async function extractDocument(buf: Buffer, type: KnowledgeDocType): Promise<ExtractedDocument> {
  if (type === 'pdf') return extractPdf(buf);
  if (type === 'docx') return extractDocx(buf);
  if (type === 'pptx') return extractPptx(buf);
  return extractPlainText(buf);
}
