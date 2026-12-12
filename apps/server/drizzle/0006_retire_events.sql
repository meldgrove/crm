-- The operator command runs this first statement too, on the old schema.
-- Keep it deterministic, even when a server's default timezone changes.
CREATE TEMP VIEW event_transfer AS
WITH event_mail AS (
  SELECT * FROM mailings WHERE event_id IS NOT NULL OR audience ->> 'kind' = 'event'
    OR id IN (SELECT mailing_id FROM event_email_schedules)
)
SELECT jsonb_build_object(
  'version', 1,
  'events', coalesce((SELECT jsonb_agg((to_jsonb(e) - 'search_text') ||
    jsonb_build_object('public_path', '/public/events/' || slug) ORDER BY id) FROM events e), '[]'),
  'sessions', coalesce((SELECT jsonb_agg(s ORDER BY id) FROM event_sessions s), '[]'),
  'fields', coalesce((SELECT jsonb_agg(f ORDER BY id) FROM event_registration_fields f), '[]'),
  'registrations', coalesce((SELECT jsonb_agg(
    (to_jsonb(r) - 'confirmation_token_hash' - 'manage_token_hash') || jsonb_build_object(
      'has_confirmation_link', r.confirmation_token_hash IS NOT NULL,
      'has_manage_link', r.manage_token_hash IS NOT NULL,
      'email', c.email, 'name', concat_ws(' ', c.first_name, c.last_name),
      'email_status', c.email_status, 'contact_deleted', c.deleted_at IS NOT NULL)
    ORDER BY r.id) FROM event_registrations r JOIN contacts c ON r.contact_id = c.id), '[]'),
  'schedules', coalesce((SELECT jsonb_agg(s ORDER BY id) FROM event_email_schedules s), '[]'),
  'invitations', coalesce((SELECT jsonb_agg(i ORDER BY id) FROM event_invitations i), '[]'),
  'grants', coalesce((SELECT jsonb_agg(g ORDER BY id) FROM object_grants g
    WHERE entity_type = 'event' OR (entity_type = 'mailing' AND entity_id IN (SELECT id FROM event_mail))), '[]'),
  'permissions', coalesce((SELECT jsonb_agg(p ORDER BY id) FROM field_permissions p WHERE entity_type = 'event'), '[]'),
  'mailings', coalesce((SELECT jsonb_agg(m ORDER BY id) FROM event_mail m), '[]'),
  'recipients', coalesce((SELECT jsonb_agg(to_jsonb(r) - 'merge_data' ORDER BY id)
    FROM mailing_recipients r WHERE mailing_id IN (SELECT id FROM event_mail)), '[]'),
  'outbound', coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM
    (SELECT id, kind, contact_id, to_email, status, attempts, created_at, sent_at
      FROM outbound_messages WHERE kind LIKE 'event.%') o), '[]'),
  'customFields', coalesce((SELECT jsonb_agg(d ORDER BY id) FROM custom_field_definitions d WHERE entity_type = 'event'), '[]'),
  'groups', coalesce((SELECT jsonb_agg(g ORDER BY id) FROM property_groups g WHERE entity_type = 'event'), '[]'),
  'views', coalesce((SELECT jsonb_agg(v ORDER BY id) FROM saved_views v WHERE entity_type = 'event'), '[]'),
  'activities', coalesce((SELECT jsonb_agg(a ORDER BY id) FROM activities a
    WHERE (entity_type = 'event' OR related_type = 'event' OR type = 'registration'
      OR metadata ? 'eventId' OR metadata ? 'registrationId')
      -- Mixed legacy records stay in the private appointment archive.
      AND entity_type <> 'meeting' AND related_type IS DISTINCT FROM 'meeting'
      AND type <> 'meeting' AND NOT (metadata ? 'meetingId')
      AND NOT EXISTS (SELECT FROM outbound_messages o WHERE o.kind = 'meeting_invitation'
        AND a.related_type = 'email' AND a.related_id = o.email_id)), '[]'),
  'publicEventsPage', coalesce((SELECT value FROM settings WHERE key = 'publicEventsPage'), 'true')
) AS manifest;
--> statement-breakpoint
-- The migration and all cleanup run in one transaction. Do not mix old and
-- new workers. Stop on any write after export, even a same-count correction.
SET LOCAL TIME ZONE 'UTC';
--> statement-breakpoint
LOCK TABLE events, event_sessions, event_registration_fields, event_registrations,
  event_email_schedules, event_invitations, contacts, activities, mailings, mailing_recipients,
  outbound_messages, object_grants, field_permissions, custom_field_definitions, property_groups,
  saved_views, settings, webhook_deliveries IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $guard$
DECLARE snapshot jsonb;
BEGIN
  SELECT manifest INTO snapshot FROM event_transfer;
  IF EXISTS (SELECT FROM jsonb_each(snapshot) WHERE jsonb_typeof(value) = 'array' AND value <> '[]') THEN
    IF to_regclass('public.crm_event_import_receipt') IS NULL THEN
      RAISE EXCEPTION 'Transfer required. Stop CRM and run cli transfer-events export, import in Event, then cli transfer-events verify before migrating.';
    END IF;
    IF NOT EXISTS (SELECT FROM public.crm_event_import_receipt
      WHERE digest = sha256(convert_to(snapshot::text || chr(10), 'UTF8'))) THEN
      RAISE EXCEPTION 'Event data changed. Reconcile a fresh export before migrating.';
    END IF;
  END IF;
