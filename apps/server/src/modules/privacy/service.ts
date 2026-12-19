import { and, eq, sql } from "drizzle-orm";
import type { PrivacyItem, PrivacyPreview, PrivacyExport, EraseRequest } from "@crm/shared/api/privacy";
import { requireAccess } from "../../access/records";
import { audit } from "../../core/audit";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { addressHash, sha256 } from "../../core/crypto";
import type { Tx } from "../../db/client";
import {
  activities,
  anonymousActivityTotals,
  contactOrganizations,
  contacts,
  dealContacts,
  emails,
  emailThreads,
  followUps,
  forms,
  formSubmissions,
  mailingRecipients,
  organizations,
  outboundMessages,
  segmentMembers,
} from "../../db/schema";
import { conflict, fieldError } from "../../http/errors";
import { loadContactRow, type ContactRow } from "../contacts/service";
import { normalizeSubject } from "../../email/log";
import { param } from "../../records/sql";

const profileFields = [
  "firstName",
  "lastName",
  "salutation",
  "email",
  "additionalEmails",
  "phone",
  "mobile",
  "jobTitle",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "website",
  "linkedinUrl",
  "avatarUrl",
  "birthday",
  "emailStatus",
  "source",
  "tags",
  "notes",
] as const;
const stale = () => conflict("Data changed. Close the preview and review it again.");

function contactTimeline(id: string) {
  return and(eq(activities.entityType, "contact"), eq(activities.entityId, id));
}
function outboundLink(id: string) {
  return sql`(contact_id=${id}::uuid or contact_links @> ${JSON.stringify([{ contactId: id }])}::jsonb)`;
}

