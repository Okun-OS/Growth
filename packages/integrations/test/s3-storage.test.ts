/**
 * S3-kompatibler Speicher (z. B. Railway Buckets, Cloudflare R2, MinIO): Hochladen, Lesen, Löschen und
 * Fehlerabbildung gegen einen minimalen lokalen S3-Endpunkt (keine echten Zugänge, keine Kosten).
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3StorageDriver } from '../src/index.js';
import { ExternalServiceError } from '../src/types.js';

const objects = new Map<string, { body: Buffer; type: string }>();
const seen: { method: string; url: string; auth: string; sha: string; host: string; encoding: string }[] = [];
let server: Server;
let endpoint = '';

const readBody = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ''), sha: String(req.headers['x-amz-content-sha256'] ?? ''), host: String(req.headers.host ?? ''), encoding: String(req.headers['content-encoding'] ?? '') });
    const key = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    if (key.startsWith('/okun-test/verboten/')) {
      res.writeHead(403, { 'content-type': 'application/xml' }).end('<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>Zugriff verweigert</Message></Error>');
      return;
    }
    if (req.method === 'PUT') {
      objects.set(key, { body, type: String(req.headers['content-type'] ?? '') });
      res.writeHead(200, { etag: '"x"' }).end();
    } else if (req.method === 'GET') {
      const o = objects.get(key);
      if (!o) {
        res.writeHead(404, { 'content-type': 'application/xml' }).end('<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>Nicht vorhanden</Message></Error>');
        return;
      }
      res.writeHead(200, { 'content-type': o.type, 'content-length': o.body.length }).end(o.body);
    } else if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204).end();
    } else {
      res.writeHead(405).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const driver = () => new S3StorageDriver({ endpoint, bucket: 'okun-test', region: 'auto', accessKeyId: 'platzhalter-id', secretAccessKey: 'platzhalter-geheim', forcePathStyle: true });

describe('S3-Speichertreiber', () => {
  it('lädt hoch, liest und löscht – signiert (SigV4), ohne Chunked-Prüfsummen', async () => {
    const s3 = driver();
    const data = Buffer.from('Testinhalt äöü – keine echten Daten');
    await s3.put('tenant-a/creatives/bild.txt', data, 'text/plain');
    const put = seen.find((r) => r.method === 'PUT')!;
    expect(new URL(put.url, 'http://x').pathname).toBe('/okun-test/tenant-a/creatives/bild.txt');
    expect(put.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=platzhalter-id\/\d{8}\/auto\/s3\/aws4_request/);
    expect(put.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(put.encoding).not.toContain('aws-chunked');
    expect(objects.get('/okun-test/tenant-a/creatives/bild.txt')?.type).toBe('text/plain');
    expect((await s3.get('tenant-a/creatives/bild.txt')).equals(data)).toBe(true);
    await s3.delete('tenant-a/creatives/bild.txt');
    expect(objects.has('/okun-test/tenant-a/creatives/bild.txt')).toBe(false);
  });

  it('bildet Fehler des Speichers ab (nicht vorhanden, verweigert) und lehnt unsichere Schlüssel ab', async () => {
    const s3 = driver();
    const missing = await s3.get('tenant-a/fehlt.txt').catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(ExternalServiceError);
    expect((missing as ExternalServiceError).retryable).toBe(false);
    const denied = await s3.put('verboten/x.txt', Buffer.from('x'), 'text/plain').catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ExternalServiceError);
    expect((denied as ExternalServiceError).message).toContain('Zugriff verweigert');
    await expect(s3.put('../ausbruch.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow();
  });

  it('Netzwerkfehler gelten als wiederholbar', async () => {
    const s3 = new S3StorageDriver({ endpoint: 'http://127.0.0.1:1', bucket: 'okun-test', region: 'auto', accessKeyId: 'a', secretAccessKey: 'b', forcePathStyle: true });
    const err = await s3.get('tenant-a/x.txt').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExternalServiceError);
    expect((err as ExternalServiceError).retryable).toBe(true);
  });
});
