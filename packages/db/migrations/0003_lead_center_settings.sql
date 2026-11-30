CREATE TABLE "lead_center_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"assignment" jsonb DEFAULT '{"enabled":false,"userIds":[],"cursor":0,"onlyCampaignLeads":false}'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lead_center_settings" ADD CONSTRAINT "lead_center_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;