/** Never infer ownership from an address, which can be reassigned after a soft delete. */
async function inventory(tx: Tx, row: ContactRow) {
  const id = row.id;
  const [followUp] = await tx
    .select({ revision: followUps.revision })
    .from(followUps)
    .where(and(eq(followUps.entityType, "contact"), eq(followUps.entityId, id)));
  const submissions = await tx
    .select({
      id: formSubmissions.id,
      at: formSubmissions.createdAt,
      outcome: formSubmissions.contactOutcome,
      answers: formSubmissions.answers,
      title: forms.title,
      fields: forms.fields,
    })
    .from(formSubmissions)
    .innerJoin(forms, eq(forms.id, formSubmissions.formId))
    .where(eq(formSubmissions.contactId, id))
    .orderBy(formSubmissions.id)
    .for("update", { of: formSubmissions });
  const entries = await tx
    .select()
    .from(activities)
    .where(contactTimeline(id))
    .orderBy(activities.id)
    .for("update");
  const affiliations = await tx
    .select({
      id: contactOrganizations.id,
      name: organizations.name,
      role: contactOrganizations.role,
      start: contactOrganizations.startDate,
      end: contactOrganizations.endDate,
    })
    .from(contactOrganizations)
    .innerJoin(organizations, eq(organizations.id, contactOrganizations.organizationId))
    .where(eq(contactOrganizations.contactId, id))
    .orderBy(contactOrganizations.id);
  const deals = await tx
    .select({ id: dealContacts.id })
    .from(dealContacts)
    .where(eq(dealContacts.contactId, id))
    .orderBy(dealContacts.id);
  const segments = await tx
    .select({ id: segmentMembers.segmentId })
    .from(segmentMembers)
    .where(eq(segmentMembers.contactId, id))
    .orderBy(segmentMembers.segmentId);
  const recipients = await tx
    .select({
      id: mailingRecipients.id,
      status: mailingRecipients.status,
      sent: mailingRecipients.sentAt,
      opened: mailingRecipients.openedAt,
      clicked: mailingRecipients.clickedAt,
      emailId: mailingRecipients.emailId,
    })
    .from(mailingRecipients)
    .where(eq(mailingRecipients.contactId, id))
    .orderBy(mailingRecipients.id)
    .for("update");
  // Delivery after a soft delete logs the email without an email_contacts row.
  const outbound = await tx
    .select({ emailId: outboundMessages.emailId, status: outboundMessages.status })
    .from(outboundMessages)
    .where(outboundLink(id))
    .orderBy(outboundMessages.id)
    .for("update");
  const logged = outbound.flatMap((m) => (m.emailId ? [m.emailId] : []));
  const messages = await tx
    .select({
      id: emails.id,
      at: emails.occurredAt,
      direction: emails.direction,
      status: emails.status,
      shared: sql<boolean>`jsonb_array_length("to")>1 or jsonb_array_length(cc)>0 or exists (
      select 1 from email_contacts ec where ec.email_id=emails.id and ec.contact_id<>${id}::uuid)`,
    })
    .from(emails)
    .where(
      sql`emails.id=any(${param.uuidArray(logged)})
    or exists(select 1 from email_contacts ec where ec.email_id=emails.id and ec.contact_id=${id}::uuid)
    or exists(select 1 from mailing_recipients mr where mr.email_id=emails.id and mr.contact_id=${id}::uuid)`,
    )
    .orderBy(emails.id)
    .for("update");
  const privateMail = messages.filter((m) => !m.shared).map((m) => m.id);
  const items: PrivacyItem[] = [];
  for (const field of profileFields) {
    const value = row[field];
    if (value !== null && (!Array.isArray(value) || value.length))
      items.push({ key: "profile." + field, kind: "profile", at: null, values: { [field]: value } });
  }
  for (const [key, value] of Object.entries(row.customFields)) {
    items.push({ key: "custom." + key, kind: "custom", at: null, values: { [key]: value } });
  }
  for (const { id, ...values } of affiliations)
    items.push({ key: id, kind: "affiliation", at: null, values });
  for (const entry of entries) {
    if (entry.deletedAt || !["note", "call", "meeting"].includes(entry.type)) continue;
    items.push({
      key: entry.id,
      kind: entry.type as "note" | "call" | "meeting",
      at: entry.occurredAt.toISOString(),
      values: { title: entry.title, body: entry.body },
    });
  }
  for (const sub of submissions) {
    const answers = Object.entries(sub.answers).map(([field, value]) => ({
      question: sub.fields.find((f) => f.id === field)?.label ?? field,
      value,
    }));
    items.push({
      key: sub.id,
      kind: sub.outcome === "created" ? "submission" : "unverified",
      at: sub.at.toISOString(),
      values: { form: sub.title, answers },
    });
  }
  for (const message of messages) {
    if (!message.shared)
      items.push({
        key: message.id,
        kind: "email",
        at: message.at.toISOString(),
        values: { direction: message.direction, status: message.status },
      });
  }
  for (const r of recipients)
    items.push({
      key: r.id,
      kind: "mailing",
      at: r.sent?.toISOString() ?? null,
      values: {
        status: r.status,
        opened: r.opened?.toISOString() ?? null,
        clicked: r.clicked?.toISOString() ?? null,
      },
    });
  // Only registrations already linked to this contact belong to the review.
  // Never include private guest links, meeting URLs or unrelated guests.
  const guests = await tx.execute<{
    id: string;
    revision: number;
    joined: string;
    title: string;
    session: string;
    state: string;
    email: string | null;
    name: string;
    answers: Record<string, unknown>;
    fields: { id: string; label: string }[];
    sending: boolean;
  }>(sql`
    select p.id,p.revision,p.joined,e.title,o.title as session,p.state,p.email,p.name,p.answers,e.fields,
      exists(select 1 from event_deliveries d where d.participant_id=p.id
        and d.sending>=now()-interval '30 minutes' and d.sent is null) as sending
    from event_participants p join event_occurrences o on o.id=p.occurrence_id
    join crm_events e on e.id=o.event_id where p.contact_id=${id}::uuid order by p.id for update of p`);
  for (const guest of guests.rows) {
    const { title, session, state, name, email } = guest;
    const answers = guest.fields
      .filter((field) => Object.hasOwn(guest.answers, field.id))
      .map((field) => ({ question: field.label, value: guest.answers[field.id] }));
    items.push({
      key: guest.id,
      kind: "event",
      at: new Date(guest.joined).toISOString(),
      values: { title, session, state, name, email, answers },
    });
  }
  const pendingMail =
    guests.rows.some((g) => g.sending) ||
    outbound.some((m) => m.status === "pending" || m.status === "sending") ||
    recipients.some((r) => r.status === "pending" || r.status === "sending");
  const preview: PrivacyPreview = {
    revision: sha256(
      JSON.stringify([
        id,
        row.version,
        followUp,
        items,
        entries.map((a) => [a.id, a.updatedAt]),
        messages,
        deals,
        segments,
        guests.rows,
        pendingMail,
      ]),
    ),
    items,
    sharedEmails: messages.length - privateMail.length,
    privateEmails: privateMail.length,
    activities: entries.length,
    links: affiliations.length + deals.length + segments.length + guests.rows.length,
    pendingMail,
  };
  return { preview, privateMail, submissions, entries, followUp };
}

