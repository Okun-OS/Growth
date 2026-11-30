/**
 * Zentrale, validierte Konfiguration. Produktionsbetrieb verweigert den Start mit
 * Entwicklungs-Adaptern (lokale Auth, Dev-Outbox, lokaler Speicher, Zahlungs-Sandbox).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** Relative Pfade (z. B. lokaler Speicher) gelten ab Projektwurzel – unabhängig vom Arbeitsverzeichnis des Prozesses. */
export function resolveFromRoot(p: string, start = process.cwd()): string {
  if (path.isAbsolute(p)) return p;
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return path.join(dir, p);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start, p);
}

const optional = z.string().trim().optional().transform((v) => (v && !v.startsWith('<') ? v : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  PAGES_BASE_URL: z.string().url().default('http://localhost:4000/p'),

  DATABASE_URL_APP: z.string().min(1),
  DATABASE_URL_SYSTEM: z.string().min(1),
  DATABASE_URL_OWNER: optional,

  ENCRYPTION_KEYS: z.string().min(1),
  URL_SIGNING_SECRET: z.string().min(16),
  HASH_PEPPER: z.string().min(16),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(168),

  AUTH_PROVIDER: z.enum(['local', 'supabase']).default('local'),
  SUPABASE_URL: optional,
  SUPABASE_ANON_KEY: optional,
  SUPABASE_SERVICE_ROLE_KEY: optional,

  EMAIL_TRANSPORT: z.enum(['dev_outbox', 'resend']).default('dev_outbox'),
  RESEND_API_KEY: optional,
  RESEND_WEBHOOK_SECRET: optional,
  EMAIL_FROM: z.string().default('OKUN Growth <no-reply@localhost>'),

  OPENAI_API_KEY: optional,
  ANTHROPIC_API_KEY: optional,
  GOOGLE_CLOUD_PROJECT: optional,
  GOOGLE_CLOUD_REGION: optional,

  PAYMENTS_PROVIDER: z.enum(['sandbox', 'stripe']).default('sandbox'),
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_SUBSCRIPTION: optional,
  STRIPE_PRICE_PERFORMANCE: optional,
  STRIPE_METER_EVENT_NAME: z.string().default('okun_billable_lead'),

  META_APP_ID: optional,
  META_APP_SECRET: optional,
  META_GRAPH_VERSION: optional,
  META_WEBHOOK_VERIFY_TOKEN: optional,
  GOOGLE_OAUTH_CLIENT_ID: optional,
  GOOGLE_OAUTH_CLIENT_SECRET: optional,
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: optional,
  GOOGLE_LEAD_FORM_WEBHOOK_KEY: optional,
  MICROSOFT_CLIENT_ID: optional,
  MICROSOFT_CLIENT_SECRET: optional,

  CLOUDFLARE_API_TOKEN: optional,
  CLOUDFLARE_ZONE_ID: optional,

  STORAGE_DRIVER: z.enum(['local', 'supabase']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('var/storage'),
  SUPABASE_STORAGE_BUCKET: z.string().default('okun-private'),

  /** Testverbindungen (Sandbox-Adapter) im Integrationscenter zulassen. In Produktion standardmäßig aus. */
  SANDBOX_CONNECTIONS: z.enum(['enabled', 'disabled']).optional(),
  /** Nur Entwicklung/Tests: ausgehende Anfragen (Webhooks, Website-Import) an private Netze erlauben – in Produktion immer gesperrt */
  OUTBOUND_PRIVATE_TARGETS: z.enum(['allowed', 'blocked']).optional(),
  /** Schadsoftware-Prüfung für Dokument-Importe (U11): clamav (clamd über TCP) oder none */
  MALWARE_SCANNER: z.enum(['clamav', 'none']).default('none'),
  CLAMAV_HOST: optional,
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  /** Komplettexport (SA39): Höchstmenge an Dateien (MB), die in die ZIP-Datei aufgenommen werden; darüber werden Dateien nur aufgelistet */
  TENANT_EXPORT_MAX_FILE_MB: z.coerce.number().int().min(0).max(4000).default(500),
  /** Komplettexport (SA39): Tage, die eine fertige Exportdatei herunterladbar bleibt */
  TENANT_EXPORT_DOWNLOAD_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  /** Kontoschließung (SA39): Tage zwischen Schließung und endgültiger Löschung (Karenzzeit; Wert mit OKUN Legal abzustimmen) */
  TENANT_PURGE_GRACE_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  SENTRY_DSN: optional,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Anmelde-, Registrierungs- und Reset-Versuche je IP und Minute. Nur für automatisierte Tests erhöhen; in Produktion höchstens 10. */
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
});

export type AppConfig = z.infer<typeof envSchema> & {
  isProduction: boolean;
  /** Testverbindungen erlaubt (klar gekennzeichnet; nie als Produktiverfolg) */
  sandboxConnections: boolean;
  /** Ausgehende Anfragen an private Netze erlaubt (nur Entwicklung/Tests) */
  outboundPrivateTargets: boolean;
  isTest: boolean;
  /** Liste der aktiven Adapter für transparente Kennzeichnung in UI und Superadmin */
  adapterModes: Record<string, 'live' | 'sandbox' | 'not_configured'>;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Ungültige Konfiguration: ${issues}`);
  }
  const c = parsed.data;
  const isProduction = c.NODE_ENV === 'production';

  if (isProduction) {
    const problems: string[] = [];
    if (c.AUTH_PROVIDER !== 'supabase') problems.push('AUTH_PROVIDER muss in Produktion "supabase" sein');
    if (c.EMAIL_TRANSPORT !== 'resend') problems.push('EMAIL_TRANSPORT muss in Produktion "resend" sein');
    if (c.STORAGE_DRIVER !== 'supabase') problems.push('STORAGE_DRIVER muss in Produktion "supabase" sein');
    if (c.PAYMENTS_PROVIDER !== 'stripe') problems.push('PAYMENTS_PROVIDER muss in Produktion "stripe" sein');
    if (!c.APP_BASE_URL.startsWith('https://')) problems.push('APP_BASE_URL muss HTTPS verwenden');
    if (c.AUTH_RATE_LIMIT_MAX > 10) problems.push('AUTH_RATE_LIMIT_MAX darf in Produktion höchstens 10 sein');
    if (problems.length) throw new Error(`Produktionsstart verweigert: ${problems.join('; ')}`);
  }

  const mode = (configured: boolean): 'live' | 'not_configured' => (configured ? 'live' : 'not_configured');
  const adapterModes: AppConfig['adapterModes'] = {
    auth: c.AUTH_PROVIDER === 'supabase' ? 'live' : 'sandbox',
    email: c.EMAIL_TRANSPORT === 'resend' && c.RESEND_API_KEY ? 'live' : 'sandbox',
    payments: c.PAYMENTS_PROVIDER === 'stripe' && c.STRIPE_SECRET_KEY ? 'live' : 'sandbox',
    storage: c.STORAGE_DRIVER === 'supabase' ? 'live' : 'sandbox',
    openai: c.OPENAI_API_KEY ? 'live' : 'sandbox',
    anthropic: c.ANTHROPIC_API_KEY ? 'live' : 'sandbox',
    google_vertex: mode(Boolean(c.GOOGLE_CLOUD_PROJECT)),
    meta: c.META_APP_ID && c.META_APP_SECRET ? 'live' : 'sandbox',
    google_ads: c.GOOGLE_OAUTH_CLIENT_ID && c.GOOGLE_OAUTH_CLIENT_SECRET ? 'live' : 'sandbox',
    microsoft: mode(Boolean(c.MICROSOFT_CLIENT_ID)),
    cloudflare: mode(Boolean(c.CLOUDFLARE_API_TOKEN)),
    malware_scanner: mode(c.MALWARE_SCANNER === 'clamav' && Boolean(c.CLAMAV_HOST)),
  };

  const sandboxConnections = c.SANDBOX_CONNECTIONS ? c.SANDBOX_CONNECTIONS === 'enabled' : !isProduction;
  const outboundPrivateTargets = !isProduction && c.OUTBOUND_PRIVATE_TARGETS === 'allowed';
  return { ...c, STORAGE_LOCAL_DIR: resolveFromRoot(c.STORAGE_LOCAL_DIR), isProduction, isTest: c.NODE_ENV === 'test', adapterModes, sandboxConnections, outboundPrivateTargets };
}
