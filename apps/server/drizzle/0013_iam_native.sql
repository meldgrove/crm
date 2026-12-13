CREATE TABLE "iam_logout_receipts" (
	"digest" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "native_sid" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "native_valid_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "native_logout_url" text;--> statement-breakpoint
ALTER TABLE "staff_links" ADD COLUMN "native_revision" text;--> statement-breakpoint
ALTER TABLE "staff_links" ADD COLUMN "native_groups" jsonb;--> statement-breakpoint
CREATE INDEX "idx_sessions_native_sid" ON "sessions" USING btree ("native_sid") WHERE "sessions"."native_sid" is not null;