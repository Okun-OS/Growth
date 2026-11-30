/**
 * Gehosteter Betrieb (Railway): Betriebsstufen, Startprüfungen, Datenbank-URLs aus einer Admin-Verbindung und
 * Client-IP-Ermittlung. Reine Konfigurationstests – keine Datenbank, keine echten Zugänge.
 */
import { describe, expect, it } from 'vitest';
import { deriveDatabaseUrls, loadConfig } from '../src/config.js';

// Nur Platzhalter für die Prüfung – keine echten Geheimnisse
const HOSTED = {
  NODE_ENV: 'production',
  APP_BASE_URL: 'https://growth.example',
  API_BASE_URL: 'https://growth.example',
  PAGES_BASE_URL: 'https://growth.example/p',
  DATABASE_URL: 'postgresql://postgres:admin-platzhalter@db.internal:5432/railway',
  OKUN_DB_APP_PASSWORD: 'app-platzhalter-0123456789',
  OKUN_DB_SYSTEM_PASSWORD: 'system-platzhalter-0123456789',
  ENCRYPTION_KEYS: 'k1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  URL_SIGNING_SECRET: 'platzhalter-signatur-0123456789',
  HASH_PEPPER: 'platzhalter-pepper-0123456789',
} as const;

const S3 = { STORAGE_DRIVER: 's3', S3_ENDPOINT: 'https://storage.example', S3_BUCKET: 'okun-test', S3_ACCESS_KEY_ID: 'platzhalter', S3_SECRET_ACCESS_KEY: 'platzhalter-geheim' } as const;

describe('Datenbank-URLs aus einer Admin-Verbindung', () => {
  it('leitet Anwendungs- und Systemrolle ab, Admin-URL wird Owner; explizite URLs gehen vor', () => {
    const env = deriveDatabaseUrls({ ...HOSTED });
    const app = new URL(env.DATABASE_URL_APP!);
    const system = new URL(env.DATABASE_URL_SYSTEM!);
    expect([app.username, app.host, app.pathname]).toEqual(['okun_app', 'db.internal:5432', '/railway']);
    expect(decodeURIComponent(app.password)).toBe(HOSTED.OKUN_DB_APP_PASSWORD);
    expect(system.username).toBe('okun_system');
    expect(env.DATABASE_URL_OWNER).toBe(HOSTED.DATABASE_URL);
    const explicit = deriveDatabaseUrls({ ...HOSTED, DATABASE_URL_APP: 'postgresql://eigen:pw@x:5432/db' });
    expect(explicit.DATABASE_URL_APP).toBe('postgresql://eigen:pw@x:5432/db');
  });

  it('Sonderzeichen im Passwort werden URL-sicher kodiert', () => {
    const pw = 'p@ss:w/rd#1?x';
    const env = deriveDatabaseUrls({ ...HOSTED, OKUN_DB_APP_PASSWORD: pw });
    const u = new URL(env.DATABASE_URL_APP!);
    expect(u.host).toBe('db.internal:5432');
    expect(decodeURIComponent(u.password)).toBe(pw);
  });

  it('ohne Rollen-Passwort keine abgeleitete URL → verständlicher Konfigurationsfehler', () => {
    expect(() => loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging', OKUN_DB_SYSTEM_PASSWORD: '' })).toThrow(/DATABASE_URL_SYSTEM fehlt/);
  });
});

describe('Betriebsstufen und Startprüfungen', () => {
  it('Testumgebung nur gehärtet (NODE_ENV=production) – sonst wären Entwicklungsrouten öffentlich', () => {
    expect(() => loadConfig({ ...HOSTED, ...S3, NODE_ENV: 'development', APP_STAGE: 'staging' })).toThrow(/APP_STAGE=staging erfordert NODE_ENV=production/);
  });

  it('Testumgebung mit S3: Testadapter erlaubt und gekennzeichnet', () => {
    const c = loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging' });
    expect(c.stage).toBe('staging');
    expect(c.isProduction).toBe(true);
    expect(c.sandboxConnections).toBe(true);
    expect(c.adapterModes.auth).toBe('sandbox');
    expect(c.adapterModes.payments).toBe('sandbox');
    expect(c.adapterModes.storage).toBe('live');
    expect(c.S3_REGION).toBe('auto');
  });

  it('Testumgebung mit lokalem Speicher nur mit OKUN_PROCESS=all und absolutem Volume-Pfad', () => {
    const local = { ...HOSTED, APP_STAGE: 'staging', STORAGE_DRIVER: 'local' };
    expect(() => loadConfig({ ...local, STORAGE_LOCAL_DIR: '/data/storage' })).toThrow(/OKUN_PROCESS=all/);
    expect(() => loadConfig({ ...local, OKUN_PROCESS: 'all', STORAGE_LOCAL_DIR: 'var/storage' })).toThrow(/absolutem STORAGE_LOCAL_DIR/);
    expect(loadConfig({ ...local, OKUN_PROCESS: 'all', STORAGE_LOCAL_DIR: '/data/storage' }).STORAGE_LOCAL_DIR).toBe('/data/storage');
  });

  it('unvollständiger S3-Zugang wird abgelehnt', () => {
    expect(() => loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging', S3_SECRET_ACCESS_KEY: '' })).toThrow(/S3_BUCKET, S3_ACCESS_KEY_ID und S3_SECRET_ACCESS_KEY/);
  });

  it('Produktion (auch ohne APP_STAGE) verweigert Entwicklungs-Adapter und HTTP', () => {
    let msg = '';
    try {
      loadConfig({ ...HOSTED, STORAGE_DRIVER: 'local' });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/^Produktionsstart verweigert/);
    for (const part of ['AUTH_PROVIDER', 'EMAIL_TRANSPORT', 'STORAGE_DRIVER muss', 'PAYMENTS_PROVIDER']) expect(msg).toContain(part);
    expect(() => loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging', APP_BASE_URL: 'http://growth.example' })).toThrow(/HTTPS/);
  });

  it('PORT des Hosters hat Vorrang vor API_PORT', () => {
    expect(loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging', PORT: '8080', API_PORT: '4000' }).port).toBe(8080);
    expect(loadConfig({ ...HOSTED, ...S3, APP_STAGE: 'staging', API_PORT: '4100' }).port).toBe(4100);
  });
});

describe('Client-IP hinter dem Proxy des Hosters', () => {
  const base = { ...HOSTED, ...S3, APP_STAGE: 'staging' };
  it('Railway (erkannt an RAILWAY_PROJECT_ID) → X-Real-IP; abschaltbar; frei wählbar', () => {
    expect(loadConfig(base).clientIpHeader).toBeUndefined();
    expect(loadConfig({ ...base, RAILWAY_PROJECT_ID: 'projekt-platzhalter' }).clientIpHeader).toBe('x-real-ip');
    expect(loadConfig({ ...base, RAILWAY_PROJECT_ID: 'projekt-platzhalter', CLIENT_IP_HEADER: 'none' }).clientIpHeader).toBeUndefined();
    expect(loadConfig({ ...base, CLIENT_IP_HEADER: 'CF-Connecting-IP' }).clientIpHeader).toBe('cf-connecting-ip');
    expect(() => loadConfig({ ...base, CLIENT_IP_HEADER: 'x real ip' })).toThrow(/CLIENT_IP_HEADER/);
    expect(loadConfig(base).TRUST_PROXY_HOPS).toBe(1);
  });
});
