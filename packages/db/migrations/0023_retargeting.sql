ALTER TABLE "platform_metrics_daily" DROP CONSTRAINT "platform_metrics_daily_uq";--> statement-breakpoint
ALTER TABLE "campaign_platforms" ADD COLUMN "retargeting_state" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "retargeting" jsonb;--> statement-breakpoint
ALTER TABLE "platform_metrics_daily" ADD COLUMN "segment" text DEFAULT 'prospecting' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_metrics_daily" ADD CONSTRAINT "platform_metrics_daily_uq" UNIQUE NULLS NOT DISTINCT("tenant_id","campaign_id","platform","ad_id","segment","date");--> statement-breakpoint
ALTER TABLE "platform_metrics_daily" ADD CONSTRAINT "platform_metrics_segment_ck" CHECK ("platform_metrics_daily"."segment" in ('prospecting','retargeting'));