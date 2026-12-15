CREATE TABLE "kpif_service_additional_set" (
	"service_id" uuid NOT NULL,
	"set_id" uuid NOT NULL,
	CONSTRAINT "kpif_service_additional_set_service_id_set_id_pk" PRIMARY KEY("service_id","set_id")
);
--> statement-breakpoint
ALTER TABLE "kpif_service_kpi_history" ADD COLUMN "additional_sets" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "kpif_service_set" ADD COLUMN "main_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kpif_service_set" ADD COLUMN "main_confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "kpif_service_additional_set" ADD CONSTRAINT "kpif_service_additional_set_set_id_kpif_kpi_set_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."kpif_kpi_set"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kpif_service_additional_set_set_idx" ON "kpif_service_additional_set" USING btree ("set_id");--> statement-breakpoint
ALTER TABLE "kpif_service_kpi_history" ADD CONSTRAINT "kpif_service_kpi_history_additional_sets_check" CHECK (cardinality("kpif_service_kpi_history"."additional_sets") <= 20);--> statement-breakpoint
-- The backfill: every main set that exists becomes **confirmed**, at the time of this migration and by nobody
-- (`main_confirmed_by` stays null). This module cannot tell a set a person chose from one the SRP sync wrote; a null
-- `main_confirmed_by` next to a time is how a later reader knows that the migration confirmed it (ADR-0063 decision 8).
-- `updated_at` and `updated_by` are left alone. The history is not touched: the new column's default says what was true,
-- no service had additional sets, and the append-only trigger sees no update.
UPDATE "kpif_service_set" SET "main_confirmed_at" = now();
