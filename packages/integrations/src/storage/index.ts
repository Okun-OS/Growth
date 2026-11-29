/**
 * Dateispeicher. Lokal (nur Entwicklung) oder Supabase Storage (Produktion, privater Bucket,
 * Zugriff ausschließlich serverseitig mit Service-Role-Key; Auslieferung über signierte API-Links).
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ExternalServiceError } from '../types.js';

export interface StorageDriver {
  readonly id: 'local' | 'supabase';
  put(key: string, data: Buffer, mimeType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const SAFE_KEY = /^[a-zA-Z0-9/_\-.]+$/;

function assertKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes('..') || key.startsWith('/')) throw new Error('Ungültiger Speicherschlüssel');
}

export class LocalStorageDriver implements StorageDriver {
  readonly id = 'local' as const;
  constructor(private readonly baseDir: string) {}

  private resolve(key: string) {
    assertKey(key);
    return path.join(this.baseDir, key);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }
}

export class SupabaseStorageDriver implements StorageDriver {
  readonly id = 'supabase' as const;
  constructor(
    private readonly baseUrl: string,
    private readonly serviceRoleKey: string,
    private readonly bucket: string,
  ) {}

  private url(key: string) {
    assertKey(key);
    return `${this.baseUrl.replace(/\/$/, '')}/storage/v1/object/${encodeURIComponent(this.bucket)}/${key}`;
  }

  private headers(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.serviceRoleKey}`, apikey: this.serviceRoleKey, ...extra };
  }

  async put(key: string, data: Buffer, mimeType: string): Promise<void> {
    const res = await fetch(this.url(key), {
      method: 'POST',
      headers: this.headers({ 'Content-Type': mimeType, 'x-upsert': 'false' }),
      body: new Uint8Array(data),
    });
    if (!res.ok) throw new ExternalServiceError('supabase_storage', `http_${res.status}`, await res.text(), res.status >= 500);
  }

  async get(key: string): Promise<Buffer> {
    const res = await fetch(this.url(key), { headers: this.headers() });
    if (!res.ok) throw new ExternalServiceError('supabase_storage', `http_${res.status}`, await res.text(), res.status >= 500);
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await fetch(this.url(key), { method: 'DELETE', headers: this.headers() });
    if (!res.ok && res.status !== 404) throw new ExternalServiceError('supabase_storage', `http_${res.status}`, await res.text(), res.status >= 500);
  }
}

/** Erkennt den tatsächlichen Dateityp anhand der Magic Bytes (Upload-Prüfung S14, U11). */
export function sniffMimeType(buf: Buffer): string | null {
  const hex = buf.subarray(0, 12).toString('hex');
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('47494638')) return 'image/gif';
  if (hex.startsWith('52494646') && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (hex.startsWith('25504446')) return 'application/pdf';
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (hex.startsWith('1a45dfa3')) return 'video/webm';
  if (hex.startsWith('4f676753')) return 'audio/ogg';
  if (hex.startsWith('494433') || hex.startsWith('fffb') || hex.startsWith('fff3')) return 'audio/mpeg';
  if (hex.startsWith('52494646') && buf.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  if (hex.startsWith('504b0304')) return 'application/zip';
  const head = buf.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}
