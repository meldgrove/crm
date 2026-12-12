CREATE TABLE "import_identities" (
	"source" text NOT NULL,
	"entity_type" text NOT NULL,
	"external_id" text NOT NULL,
	"record_id" uuid NOT NULL,
	CONSTRAINT "import_identities_source_entity_type_external_id_pk" PRIMARY KEY("source","entity_type","external_id")
);
--> statement-breakpoint
CREATE TABLE "import_receipts" (
	"run_id" uuid NOT NULL,
	"row" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "import_receipts_run_id_row_pk" PRIMARY KEY("run_id","row")
);
--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "updated_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "unchanged_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_receipts" ADD CONSTRAINT "import_receipts_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;