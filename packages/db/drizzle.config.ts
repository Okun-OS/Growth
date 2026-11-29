import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  dbCredentials: {
    url: process.env.DATABASE_URL_OWNER ?? 'postgres://okun_owner:okun_owner_dev@localhost:5432/okun_growth',
  },
  strict: true,
});