async function review(ctx: ServiceContext, tx: Tx, id: string, revision?: string) {
  const row = await loadContactRow(tx, id, { forUpdate: true, includeDeleted: true });
  if (!row.deletedAt) await requireAccess(ctx, "contact", id, "manage", tx);
  const data = await inventory(tx, row);
  if (revision && revision !== data.preview.revision) throw stale();
  return { row, data };
}

export async function previewContact(ctx: ServiceContext, id: string) {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const { data } = await review(ctx, tx, id);
    await audit(tx, ctx, {
      category: "security",
      action: "privacy.preview",
      entityType: "contact",
      entityId: id,
    });
    return data.preview;
  });
}

export async function exportContact(ctx: ServiceContext, id: string, input: PrivacyExport) {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const { data } = await review(ctx, tx, id, input.revision);
    const include = new Set(input.include);
    const entries = data.preview.items
      .filter((i) => include.has(i.key))
      .map(({ key: _key, ...entry }) => entry);
    if (entries.length !== include.size) throw fieldError("include", "Choose entries from the preview");
    await audit(tx, ctx, {
      category: "security",
      action: "privacy.export",
      entityType: "contact",
      entityId: id,
      changes: { entries: entries.length },
    });
    return { exportedAt: new Date().toISOString(), entries };
  });
}

/** Remove duplicate copies along with the source, including hidden timeline entries. */
export async function removeSubmissions(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const refs = param.textArray(ids);
  await tx.execute(
    sql`delete from webhook_deliveries where topic='form.submission_created' and payload->'data'->>'id'=any(${refs})`,
  );
  await tx.execute(
    sql`delete from activities where type='form_submission' and metadata->>'submissionId'=any(${refs})`,
  );
  await tx.delete(formSubmissions).where(sql`id=any(${param.uuidArray(ids)})`);
}

export async function removeMessages(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const refs = param.uuidArray(ids);
  await tx.execute(
    sql`delete from activities where related_type='email' and related_id=any(${refs}) and type in ('email','mailing')`,
  );
  await tx.execute(
    sql`delete from outbound_messages where email_id=any(${refs}) and status not in ('pending','sending')`,
  );
  // Keep the temporary Message-ID hash to prevent re-ingestion. The FK clears email_id.
  await tx.execute(sql`update inbound_messages set raw=null where email_id=any(${refs})`);
  const removed = await tx
    .delete(emails)
    .where(sql`id=any(${refs})`)
    .returning({ thread: emails.threadId });
  const threadIds = [...new Set(removed.flatMap((r) => (r.thread ? [r.thread] : [])))];
  if (!threadIds.length) return;
  const threads = param.uuidArray(threadIds);
  await tx.execute(sql`select id from email_threads where id=any(${threads}) order by id for update`);
  await tx.execute(
    sql`delete from email_threads t where t.id=any(${threads}) and not exists(select 1 from emails e where e.thread_id=t.id)`,
  );
  const remaining = await tx.execute<{
    id: string;
    subject: string | null;
  }>(sql`update email_threads t set message_count=(select count(*) from emails e where e.thread_id=t.id),
    last_message_at=(select max(occurred_at) from emails e where e.thread_id=t.id),
    subject=(select subject from emails e where e.thread_id=t.id order by occurred_at limit 1),normalized_subject=null where t.id=any(${threads}) returning id,subject`);
  for (const thread of remaining.rows) {
    await tx
      .update(emailThreads)
      .set({ normalizedSubject: normalizeSubject(thread.subject) || null })
      .where(eq(emailThreads.id, thread.id));
  }
}

