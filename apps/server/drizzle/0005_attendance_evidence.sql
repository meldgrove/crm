CREATE TABLE "attendance_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurrence_id" uuid NOT NULL,
	"participant_ref" text NOT NULL,
	"revision" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"state" text NOT NULL,
	"contact_id" uuid,
	"email" text,
	"email_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"meeting_id" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"source_url" text NOT NULL,
	"title" text,
	"audience" text,
	"team_id" uuid,
	"event_occurrence_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"issue" text,
	"report_version" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	CONSTRAINT "attendance_occurrences_event_occurrence_id_unique" UNIQUE("event_occurrence_id")
);
--> statement-breakpoint
CREATE TABLE "attendance_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"account" text NOT NULL,
	"client_id" text,
	"secret" text NOT NULL,
	"webhook_secret" text,
	"meeting_ids" text[] DEFAULT '{}' NOT NULL,
	"cursor" text DEFAULT '0' NOT NULL,
	"checked_at" timestamp with time zone,
	"issue" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "attendance_sources_provider_unique" UNIQUE("provider")
);
--> statement-breakpoint
ALTER TABLE "attendance_evidence" ADD CONSTRAINT "attendance_evidence_occurrence_id_attendance_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."attendance_occurrences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_evidence" ADD CONSTRAINT "attendance_evidence_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_occurrences" ADD CONSTRAINT "attendance_occurrences_source_id_attendance_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."attendance_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_occurrences" ADD CONSTRAINT "attendance_occurrences_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_occurrences" ADD CONSTRAINT "attendance_occurrences_event_occurrence_id_attendance_occurrences_id_fk" FOREIGN KEY ("event_occurrence_id") REFERENCES "public"."attendance_occurrences"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_participant" ON "attendance_evidence" USING btree ("occurrence_id","participant_ref");--> statement-breakpoint
CREATE INDEX "attendance_contact" ON "attendance_evidence" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "attendance_ref" ON "attendance_evidence" USING btree ("participant_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_occurrence_source" ON "attendance_occurrences" USING btree ("source_id","ref");--> statement-breakpoint
CREATE INDEX "attendance_report_due" ON "attendance_occurrences" USING btree ("retry_at");