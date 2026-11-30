CREATE TABLE "emergency_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"tenant_id_scope" uuid,
	"reason" text NOT NULL,
	"targets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
