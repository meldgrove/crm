DROP INDEX "idx_audit_entity";--> statement-breakpoint
DROP INDEX "idx_audit_created";--> statement-breakpoint
DROP INDEX "idx_audit_category";--> statement-breakpoint
DROP INDEX "idx_notifications_user";--> statement-breakpoint
DROP INDEX "idx_organizations_owner";--> statement-breakpoint
DROP INDEX "idx_contacts_owner";--> statement-breakpoint
DROP INDEX "idx_deals_stage_position";--> statement-breakpoint
DROP INDEX "idx_deals_owner";--> statement-breakpoint
DROP INDEX "idx_activities_entity";--> statement-breakpoint
DROP INDEX "idx_activities_recent";--> statement-breakpoint
DROP INDEX "idx_email_threads_last";--> statement-breakpoint
DROP INDEX "idx_email_threads_subject";--> statement-breakpoint
DROP INDEX "idx_emails_occurred";--> statement-breakpoint
DROP INDEX "idx_emails_user";--> statement-breakpoint
DROP INDEX "idx_mailings_created";--> statement-breakpoint
DROP INDEX "idx_form_submissions_form";--> statement-breakpoint
DROP INDEX "idx_webhook_deliveries_subscription";--> statement-breakpoint
DROP INDEX "idx_import_runs_created";--> statement-breakpoint
CREATE INDEX "idx_organizations_sort_name" ON "organizations" USING btree (lower(nullif("name", '')),"id") WHERE "organizations"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_contacts_sort_name" ON "contacts" USING btree (left(lower(nullif(trim(coalesce("first_name", '') || ' ' || coalesce("last_name", '')), '')), 660),"id") WHERE "contacts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_contacts_first_last" ON "contacts" USING btree (left(crm_fold(case when "first_name" is null then coalesce("last_name", '') when "last_name" is null then "first_name" else "first_name" || ' ' || "last_name" end), 660) text_pattern_ops);--> statement-breakpoint
CREATE INDEX "idx_contacts_last_first" ON "contacts" USING btree (left(crm_fold(case when "last_name" is null then coalesce("first_name", '') when "first_name" is null then "last_name" else "last_name" || ' ' || "first_name" end), 660) text_pattern_ops);--> statement-breakpoint
CREATE INDEX "idx_deals_stage_changed" ON "deals" USING btree ("stage_id","stage_changed_at" DESC NULLS FIRST,"id") WHERE "deals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_deals_owner_next" ON "deals" USING btree ("owner_id","expected_close_date","created_at","id") WHERE "deals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_audit_entity" ON "audit_log" USING btree ("entity_type","entity_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_audit_created" ON "audit_log" USING btree ("created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_audit_category" ON "audit_log" USING btree ("category","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_notifications_user" ON "notifications" USING btree ("user_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_organizations_owner" ON "organizations" USING btree ("owner_id","updated_at" DESC NULLS LAST) WHERE "organizations"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_contacts_owner" ON "contacts" USING btree ("owner_id","updated_at" DESC NULLS LAST) WHERE "contacts"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_deals_stage_position" ON "deals" USING btree ("stage_id","position","updated_at" DESC NULLS FIRST,"id") WHERE "deals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_deals_owner" ON "deals" USING btree ("owner_id","updated_at" DESC NULLS LAST) WHERE "deals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_activities_entity" ON "activities" USING btree ("entity_type","entity_id","occurred_at" DESC NULLS FIRST) WHERE "activities"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_activities_recent" ON "activities" USING btree ("occurred_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "activities"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_email_threads_last" ON "email_threads" USING btree ("last_message_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_email_threads_subject" ON "email_threads" USING btree ("normalized_subject","last_message_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_emails_occurred" ON "emails" USING btree ("occurred_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_emails_user" ON "emails" USING btree ("user_id","occurred_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_mailings_created" ON "mailings" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_form_submissions_form" ON "form_submissions" USING btree ("form_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_webhook_deliveries_subscription" ON "webhook_deliveries" USING btree ("subscription_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "idx_import_runs_created" ON "import_runs" USING btree ("created_at" DESC NULLS FIRST);