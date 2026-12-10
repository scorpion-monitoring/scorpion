CREATE TABLE "svc_service_identifier" (
	"service_id" uuid NOT NULL,
	"scheme" text NOT NULL,
	"value" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" uuid,
	CONSTRAINT "svc_service_identifier_service_id_scheme_pk" PRIMARY KEY("service_id","scheme"),
	CONSTRAINT "svc_service_identifier_scheme_check" CHECK ("svc_service_identifier"."scheme" ~ '^[a-z][a-z0-9-]{0,31}$'),
	CONSTRAINT "svc_service_identifier_value_check" CHECK (char_length("svc_service_identifier"."value") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "svc_service_identifier" ADD CONSTRAINT "svc_service_identifier_service_id_svc_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."svc_service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "svc_service_identifier_value_idx" ON "svc_service_identifier" USING btree ("scheme","value");