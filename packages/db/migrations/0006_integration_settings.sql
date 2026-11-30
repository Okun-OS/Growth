CREATE TABLE "integration_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"auto_sync" boolean DEFAULT true NOT NULL,
	"notify_on_error" boolean DEFAULT true NOT NULL,
	"stale_after_hours" integer DEFAULT 24 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integration_settings" ADD CONSTRAINT "integration_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;