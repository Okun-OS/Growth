import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 30_000,
    hookTimeout: 120_000,
    globalSetup: './test/global-setup.ts',
    env: {
      NODE_ENV: 'test',
      DATABASE_URL_OWNER: process.env.TEST_DATABASE_URL_OWNER ?? 'postgres://okun_owner:okun_owner_dev@localhost:5432/okun_growth_test',
      DATABASE_URL_APP: process.env.TEST_DATABASE_URL_APP ?? 'postgres://okun_app:okun_app_dev@localhost:5432/okun_growth_test',
      DATABASE_URL_SYSTEM: process.env.TEST_DATABASE_URL_SYSTEM ?? 'postgres://okun_system:okun_system_dev@localhost:5432/okun_growth_test',
      ENCRYPTION_KEYS: 'k1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      URL_SIGNING_SECRET: 'dGVzdC1zaWduaW5nLXNlY3JldC0wMTIzNDU2Nzg5YWJjZGVm',
      HASH_PEPPER: 'dGVzdC1wZXBwZXItMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3',
      AUTH_PROVIDER: 'local',
      EMAIL_TRANSPORT: 'dev_outbox',
      PAYMENTS_PROVIDER: 'sandbox',
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: 'var/test-storage',
      APP_BASE_URL: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
    },
  },
});
