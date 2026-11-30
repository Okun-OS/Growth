/**
 * Dateispeicher. Lokal (Entwicklung bzw. Testumgebung mit Volume), Supabase Storage oder S3-kompatibel (z. B. Railway
 * Bucket, Cloudflare R2, AWS S3). Buckets sind privat; der Zugriff erfolgt ausschließlich serverseitig, ausgeliefert wird
 * über die API (geprüfte Rechte bzw. signierte Links).
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { ExternalServiceError } from '../types.js';

export interface StorageDriver {
  readonly id: 'local' | 'supabase' | 's3';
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

export interface S3StorageOptions {
  endpoint?: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/** S3-kompatibler Objektspeicher (privater Bucket). */
export class S3StorageDriver implements StorageDriver {
  readonly id = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(opts: S3StorageOptions, client?: S3Client) {
    this.bucket = opts.bucket;
    this.client =
      client ??
      new S3Client({
        region: opts.region,
        endpoint: opts.endpoint,
        forcePathStyle: opts.forcePathStyle,
        credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
        // Kompatibilität mit S3-kompatiblen Anbietern: Prüfsummen nur, wenn die Operation sie verlangt
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
  }

  private fail(err: unknown): never {
    if (err instanceof S3ServiceException) {
      const status = err.$metadata.httpStatusCode ?? 0;
      throw new ExternalServiceError('s3_storage', err.name || `http_${status}`, err.message, status >= 500 || status === 429);
    }
    throw new ExternalServiceError('s3_storage', 'network', (err as Error).message, true);
  }

  async put(key: string, data: Buffer, mimeType: string): Promise<void> {
    assertKey(key);
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: mimeType, ContentLength: data.length }));
    } catch (err) {
      this.fail(err);
    }
  }

  async get(key: string): Promise<Buffer> {
    assertKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) throw new ExternalServiceError('s3_storage', 'empty_body', 'Leere Antwort des Speichers', true);
      return Buffer.from(await res.Body.transformToByteArray());
    } catch (err) {
      if (err instanceof ExternalServiceError) throw err;
      this.fail(err);
    }
  }

  async delete(key: string): Promise<void> {
    assertKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      if (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404) return;
      this.fail(err);
    }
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
