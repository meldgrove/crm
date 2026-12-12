-- Only for the disposable migration test, against the pre-retirement schema.
INSERT INTO events (id, title, slug, start_at, end_at, time_zone, status, is_listed, capacity)
VALUES ('10000000-0000-4000-8000-000000000001', 'Workshop', 'workshop', '2030-07-01 09:00Z', '2030-07-01 11:00Z', 'UTC', 'published', false, 2);
INSERT INTO event_sessions (event_id, title, start_at)
SELECT id, 'Intro', start_at FROM events;
INSERT INTO event_registration_fields (event_id, key, label, type)
SELECT id, 'diet', 'Diet', 'text' FROM events;
INSERT INTO contacts (first_name, email) VALUES
  ('A', 'a@example.org'), ('B', 'b@example.org'), ('C','c@example.org');
INSERT INTO event_registrations (event_id, contact_id, status, checked_in_at, confirmed_at, manage_token_hash, confirmation_token_hash)
SELECT e.id, c.id, CASE c.first_name WHEN 'A' THEN 'attended' WHEN 'B' THEN 'pending' ELSE 'waitlisted' END,
  CASE WHEN c.first_name = 'A' THEN e.start_at END, CASE WHEN c.first_name = 'A' THEN e.start_at END,
  'test-only-' || c.first_name, CASE WHEN c.first_name = 'B' THEN 'test-only-confirmation' END
FROM events e CROSS JOIN contacts c;
INSERT INTO activities (entity_type, entity_id, type, related_type, related_id, actor_kind)
SELECT 'contact', contact_id, 'registration', 'event', event_id, 'system' FROM event_registrations;
INSERT INTO activities (entity_type, entity_id, type, actor_kind)
SELECT 'contact', id, 'note', 'system' FROM contacts WHERE first_name = 'A';
INSERT INTO object_grants (entity_type,entity_id,principal_type,principal_id,level)
SELECT 'event', id, 'team', gen_random_uuid(), 'read' FROM events;
INSERT INTO field_permissions (entity_type,field_key,principal_type,principal_id)
VALUES ('event','title','role','admin');
INSERT INTO api_keys (name,key_hash,prefix,scopes) VALUES ('Read','unused','unused','{contacts:read,events:read}');
INSERT INTO forms (title,slug) VALUES ('Survey','survey');
INSERT INTO mailings(name,subject,body_html,status) VALUES ('General','Newsletter','Hello','scheduled');
INSERT INTO mailings(name,subject,body_html,status,audience)
SELECT 'Audience', 'Workshop','Hi','scheduled', jsonb_build_object('kind','event','eventId',id,'statuses',jsonb_build_array('registered')) FROM events;
INSERT INTO mailings(name,subject,body_html,status,event_id)
SELECT 'Reminder', 'Reminder','Hi','sending', id FROM events;
INSERT INTO event_email_schedules(event_id,kind,subject,body_html,status,scheduled_at,mailing_id)
SELECT event_id,'reminder',subject,body_html,'prepared',now(),id FROM mailings WHERE event_id IS NOT NULL;
INSERT INTO event_invitations(event_id,status) SELECT id,'pending' FROM events;
INSERT INTO mailing_recipients(mailing_id,email,merge_data)
SELECT id,'a@example.org','{"registration.manageUrl":"test-only-manage"}' FROM mailings WHERE event_id IS NOT NULL;
INSERT INTO outbound_messages (kind,to_email,subject,body_html,body_text)
VALUES ('event.confirm','b@example.org','Confirm','test-only-link','test-only-link'),
       ('other','c@example.org','Hello','Hello','Hello');
SELECT graphile_worker.add_job('events.invite', json_build_object('invitationId',id)) FROM event_invitations;
SELECT graphile_worker.add_job('mailings.deliver', json_build_object('mailingId',id)) FROM mailings WHERE event_id IS NOT NULL;
SELECT graphile_worker.add_job('email.send-outbound', json_build_object('messageId',id)) FROM outbound_messages;
INSERT INTO webhook_subscriptions(name,url,secret_encrypted,topics)
VALUES ('Event','https://example.org','unused','{event.created}'),
       ('Mixed','https://example.org','unused','{event.registration_created,contact.created}');
INSERT INTO webhook_deliveries(subscription_id,event_id,topic,payload)
SELECT id,gen_random_uuid(),topic,'{}' FROM webhook_subscriptions CROSS JOIN LATERAL unnest(topics) topic;
SELECT graphile_worker.add_job('webhook.deliver', json_build_object('deliveryId',id))
FROM webhook_deliveries WHERE topic LIKE 'event.%';
