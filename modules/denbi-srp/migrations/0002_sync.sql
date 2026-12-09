CREATE TABLE "denbi_srp_description" (
	"service_id" uuid PRIMARY KEY NOT NULL,
	"markdown" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "denbi_srp_edam_term" (
	"service_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"uri" text NOT NULL,
	"accession" text,
	"label" text,
	CONSTRAINT "denbi_srp_edam_term_service_id_kind_uri_pk" PRIMARY KEY("service_id","kind","uri"),
	CONSTRAINT "denbi_srp_edam_term_kind" CHECK (kind in ('topic', 'operation'))
);
--> statement-breakpoint
CREATE TABLE "denbi_srp_sync_extra" (
	"service_id" uuid NOT NULL,
	"indicator_id" uuid NOT NULL,
	CONSTRAINT "denbi_srp_sync_extra_service_id_indicator_id_pk" PRIMARY KEY("service_id","indicator_id")
);
--> statement-breakpoint
ALTER TABLE "denbi_srp_link" DROP CONSTRAINT "denbi_srp_link_service";--> statement-breakpoint
ALTER TABLE "denbi_srp_record" ADD COLUMN "synced_logo_url" text;--> statement-breakpoint
ALTER TABLE "denbi_srp_link" ADD CONSTRAINT "denbi_srp_link_service" CHECK ("denbi_srp_link"."decision" = 'new' or ("denbi_srp_link"."decision" = 'linked') = ("denbi_srp_link"."service_id" is not null));