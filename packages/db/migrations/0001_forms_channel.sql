DROP INDEX "forms_campaign_idx";--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "channel" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
-- Bis zu dieser Migration entstanden Formulare ausschließlich über den nativen Formulareditor (form.saveNative)
-- (FORCE RLS gilt auch für den Owner; für die Datenmigration kurz aufheben, post-migrate.sql setzt es wieder)
ALTER TABLE "forms" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "forms" SET "channel" = 'native';--> statement-breakpoint
ALTER TABLE "forms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_channel_check" CHECK ("channel" IN ('native', 'web'));--> statement-breakpoint
CREATE INDEX "forms_campaign_idx" ON "forms" USING btree ("tenant_id","campaign_id","channel");