END $guard$;
--> statement-breakpoint
DROP VIEW event_transfer;
--> statement-breakpoint
DROP TABLE IF EXISTS public.crm_event_import_receipt;
--> statement-breakpoint
CREATE TEMP TABLE retired_mailings ON COMMIT DROP AS
  SELECT id FROM mailings WHERE event_id IS NOT NULL OR audience ->> 'kind' = 'event'
    OR id IN (SELECT mailing_id FROM event_email_schedules);
--> statement-breakpoint
CREATE TEMP TABLE retired_deliveries ON COMMIT DROP AS
  SELECT id FROM webhook_deliveries WHERE topic LIKE 'event.%'
    OR (topic LIKE 'mailing.%' AND payload #>> '{data,id}' IN (SELECT id::text FROM retired_mailings))
    OR (topic LIKE 'activity.%' AND (payload #>> '{data,entityType}' = 'event'
      OR payload #>> '{data,related,type}' = 'event' OR payload #>> '{data,type}' = 'registration'
      OR (payload #> '{data,metadata}') ? 'eventId' OR (payload #> '{data,metadata}') ? 'registrationId'));
--> statement-breakpoint
-- Graphile's schema is not present on a fresh install. Remove only jobs for
-- the retired records, including prepared deliveries in shared queues.
DO $queue$
BEGIN
  IF to_regclass('graphile_worker._private_jobs') IS NOT NULL THEN
    LOCK TABLE graphile_worker._private_jobs IN SHARE ROW EXCLUSIVE MODE;
    CREATE TEMP TABLE retired_jobs ON COMMIT DROP AS
      SELECT j.id, j.locked_at FROM graphile_worker._private_jobs j
      JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier LIKE 'events.%'
        OR (t.identifier = 'email.send-outbound' AND j.payload ->> 'messageId' IN
          (SELECT id::text FROM outbound_messages WHERE kind LIKE 'event.%'))
        OR (t.identifier = 'mailings.deliver' AND j.payload ->> 'mailingId' IN (SELECT id::text FROM retired_mailings))
        OR (t.identifier = 'webhook.deliver' AND j.payload ->> 'deliveryId' IN (SELECT id::text FROM retired_deliveries));
    IF EXISTS (SELECT FROM retired_jobs WHERE locked_at IS NOT NULL) THEN
      RAISE EXCEPTION 'An event job is still locked. Stop old workers and reconcile in-flight deliveries first.';
    END IF;
    DELETE FROM graphile_worker._private_jobs WHERE id IN (SELECT id FROM retired_jobs);
  END IF;
END $queue$;
--> statement-breakpoint
DELETE FROM webhook_deliveries WHERE id IN (SELECT id FROM retired_deliveries);
--> statement-breakpoint
UPDATE webhook_subscriptions SET topics = ARRAY(SELECT t FROM unnest(topics) t WHERE t NOT LIKE 'event.%'),
  is_active = is_active AND EXISTS (SELECT FROM unnest(topics) t WHERE t NOT LIKE 'event.%')
WHERE EXISTS (SELECT FROM unnest(topics) t WHERE t LIKE 'event.%');
--> statement-breakpoint
UPDATE api_keys SET scopes = array_remove(array_remove(scopes, 'events:read'), 'events:write')
WHERE scopes && ARRAY['events:read', 'events:write'];
--> statement-breakpoint
DELETE FROM api_idempotency WHERE path ~ '(^|/)(events|registrations)([/?]|$)'
  OR path ~ '/mailings/' AND (split_part(split_part(path, '/mailings/', 2), '/', 1) IN (SELECT id::text FROM retired_mailings)
    OR response_body LIKE '%"kind":"event"%');
--> statement-breakpoint
DELETE FROM outbound_messages WHERE kind LIKE 'event.%';
--> statement-breakpoint
DELETE FROM activities WHERE entity_type = 'event' OR related_type = 'event' OR type = 'registration'
  OR metadata ? 'eventId' OR metadata ? 'registrationId'
  OR (type = 'mailing' AND metadata ->> 'mailingId' IN (SELECT id::text FROM retired_mailings));
--> statement-breakpoint
DELETE FROM notifications WHERE entity_type = 'event' OR (entity_type = 'mailing' AND entity_id IN (SELECT id FROM retired_mailings));
--> statement-breakpoint
DELETE FROM object_grants WHERE entity_type = 'event' OR (entity_type = 'mailing' AND entity_id IN (SELECT id FROM retired_mailings));
--> statement-breakpoint
DELETE FROM mailings WHERE id IN (SELECT id FROM retired_mailings);
--> statement-breakpoint
DELETE FROM field_permissions WHERE entity_type = 'event';
--> statement-breakpoint
DELETE FROM custom_field_definitions WHERE entity_type = 'event';
--> statement-breakpoint
DELETE FROM property_groups WHERE entity_type = 'event';
--> statement-breakpoint
DELETE FROM saved_views WHERE entity_type = 'event';
--> statement-breakpoint
DELETE FROM settings WHERE key = 'publicEventsPage';
--> statement-breakpoint
DROP TABLE event_invitations, event_email_schedules, event_registration_fields,
           event_registrations, event_sessions, events;
--> statement-breakpoint
ALTER TABLE mailings DROP COLUMN event_id;
