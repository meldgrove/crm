DROP INDEX "idx_hubspot_target";--> statement-breakpoint
CREATE INDEX "idx_import_identities_record" ON "import_identities" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "idx_hubspot_record" ON "hubspot_links" USING btree ("record_id");--> statement-breakpoint
-- Source IDs of records merged before this version still lead to the deleted record.
-- Its latest deletion names the kept record, which can have been merged again.
CREATE TEMPORARY TABLE "merged_records" ON COMMIT DROP AS
WITH RECURSIVE records AS (
  SELECT 'contact' AS type, id, deleted_at FROM contacts
  UNION ALL SELECT 'organization', id, deleted_at FROM organizations
), merged AS (
  SELECT r.type, r.id, last.kept::uuid AS kept
  FROM records r CROSS JOIN LATERAL (
    SELECT changes ->> 'mergedInto' AS kept FROM audit_log
    WHERE entity_type = r.type AND entity_id = r.id AND action = 'delete'
    ORDER BY created_at DESC LIMIT 1
  ) last
  WHERE r.deleted_at IS NOT NULL AND last.kept ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
), chain AS (
  SELECT type, id, kept FROM merged
  UNION SELECT c.type, c.id, m.kept FROM chain c JOIN merged m ON m.type = c.type AND m.id = c.kept
)
SELECT c.type, c.id, c.kept FROM chain c JOIN records r ON r.type = c.type AND r.id = c.kept
WHERE NOT EXISTS (SELECT 1 FROM merged m WHERE m.type = c.type AND m.id = c.kept);
--> statement-breakpoint
UPDATE import_identities i SET record_id = m.kept
FROM merged_records m WHERE i.entity_type = m.type AND i.record_id = m.id;
--> statement-breakpoint
UPDATE hubspot_links l SET record_id = m.kept
FROM merged_records m
WHERE l.object = CASE m.type WHEN 'contact' THEN 'contacts' ELSE 'companies' END AND l.record_id = m.id;
