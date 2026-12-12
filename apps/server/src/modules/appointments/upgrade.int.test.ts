import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { runMigrations } from "graphile-worker";
import pg from "pg";
import { it, expect } from "vitest";
import { TEST_DATABASE_URL } from "../../test/env";
import { migrationsFolder } from "../../db/migrate";
import { assertAppointmentsArchived } from "../../db/appointment-guard";

// The integration server is disposable. Each replay uses a separate database
// and real queue schema so no test ever downgrades the web app's database.
it.each(["local", "groups", "migration"])(
  "privately archives past, future and deleted records under %s and cancels only appointment deliveries",
  async (mode) => {
    const name = "crm_arch_" + randomUUID().replaceAll("-", "");
    const base = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const db = new pg.Pool({
      connectionString: Object.assign(new URL(TEST_DATABASE_URL), { pathname: "/" + name }).href,
    });
    db.on("error", () => undefined);
    const folder = migrationsFolder();
    const files = (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort();
    const migration = files.find((f) => f.endsWith("_archive_appointments.sql"))!;
    const upgrade = await readFile(path.join(folder, migration), "utf8");
    const owner = randomUUID(),
      member = randomUUID(),
      direct = randomUUID(),
      other = randomUUID(),
      past = randomUUID(),
      future = randomUUID(),
      deleted = randomUUID(),
      team = randomUUID(),
      contact = randomUUID(),
      message = randomUUID(),
      email = randomUUID(),
      thread = randomUUID(),
      note = randomUUID(),
      delivery = randomUUID(),
      sub = randomUUID();
    const content = Buffer.from(
      "BEGIN:VEVENT\r\nUID:meeting-" + future + "@crm.example.org\r\nEND:VEVENT",
    ).toString("base64");
    try {
      await base.query("create database " + name);
      for (const file of files.slice(0, files.indexOf(migration)))
        await db.query(await readFile(path.join(folder, file), "utf8"));
      await runMigrations({ pgPool: db });
      await db.query(`
    INSERT INTO users (id,name,email,role) VALUES
      ('${owner}','Owner','one@example.org','member'), ('${member}','Team','two@example.org','member'),
      ('${direct}','Reader','three@example.org','viewer'), ('${other}','Other','four@example.org','member');
    INSERT INTO staff_policies (policy) VALUES ('{"mode":"${mode}"}');
    UPDATE users SET role='admin' WHERE id='${other}' AND '${mode}'='groups';
    INSERT INTO staff_links(revision,user_id,subject,directory_role,memberships,valid_until)
      SELECT p.id,u.id,u.id::text,'member',CASE WHEN u.id='${member}' THEN
        '[{"teamId":"${team}","role":"member"}]'::jsonb ELSE '[]'::jsonb END, now()+interval '10 minutes'
      FROM users u CROSS JOIN staff_policies p WHERE p.active;
    UPDATE staff_links SET valid_until=null WHERE user_id='${direct}' AND '${mode}'='local';
    UPDATE staff_links SET valid_until=now()-interval '1 minute' WHERE user_id='${member}' AND '${mode}'='local';
    INSERT INTO teams(id,name) VALUES ('${team}','Editors');
    INSERT INTO team_members(team_id,user_id) VALUES ('${team}','${member}');
    INSERT INTO contacts (id,first_name,owner_id) VALUES ('${contact}','Fixture','${other}');
    INSERT INTO meetings(id,title,notes,start_at,status,owner_id,team_id,deleted_at) VALUES
      ('${past}','Past','Private notes',now()-interval '1 day','completed','${owner}',null,null),
      ('${future}','Future','Private agenda',now()+interval '1 day','planned','${owner}','${team}',null),
      ('${deleted}','Deleted','Keep deleted',now(),'cancelled','${owner}',null,now());
    INSERT INTO meeting_participants(meeting_id,contact_id) VALUES ('${past}','${contact}');
    INSERT INTO object_grants(entity_type,entity_id,principal_type,principal_id,level)
     VALUES ('meeting','${past}','user','${direct}','read');
    INSERT INTO email_threads(id,last_message_at,subject) VALUES ('${thread}',now(),'Private invite');
    INSERT INTO emails(id,thread_id,direction,origin,status,from_email,subject)
     VALUES ('${email}','${thread}','outbound','sent','sent','staff@example.org','Private invite');
    INSERT INTO email_contacts(email_id,contact_id,role) VALUES ('${email}','${contact}','to');
    INSERT INTO outbound_messages(id,kind,to_email,subject,body_html,body_text,attachments,email_id)
     VALUES ('${message}','meeting_invitation','test@example.org','Private subject','','',
      '[{"filename":"invite.ics","content":"${content}"}]','${email}'),
      (gen_random_uuid(),'meeting_invitation','test@example.org','Unmapped','','','[]',null),
      (gen_random_uuid(),'transactional','test@example.org','Keep mail','','','[]',null);
    INSERT INTO activities(id,entity_type,entity_id,type,title,actor_kind,related_type,related_id) VALUES
     ('${note}','meeting','${past}','note','Private note','user',null,null),
     (gen_random_uuid(),'contact','${contact}','meeting','Private copy','user','meeting','${past}'),
     (gen_random_uuid(),'contact','${contact}','email','Private invite','user','email','${email}'),
     (gen_random_uuid(),'contact','${contact}','note','Keep note','user',null,null);
    INSERT INTO audit_log(action,entity_type,entity_id,changes,actor_kind)
     VALUES ('create','activity','${note}','{"title":"Private note"}','user');
    INSERT INTO notifications(user_id,type,title,entity_type,entity_id)
     VALUES ('${owner}','assigned','Private subject','meeting','${future}');
    INSERT INTO webhook_subscriptions(id,name,url,secret_encrypted,topics)
     VALUES ('${sub}','Test','https://example.org','fixture',ARRAY['meeting.created','contact.created']);
    INSERT INTO webhook_deliveries(id,subscription_id,event_id,topic,payload)
     VALUES ('${delivery}','${sub}',gen_random_uuid(),'activity.created','{"data":{"entityType":"meeting","body":"Private note"}}');
    SELECT graphile_worker.add_job('email.send-outbound','{"messageId":"${message}"}',job_key:='outbound:${message}');
    SELECT graphile_worker.add_job('webhook.deliver','{"deliveryId":"${delivery}"}',job_key:='webhook.deliver:${delivery}');
    SELECT graphile_worker.add_job('email.send-outbound',job_key:='outbound:unrelated');
  `);
      await expect(assertAppointmentsArchived(db)).rejects.toThrow("Old appointment");
      await db.query(
        "UPDATE graphile_worker._private_jobs SET locked_at=now(),locked_by='worker' WHERE key=$1",
        ["outbound:" + message],
      );
      await expect(db.query(upgrade)).rejects.toThrow("locked");
      expect((await db.query("SELECT FROM meetings")).rowCount).toBe(3);
      await db.query("UPDATE graphile_worker._private_jobs SET locked_at=null,locked_by=null WHERE key=$1", [
        "outbound:" + message,
      ]);
      await db.query(upgrade);
      await db.query(upgrade);
      await assertAppointmentsArchived(db);
      const snapshots = (await db.query("SELECT * FROM appointment_archive")).rows;
      expect(snapshots).toHaveLength(3);
      expect(snapshots.find((r) => r.id === past).original.notes).toBe("Private notes");
      expect(snapshots.find((r) => r.id === past).reader_ids.sort()).toEqual(
        mode === "local" ? [owner] : [owner, direct].sort(),
      );
      expect(snapshots.find((r) => r.id === future).reader_ids.sort()).toEqual(
        mode === "local" ? [owner] : [owner, member].sort(),
      );
      expect(snapshots.find((r) => r.id === deleted).reader_ids).toEqual([]);
      const links = (await db.query("SELECT * FROM appointment_archive_records")).rows;
      expect(
        links.find((r) => r.kind === "invitation" && r.appointment_id === future).original.attachments[0]
          .content,
      ).toBe(content);
      expect(
        links.find((r) => r.kind === "invitation" && r.original.subject === "Unmapped").appointment_id,
      ).toBeNull();
      expect(links.find((r) => r.kind === "participant").original.contact_id).toBe(contact);
      expect(links.find((r) => r.kind === "activity" && r.original.id === note).appointment_id).toBe(past);
      expect((await db.query("SELECT title FROM activities")).rows).toEqual([{ title: "Keep note" }]);
      expect((await db.query("SELECT subject FROM outbound_messages")).rows).toEqual([
        { subject: "Keep mail" },
      ]);
      expect((await db.query("SELECT topics FROM webhook_subscriptions")).rows).toEqual([
        { topics: ["contact.created"] },
      ]);
      expect((await db.query("SELECT key FROM graphile_worker._private_jobs")).rows).toEqual([
        { key: "outbound:unrelated" },
      ]);
      for (const table of [
        "audit_log",
        "notifications",
        "webhook_deliveries",
        "emails",
        "email_threads",
        "object_grants",
      ]) {
        expect((await db.query("SELECT FROM " + table)).rows).toEqual([]);
      }
      await db.query(
        "INSERT INTO outbound_messages(kind,to_email,subject,body_html,body_text) VALUES ('meeting_invitation','test@example.org','Old send','','')",
      );
      await expect(assertAppointmentsArchived(db)).rejects.toThrow("Old appointment");
    } finally {
      await db.end();
      await base.query("DROP DATABASE IF EXISTS " + name);
      await base.end();
    }
  },
  30000,
);
