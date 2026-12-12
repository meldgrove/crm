CREATE TABLE "follow_ups" (
	"revision" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"action" text NOT NULL,
	"due_date" date NOT NULL,
	"remind" boolean NOT NULL,
	"notified_owner_id" uuid,
	CONSTRAINT "follow_ups_record" UNIQUE("entity_type","entity_id")
);
--> statement-breakpoint
ALTER TABLE "hub_grants" ADD COLUMN "follow_ups" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_requests" ADD COLUMN "follow_ups" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_follow_ups_due" ON "follow_ups" USING btree ("due_date") WHERE "follow_ups"."remind";