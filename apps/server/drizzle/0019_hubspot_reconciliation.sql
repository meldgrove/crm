CREATE TABLE "hubspot_receipts" (
	"run_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"receipt" jsonb NOT NULL,
	CONSTRAINT "hubspot_receipts_run_id_position_pk" PRIMARY KEY("run_id","position")
);
--> statement-breakpoint
ALTER TABLE "hubspot_runs" ADD COLUMN "reconciliation" jsonb;--> statement-breakpoint
ALTER TABLE "hubspot_receipts" ADD CONSTRAINT "hubspot_receipts_run_id_hubspot_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."hubspot_runs"("id") ON DELETE cascade ON UPDATE no action;