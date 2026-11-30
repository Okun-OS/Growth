CREATE TABLE "ai_profile_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"published_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"fingerprint" text NOT NULL,
	"subject" text NOT NULL,
	"detail" text NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_entry_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"changed_by" uuid,
	"changed_by_type" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_source_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"ref" text NOT NULL,
	"heading" text,
	"content" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('german', coalesce("knowledge_source_segments"."heading", '') || ' ' || "knowledge_source_segments"."content")) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"asset_id" uuid,
	"file_name" text,
	"mime_type" text,
	"size_bytes" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"method" text,
	"scan_status" text DEFAULT 'not_applicable' NOT NULL,
	"pages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"suggestions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"stats" jsonb DEFAULT '{"sections":0,"created":0,"unchanged":0,"dropped":0}'::jsonb NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"retrieved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "examples" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "draft_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "draft_updated_by" uuid;--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_profiles" ADD COLUMN "published_by" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_categories" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_categories" ADD COLUMN "sort_order" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_categories" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "source_excerpt" text;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "ai_profile_versions" ADD CONSTRAINT "ai_profile_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_profile_versions" ADD CONSTRAINT "ai_profile_versions_profile_id_ai_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."ai_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_conflicts" ADD CONSTRAINT "knowledge_conflicts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entry_versions" ADD CONSTRAINT "knowledge_entry_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entry_versions" ADD CONSTRAINT "knowledge_entry_versions_entry_id_knowledge_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."knowledge_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_segments" ADD CONSTRAINT "knowledge_source_segments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_segments" ADD CONSTRAINT "knowledge_source_segments_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_profile_versions_uq" ON "ai_profile_versions" USING btree ("profile_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_conflicts_fp_uq" ON "knowledge_conflicts" USING btree ("tenant_id","fingerprint");--> statement-breakpoint
CREATE INDEX "knowledge_conflicts_status_idx" ON "knowledge_conflicts" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_entry_versions_uq" ON "knowledge_entry_versions" USING btree ("entry_id","version");--> statement-breakpoint
CREATE INDEX "knowledge_source_segments_source_idx" ON "knowledge_source_segments" USING btree ("source_id","position");--> statement-breakpoint
CREATE INDEX "knowledge_source_segments_search_idx" ON "knowledge_source_segments" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "knowledge_sources_tenant_idx" ON "knowledge_sources" USING btree ("tenant_id","status");--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD CONSTRAINT "knowledge_entries_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_entries_source_idx" ON "knowledge_entries" USING btree ("source_id");--> statement-breakpoint
-- Datenmigration: frühere Setter-Kategorien (offer, faq, sales) auf die Systemkategorien abbilden, Standardprofile aktiv setzen.
-- Der Owner unterliegt FORCE RLS; für die Datenmigration kurzzeitig aufheben (post-migrate.sql setzt FORCE erneut).
ALTER TABLE "knowledge_entries" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_categories" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_profiles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "knowledge_entries" e SET "category_id" = n."id"
FROM "knowledge_categories" o
JOIN "knowledge_categories" n ON n."tenant_id" = o."tenant_id" AND n."system_key" = CASE o."system_key" WHEN 'offer' THEN 'offers' WHEN 'faq' THEN 'faq_objections' WHEN 'sales' THEN 'processes' END
WHERE e."category_id" = o."id" AND o."system_key" IN ('offer', 'faq', 'sales');--> statement-breakpoint
DELETE FROM "knowledge_categories" o WHERE o."system_key" IN ('offer', 'faq', 'sales') AND NOT EXISTS (SELECT 1 FROM "knowledge_entries" e WHERE e."category_id" = o."id");--> statement-breakpoint
UPDATE "knowledge_categories" SET "sort_order" = CASE "system_key" WHEN 'offers' THEN 10 WHEN 'sales_material' THEN 20 WHEN 'faq_objections' THEN 30 WHEN 'processes' THEN 40 WHEN 'company' THEN 50 WHEN 'other' THEN 60 ELSE 100 END;--> statement-breakpoint
UPDATE "ai_profiles" SET "status" = 'active', "published_at" = now() WHERE "status" = 'draft' AND "published_at" IS NULL;--> statement-breakpoint
ALTER TABLE "knowledge_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_categories" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_profiles" FORCE ROW LEVEL SECURITY;
