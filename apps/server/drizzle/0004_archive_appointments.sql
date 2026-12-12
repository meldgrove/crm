CREATE TABLE IF NOT EXISTS "appointment_archive" (
	"id" uuid PRIMARY KEY NOT NULL,
	"original" jsonb NOT NULL,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"reader_ids" uuid[] NOT NULL,
	"direct_ids" uuid[] NOT NULL,
	"team_ids" uuid[] NOT NULL,
	"organization_wide" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "appointment_archive_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"appointment_id" uuid,
	"kind" text NOT NULL,
	"original" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_activity_receipts" (
	"installation" text NOT NULL,
	"user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"activity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_activity_receipts_installation_user_id_operation_id_pk" PRIMARY KEY("installation","user_id","operation_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appointment_archive_readers" ON "appointment_archive" USING gin ("reader_ids");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_appointment_archive_records_link" ON "appointment_archive_records" USING btree ("appointment_id","kind");
--> statement-breakpoint
-- Stop all older web and worker processes first. No email, webhook or calendar
-- request is emitted by this migration. All moves run in the migration transaction.
DO $archive$
DECLARE
  job record;
BEGIN
  IF to_regclass('public.meetings') IS NULL THEN
    IF to_regclass('public.meeting_participants') IS NOT NULL OR to_regclass('public.meeting_organizations') IS NOT NULL THEN
      RAISE EXCEPTION 'Incomplete appointment database. Restore a consistent backup.';
    END IF;
    RETURN;
  END IF;

  LOCK TABLE meetings, meeting_participants, meeting_organizations, activities, outbound_messages,
    emails, email_contacts, email_threads, webhook_deliveries, webhook_subscriptions, audit_log,
    notifications, api_idempotency, api_keys, object_grants, field_permissions, saved_views,
    saved_view_defaults, users, team_members, teams, staff_policies, staff_links IN ACCESS EXCLUSIVE MODE;
  REVOKE ALL ON appointment_archive, appointment_archive_records, meeting_activity_receipts FROM PUBLIC;

  -- Keep the original UUIDs and the maximum audience at the point of retirement.
  -- API key permissions stay as evidence only. The reader also rechecks live teams,
  -- current role and user status. Soft-deleted records have no interactive readers.
  WITH scopes AS (
    SELECT m.id,
      array_remove(array_prepend(m.owner_id, ARRAY(SELECT g.principal_id FROM object_grants g
        WHERE g.entity_type='meeting' AND g.entity_id=m.id AND g.principal_type='user')), NULL) direct_ids,
      array_remove(array_prepend(m.team_id, ARRAY(SELECT g.principal_id FROM object_grants g
        WHERE g.entity_type='meeting' AND g.entity_id=m.id AND g.principal_type='team')), NULL) team_ids,
      EXISTS(SELECT FROM object_grants g WHERE g.entity_type='meeting' AND g.entity_id=m.id
        AND g.principal_type='team' AND g.principal_id IS NULL) organization_wide
    FROM meetings m
  )
  INSERT INTO appointment_archive(id,original,start_at,end_at,deleted_at,reader_ids,direct_ids,team_ids,organization_wide)
    SELECT m.id,to_jsonb(m)-'search_text',m.start_at,m.end_at,m.deleted_at,
      ARRAY(SELECT u.id FROM users u
        JOIN staff_policies p ON p.active
        LEFT JOIN staff_links l ON l.revision=p.id AND l.user_id=u.id
        WHERE u.is_active AND m.deleted_at IS NULL
          AND (p.policy->>'mode'='migration' OR (p.policy->>'mode'='local' AND l.valid_until>now())
            OR (p.policy->>'mode'='groups' AND l.valid_until>now()
              AND l.directory_role IS NOT NULL AND l.memberships IS NOT NULL))
          AND (u.id=ANY(s.direct_ids) OR s.organization_wide OR
            CASE WHEN p.policy->>'mode'='groups' THEN
              l.directory_role='admin' OR EXISTS(
                SELECT FROM jsonb_array_elements(l.memberships) membership
                JOIN teams t ON t.id=(membership->>'teamId')::uuid
                WHERE t.archived_at IS NULL AND t.id=ANY(s.team_ids))
            ELSE u.role='admin' OR EXISTS(
              SELECT FROM team_members tm JOIN teams t ON t.id=tm.team_id
              WHERE tm.user_id=u.id AND t.archived_at IS NULL AND tm.team_id=ANY(s.team_ids))
            END)),
      s.direct_ids,s.team_ids,s.organization_wide
    FROM meetings m JOIN scopes s ON s.id=m.id;

  INSERT INTO appointment_archive_records(appointment_id,kind,original)
    SELECT meeting_id,'participant',to_jsonb(p) FROM meeting_participants p
    UNION ALL SELECT meeting_id,'organization',to_jsonb(o) FROM meeting_organizations o
    UNION ALL SELECT entity_id,'grant',to_jsonb(g) FROM object_grants g WHERE entity_type='meeting'
    UNION ALL SELECT NULL,'field_permission',to_jsonb(f) FROM field_permissions f WHERE entity_type='meeting'
    UNION ALL SELECT NULL,'view',to_jsonb(v) FROM saved_views v WHERE entity_type='meeting'
    UNION ALL SELECT NULL,'view_default',to_jsonb(d) FROM saved_view_defaults d WHERE entity_type='meeting';

  -- Invitations have no meeting FK. Retain the exact UID and attachment bytes.
  -- A missing or unrecognised UID stays sealed, never guessed from a subject or contact.
  CREATE TEMP TABLE old_invitations ON COMMIT DROP AS
    SELECT o.id, o.email_id, o.attachments, NULL::uuid AS appointment_id
    FROM outbound_messages o WHERE o.kind='meeting_invitation';
  ALTER TABLE old_invitations ADD PRIMARY KEY(id);
  FOR job IN SELECT id, attachments FROM old_invitations LOOP
    BEGIN
      UPDATE old_invitations i SET appointment_id=m.id FROM meetings m
        WHERE i.id=job.id AND jsonb_array_length(job.attachments)=1
        AND m.id::text=substring(convert_from(decode(job.attachments #>> '{0,content}','base64'),'UTF8')
          FROM 'UID:meeting-([a-f0-9-]{36})@');
    EXCEPTION WHEN data_exception THEN
      -- A damaged attachment remains in the operator-only archive.
      NULL;
    END;
  END LOOP;
  IF EXISTS (SELECT FROM old_invitations i JOIN outbound_messages o ON o.email_id=i.email_id WHERE o.id<>i.id)
    OR EXISTS (SELECT FROM old_invitations i JOIN mailing_recipients r ON r.email_id=i.email_id)
    OR EXISTS (SELECT FROM old_invitations i JOIN inbound_messages r ON r.email_id=i.email_id) THEN
    RAISE EXCEPTION 'An invitation shares an email log with another message. Reconcile it before upgrading.';
  END IF;
  CREATE TEMP TABLE old_activities ON COMMIT DROP AS
    SELECT a.id, CASE WHEN a.entity_type='meeting' THEN a.entity_id
      WHEN a.related_type='meeting' THEN a.related_id ELSE i.appointment_id END AS appointment_id
    FROM activities a LEFT JOIN old_invitations i ON a.related_type='email' AND a.related_id=i.email_id
    WHERE a.entity_type='meeting' OR a.related_type='meeting' OR a.type='meeting'
       OR a.metadata ? 'meetingId' OR i.id IS NOT NULL;
  ALTER TABLE old_activities ADD PRIMARY KEY(id);
  CREATE TEMP TABLE old_webhooks ON COMMIT DROP AS
    SELECT d.id FROM webhook_deliveries d WHERE d.topic LIKE 'meeting.%'
      OR (d.topic='activity.created' AND (d.payload #>> '{data,entityType}'='meeting'
        OR d.payload #>> '{data,type}'='meeting' OR d.payload #>> '{data,related,type}'='meeting'
        OR (d.payload #> '{data,metadata}') ? 'meetingId'
        OR d.payload #>> '{data,id}' IN (SELECT id::text FROM old_activities)));

  -- Remove scheduled work by its stable key. The app migrates before Graphile
  -- creates its schema on a fresh install. A locked job means a worker can still
  -- be sending. Stop there and resolve it instead of reporting a successful move.
  IF to_regprocedure('graphile_worker.remove_job(text)') IS NOT NULL THEN
    FOR job IN SELECT 'outbound:' || id AS key FROM old_invitations
      UNION ALL SELECT 'webhook.deliver:' || id AS key FROM old_webhooks LOOP
      IF (graphile_worker.remove_job(job.key)).locked_at IS NOT NULL THEN
        RAISE EXCEPTION 'An appointment delivery is locked. Stop all workers and check in-flight sends.';
      END IF;
    END LOOP;
  END IF;

  CREATE TEMP TABLE old_threads ON COMMIT DROP AS
    SELECT DISTINCT e.thread_id AS id FROM emails e JOIN old_invitations i ON i.email_id=e.id
      WHERE e.thread_id IS NOT NULL;
  INSERT INTO appointment_archive_records(appointment_id,kind,original)
    SELECT i.appointment_id,'invitation',to_jsonb(o) FROM outbound_messages o JOIN old_invitations i ON i.id=o.id
    UNION ALL SELECT i.appointment_id,'email',to_jsonb(e) FROM emails e JOIN old_invitations i ON i.email_id=e.id
    UNION ALL SELECT i.appointment_id,'email_contact',to_jsonb(c) FROM email_contacts c JOIN old_invitations i USING(email_id)
    UNION ALL SELECT NULL,'email_thread',to_jsonb(t) FROM email_threads t JOIN old_threads o USING(id)
    UNION ALL SELECT o.appointment_id,'activity',to_jsonb(a) FROM activities a JOIN old_activities o USING(id)
    UNION ALL SELECT NULL,'webhook',to_jsonb(d) FROM webhook_deliveries d JOIN old_webhooks w USING(id)
    UNION ALL SELECT n.entity_id,'notification',to_jsonb(n) FROM notifications n WHERE n.entity_type='meeting'
    UNION ALL SELECT CASE WHEN a.entity_type='meeting' THEN a.entity_id ELSE o.appointment_id END,'audit',to_jsonb(a)
      FROM audit_log a LEFT JOIN old_activities o ON a.entity_type='activity' AND o.id=a.entity_id
      WHERE a.entity_type='meeting' OR o.id IS NOT NULL;

  IF EXISTS (SELECT FROM meetings m LEFT JOIN appointment_archive a ON a.id=m.id
      WHERE a.original IS DISTINCT FROM (to_jsonb(m)-'search_text'))
    OR (SELECT count(*) FROM appointment_archive)<>(SELECT count(*) FROM meetings)
    OR (SELECT count(*) FROM appointment_archive_records WHERE kind='participant')<>(SELECT count(*) FROM meeting_participants)
    OR (SELECT count(*) FROM appointment_archive_records WHERE kind='organization')<>(SELECT count(*) FROM meeting_organizations)
    OR (SELECT count(*) FROM appointment_archive_records WHERE kind='activity')<>(SELECT count(*) FROM old_activities)
    OR (SELECT count(*) FROM appointment_archive_records WHERE kind='grant')<>(SELECT count(*) FROM object_grants WHERE entity_type='meeting')
    OR EXISTS(SELECT FROM old_invitations i WHERE NOT EXISTS (SELECT FROM appointment_archive_records r
      WHERE r.kind='invitation' AND r.original->>'id'=i.id::text AND r.original->'attachments'=i.attachments)) THEN
    RAISE EXCEPTION 'Appointment reconciliation failed. No changes were applied.';
  END IF;

  DELETE FROM audit_log a WHERE a.entity_type='meeting'
    OR (a.entity_type='activity' AND a.entity_id IN (SELECT id FROM old_activities));
  DELETE FROM notifications WHERE entity_type='meeting';
  DELETE FROM activities WHERE id IN (SELECT id FROM old_activities);
  DELETE FROM webhook_deliveries WHERE id IN (SELECT id FROM old_webhooks);
  UPDATE webhook_subscriptions SET topics=array_remove(array_remove(array_remove(topics,
    'meeting.created'),'meeting.updated'),'meeting.deleted') WHERE topics && ARRAY['meeting.created','meeting.updated','meeting.deleted'];
  DELETE FROM outbound_messages WHERE id IN (SELECT id FROM old_invitations);
  DELETE FROM emails WHERE id IN (SELECT email_id FROM old_invitations);
  DELETE FROM email_threads t WHERE t.id IN (SELECT id FROM old_threads)
    AND NOT EXISTS (SELECT FROM emails e WHERE e.thread_id=t.id);
  -- Other messages in a thread remain intact. Remove the invitation subject from its header.
  UPDATE email_threads t SET subject=NULL,normalized_subject=NULL,
    last_message_at=(SELECT max(e.occurred_at) FROM emails e WHERE e.thread_id=t.id),
    message_count=(SELECT count(*) FROM emails e WHERE e.thread_id=t.id)
    WHERE t.id IN (SELECT id FROM old_threads);
  DELETE FROM object_grants WHERE entity_type='meeting';
  DELETE FROM field_permissions WHERE entity_type='meeting';
  DELETE FROM saved_view_defaults WHERE entity_type='meeting';
  DELETE FROM saved_views WHERE entity_type='meeting';
  UPDATE api_keys SET scopes=array_remove(array_remove(scopes,'meetings:read'),'meetings:write')
    WHERE scopes && ARRAY['meetings:read','meetings:write'];
  -- A cached response could bypass the removed route or expose a note or an old CSV.
  DELETE FROM api_idempotency WHERE path ~ '^/api/v1/meetings([/?]|$)'
    OR response_body LIKE '%"entityType":"meeting"%'
    OR response_body LIKE '%"meetingId"%';
  DROP TABLE meeting_participants, meeting_organizations, meetings;
END
$archive$;
