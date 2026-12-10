CREATE TABLE "osiris_held_removal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"activity_id" text NOT NULL,
	"decision" text,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	CONSTRAINT "osiris_held_removal_decision_check" CHECK ((decision is null and decided_at is null and decided_by is null) or (decision in ('released', 'dismissed') and decided_at is not null and decided_by is not null))
);
--> statement-breakpoint
CREATE TABLE "osiris_import" (
	"service_id" uuid NOT NULL,
	"activity_id" text NOT NULL,
	"publication_id" uuid,
	"doi" text NOT NULL,
	"owned" boolean NOT NULL,
	"first_seen_run" uuid NOT NULL,
	"last_seen_run" uuid NOT NULL,
	CONSTRAINT "osiris_import_service_id_activity_id_pk" PRIMARY KEY("service_id","activity_id"),
	CONSTRAINT "osiris_import_activity_check" CHECK ("osiris_import"."activity_id" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "osiris_import_owned_check" CHECK (not "osiris_import"."owned" or "osiris_import"."publication_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "osiris_held_removal" ADD CONSTRAINT "osiris_held_removal_run_id_osiris_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."osiris_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "osiris_held_removal_run_idx" ON "osiris_held_removal" USING btree ("run_id","service_id");--> statement-breakpoint
CREATE INDEX "osiris_import_publication_idx" ON "osiris_import" USING btree ("service_id","publication_id");