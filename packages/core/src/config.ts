/**
 * Zentrale, validierte Konfiguration.
 *
 * Betriebsstufen (APP_STAGE):
 *  - development: lokale Entwicklung (NODE_ENV development/test).
 *  - staging: gehostete Testumgebung (z. B. Railway) – gehärtet wie Produktion (NODE_ENV=production: sichere Cookies,
 *    keine Entwicklungsrouten), aber mit klar gekennzeichneten Testadaptern (lokale Anmeldung, E-Mail-Postausgang nur
 *    für den Superadmin, Zahlungs-Sandbox). Kein echtes Geld, keine echten Veröffentlichungen ohne Live-Zugänge.
 *  - production: Livebetrieb. Der Start wird mit Entwicklungs-Adaptern verweigert (lokale Auth, Postausgang,
 *    lokaler Speicher, Zahlungs-Sandbox).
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

const DB_APP_MISSING = 'DATABASE_URL_APP fehlt (oder DATABASE_URL und OKUN_DB_APP_PASSWORD setzen)';
const DB_SYSTEM_MISSING = 'DATABASE_URL_SYSTEM fehlt (oder DATABASE_URL und OKUN_DB_SYSTEM_PASSWORD setzen)';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  /** Von Hostern wie Railway gesetzt; hat Vorrang vor API_PORT */
  PORT: z.coerce.number().int().positive().optional(),
  /** Betriebsstufe; ohne Angabe: production bei NODE_ENV=production, sonst development */
  APP_STAGE: z.enum(['development', 'staging', 'production']).optional(),
  /** Verzeichnis der gebauten Web-App, die die API ausliefert (gehosteter Betrieb); leer = keine Auslieferung */
  WEB_DIST_DIR: optional,
  PAGES_BASE_URL: z.string().url().default('http://localhost:4000/p'),

  DATABASE_URL_APP: z.string({ error: DB_APP_MISSING }).min(1, DB_APP_MISSING),
  DATABASE_URL_SYSTEM: z.string({ error: DB_SYSTEM_MISSING }).min(1, DB_SYSTEM_MISSING),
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
  /**
   * Produktzugang neuer Unternehmen (Vorgabe OKUN): erst nach Tarifbuchung oder Demo („demo_or_subscription“, Standard)
   * bzw. sofort („off“, z. B. für interne Testsysteme).
   */
  ACCESS_GATE: z.enum(['demo_or_subscription', 'off']).default('demo_or_subscription'),
  /** Optional: externer Buchungskalender für Demos (z. B. Cal.com-Link) */
  DEMO_BOOKING_URL: optional.refine((v) => !v || /^https:\/\/\S+$/.test(v), 'DEMO_BOOKING_URL muss eine https-Adresse sein'),
  /** Optional: Postfach von OKUN für neue Demo-Anfragen */
  DEMO_REQUEST_EMAIL: optional.refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'DEMO_REQUEST_EMAIL muss eine E-Mail-Adresse sein'),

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
  /** Umsatzsteuer automatisch über Stripe Tax (Stripe-Dashboard: Stripe Tax aktiv, Standard-Steuerverhalten „exklusiv“) */
  STRIPE_AUTOMATIC_TAX: z.enum(['enabled', 'disabled']).default('enabled'),

  META_APP_ID: optional,
  META_APP_SECRET: optional,
  META_GRAPH_VERSION: optional,
  META_WEBHOOK_VERIFY_TOKEN: optional,
  /** Konfigurations-ID aus „Facebook Login for Business“ (Assets, Berechtigungen, System-User-Token) */
  META_LOGIN_CONFIG_ID: optional,
  /** Konfigurations-ID für WhatsApp Embedded Signup (Login-Variante „WhatsApp Embedded Signup“) */
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: optional,
  /** Nur Tests: abweichende Basis-URLs der Graph API bzw. des Anmeldedialogs */
  META_GRAPH_BASE_URL: optional,
  META_DIALOG_BASE_URL: optional,
  GOOGLE_OAUTH_CLIENT_ID: optional,
  GOOGLE_OAUTH_CLIENT_SECRET: optional,
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: optional,
  /** Google Ads API (REST), Hauptversion; Unterversionen nutzt Google automatisch */
  GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d+$/).default('v26'),
  /** Nur Tests: abweichende Basis-URLs der Google Ads API bzw. von Google OAuth */
  GOOGLE_ADS_API_BASE_URL: optional,
  GOOGLE_OAUTH_AUTH_URL: optional,
  GOOGLE_OAUTH_TOKEN_URL: optional,
  /** Nur Tests: abweichende Basis-URL der Google Calendar API */
  GOOGLE_CALENDAR_API_BASE_URL: optional,
  GOOGLE_LEAD_FORM_WEBHOOK_KEY: optional,
  MICROSOFT_CLIENT_ID: optional,
  MICROSOFT_CLIENT_SECRET: optional,
  /** Mandant der Microsoft-Anmeldung (Standard „common“: Arbeits-/Schulkonten und private Konten) */
  MICROSOFT_TENANT: optional,
  /** Nur Tests: abweichende Adressen der Microsoft-Anmeldung bzw. von Microsoft Graph */
  MICROSOFT_AUTH_BASE_URL: optional,
  MICROSOFT_GRAPH_BASE_URL: optional,

  CLOUDFLARE_API_TOKEN: optional,
  CLOUDFLARE_ZONE_ID: optional,

  STORAGE_DRIVER: z.enum(['local', 'supabase', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('var/storage'),
  SUPABASE_STORAGE_BUCKET: z.string().default('okun-private'),
  /** S3-kompatibler Speicher (z. B. Railway Bucket, Cloudflare R2, AWS S3) – privat, Auslieferung nur über die API */
  S3_ENDPOINT: optional,
  S3_BUCKET: optional,
  S3_ACCESS_KEY_ID: optional,
  S3_SECRET_ACCESS_KEY: optional,
  S3_REGION: z.string().default('auto'),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false'),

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
  // Client-IP hinter Proxys (Ratenbegrenzung, Anmeldeprotokoll): Anzahl vertrauenswürdiger Proxy-Stufen für
  // X-Forwarded-For; alternativ ein Header, den ausschließlich der Hoster setzt (Railway: x-real-ip – auf Railway
  // automatisch, erkennbar an RAILWAY_PROJECT_ID). „none“ schaltet die Header-Auswertung ab.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  CLIENT_IP_HEADER: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{1,64}$/).optional(),
});

