CREATE TABLE "staff_links" (
	"revision" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"valid_until" timestamp with time zone,
	"directory_role" "user_role",
	"memberships" jsonb,
	CONSTRAINT "staff_links_revision_user_id_pk" PRIMARY KEY("revision","user_id")
);
--> statement-breakpoint
CREATE TABLE "staff_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"previous_id" uuid,
	"policy" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "staff_revision" uuid;--> statement-breakpoint
ALTER TABLE "staff_links" ADD CONSTRAINT "staff_links_revision_staff_policies_id_fk" FOREIGN KEY ("revision") REFERENCES "public"."staff_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_links" ADD CONSTRAINT "staff_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_unique_subject" ON "staff_links" USING btree ("revision","subject");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_active_policy" ON "staff_policies" USING btree ("active") WHERE "staff_policies"."active" = true;
--> statement-breakpoint
-- Preserve credentials only when upgrading a populated installation.
-- Fresh installs stay locked until an operator maps the first administrator.
INSERT INTO "staff_policies" ("policy")
SELECT '{"mode":"migration"}'::jsonb WHERE EXISTS (SELECT 1 FROM "users");
