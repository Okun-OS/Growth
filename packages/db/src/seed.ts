/**
 * Referenzdaten: KI-Modellregister und Aufgabenrouting (S. 117/119), Feature Flags, Job-Zeitpläne.
 * Preise/Modelle sind Referenzstand laut Masterkonzept (29.11.2026) bzw. offizieller SDK-Typen –
 * vor Produktivbetrieb erneut verifizieren (AI01, API22). Idempotent ausführbar.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from './schema/index.js';
import type { AiTask } from '@okun/shared';

const M = 1_000_000; // USD → Mikro-USD

type ModelSeed = {
  provider: 'openai' | 'anthropic' | 'google_vertex' | 'sandbox';
  modelId: string;
  displayName: string;
  capabilities: string[];
  in?: number;
  out?: number;
  image?: number;
  perSecond?: number;
  perMinute?: number;
  notes: string;
};

const MODELS: ModelSeed[] = [
  { provider: 'openai', modelId: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', capabilities: ['chat', 'tools'], in: 2 * M, out: 10 * M, notes: 'Hauptchat & Tool-Aufrufe (Responses API). In openai-SDK 7.65 als Modell-ID vorhanden; nicht live getestet.' },
  { provider: 'openai', modelId: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', capabilities: ['chat', 'tools', 'planning'], in: 8 * M, out: 40 * M, notes: 'Komplexe Planung/Eskalation. In SDK-Typen vorhanden; nicht live getestet.' },
  { provider: 'openai', modelId: 'gpt-6-luna', displayName: 'GPT-6 Luna', capabilities: ['chat', 'classification'], notes: 'Testkandidat Klassifizierung; Preis im Konzept nicht angegeben.' },
  { provider: 'openai', modelId: 'gpt-image-2.6-sunburst', displayName: 'GPT Image 2.6 Sunburst', capabilities: ['image', 'image_edit'], image: 0.2 * M, notes: 'Premium-Bilder. Bildpreis $0,20 ist Planannahme laut PDF (Token-Preise $5/$8 in, $30 out je 1 Mio.).' },
  { provider: 'openai', modelId: 'gpt-image-2.6-flare', displayName: 'GPT Image 2.6 Flare', capabilities: ['image', 'image_edit'], image: 0.2 * M, notes: 'Schnelle Iterationen. Bildpreis ist Planannahme laut PDF.' },
  { provider: 'openai', modelId: 'gpt-transcribe', displayName: 'GPT Transcribe', capabilities: ['transcription'], perMinute: 0.0045 * M, notes: 'Diktat & Sprachnachrichten ($0,0045/Min. laut PDF).' },
  { provider: 'openai', modelId: 'gpt-live-transcribe', displayName: 'GPT Live Transcribe', capabilities: ['transcription_live'], perMinute: 0.017 * M, notes: 'Optional; nicht in den SDK-Audio-Modelltypen gefunden – vor Nutzung prüfen.' },
  { provider: 'openai', modelId: 'text-embedding-3-small', displayName: 'Embeddings 3 small', capabilities: ['embedding'], in: 0.02 * M, notes: 'Wissenssuche (pgvector optional; aktuell PostgreSQL-Volltextsuche).' },
  { provider: 'anthropic', modelId: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', capabilities: ['chat', 'tools', 'strategy', 'planning'], in: 4 * M, out: 20 * M, notes: 'Marketingstrategie, komplexe Planung. Preis laut Anthropic-Dokumentation bestätigt; nicht live getestet.' },
  { provider: 'anthropic', modelId: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', capabilities: ['chat', 'tools', 'copy'], in: 2 * M, out: 10 * M, notes: 'Werbetexte, Hooks, Funnel, Quiz; günstigere Strategieoption.' },
  { provider: 'anthropic', modelId: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5', capabilities: ['chat', 'tools', 'setter', 'classification'], in: 0.1 * M, out: 0.5 * M, notes: 'WhatsApp-Setter, Klassifizierung. Preis gilt bis 100k Input-Tokens.' },
  { provider: 'google_vertex', modelId: 'veo-3.1-generate-001', displayName: 'Veo 3.1 (Vertex AI)', capabilities: ['video'], perSecond: 0.4 * M, notes: 'Kandidat für KI-Videos. $0,40/Sek. ist Kalkulationsannahme; Zugang, Region und SKU offen.' },
  { provider: 'sandbox', modelId: 'okun-testmodus', displayName: 'Testmodus (kein Sprachmodell)', capabilities: ['chat', 'tools', 'image', 'json'], in: 0, out: 0, image: 0, notes: 'Klar gekennzeichneter Testadapter ohne echtes Modell.' },
];

const ROUTES: { task: AiTask; primary: string; fallback?: string; params?: Record<string, unknown> }[] = [
  { task: 'chat', primary: 'gpt-6.2-sol', fallback: 'claude-opus-5-5', params: { effort: 'medium' } },
  { task: 'planning', primary: 'gpt-6.2-astra', fallback: 'claude-opus-5-5', params: { effort: 'high' } },
  { task: 'strategy', primary: 'claude-opus-5-5', fallback: 'claude-sonnet-5-5', params: { effort: 'high' } },
  { task: 'copy', primary: 'claude-sonnet-5-5', params: { effort: 'medium' } },
  { task: 'setter', primary: 'claude-haiku-5-5', fallback: 'claude-sonnet-5-5', params: { effort: 'low' } },
  { task: 'classification', primary: 'claude-haiku-5-5', params: { effort: 'low' } },
  { task: 'image_premium', primary: 'gpt-image-2.6-sunburst', params: { quality: 'high' } },
  { task: 'image_fast', primary: 'gpt-image-2.6-flare', params: { quality: 'medium' } },
  { task: 'video', primary: 'veo-3.1-generate-001' },
  { task: 'transcription', primary: 'gpt-transcribe' },
  { task: 'embedding', primary: 'text-embedding-3-small' },
];

const SCHEDULES = [
  { name: 'optimization-monitor', queue: 'optimization.monitor', intervalSeconds: 3600 },
  { name: 'publishing-status-sync', queue: 'publishing.statusSync', intervalSeconds: 900 },
  { name: 'setter-followups', queue: 'setter.followups', intervalSeconds: 300 },
  { name: 'billing-report', queue: 'billing.report', intervalSeconds: 600 },
  { name: 'maintenance-purge', queue: 'maintenance.purge', intervalSeconds: 86400 },
  { name: 'knowledge-maintenance', queue: 'knowledge.maintenance', intervalSeconds: 86400 },
  { name: 'integrations-maintenance', queue: 'integrations.maintenance', intervalSeconds: 3600 },
  { name: 'privacy-retention', queue: 'privacy.retention', intervalSeconds: 86400 },
  { name: 'tenant-export-cleanup', queue: 'privacy.exportCleanup', intervalSeconds: 3600 },
  { name: 'tenant-purge', queue: 'lifecycle.purgeClosedTenants', intervalSeconds: 3600 },
  { name: 'onboarding-track', queue: 'onboarding.track', intervalSeconds: 3600 },
  { name: 'creative-stale-sweep', queue: 'creative.staleSweep', intervalSeconds: 900 },
  { name: 'setter-weekly-report', queue: 'setter.weeklyReport', intervalSeconds: 3600 },
  { name: 'customer-lists-sync', queue: 'customerLists.syncAll', intervalSeconds: 3600 },
];

const FLAGS = [
  { key: 'video_generation', description: 'KI-Videoclips (Vertex AI Veo) – Zugang, Kosten und Credits noch freizugeben.', defaultEnabled: false },
  { key: 'managed_ad_accounts', description: 'Von OKUN verwaltete Werbekonten (P06) – erst nach Partner-/Billing-Freigabe und rechtlicher Prüfung.', defaultEnabled: false },
  { key: 'live_publishing_meta', description: 'Echte Veröffentlichung über die Meta Marketing API – erst nach App Review.', defaultEnabled: false },
  { key: 'live_publishing_google', description: 'Echte Veröffentlichung über die Google Ads API – erst nach API-Zugang.', defaultEnabled: false },
];

export async function seedReferenceData(systemUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: systemUrl, max: 1 });
  const db = drizzle(pool, { schema });
  try {
    for (const m of MODELS) {
      await db
        .insert(schema.aiModels)
        .values({
          provider: m.provider,
          modelId: m.modelId,
          displayName: m.displayName,
          capabilities: m.capabilities,
          priceInputPerMtokMicros: m.in ?? null,
          priceOutputPerMtokMicros: m.out ?? null,
          priceImageMicros: m.image ?? null,
          pricePerSecondMicros: m.perSecond ?? null,
          pricePerMinuteMicros: m.perMinute ?? null,
          verification: m.provider === 'sandbox' ? 'verified_live' : 'reference_pdf',
          notes: m.notes,
        })
        .onConflictDoNothing();
    }
    const all = await db.select().from(schema.aiModels);
    const idOf = (modelId: string) => all.find((x) => x.modelId === modelId)?.id;
    for (const r of ROUTES) {
      const primary = idOf(r.primary);
      if (!primary) continue;
      const [existing] = await db.select().from(schema.aiTaskRoutes).where(eq(schema.aiTaskRoutes.task, r.task));
      if (!existing) {
        await db.insert(schema.aiTaskRoutes).values({ task: r.task, primaryModelId: primary, fallbackModelId: r.fallback ? idOf(r.fallback) ?? null : null, params: r.params ?? {} });
      }
    }
    for (const s of SCHEDULES) {
      await db.insert(schema.jobSchedules).values(s).onConflictDoNothing();
    }
    for (const f of FLAGS) {
      await db.insert(schema.featureFlags).values(f).onConflictDoNothing();
    }
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL_SYSTEM;
  if (!url) {
    console.error('DATABASE_URL_SYSTEM fehlt.');
    process.exit(1);
  }
  seedReferenceData(url)
    .then(() => console.log('Referenzdaten angelegt.'))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
