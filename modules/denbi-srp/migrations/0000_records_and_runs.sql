CREATE TABLE "denbi_srp_problem" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"srp_id" text,
	"service_name" text,
	"kind" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"action" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "denbi_srp_record" (
	"srp_id" text PRIMARY KEY NOT NULL,
	"service_name" text NOT NULL,
	"status" text NOT NULL,
	"srp_updated_at" timestamp with time zone NOT NULL,
	"last_seen_run" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_hash" text,
	"synced_srp_updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "denbi_srp_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"error" text,
	"seen" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"kept" integer DEFAULT 0 NOT NULL,
	"terminated" integer DEFAULT 0 NOT NULL,
	"problems" integer DEFAULT 0 NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "denbi_srp_run_mode" CHECK ("denbi_srp_run"."mode" in ('dry', 'sync'))
);
--> statement-breakpoint
ALTER TABLE "denbi_srp_problem" ADD CONSTRAINT "denbi_srp_problem_run_id_denbi_srp_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."denbi_srp_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "denbi_srp_problem_run_idx" ON "denbi_srp_problem" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "denbi_srp_run_started_idx" ON "denbi_srp_run" USING btree ("started_at");