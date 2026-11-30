/**
 * End-to-End-Tests (Playwright) gegen eine eigene Datenbank `okun_growth_e2e`.
 * Startet API (4100), Worker und Web-App (5174) mit Testkonfiguration – unabhängig von der
 * lokalen Entwicklungsumgebung (4000/5173). Die Datenbank wird vor jedem Lauf zurückgesetzt.
 * Voraussetzung: `pnpm db:setup` (legt okun_growth_e2e an). Start: `pnpm test:e2e`.
 * Alle externen Dienste laufen im Testmodus (Sandbox-Adapter); es werden keine echten Nachrichten,
 * Zahlungen oder Werbeschaltungen ausgelöst.
 */
import { defineConfig, devices } from '@playwright/test';

const db = (role: string, pw: string) => `postgres://${role}:${pw}@${process.env.E2E_DB_HOST ?? 'localhost'}:5432/okun_growth_e2e`;

/** Feste, nicht geheime Testschlüssel (identisch zu den Vitest-Tests). */
export const E2E_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL_OWNER: process.env.E2E_DATABASE_URL_OWNER ?? db('okun_owner', 'okun_owner_dev'),
  DATABASE_URL_APP: process.env.E2E_DATABASE_URL_APP ?? db('okun_app', 'okun_app_dev'),
  DATABASE_URL_SYSTEM: process.env.E2E_DATABASE_URL_SYSTEM ?? db('okun_system', 'okun_system_dev'),
  ENCRYPTION_KEYS: 'k1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  URL_SIGNING_SECRET: 'dGVzdC1zaWduaW5nLXNlY3JldC0wMTIzNDU2Nzg5YWJjZGVm',
  HASH_PEPPER: 'dGVzdC1wZXBwZXItMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3',
  AUTH_PROVIDER: 'local',
  EMAIL_TRANSPORT: 'dev_outbox',
  PAYMENTS_PROVIDER: 'sandbox',
  STORAGE_DRIVER: 'local',
  STORAGE_LOCAL_DIR: 'var/e2e-storage',
  APP_BASE_URL: 'http://localhost:5174',
  API_BASE_URL: 'http://localhost:4100',
  PAGES_BASE_URL: 'http://localhost:4100/p',
  API_PORT: '4100',
  AUTH_RATE_LIMIT_MAX: '200',
  LOG_LEVEL: 'warn',
};

const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...E2E_ENV, ...extra });

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'var/e2e-results',
  use: {
    baseURL: 'http://localhost:5174',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testIgnore: /mobile\.spec\.ts/ },
    { name: 'mobil', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: [
    {
      // Datenbank zurücksetzen (Migrationen + RLS + Referenzdaten), dann Worker im Hintergrund und API starten
      command:
        'node --import tsx packages/db/src/reset.ts && node --import tsx packages/db/src/seed.ts && (node --import tsx apps/worker/src/main.ts & exec node --import tsx apps/api/src/main.ts)',
      env: env(),
      url: 'http://localhost:4100/api/health',
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @okun/web exec vite --port 5174 --strictPort',
      env: env({ OKUN_API_TARGET: 'http://localhost:4100' }),
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
