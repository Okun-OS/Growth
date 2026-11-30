/**
 * ZIP-Erzeugung im Speicher für Exporte (Unternehmensexport SA39/U39, Creative-Export S21/S33).
 * Deflate für Text, unverändert für bereits komprimierte Medien.
 */
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

export class ZipWriter {
  private chunks: Uint8Array[] = [];
  private error: Error | null = null;
  private zip = new Zip((err, data) => {
    if (err) this.error = err;
    else this.chunks.push(data);
  });

  text(name: string, content: string) {
    const f = new ZipDeflate(name, { level: 6 });
    this.zip.add(f);
    f.push(strToU8(content), true);
  }

  stream(name: string) {
    const f = new ZipDeflate(name, { level: 6 });
    this.zip.add(f);
    return { push: (s: string) => f.push(strToU8(s)), end: () => f.push(new Uint8Array(0), true) };
  }

  binary(name: string, data: Uint8Array, compress: boolean) {
    const f = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    this.zip.add(f);
    f.push(data, true);
  }

  finish(): Buffer {
    this.zip.end();
    if (this.error) throw this.error;
    return Buffer.concat(this.chunks);
  }
}

/** Dateinamen für Exporte: Buchstaben (inkl. Umlaute), Ziffern, Punkt, Unterstrich, Bindestrich. */
export const safeFileName = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^[._]+/, '')
    .slice(0, 80) || 'datei';

export const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

export const COMPRESSED_MIME = /^(image\/(png|jpe?g|webp|gif|avif)|video\/|audio\/(mpeg|mp4|aac|ogg|webm)|application\/(zip|pdf))/;
