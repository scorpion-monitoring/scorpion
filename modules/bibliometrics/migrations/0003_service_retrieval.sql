CREATE TABLE "biblio_service_retrieval" (
	"service_id" uuid PRIMARY KEY NOT NULL,
	"opted_in" boolean NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