export type AppStage = 'development' | 'staging' | 'production';

export type AppConfig = z.infer<typeof envSchema> & {
  /** Gehärteter Betrieb (NODE_ENV=production): sichere Cookies, keine Entwicklungsrouten – gilt für staging und production */
  isProduction: boolean;
  /** Betriebsstufe (siehe Dateikopf) */
  stage: AppStage;
  /** Port, auf dem die API lauscht (PORT vor API_PORT) */
  port: number;
  /** Header mit der Client-IP, den nur der Hoster setzt (z. B. x-real-ip auf Railway); sonst X-Forwarded-For über TRUST_PROXY_HOPS */
  clientIpHeader: string | undefined;
  /** Testverbindungen erlaubt (klar gekennzeichnet; nie als Produktiverfolg) */
  sandboxConnections: boolean;
  /** Ausgehende Anfragen an private Netze erlaubt (nur Entwicklung/Tests) */
  outboundPrivateTargets: boolean;
  isTest: boolean;
  /** Liste der aktiven Adapter für transparente Kennzeichnung in UI und Superadmin */
  adapterModes: Record<string, 'live' | 'sandbox' | 'not_configured'>;
};

/**
 * Gehostete Datenbank mit nur einer Verbindungs-URL (z. B. Railway Postgres): Anwendungs- und Systemrolle werden aus
 * DATABASE_URL abgeleitet (gleicher Host/Port/Datenbank, eigene Rollen und Passwörter). Explizit gesetzte URLs gehen vor.
 */
