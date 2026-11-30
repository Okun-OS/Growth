/**
 * Fabrik für den Abhängigkeitscontainer (API, Worker und Tests nutzen dieselbe Zusammensetzung).
 */
import path from 'node:path';
import { createDatabases, type Databases } from '@okun/db';
import { LocalStorageDriver, ResendTransport, S3StorageDriver, SupabaseAuthClient, SupabaseStorageDriver, type StorageDriver } from '@okun/integrations';
import type { AppConfig } from './config.js';
import { Crypto } from './crypto.js';
import { consoleLogger, type CoreDeps, type Logger } from './deps.js';
import { LocalAuthProvider, SupabaseAuthProvider, type AuthProvider } from './services/auth-provider.js';
import { createAiAdapters } from './ai/adapters.js';
import { createExternalAdapters } from './external-adapters.js';
import { buildRegistry } from './actions/registry.js';

export interface CreateCoreOptions {
  log?: Logger;
  db?: Databases;
  overrides?: Partial<Omit<CoreDeps, 'config' | 'db' | 'crypto' | 'log' | 'registry'>>;
  now?: () => Date;
}

export function createCore(config: AppConfig, opts: CreateCoreOptions = {}): CoreDeps {
  const db = opts.db ?? createDatabases({ appUrl: config.DATABASE_URL_APP, systemUrl: config.DATABASE_URL_SYSTEM });
  const crypto = new Crypto({ encryptionKeys: config.ENCRYPTION_KEYS, hashPepper: config.HASH_PEPPER, urlSigningSecret: config.URL_SIGNING_SECRET });

  let auth: AuthProvider;
  if (config.AUTH_PROVIDER === 'supabase') {
    if (!config.SUPABASE_URL || !config.SUPABASE_ANON_KEY) throw new Error('Supabase-Auth erfordert SUPABASE_URL und SUPABASE_ANON_KEY');
    auth = new SupabaseAuthProvider(new SupabaseAuthClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY));
  } else {
    auth = new LocalAuthProvider();
  }

  let storage: StorageDriver;
  if (config.STORAGE_DRIVER === 's3' && config.S3_BUCKET && config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY) {
    storage = new S3StorageDriver({
      endpoint: config.S3_ENDPOINT,
      bucket: config.S3_BUCKET,
      region: config.S3_REGION,
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
      forcePathStyle: config.S3_FORCE_PATH_STYLE === 'true',
    });
  } else if (config.STORAGE_DRIVER === 'supabase' && config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
    storage = new SupabaseStorageDriver(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, config.SUPABASE_STORAGE_BUCKET);
  } else {
    storage = new LocalStorageDriver(path.resolve(config.STORAGE_LOCAL_DIR));
  }

  const email = config.EMAIL_TRANSPORT === 'resend' && config.RESEND_API_KEY ? new ResendTransport(config.RESEND_API_KEY, config.EMAIL_FROM) : null;

  return {
    config,
    db,
    crypto,
    log: opts.log ?? consoleLogger,
    registry: buildRegistry(),
    auth,
    email,
    storage,
    ai: createAiAdapters(config),
    external: createExternalAdapters(config),
    now: opts.now ?? (() => new Date()),
    ...opts.overrides,
  };
}
