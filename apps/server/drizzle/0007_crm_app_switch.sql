CREATE TABLE "app_switch_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"origin" text NOT NULL,
	"peer" text NOT NULL,
	"digest" text NOT NULL,
	"proof" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_switch_links" ADD CONSTRAINT "app_switch_links_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_switch_session_kind" ON "app_switch_links" USING btree ("session_id","kind");--> statement-breakpoint
CREATE INDEX "app_switch_digest" ON "app_switch_links" USING btree ("digest");