async function erase(
  tx: Tx,
  ctx: ServiceContext,
  row: ContactRow,
  data: Awaited<ReturnType<typeof inventory>>,
  action: EraseRequest["action"],
  verified: string[],
) {
  const id = row.id;
  if (data.preview.pendingMail)
    throw conflict("Wait for pending mail to finish or cancel the mailing first.");
  if (verified.some((key) => !data.submissions.some((s) => s.id === key && s.outcome !== "created")))
    throw fieldError("verifiedSubmissions", "Review the linked submissions");
  if (action === "anonymize") {
    await tx.execute(sql`insert into anonymous_activity_totals (year,kind,count)
      select extract(year from occurred_at at time zone 'UTC')::int,type,count(*) from activities
      where entity_type='contact' and entity_id=${id}::uuid and deleted_at is null and type<>'system'
      group by 1,2 on conflict(year,kind) do update set count=anonymous_activity_totals.count+excluded.count`);
  }
  const activityIds = data.entries.map((a) => a.id);
  await tx.execute(sql`update audit_log set changes='{}'::jsonb where category='record' and
    ((entity_type='contact' and entity_id=${id}::uuid) or (entity_type='activity' and entity_id=any(${param.uuidArray(activityIds)})))`);
  await tx.execute(sql`delete from webhook_deliveries where
    (topic like 'contact.%' and payload->'data'->>'id'=${id}) or
    (topic='activity.created' and payload->'data'->>'id'=any(${param.textArray(activityIds)}))`);
  await removeSubmissions(
    tx,
    data.submissions.filter((s) => s.outcome === "created" || verified.includes(s.id)).map((s) => s.id),
  );
  await tx.delete(activities).where(contactTimeline(id));
  await removeMessages(tx, data.privateMail);
  await tx.execute(
    sql`delete from outbound_messages where ${outboundLink(id)} and jsonb_array_length(to_more)=0 and jsonb_array_length(cc)=0 and status not in ('pending','sending')`,
  );
  await tx.execute(
    sql`update outbound_messages set contact_links=coalesce((select jsonb_agg(item) from jsonb_array_elements(contact_links) item where item->>'contactId'<>${id}),'[]') where ${outboundLink(id)}`,
  );
  await tx.delete(mailingRecipients).where(eq(mailingRecipients.contactId, id));
  const hashes = [row.email, ...row.additionalEmails].flatMap((a) => (a ? [addressHash(a)] : []));
  await tx.execute(
    sql`update email_suppressions s set email=null where address_hash=any(${param.textArray(hashes)})
      and not exists(select 1 from contacts c where c.id<>${id}::uuid and c.deleted_at is null
        and (c.email=lower(s.email) or lower(s.email)=any(c.additional_emails)))`,
  );
  await tx.execute(
    sql`update attendance_evidence set state='dismissed',email=null,email_hash=null,contact_id=null,version=version+1 where contact_id=${id}::uuid`,
  );
  if (data.followUp) {
    await tx.execute(
      sql`delete from notifications where entity_type='follow_up' and entity_id=${data.followUp.revision}::uuid`,
    );
    await tx.delete(followUps).where(eq(followUps.revision, data.followUp.revision));
  }
  await tx.execute(sql`delete from notifications where entity_type='contact' and entity_id=${id}::uuid`);
  await tx.execute(sql`delete from object_grants where entity_type='contact' and entity_id=${id}::uuid`);
  await tx.execute(
    sql`update segments s set member_count=(select count(*) from segment_members m join contacts c on c.id=m.contact_id
       where m.segment_id=s.id and c.deleted_at is null and c.id<>${id}::uuid), counted_at=now()
       where s.type='static' and s.id in (select segment_id from segment_members where contact_id=${id}::uuid)`,
  );
  // Cascades only membership and link rows. Unverified answers stay with the form.
  // Keep seat counts stable, invalidate private links and stop future delivery.
  await tx.execute(sql`update event_participants set contact_id=null, name='', email=null,
    answer='',answers='{}',link_secret=gen_random_uuid(),revision=revision+1,
    state=case when state in ('waitlisted','pending','invited') then 'cancelled' else state end
    where contact_id=${id}::uuid`);
  await tx.delete(contacts).where(eq(contacts.id, id));
  await audit(tx, ctx, {
    category: "security",
    action: "privacy." + action,
    entityType: "contact",
    entityId: id,
  });
}

export async function eraseContact(ctx: ServiceContext, id: string, input: EraseRequest) {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const { row, data } = await review(ctx, tx, id, input.revision);
    await erase(tx, ctx, row, data, input.action, input.verifiedSubmissions);
  });
}

export async function expireContact(ctx: ServiceContext, tx: Tx, row: ContactRow) {
  if (ctx.principal.kind !== "system" || !row.deletedAt) return;
  const data = await inventory(tx, row);
  if (!data.preview.pendingMail) await erase(tx, ctx, row, data, "delete", []);
}

export async function anonymousTotals(ctx: ServiceContext) {
  requireAdmin(ctx);
  return {
    items: await ctx.db
      .select()
      .from(anonymousActivityTotals)
      .orderBy(anonymousActivityTotals.year, anonymousActivityTotals.kind),
  };
}
