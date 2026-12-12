CREATE TABLE "hubspot_issues" (
	"run_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"issue" jsonb NOT NULL,
	CONSTRAINT "hubspot_issues_run_id_position_pk" PRIMARY KEY("run_id","position")
);
--> statement-breakpoint
CREATE TABLE "hubspot_links" (
	"hub_id" text NOT NULL,
	"object" text NOT NULL,
	"source_id" text NOT NULL,
	"record_id" uuid NOT NULL,
	CONSTRAINT "hubspot_links_hub_id_object_source_id_pk" PRIMARY KEY("hub_id","object","source_id")
);
--> statement-breakpoint
CREATE TABLE "hubspot_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hub_id" text NOT NULL,
	"admin_id" uuid,
	"started" timestamp with time zone DEFAULT now() NOT NULL,
	"stage" text DEFAULT 'companies' NOT NULL,
	"secret" text,
	"owners" jsonb NOT NULL,
	"properties" jsonb NOT NULL,
	"cursor" text,
	"step" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"matched" integer DEFAULT 0 NOT NULL,
	"review" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hubspot_issues" ADD CONSTRAINT "hubspot_issues_run_id_hubspot_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."hubspot_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hubspot_runs" ADD CONSTRAINT "hubspot_runs_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_hubspot_target" ON "hubspot_links" USING btree ("hub_id","object","record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_hubspot_running" ON "hubspot_runs" USING btree ((1)) WHERE "hubspot_runs"."secret" is not null;