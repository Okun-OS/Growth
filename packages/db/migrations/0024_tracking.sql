CREATE TABLE "tracking_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"meta_pixel_id" text,
	"meta_capi_token_encrypted" text,
	"meta_test_event_code" text,
	"google_tag_id" text,
	"google_ads_send_to" text,
	"consent_version" integer DEFAULT 1 NOT NULL,
	"last_capi_at" timestamp with time zone,
	"last_capi_error" jsonb,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tracking_settings" ADD CONSTRAINT "tracking_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;