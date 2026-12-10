CREATE TABLE "osiris_activity" (
	"activity_id" text PRIMARY KEY NOT NULL,
	"doi" text,
	"pubmed" text,
	"title" text,
	"subtype" text,
	"year" integer,
	"month" integer,
	"affiliated" boolean,
	"fetched_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "osiris_activity_id_check" CHECK ("osiris_activity"."activity_id" ~ '^[0-9a-f]{24}$'),
	CONSTRAINT "osiris_activity_state_check" CHECK (state in ('ok', 'no-doi', 'not-found', 'failed')),
	CONSTRAINT "osiris_activity_doi_check" CHECK (("osiris_activity"."state" = 'ok') = ("osiris_activity"."doi" is not null))
);
--> statement-breakpoint
CREATE TABLE "osiris_problem" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"service_id" uuid,
	"infrastructure_id" text,
	"activity_id" text,
	"kind" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "osiris_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"error" text,
	"services" integer DEFAULT 0 NOT NULL,
	"found" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"activities" integer DEFAULT 0 NOT NULL,
	"publications" integer DEFAULT 0 NOT NULL,
	"without_doi" integer DEFAULT 0 NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"held" integer DEFAULT 0 NOT NULL,
	"id_fallbacks" integer DEFAULT 0 NOT NULL,
	"problems" integer DEFAULT 0 NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "osiris_run_mode_check" CHECK (mode in ('dry', 'import'))
);
--> statement-breakpoint
ALTER TABLE "osiris_problem" ADD CONSTRAINT "osiris_problem_run_id_osiris_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."osiris_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "osiris_problem_run_idx" ON "osiris_problem" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "osiris_run_started_idx" ON "osiris_run" USING btree ("started_at");