CREATE TABLE "setter_reactivations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"campaign_id" uuid,
	"segment" text NOT NULL,
	"min_age_days" integer NOT NULL,
	"template_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"selected" integer DEFAULT 0 NOT NULL,
	"queued" integer DEFAULT 0 NOT NULL,
	"skipped" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "hot_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "hot_reason" text;--> statement-breakpoint
ALTER TABLE "setter_reactivations" ADD CONSTRAINT "setter_reactivations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "setter_reactivations_tenant_idx" ON "setter_reactivations" USING btree ("tenant_id","created_at");