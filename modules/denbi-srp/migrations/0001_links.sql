CREATE TABLE "denbi_srp_link" (
	"srp_id" text PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"service_id" uuid,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "denbi_srp_link_service_unique" UNIQUE("service_id"),
	CONSTRAINT "denbi_srp_link_decision" CHECK (decision in ('linked', 'new', 'ignored')),
	CONSTRAINT "denbi_srp_link_service" CHECK (("denbi_srp_link"."decision" = 'linked') = ("denbi_srp_link"."service_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "denbi_srp_link" ADD CONSTRAINT "denbi_srp_link_srp_id_denbi_srp_record_srp_id_fk" FOREIGN KEY ("srp_id") REFERENCES "public"."denbi_srp_record"("srp_id") ON DELETE no action ON UPDATE no action;