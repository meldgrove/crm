import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FilterState } from "@crm/shared/filters";
import { getDb } from "../../db/client";
import {
  contactOrganizations,
  mailingRecipients,
  mailings,
  notifications,
  objectGrants,
  organizations,
  segments,
  users,
} from "../../db/schema";
import { contextFor, createApiKey, createUser, request, resetDatabase, runTask } from "../../test/helpers";
import {
  insertAccount,
  insertContact,
  mailpitMessage,
  mailTo,
  runJobs,
  uniqueAddress,
} from "../../email/test-support";
import { suppress } from "../../email/suppression";
import { createSegment } from "../segments/service";
import { resolveRecipients } from "./audience";
import {
  audiencePreview,
  cancelMailing,
  createMailing,
  deleteMailing,
  getMailing,
  listMailings,
  listRecipients,
  previewMailing,
  sendMailing,
  sendTest,
  updateMailing,
} from "./service";

const body = "<p>Hello {{contact.firstName}}</p>";
const page = { page: 1, pageSize: 50 };

describe("mailings", () => {
  beforeEach(async () => {
    await resetDatabase();
    await insertAccount();
  });

  it("lets members write drafts and only managers send them", async () => {
    const member = await createUser();
    const manager = await createUser({ role: "manager" });
    const viewer = await createUser({ role: "viewer" });
    const contact = await insertContact({
      firstName: "Ada",
      email: uniqueAddress("ada"),
      ownerId: member.id,
    });

    await expect(createMailing(contextFor(viewer), { name: "Nope" })).rejects.toMatchObject({ status: 403 });
    const draft = await createMailing(contextFor(member), {
      name: "Spring",
      subject: "Spring news",
      bodyHtml: `${body}<script>alert(1)</script>`,
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    expect(draft).toMatchObject({
      status: "draft",
      access: "manage",
      owner: { id: member.id },
      bodyHtml: "<p>Hello {{contact.firstName}}</p>",
    });
    await expect(sendMailing(contextFor(member), draft.id, {})).rejects.toMatchObject({ status: 403 });

    // The manager needs write access to the mailing (and to read the contacts).
    await expect(sendMailing(contextFor(manager), draft.id, {})).rejects.toMatchObject({ status: 404 });
    await getDb()
      .insert(objectGrants)
      .values([
        {
          entityType: "mailing",
          entityId: draft.id,
          principalType: "user",
          principalId: manager.id,
          level: "write",
        },
        {
          entityType: "contact",
          entityId: contact.id,
          principalType: "user",
          principalId: manager.id,
          level: "read",
        },
      ]);
    const sent = await sendMailing(contextFor(manager), draft.id, {});
    expect(sent).toMatchObject({
      status: "sending",
      sentBy: { id: manager.id },
      counts: { recipients: 1, pending: 1 },
    });

    // Content is fixed once sent; the name can still change.
    await expect(updateMailing(contextFor(member), draft.id, { subject: "Changed" })).rejects.toMatchObject({
      status: 409,
    });
    expect((await updateMailing(contextFor(member), draft.id, { name: "Spring (sent)" })).name).toBe(
      "Spring (sent)",
    );
    await expect(deleteMailing(contextFor(member), draft.id)).rejects.toMatchObject({ status: 409 });
    await expect(sendMailing(contextFor(manager), draft.id, {})).rejects.toMatchObject({ status: 409 });
  });

  it("checks content, merge fields and the audience before sending", async () => {
    const manager = await createUser({ role: "manager" });
    const ctx = contextFor(manager);
    const contact = await insertContact({
      firstName: "Ada",
      email: uniqueAddress("check"),
      ownerId: manager.id,
    });
    const draft = await createMailing(ctx, { name: "Checks" });
    await expect(sendMailing(ctx, draft.id, {})).rejects.toMatchObject({
      status: 422,
      fields: { audience: expect.anything() },
    });
    await updateMailing(ctx, draft.id, { audience: { kind: "contacts", contactIds: [contact.id] } });
    await expect(sendMailing(ctx, draft.id, {})).rejects.toMatchObject({
      fields: { subject: ["Enter a subject"] },
    });
    await updateMailing(ctx, draft.id, { subject: "Hi", bodyHtml: "<p>Hi {{contact.nickname}}</p>" });
    await expect(sendMailing(ctx, draft.id, {})).rejects.toMatchObject({
      fields: { bodyHtml: ["Unknown merge fields: {{contact.nickname}}"] },
    });
    await updateMailing(ctx, draft.id, { bodyHtml: body });
    await suppress(getDb(), { email: contact.email!, reason: "bounced", source: "test" });
    await expect(sendMailing(ctx, draft.id, {})).rejects.toMatchObject({
      fields: { audience: ["Every address in the audience has opted out of mailings"] },
    });
    await expect(
      updateMailing(ctx, draft.id, {
        audience: { kind: "segment", segmentId: "00000000-0000-4000-8000-000000000009" },
      }),
    ).rejects.toMatchObject({ status: 422, fields: { audience: expect.anything() } });
    await expect(
      updateMailing(ctx, draft.id, {
        audience: {
          kind: "filter",
          filters: {
            connector: "and",
            groups: [{ connector: "and", rules: [{ field: "nope", operator: "equals", value: "x" }] }],
          },
        },
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect((await getMailing(ctx, draft.id)).status).toBe("draft");
  });

  it("counts the audience: recipients, suppressed, without address, duplicates, but nothing hidden", async () => {
    const member = await createUser();
    const stranger = await createUser();
    const ids = [
      (await insertContact({ firstName: "A", email: "a@example.org", ownerId: member.id })).id,
      (await insertContact({ firstName: "Twin", email: "A@example.org", ownerId: member.id })).id,
      (await insertContact({ firstName: "B", email: "b@example.org", ownerId: member.id })).id,
      (await insertContact({ firstName: "C", ownerId: member.id })).id,
      (await insertContact({ firstName: "D", email: "d@example.org", ownerId: stranger.id })).id,
    ];
    await suppress(getDb(), { email: "b@example.org", reason: "unsubscribed", source: "test" });
    const ctx = contextFor(member);
    const draft = await createMailing(ctx, {
      name: "Count",
      audience: { kind: "contacts", contactIds: ids },
    });
    const preview = await audiencePreview(ctx, draft.id, {});
    expect(preview).toMatchObject({
      recipients: 1,
      suppressed: 1,
      withoutEmail: 1,
      // One contact is hidden: neither a list, a segment nor a filter tells how many.
      unreadable: 0,
      duplicates: 1,
    });
    const filters: FilterState = {
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "email", operator: "equals", value: "d@example.org" }] }],
    };
    const segment = await createSegment(ctx, { name: "Guess", type: "dynamic", filters });
    for (const audience of [
      { kind: "filter" as const, filters },
      { kind: "segment" as const, segmentId: segment.id },
      { kind: "contacts" as const, contactIds: [ids[4]!] },
    ]) {
      expect(await audiencePreview(ctx, draft.id, { audience })).toEqual({
        recipients: 0,
        suppressed: 0,
        withoutEmail: 0,
        unreadable: 0,
        duplicates: 0,
        sample: [],
      });
    }
    expect(preview.sample.map((row) => [row.email, row.suppressed])).toEqual([
      ["a@example.org", null],
      ["b@example.org", "unsubscribed"],
      ["a@example.org", null],
    ]);
    // Another audience than the saved one.
    const other = await audiencePreview(ctx, draft.id, {
      audience: { kind: "contacts", contactIds: [ids[2]!] },
    });
    expect(other).toMatchObject({ recipients: 0, suppressed: 1 });
    expect(await audiencePreview(ctx, draft.id, { audience: null })).toMatchObject({
      recipients: 0,
      sample: [],
    });
  });

  it("refuses to change or send another version than the one that was seen", async () => {
    const manager = await createUser({ role: "manager" });
    const contact = await insertContact({ email: uniqueAddress("ada"), ownerId: manager.id });
    const ctx = contextFor(manager);
    const seen = await createMailing(ctx, {
      name: "Spring",
      subject: "Spring news",
      bodyHtml: body,
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    const newer = await updateMailing(ctx, seen.id, {
      subject: "Summer news",
      expectedUpdatedAt: seen.updatedAt,
    });
    expect(newer.subject).toBe("Summer news");
    expect(newer.updatedAt).not.toBe(seen.updatedAt);

    const stale = { status: 409, message: expect.stringContaining("changed by someone else") as string };
    await expect(
      updateMailing(ctx, seen.id, { subject: "Old news", expectedUpdatedAt: seen.updatedAt }),
    ).rejects.toMatchObject(stale);
    await expect(sendMailing(ctx, seen.id, { expectedUpdatedAt: seen.updatedAt })).rejects.toMatchObject(
      stale,
    );
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await expect(
      sendMailing(ctx, seen.id, { scheduledAt: later, expectedUpdatedAt: seen.updatedAt }),
    ).rejects.toMatchObject(stale);
    expect(await getMailing(ctx, seen.id)).toMatchObject({ status: "draft", subject: "Summer news" });

    // Clients that don't send it work as before.
    const unchecked = await updateMailing(ctx, seen.id, { name: "Summer" });
    expect(unchecked.name).toBe("Summer");
    expect(
      await sendMailing(ctx, seen.id, { scheduledAt: later, expectedUpdatedAt: unchecked.updatedAt }),
    ).toMatchObject({ status: "scheduled" });
  });

  it("schedules, cancels back to draft, and starts due mailings as the person who scheduled them", async () => {
    const manager = await createUser({ role: "manager" });
    const ctx = contextFor(manager);
    const contact = await insertContact({
      firstName: "Ada",
      email: uniqueAddress("sched"),
      ownerId: manager.id,
    });
    const draft = await createMailing(ctx, {
      name: "Later",
      subject: "Soon",
      bodyHtml: body,
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    await expect(
      sendMailing(ctx, draft.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() }),
    ).rejects.toMatchObject({
      status: 422,
    });
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await sendMailing(ctx, draft.id, { scheduledAt: at });
    expect(scheduled).toMatchObject({ status: "scheduled", scheduledAt: at, sentBy: { id: manager.id } });
    await expect(updateMailing(ctx, draft.id, { subject: "Other" })).rejects.toMatchObject({ status: 409 });
    await expect(deleteMailing(ctx, draft.id)).rejects.toMatchObject({ status: 409 });

    // Not due yet: nothing happens.
    await runTask("mailings.start-due", {});
    expect((await getMailing(ctx, draft.id)).status).toBe("scheduled");

    expect((await cancelMailing(ctx, draft.id)).status).toBe("draft");
    await updateMailing(ctx, draft.id, { subject: "Soon, really" });
    await sendMailing(ctx, draft.id, { scheduledAt: at });
    await getDb()
      .update(mailings)
      .set({ scheduledAt: new Date(Date.now() - 1000) })
      .where(eq(mailings.id, draft.id));
    await runTask("mailings.start-due", {});
    const started = await getMailing(ctx, draft.id);
    expect(started).toMatchObject({ status: "sending", counts: { pending: 1 } });
    await runJobs(["mailings.deliver"]);
    expect((await getMailing(ctx, draft.id)).status).toBe("sent");
    expect((await mailTo(contact.email!))[0]!.Subject).toBe("Soon, really");
  });

  it("fails a due mailing whose scheduler was deactivated or demoted", async () => {
    const manager = await createUser({ role: "manager" });
    const ctx = contextFor(manager);
    const contact = await insertContact({
      firstName: "Ada",
      email: uniqueAddress("deact"),
      ownerId: manager.id,
    });
    const draft = await createMailing(ctx, {
      name: "Orphan",
      subject: "Hi",
      bodyHtml: body,
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    await sendMailing(ctx, draft.id, { scheduledAt: new Date(Date.now() + 60_000).toISOString() });
    await getDb()
      .update(mailings)
      .set({ scheduledAt: new Date(Date.now() - 1000) })
      .where(eq(mailings.id, draft.id));
    await getDb().update(users).set({ role: "member" }).where(eq(users.id, manager.id));
    await runTask("mailings.start-due", {});
    const failed = await getMailing(contextFor(await createUser({ role: "admin" })), draft.id);
    expect(failed).toMatchObject({
      status: "failed",
      lastError: expect.stringContaining("can no longer send"),
    });
    expect(
      await getDb().select().from(notifications).where(eq(notifications.userId, manager.id)),
    ).toMatchObject([{ type: "mailing_failed", entityId: draft.id }]);
    expect(await getDb().select().from(mailingRecipients)).toEqual([]);
  });

  it("only renders organization merge fields when the sender can read the organization", async () => {
    const sender = await createUser();
    const owner = await createUser();
    const ctx = contextFor(sender);
    const contact = await insertContact({ email: uniqueAddress("private-org"), ownerId: sender.id });
    const [organization] = await getDb()
      .insert(organizations)
      .values({ name: "Private organization", ownerId: owner.id })
      .returning();
    await getDb()
      .insert(contactOrganizations)
      .values({ contactId: contact.id, organizationId: organization!.id, isPrimary: true });

    const input = {
      contactId: contact.id,
      subject: "News {{organization.name}}",
      bodyHtml: "<p>Hello</p>",
    };
    const audience = { kind: "contacts" as const, contactIds: [contact.id] };
    expect((await previewMailing(ctx, input)).subject).toBe("News");
    expect(await resolveRecipients(ctx.db, ctx, audience)).toMatchObject([{ organizationName: null }]);

    await getDb().insert(objectGrants).values({
      entityType: "organization",
      entityId: organization!.id,
      principalType: "user",
      principalId: sender.id,
      level: "read",
    });
    expect((await previewMailing(ctx, input)).subject).toBe("News Private organization");
    expect(await resolveRecipients(ctx.db, ctx, audience)).toMatchObject([
      { organizationName: "Private organization" },
    ]);
  });

  it("previews as a contact and sends a test copy to the signed-in person", async () => {
    const address = uniqueAddress("tester");
    const member = await createUser({ name: "Tess Tester", email: address });
    const contact = await insertContact({ firstName: "Ada", lastName: "Example", ownerId: member.id });
    const ctx = contextFor(member);
    const preview = await previewMailing(ctx, {
      subject: "Hi {{contact.firstName}}",
      bodyHtml: body,
      contactId: contact.id,
    });
    expect(preview).toMatchObject({ subject: "Hi Ada", sample: false, unknownFields: [] });
    expect(preview.html).toContain("Hello Ada");
    expect(preview.html).toContain("/public/unsubscribe?token=test");
    const sample = await previewMailing(ctx, {
      subject: "{{nope.field}}",
      bodyHtml: "<p>x {{unsubscribe.url}}</p>",
    });
    expect(sample).toMatchObject({ sample: true, unknownFields: ["nope.field"] });
    expect(sample.html).not.toContain("<hr>");

    const draft = await createMailing(ctx, {
      name: "Test me",
      subject: "Hi {{contact.firstName}}",
      bodyHtml: body,
    });
    expect(await sendTest(ctx, draft.id, { contactId: contact.id })).toEqual({ ok: true, to: address });
    await runJobs(["email.send-outbound"]);
    const [message] = await mailTo(address);
    expect(message!.Subject).toBe("[Test] Hi Ada");
    const full = await mailpitMessage(message!.ID);
    expect(full.headers["X-Mailing-Test"]).toEqual(["true"]);
    expect(full.HTML).toContain("token=test");

    const { token } = await createApiKey({ role: "manager" });
    expect((await request("POST", `/api/v1/mailings/${draft.id}/test`, { token, body: {} })).status).toBe(
      403,
    );
  });

  it("lists mailings and their recipients for the people who may see them", async () => {
    const admin = await createUser({ role: "admin" });
    const member = await createUser();
    const mine = await insertContact({ firstName: "Mine", email: uniqueAddress("mine"), ownerId: member.id });
    const other = await insertContact({ firstName: "Other", email: uniqueAddress("other") });
    const draft = await createMailing(contextFor(admin), {
      name: "Everyone",
      subject: "Hi",
      bodyHtml: body,
      audience: { kind: "contacts", contactIds: [mine.id, other.id] },
    });
    await sendMailing(contextFor(admin), draft.id, {});
    await createMailing(contextFor(admin), { name: "Draft only" });

    expect(
      (await listMailings(contextFor(admin), { ...page, status: "sending" })).items.map((item) => item.name),
    ).toEqual(["Everyone"]);
    expect((await listMailings(contextFor(admin), { ...page, q: "draft" })).total).toBe(1);
    expect((await listMailings(contextFor(member), page)).total).toBe(0);

    await getDb().insert(objectGrants).values({
      entityType: "mailing",
      entityId: draft.id,
      principalType: "user",
      principalId: member.id,
      level: "read",
    });
    const visible = await listRecipients(contextFor(member), draft.id, page);
    expect(visible.items.map((item) => item.name)).toEqual(["Mine Moreno"]);
    const all = await listRecipients(contextFor(admin), draft.id, { ...page, status: "pending" });
    expect(all.total).toBe(2);
    expect((await listRecipients(contextFor(admin), draft.id, { ...page, q: "other" })).items).toHaveLength(
      1,
    );
    await expect(cancelMailing(contextFor(member), draft.id)).rejects.toMatchObject({ status: 403 });
  });

  it("serves the REST API with the right scopes", async () => {
    const { token } = await createApiKey({ role: "manager", scopes: ["mailings:read"] });
    expect((await request("POST", "/api/v1/mailings", { token, body: { name: "x" } })).status).toBe(403);
    const { token: writer, principal } = await createApiKey({
      role: "manager",
      scopes: ["mailings:read", "mailings:write", "contacts:read", "segments:read"],
    });
    const contact = await insertContact({ firstName: "Key", email: uniqueAddress("key") });
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: contact.id,
      principalType: "api_key",
      principalId: principal.id,
      level: "read",
    });
    const [segment] = await getDb().insert(segments).values({ name: "Static", type: "static" }).returning();
    const created = await request("POST", "/api/v1/mailings", {
      token: writer,
      body: {
        name: "By key",
        subject: "Hi",
        bodyHtml: body,
        audience: { kind: "contacts", contactIds: [contact.id] },
      },
    });
    expect(created.status).toBe(200);
    const id = created.body.id as string;
    const preview = await request("POST", `/api/v1/mailings/${id}/audience-preview`, {
      token: writer,
      body: {},
    });
    expect(preview.body).toMatchObject({ recipients: 1 });
    const badSegment = await request("PATCH", `/api/v1/mailings/${id}`, {
      token: writer,
      body: { audience: { kind: "segment", segmentId: segment!.id } },
    });
    expect(badSegment.status).toBe(422);
    const sent = await request("POST", `/api/v1/mailings/${id}/send`, { token: writer, body: {} });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: "sending", sentBy: { id: principal.id } });
    const recipients = await request("GET", `/api/v1/mailings/${id}/recipients?status=pending`, {
      token: writer,
    });
    expect(recipients.body.total).toBe(1);
    const spec = await request("GET", "/api/v1/openapi.json");
    expect(Object.keys(spec.body.paths)).toEqual(
      expect.arrayContaining([
        "/mailings/{id}/send",
        "/segments/{id}/members",
        "/mailings/{id}/retry-failed",
      ]),
    );
  });
});
