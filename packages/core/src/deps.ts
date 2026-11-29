/**
 * Abhängigkeitscontainer des Kerns. Alle Services erhalten ihre Abhängigkeiten explizit,
 * damit Tests Adapter gezielt austauschen können (Testadapter klar gekennzeichnet).
 */
import type { Databases } from '@okun/db';
import type { EmailTransport, StorageDriver } from '@okun/integrations';
import type { AppConfig } from './config.js';
import type { Crypto } from './crypto.js';
import type { ActionRegistry } from './actions/framework.js';
import type { AuthProvider } from './services/auth-provider.js';
import type { AiAdapters } from './ai/adapters.js';
import type { ExternalAdapters } from './external-adapters.js';

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export const consoleLogger: Logger = {
  debug: () => {},
  info: (m, meta) => console.log(`[info] ${m}`, meta ?? ''),
  warn: (m, meta) => console.warn(`[warn] ${m}`, meta ?? ''),
  error: (m, meta) => console.error(`[error] ${m}`, meta ?? ''),
};

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export interface CoreDeps {
  config: AppConfig;
  db: Databases;
  crypto: Crypto;
  log: Logger;
  registry: ActionRegistry;
  auth: AuthProvider;
  email: EmailTransport | null;
  storage: StorageDriver;
  ai: AiAdapters;
  external: ExternalAdapters;
  now(): Date;
}
