ALTER TABLE "api_idempotency" ADD COLUMN "response_headers" jsonb;
--> statement-breakpoint
-- Repair stale contact summaries without changing any address's delivery policy.
-- Match addressHash() even for opt-outs retained only as fingerprints.
WITH summary AS (
  SELECT c.id, c.email_status AS previous,
    (CASE max(CASE s.reason
      WHEN 'complained' THEN 3 WHEN 'bounced' THEN 2
      WHEN 'unsubscribed' THEN 1 WHEN 'manual' THEN 1 ELSE 0 END)
      WHEN 3 THEN 'complained' WHEN 2 THEN 'bounced'
      WHEN 1 THEN 'unsubscribed' ELSE 'active' END)::contact_email_status AS status
  FROM contacts c
  CROSS JOIN LATERAL unnest(array_append(c.additional_emails, c.email)) AS a(address)
  LEFT JOIN email_suppressions s
    ON s.address_hash = encode(sha256(convert_to('address:' || lower(btrim(a.address)), 'UTF8')), 'hex')
  WHERE c.deleted_at IS NULL
  GROUP BY c.id
), repaired AS (
  UPDATE contacts c SET email_status = s.status, email_status_changed_at = now(),
    version = c.version + 1, updated_at = now(), updated_by_kind = 'system',
    updated_by_id = NULL, updated_by_label = 'Email suppression'
  FROM summary s WHERE c.id = s.id AND c.email_status <> s.status
  RETURNING c.id, s.previous, s.status
)
INSERT INTO audit_log (action, entity_type, entity_id, changes, actor_kind, actor_label)
SELECT 'update', 'contact', id, jsonb_build_object('emailStatus', jsonb_build_array(previous, status)),
  'system', 'Email suppression'
FROM repaired;
