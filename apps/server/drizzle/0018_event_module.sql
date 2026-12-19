CREATE TABLE "crm_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"visibility" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"question" text DEFAULT '' NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"reminder_hours" integer DEFAULT 24 NOT NULL,
	"rsvp_hours" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "crm_events_status" CHECK ("crm_events"."status" in ('draft','published','completed','cancelled')),
	CONSTRAINT "crm_events_visibility" CHECK ("crm_events"."visibility" in ('public','invitation'))
);
--> statement-breakpoint
CREATE TABLE "event_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"calendar" boolean DEFAULT false NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"sent" timestamp with time zone,
	"sending" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"skipped" boolean DEFAULT false NOT NULL,
	CONSTRAINT "event_delivery_kind" CHECK ("event_deliveries"."kind" in ('pending','invited','registered','waitlisted','reminder','rsvp','cancelled','updated'))
);
--> statement-breakpoint
CREATE TABLE "event_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts" timestamp with time zone NOT NULL,
	"ends" timestamp with time zone NOT NULL,
	"capacity" integer NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"meeting_url" text DEFAULT '' NOT NULL,
	CONSTRAINT "event_occurrences_valid" CHECK ("event_occurrences"."capacity">0 and "event_occurrences"."ends">"event_occurrences"."starts")
);
--> statement-breakpoint
CREATE TABLE "event_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurrence_id" uuid NOT NULL,
	"contact_id" uuid,
	"email" text,
	"name" text DEFAULT '' NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text NOT NULL,
	"joined" timestamp with time zone DEFAULT now() NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"link_secret" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "event_participant_state" CHECK ("event_participants"."state" in ('pending','invited','registered','waitlisted','cancelled','attended','no_show'))
);
--> statement-breakpoint
ALTER TABLE "crm_events" ADD CONSTRAINT "crm_events_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_participant_id_event_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."event_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_occurrences" ADD CONSTRAINT "event_occurrences_event_id_crm_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."crm_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_participants" ADD CONSTRAINT "event_participants_occurrence_id_event_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."event_occurrences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_participants" ADD CONSTRAINT "event_participants_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crm_events_owner" ON "crm_events" USING btree ("owner");--> statement-breakpoint
CREATE UNIQUE INDEX "event_delivery_once" ON "event_deliveries" USING btree ("participant_id","revision","kind");--> statement-breakpoint
CREATE INDEX "event_delivery_due" ON "event_deliveries" USING btree ("due") WHERE "event_deliveries"."sent" is null and not "event_deliveries"."skipped";--> statement-breakpoint
CREATE INDEX "event_occurrences_event" ON "event_occurrences" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_participant_address" ON "event_participants" USING btree ("occurrence_id","email");--> statement-breakpoint
CREATE INDEX "event_participant_contact" ON "event_participants" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "event_participant_seats" ON "event_participants" USING btree ("occurrence_id","state","joined");
--> statement-breakpoint
-- CRM 0.3 had one capacity and one booking per event. Its sessions were
-- agenda entries. Never turn those into additional bookings or replay mail.
DO $local$
DECLARE
  snapshot jsonb;
BEGIN
  IF to_regclass('public.crm_event_stage') IS NULL THEN RETURN; END IF;
  SELECT manifest INTO STRICT snapshot FROM public.crm_event_stage;
  INSERT INTO crm_events(id,owner,title,description,visibility,status,created,reminder_hours)
    SELECT e.id,coalesce(e.owner_id,(SELECT id FROM users WHERE role='admin' AND is_active ORDER BY created_at,id LIMIT 1)),
      e.title,coalesce(e.description,''),'invitation',
      CASE WHEN e.status='draft' AND EXISTS (SELECT FROM jsonb_array_elements(snapshot->'registrations') r
        WHERE r->>'event_id'=e.id::text) THEN 'completed' ELSE e.status END,e.created_at,0
    FROM jsonb_to_recordset(snapshot->'events') AS e(id uuid,owner_id uuid,title text,description text,
      status text,created_at timestamptz,deleted_at timestamptz)
    WHERE e.deleted_at IS NULL;
  INSERT INTO event_occurrences(id,event_id,title,starts,ends,capacity,location,meeting_url)
    SELECT e.id,e.id,e.title,e.start_at,
      CASE WHEN e.end_at>e.start_at THEN e.end_at ELSE e.start_at + interval '1 hour' END,
      greatest(1,coalesce(e.capacity,100000)),concat_ws(', ',e.location_name,e.location_address),
      CASE WHEN e.online_url LIKE 'https://%' THEN e.online_url ELSE '' END
    FROM jsonb_to_recordset(snapshot->'events') AS e(id uuid,title text,start_at timestamptz,end_at timestamptz,
      capacity integer,location_name text,location_address text,online_url text,deleted_at timestamptz)
    WHERE e.deleted_at IS NULL;
  INSERT INTO event_participants(id,occurrence_id,contact_id,email,name,state,joined)
    SELECT r.id,r.event_id,r.contact_id,CASE WHEN NOT r.contact_deleted THEN r.email END,
      r.name,CASE
        WHEN r.status='pending' AND r.invited_at IS NOT NULL THEN 'invited'
        ELSE r.status END,coalesce(r.waitlisted_at,r.registered_at)
    FROM jsonb_to_recordset(snapshot->'registrations') AS r(id uuid,event_id uuid,contact_id uuid,email text,
      name text,status text,registered_at timestamptz,waitlisted_at timestamptz,invited_at timestamptz,contact_deleted boolean)
    JOIN crm_events e ON e.id=r.event_id;
  DROP TABLE public.crm_event_stage;
END $local$;
