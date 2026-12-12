CREATE TABLE "hub_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"hub_origin" text NOT NULL,
	"crm_origin" text NOT NULL,
	"challenge" text NOT NULL,
	"code_hash" text NOT NULL,
	"access_hash" text,
	"access_expires_at" timestamp with time zone,
	"refresh_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "hub_grants_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "hub_grants_access_hash_unique" UNIQUE("access_hash")
);
--> statement-breakpoint
CREATE TABLE "hub_refresh_tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hub_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hub_origin" text NOT NULL,
	"crm_origin" text NOT NULL,
	"state" text NOT NULL,
	"challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hub_grants" ADD CONSTRAINT "hub_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hub_refresh_tokens" ADD CONSTRAINT "hub_refresh_tokens_grant_id_hub_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."hub_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_hub_grants_user" ON "hub_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_hub_grants_expiry" ON "hub_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_hub_refresh_grant" ON "hub_refresh_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "idx_hub_requests_expiry" ON "hub_requests" USING btree ("expires_at");