export function deriveDatabaseUrls(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base = env.DATABASE_URL;
  if (!base) return env;
  const withRole = (role: string, password: string | undefined) => {
    if (!password) return undefined;
    const u = new URL(base);
    u.username = role;
    u.password = password;
    return u.toString();
  };
  return {
    ...env,
    DATABASE_URL_APP: env.DATABASE_URL_APP || withRole('okun_app', env.OKUN_DB_APP_PASSWORD),
    DATABASE_URL_SYSTEM: env.DATABASE_URL_SYSTEM || withRole('okun_system', env.OKUN_DB_SYSTEM_PASSWORD),
    DATABASE_URL_OWNER: env.DATABASE_URL_OWNER || base,
  };
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  // Supabase nennt den öffentlichen Schlüssel inzwischen „publishable key“ – beide Namen werden akzeptiert
  const env = { ...deriveDatabaseUrls(rawEnv) };
  if (!env.SUPABASE_ANON_KEY && env.SUPABASE_PUBLISHABLE_KEY) env.SUPABASE_ANON_KEY = env.SUPABASE_PUBLISHABLE_KEY;
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Ungültige Konfiguration: ${issues}`);
  }
  const c = parsed.data;
  const isProduction = c.NODE_ENV === 'production';
  const stage: AppStage = c.APP_STAGE ?? (isProduction ? 'production' : 'development');

  // Gehostete Stufen laufen immer gehärtet – sonst wären Entwicklungsrouten (z. B. der E-Mail-Postausgang) öffentlich
  if (stage !== 'development' && !isProduction) throw new Error(`Start verweigert: APP_STAGE=${stage} erfordert NODE_ENV=production`);
  if (isProduction) {
    const problems: string[] = [];
    const s3Ready = Boolean(c.S3_BUCKET && c.S3_ACCESS_KEY_ID && c.S3_SECRET_ACCESS_KEY);
    if (!c.APP_BASE_URL.startsWith('https://')) problems.push('APP_BASE_URL muss HTTPS verwenden');
    if (c.AUTH_RATE_LIMIT_MAX > 10) problems.push('AUTH_RATE_LIMIT_MAX darf höchstens 10 sein');
    if (c.STORAGE_DRIVER === 's3' && !s3Ready) problems.push('STORAGE_DRIVER "s3" erfordert S3_BUCKET, S3_ACCESS_KEY_ID und S3_SECRET_ACCESS_KEY');
    if (c.STORAGE_DRIVER === 'supabase' && !(c.SUPABASE_URL && c.SUPABASE_SERVICE_ROLE_KEY)) problems.push('STORAGE_DRIVER "supabase" erfordert SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY');
    if (stage === 'production') {
      // Livebetrieb: jeder Adapter muss echt angebunden sein – fehlt ein Zugang, würde sonst still ein Testadapter
      // einspringen (Zahlungen, E-Mails, KI-Antworten). Das ist im Livebetrieb nie zulässig.
      if (c.AUTH_PROVIDER !== 'supabase') problems.push('AUTH_PROVIDER muss in Produktion "supabase" sein');
      else if (!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY)) problems.push('Supabase-Anmeldung erfordert SUPABASE_URL und SUPABASE_ANON_KEY');
      if (c.EMAIL_TRANSPORT !== 'resend') problems.push('EMAIL_TRANSPORT muss in Produktion "resend" sein');
      else {
        if (!c.RESEND_API_KEY) problems.push('E-Mail-Versand erfordert RESEND_API_KEY');
        if (/@(localhost|example\.)/i.test(c.EMAIL_FROM) || !/@[^>\s]+\.[a-z]{2,}/i.test(c.EMAIL_FROM)) problems.push('EMAIL_FROM braucht eine bei Resend bestätigte Absenderadresse');
      }
      if (c.STORAGE_DRIVER === 'local') problems.push('STORAGE_DRIVER muss in Produktion "s3" oder "supabase" sein');
      if (c.PAYMENTS_PROVIDER !== 'stripe') problems.push('PAYMENTS_PROVIDER muss in Produktion "stripe" sein');
      else {
        const missing = (['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_SUBSCRIPTION', 'STRIPE_PRICE_PERFORMANCE'] as const).filter((k) => !c[k]);
        if (missing.length) problems.push(`Stripe erfordert ${missing.join(', ')}`);
        else if (!/^(sk|rk)_live_/.test(c.STRIPE_SECRET_KEY!)) problems.push('STRIPE_SECRET_KEY muss ein Live-Schlüssel sein (sk_live_… bzw. rk_live_…) – Testschlüssel nur in der Testumgebung');
      }
      if (!c.OPENAI_API_KEY || !c.ANTHROPIC_API_KEY) problems.push('KI erfordert OPENAI_API_KEY und ANTHROPIC_API_KEY (sonst antwortet der Testmodus)');
      if (c.SANDBOX_CONNECTIONS === 'enabled') problems.push('SANDBOX_CONNECTIONS=enabled ist in Produktion nicht zulässig');
    } else if (c.STORAGE_DRIVER === 'local' && (env.OKUN_PROCESS !== 'all' || !path.isAbsolute(c.STORAGE_LOCAL_DIR))) {
      // Testumgebung: lokaler Speicher nur, wenn API und Worker im selben Container laufen und auf ein Volume schreiben
      problems.push('STORAGE_DRIVER "local" ist gehostet nur mit OKUN_PROCESS=all und absolutem STORAGE_LOCAL_DIR (Volume) zulässig – sonst "s3" verwenden');
    }
    if (problems.length) throw new Error(`${stage === 'production' ? 'Produktionsstart' : 'Start der Testumgebung'} verweigert: ${problems.join('; ')}`);
  }

  const mode = (configured: boolean): 'live' | 'not_configured' => (configured ? 'live' : 'not_configured');
  const adapterModes: AppConfig['adapterModes'] = {
    auth: c.AUTH_PROVIDER === 'supabase' ? 'live' : 'sandbox',
    email: c.EMAIL_TRANSPORT === 'resend' && c.RESEND_API_KEY ? 'live' : 'sandbox',
    payments: c.PAYMENTS_PROVIDER === 'stripe' && c.STRIPE_SECRET_KEY ? 'live' : 'sandbox',
    storage: c.STORAGE_DRIVER === 'local' ? 'sandbox' : 'live',
    openai: c.OPENAI_API_KEY ? 'live' : 'sandbox',
    anthropic: c.ANTHROPIC_API_KEY ? 'live' : 'sandbox',
    google_vertex: mode(Boolean(c.GOOGLE_CLOUD_PROJECT)),
    meta: c.META_APP_ID && c.META_APP_SECRET ? 'live' : 'sandbox',
    google_ads: c.GOOGLE_OAUTH_CLIENT_ID && c.GOOGLE_OAUTH_CLIENT_SECRET ? 'live' : 'sandbox',
    microsoft: mode(Boolean(c.MICROSOFT_CLIENT_ID)),
    cloudflare: mode(Boolean(c.CLOUDFLARE_API_TOKEN)),
    malware_scanner: mode(c.MALWARE_SCANNER === 'clamav' && Boolean(c.CLAMAV_HOST)),
  };

  // Testverbindungen: in Entwicklung und Testumgebung standardmäßig an, im Livebetrieb aus
  const sandboxConnections = c.SANDBOX_CONNECTIONS ? c.SANDBOX_CONNECTIONS === 'enabled' : stage !== 'production';
  const outboundPrivateTargets = !isProduction && c.OUTBOUND_PRIVATE_TARGETS === 'allowed';
  return {
    ...c,
    STORAGE_LOCAL_DIR: resolveFromRoot(c.STORAGE_LOCAL_DIR),
    WEB_DIST_DIR: c.WEB_DIST_DIR ? resolveFromRoot(c.WEB_DIST_DIR) : undefined,
    isProduction,
    stage,
    port: c.PORT ?? c.API_PORT,
    clientIpHeader: c.CLIENT_IP_HEADER === 'none' ? undefined : (c.CLIENT_IP_HEADER ?? (env.RAILWAY_PROJECT_ID ? 'x-real-ip' : undefined)),
    isTest: c.NODE_ENV === 'test',
    adapterModes,
    sandboxConnections,
    outboundPrivateTargets,
  };
}
