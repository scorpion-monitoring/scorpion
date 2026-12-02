CREATE TABLE "biblio_citation_not_found" (
	"run_id" uuid NOT NULL,
	"doi" text NOT NULL,
	"source" text NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biblio_citation_not_found_doi_check" CHECK (char_length("biblio_citation_not_found"."doi") between 4 and 256 and "biblio_citation_not_found"."doi" = lower("biblio_citation_not_found"."doi"))
);
--> statement-breakpoint
CREATE TABLE "biblio_kpi_month" (
	"service_id" uuid NOT NULL,
	"period" text NOT NULL,
	"outcome" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biblio_kpi_month_service_id_period_pk" PRIMARY KEY("service_id","period"),
	CONSTRAINT "biblio_kpi_month_period_check" CHECK ("biblio_kpi_month"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "biblio_kpi_month_outcome_check" CHECK ("biblio_kpi_month"."outcome" in ('written', 'not-in-set', 'incomplete', 'not-countable', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "biblio_citation_not_found" ADD CONSTRAINT "biblio_citation_not_found_run_id_biblio_citation_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."biblio_citation_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "biblio_citation_not_found_run_doi_key" ON "biblio_citation_not_found" USING btree ("run_id","doi");--> statement-breakpoint
CREATE INDEX "biblio_citation_not_found_doi_idx" ON "biblio_citation_not_found" USING btree ("doi","source","taken_at");