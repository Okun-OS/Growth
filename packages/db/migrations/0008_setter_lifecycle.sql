ALTER TABLE "conversations" ADD COLUMN "handover_summary" jsonb;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "phase_history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "reschedule_appointment_id" uuid;--> statement-breakpoint
-- Bestehende Gespräche: aktuellen Stand als ersten Eintrag des Phasenverlaufs übernehmen (Eigentümer unterliegt FORCE RLS)
ALTER TABLE "conversations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "conversations" SET "phase_history" = jsonb_build_array(jsonb_build_object('phase', "phase", 'at', to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WHERE "phase_history" = '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;
