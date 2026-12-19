import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FilterState } from "@crm/shared/filters";
import { getDb } from "../../db/client";
import {
  contactOrganizations,
  customFieldDefinitions,
  mailings,
  objectGrants,
  organizations,
  segments,
} from "../../db/schema";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  runTask,
} from "../../test/helpers";
import { insertContact } from "../../email/test-support";
import { segmentEmails } from "../events/segment";
import { resolveRecipients } from "../mailings/audience";
import {
  addSegmentMembers,
  contactSegments,
  createSegment,
  deleteSegment,
  getSegment,
  listMembers,
  listSegments,
  previewSegment,
  removeSegmentMembers,
  segmentUsage,
  snapshotSegment,
  updateSegment,
} from "./service";

const page = { page: 1, pageSize: 50 };

const rule = (field: string, operator: string, value?: unknown): FilterState =>
  ({
    connector: "and",
    groups: [{ connector: "and", rules: [{ field, operator, ...(value === undefined ? {} : { value }) }] }],
  }) as FilterState;

const memberNames = async (principal: Parameters<typeof contextFor>[0], id: string) =>
  (await listMembers(contextFor(principal), id, page)).items.map((member) => member.name);

describe("segments", () => {
  beforeEach(resetDatabase);

  it.each(["static", "dynamic"] as const)(
    "respects contact access across all uses of a %s segment",
    async (type) => {
      const manager = await createUser({ role: "manager" });
      const ctx = contextFor(manager);
      const admin = contextFor(await createUser({ role: "admin" }));
      const visible = await insertContact({
        ownerId: manager.id,
        email: "visible@example.org",
        addressCity: "Garden",
      });
      const noEmail = await insertContact({ ownerId: manager.id, email: null, addressCity: "Garden" });
      const hidden = await insertContact({ email: "hidden@example.org", addressCity: "Garden" });
      const segment = await createSegment(admin, {
        name: "Members",
        ...(type === "static"
          ? { type, contactIds: [visible.id, noEmail.id, hidden.id] }
          : { type, filters: rule("addressCity", "equals", "Garden") }),
      });
      await getDb().insert(objectGrants).values({
        entityType: "segment",
        entityId: segment.id,
        principalType: "user",
        principalId: manager.id,
        level: "read",
      });

      const ids = async (viewer: typeof ctx, id: string) =>
        (await listMembers(viewer, id, page)).items.map((member) => member.id).sort();
      const readable = [visible.id, noEmail.id].sort();
      expect(await ids(ctx, segment.id)).toEqual(readable);
      const copy = await snapshotSegment(ctx, segment.id, {});
      // Read the copy as admin so a second visibility filter cannot hide a leaked member.
      expect(await ids(admin, copy.id)).toEqual(readable);
      const recipients = await resolveRecipients(ctx.db, ctx, { kind: "segment", segmentId: segment.id });
      expect(recipients.map((recipient) => recipient.email)).toEqual([visible.email]);
      expect(await segmentEmails(ctx, segment.id)).toEqual([visible.email]);
    },
  );

  it("shows a contact's current memberships only where both records are readable", async () => {
    const member = await createUser();
    const ctx = contextFor(member);
    const admin = contextFor(await createUser({ role: "admin" }));
    const contact = await insertContact({ ownerId: member.id, addressCity: "Springfield" });
    const hidden = await insertContact();
    const contactIds = [contact.id, hidden.id];
    const shared = await createSegment(admin, { name: "Volunteers", type: "static", contactIds });
    await getDb().insert(objectGrants).values({
      entityType: "segment",
      entityId: shared.id,
      principalType: "user",
      principalId: member.id,
      level: "read",
    });
    await createSegment(admin, { name: "Private", type: "static", contactIds });
    await createSegment(ctx, { name: "Empty", type: "static" });
    const removed = await createSegment(ctx, { name: "Old", type: "static", contactIds });
    await deleteSegment(ctx, removed.id);
    const local = await createSegment(ctx, {
      name: "Local",
      type: "dynamic",
      filters: rule("addressCity", "equals", "springfield"),
    });
    const volunteers = { id: shared.id, name: shared.name, type: "static", access: "read" };
    expect(await contactSegments(ctx, contact.id)).toEqual({
      items: [{ id: local.id, name: local.name, type: "dynamic", access: "manage" }, volunteers],
      incomplete: false,
    });
    const writable = await listSegments(ctx, { ...page, type: "static", minAccess: "write" });
    expect(writable.total).toBe(1);
    expect(writable.items[0]?.name).toBe("Empty");
    await expect(contactSegments(ctx, hidden.id)).rejects.toMatchObject({ status: 404 });
    await updateSegment(ctx, local.id, { filters: rule("addressCity", "equals", "Elsewhere") });
    expect(await contactSegments(ctx, contact.id)).toEqual({ items: [volunteers], incomplete: false });
    await removeSegmentMembers(admin, shared.id, { contactIds });
    expect((await contactSegments(ctx, contact.id)).items).toEqual([]);
  });

  it("checks all batches of dynamic memberships using the caller's access to linked records", async () => {
    const member = await createUser();
    const contact = await insertContact({ ownerId: member.id });
    const db = getDb();
    const [organization] = await db.insert(organizations).values({ name: "Garden club" }).returning();
    await db.insert(contactOrganizations).values({ contactId: contact.id, organizationId: organization!.id });
    await db.insert(segments).values(
      Array.from({ length: 25 }, (_, index) => ({
        name: `Group ${index}`,
        type: "dynamic" as const,
        ownerId: member.id,
        filters:
          index % 2 === 0
            ? rule("organizationId", "is_not_empty")
            : { connector: "and" as const, groups: [] },
      })),
    );
    const mine = await contactSegments(contextFor(member), contact.id);
    expect(mine.items).toHaveLength(12);
    expect(mine.incomplete).toBe(false);
    const admin = contextFor(await createUser({ role: "admin" }));
    expect((await contactSegments(admin, contact.id)).items).toHaveLength(25);
  });

  it("requires both read scopes for membership lookups in either direction", async () => {
    const contact = await insertContact({ email: "reader@example.org" });
    const segment = await createSegment(contextFor(await createUser({ role: "admin" })), {
      name: "Readers",
      type: "static",
      contactIds: [contact.id],
    });
    const memberships = `/api/v1/contacts/${contact.id}/segments`;
    const members = `/api/v1/segments/${segment.id}/members`;
    for (const scope of ["contacts:read", "segments:read"] as const) {
      const { token } = await createApiKey({ role: "admin", scopes: [scope] });
      expect((await request("GET", memberships, { token })).status).toBe(403);
      expect((await request("GET", members, { token })).status).toBe(403);
    }
    const { token } = await createApiKey({ role: "admin", scopes: ["contacts:read", "segments:read"] });
    expect((await request("GET", memberships, { token })).body).toMatchObject({
      items: [{ id: segment.id, name: "Readers" }],
      incomplete: false,
    });
    expect((await request("GET", members, { token })).body.items).toMatchObject([
      { id: contact.id, email: contact.email },
    ]);
  });

  it("keeps static members, limited to contacts the principal can read", async () => {
    const owner = await createUser();
    const other = await createUser();
    const mine = await insertContact({ firstName: "Ada", lastName: "Alpha", ownerId: owner.id });
    const alsoMine = await insertContact({ firstName: "Bea", lastName: "Beta", ownerId: owner.id });
    const theirs = await insertContact({ firstName: "Cy", lastName: "Gamma", ownerId: other.id });
    const ctx = contextFor(owner);

    const segment = await createSegment(ctx, { name: "Volunteers", type: "static", contactIds: [mine.id] });
    expect(segment).toMatchObject({ type: "static", filters: null, memberCount: 1, access: "manage" });

    const added = await addSegmentMembers(ctx, segment.id, { contactIds: [mine.id, alsoMine.id, theirs.id] });
    expect(added).toEqual({ changed: 1, skipped: [theirs.id], memberCount: 2 });
    expect(await memberNames(owner, segment.id)).toEqual(["Ada Alpha", "Bea Beta"]);

    // Someone who can read the segment but not every member sees only their own contacts.
    await getDb().insert(objectGrants).values({
      entityType: "segment",
      entityId: segment.id,
      principalType: "user",
      principalId: other.id,
      level: "write",
    });
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: alsoMine.id,
      principalType: "user",
      principalId: other.id,
      level: "read",
    });
    expect(await memberNames(other, segment.id)).toEqual(["Bea Beta"]);
    const removed = await removeSegmentMembers(contextFor(other), segment.id, { contactIds: [mine.id] });
    expect(removed).toMatchObject({ changed: 0, skipped: [mine.id] });

    const searched = await listMembers(ctx, segment.id, { ...page, q: "bea" });
    expect(searched.items.map((member) => member.name)).toEqual(["Bea Beta"]);

    expect(await removeSegmentMembers(ctx, segment.id, { contactIds: [alsoMine.id] })).toMatchObject({
      changed: 1,
      memberCount: 1,
    });
    expect((await getSegment(ctx, segment.id)).memberCount).toBe(1);
  });

  it("evaluates dynamic segments live and previews filters", async () => {
    const admin = await createUser({ role: "admin" });
    const member = await createUser();
    await insertContact({
      firstName: "Ada",
      lastName: "North",
      addressCity: "Springfield",
      ownerId: member.id,
    });
    await insertContact({ firstName: "Bob", lastName: "South", addressCity: "Shelbyville" });
    const ctx = contextFor(member);
    const filters = rule("addressCity", "equals", "springfield");

    expect(await previewSegment(ctx, { filters })).toMatchObject({
      count: 1,
      sample: [{ name: "Ada North" }],
    });
    const segment = await createSegment(ctx, { name: "Springfield", type: "dynamic", filters });
    expect(segment.memberCount).toBe(1);
    expect(await memberNames(member, segment.id)).toEqual(["Ada North"]);

    await insertContact({ firstName: "Cleo", lastName: "Town", addressCity: "Springfield" });
    // The admin reads every contact; the member only her own.
    expect(await memberNames(admin, segment.id)).toEqual(["Ada North", "Cleo Town"]);
    expect(await memberNames(member, segment.id)).toEqual(["Ada North"]);

    const changed = await updateSegment(ctx, segment.id, {
      filters: rule("addressCity", "equals", "shelbyville"),
    });
    // Only Bob matches, whom the member can't read.
    expect(changed.memberCount).toBe(0);
    expect((await getSegment(contextFor(admin), segment.id)).memberCount).toBe(1);
    expect(await memberNames(admin, segment.id)).toEqual(["Bob South"]);

    await expect(addSegmentMembers(ctx, segment.id, { contactIds: [] as string[] })).rejects.toBeTruthy();
    await expect(
      addSegmentMembers(ctx, segment.id, { contactIds: ["00000000-0000-4000-8000-000000000001"] }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      createSegment(ctx, { name: "Broken", type: "dynamic", filters: rule("nope", "equals", "x") }),
    ).rejects.toMatchObject({ status: 422, fields: { filters: [expect.stringContaining("nope")] } });
    await expect(createSegment(ctx, { name: "No filter", type: "dynamic" })).rejects.toMatchObject({
      status: 422,
    });
  });

  it("reports a stored filter that no longer fits instead of failing", async () => {
    const admin = await createUser({ role: "admin" });
    await getDb()
      .insert(customFieldDefinitions)
      .values({
        entityType: "contact",
        key: "level",
        label: "Level",
        type: "number",
      } as typeof customFieldDefinitions.$inferInsert);
    await insertContact({ firstName: "Ada", customFields: { level: 7 } });
    const ctx = contextFor(admin);
    const segment = await createSegment(ctx, {
      name: "High",
      type: "dynamic",
      filters: rule("custom.level", "gt", 5),
    });
    expect(segment.memberCount).toBe(1);

    // The field becomes a text field: "greater than" no longer applies.
    await getDb()
      .update(customFieldDefinitions)
      .set({ type: "text" } as Partial<typeof customFieldDefinitions.$inferInsert>)
      .where(eq(customFieldDefinitions.key, "level"));
    const detail = await getSegment(ctx, segment.id);
    expect(detail.filterProblem).toMatch(/can't be used/);
    await expect(listMembers(ctx, segment.id, page)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("This segment's filter can't be used"),
    });
    const http = await request("GET", `/api/v1/segments/${segment.id}/members`, {
      token: (await createApiKey({ role: "admin" })).token,
    });
    expect(http.status).toBe(422);
    // The hourly recount skips it and keeps the last count.
    await runTask("segments.refresh-counts", {});
    expect((await getSegment(ctx, segment.id)).memberCount).toBe(1);
  });

  it("saves a filter the database refuses without a count", async () => {
    const admin = await createUser({ role: "admin" });
    const segment = await createSegment(contextFor(admin), {
      name: "Impossible day",
      type: "dynamic",
      filters: rule("createdAt", "gt", "2026-02-30T00:00:00Z"),
    });
    const [row] = await getDb().select().from(segments).where(eq(segments.id, segment.id));
    expect(row).toMatchObject({ name: "Impossible day", countedAt: null });
  });

  it("follows the sharing rule and the roles", async () => {
    const team = await createTeam("Outreach");
    const owner = await createUser({ teams: [{ id: team.id }] });
    const teammate = await createUser({ teams: [{ id: team.id }] });
    const outsider = await createUser();
    const viewer = await createUser({ role: "viewer", teams: [{ id: team.id }] });
    const segment = await createSegment(contextFor(owner), {
      name: "Team list",
      type: "static",
      teamId: team.id,
    });

    expect((await getSegment(contextFor(teammate), segment.id)).access).toBe("write");
    expect((await listSegments(contextFor(teammate), page)).total).toBe(1);
    await expect(getSegment(contextFor(outsider), segment.id)).rejects.toMatchObject({ status: 404 });
    expect((await listSegments(contextFor(outsider), page)).total).toBe(0);
    await expect(deleteSegment(contextFor(teammate), segment.id)).rejects.toMatchObject({ status: 403 });
    await expect(createSegment(contextFor(viewer), { name: "Mine", type: "static" })).rejects.toMatchObject({
      status: 403,
    });
    await expect(updateSegment(contextFor(viewer), segment.id, { name: "Renamed" })).rejects.toMatchObject({
      status: 403,
    });

    const { token } = await createApiKey({ scopes: ["segments:read"] });
    expect(
      (await request("POST", "/api/v1/segments", { token, body: { name: "X", type: "static" } })).status,
    ).toBe(403);
    const { token: writer } = await createApiKey({
      scopes: ["segments:read", "segments:write", "contacts:read"],
    });
    const created = await request("POST", "/api/v1/segments", {
      token: writer,
      body: { name: "By key", type: "static" },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ owner: null, access: "manage" });
    const listed = await request("GET", "/api/v1/segments?q=key", { token: writer });
    expect(listed.body.items.map((item: { name: string }) => item.name)).toEqual(["By key"]);
  });

  it("counts only the contacts a person can read, wherever a number is returned", async () => {
    const member = await createUser();
    const ctx = contextFor(member);
    const admin = contextFor(await createUser({ role: "admin" }));
    const mine = await insertContact({ email: "mine@example.org", ownerId: member.id });
    const hidden = await insertContact({ email: "secret@example.org" });

    // Changing the conditions must not tell whether a hidden contact matches.
    const guess = (start: string) => rule("email", "starts_with", start);
    const dynamic = await createSegment(ctx, { name: "Guess", type: "dynamic", filters: guess("s") });
    expect(dynamic.memberCount).toBe(0);
    expect((await updateSegment(ctx, dynamic.id, { filters: guess("se") })).memberCount).toBe(0);
    expect((await updateSegment(ctx, dynamic.id, { name: "Renamed" })).memberCount).toBe(0);
    expect((await updateSegment(ctx, dynamic.id, { filters: guess("m") })).memberCount).toBe(1);
    await updateSegment(ctx, dynamic.id, { filters: rule("email", "contains", "@example.org") });

    const shared = await createSegment(admin, { name: "Shared", type: "static", contactIds: [hidden.id] });
    await getDb().insert(objectGrants).values({
      entityType: "segment",
      entityId: shared.id,
      principalType: "user",
      principalId: member.id,
      level: "write",
    });
    const change = { contactIds: [mine.id] };
    expect(await addSegmentMembers(ctx, shared.id, change)).toMatchObject({ changed: 1, memberCount: 1 });
    expect((await getSegment(ctx, shared.id)).memberCount).toBe(1);
    expect((await snapshotSegment(ctx, shared.id, { name: "Copy" })).memberCount).toBe(1);
    const counts = async (principal: Parameters<typeof contextFor>[0]) =>
      (await listSegments(contextFor(principal), page)).items.map((item) => [item.name, item.memberCount]);
    expect(await counts(member)).toEqual([
      ["Copy", 1],
      ["Renamed", 1],
      ["Shared", 1],
    ]);
    expect(await counts(admin.principal)).toEqual([
      ["Copy", 1],
      ["Renamed", 2],
      ["Shared", 2],
    ]);
    expect(await removeSegmentMembers(ctx, shared.id, change)).toMatchObject({ changed: 1, memberCount: 0 });
    // The stored total stays the one of all contacts.
    const [stored] = await getDb().select().from(segments).where(eq(segments.id, shared.id));
    expect(stored!.memberCount).toBe(1);
    expect((await getSegment(admin, shared.id)).memberCount).toBe(1);

    // A key that may not see contacts learns no number, whatever its role.
    const key = await createApiKey({ role: "admin", scopes: ["segments:read", "segments:write"] });
    const listed = await request("GET", "/api/v1/segments", { token: key.token });
    expect(listed.body.items.map((item: { memberCount: number }) => item.memberCount)).toEqual([0, 0, 0]);
    const created = await request("POST", "/api/v1/segments", {
      token: key.token,
      body: { name: "By key", type: "dynamic", filters: guess("s") },
    });
    expect(created.body.memberCount).toBe(0);
  });

  it("lists a segment whose conditions no longer work without a number of its own", async () => {
    const member = await createUser();
    const field = { entityType: "contact", key: "level", label: "Level", type: "number" };
    await getDb()
      .insert(customFieldDefinitions)
      .values(field as typeof customFieldDefinitions.$inferInsert);
    const contact = await insertContact({ customFields: { level: 7 }, ownerId: member.id });
    const ctx = contextFor(member);
    await createSegment(ctx, { name: "High", type: "dynamic", filters: rule("custom.level", "gt", 5) });
    await createSegment(ctx, { name: "Low", type: "dynamic", filters: rule("firstName", "equals", "Ada") });
    await getDb()
      .update(customFieldDefinitions)
      .set({ type: "text" } as Partial<typeof customFieldDefinitions.$inferInsert>);
    expect((await listSegments(ctx, page)).items).toMatchObject([
      { name: "High", memberCount: 0, countedAt: null },
      { name: "Low", memberCount: 1, countedAt: expect.any(String) },
    ]);
    expect(await contactSegments(ctx, contact.id)).toMatchObject({
      items: [{ name: "Low" }],
      incomplete: true,
    });
  });

  it("snapshots a dynamic segment into a static one", async () => {
    const admin = await createUser({ role: "admin" });
    await insertContact({ firstName: "Ada", tags: ["donor"] });
    await insertContact({ firstName: "Bob", tags: ["donor"] });
    await insertContact({ firstName: "Cy" });
    const ctx = contextFor(admin);
    const dynamic = await createSegment(ctx, {
      name: "Donors",
      type: "dynamic",
      filters: rule("tags", "in", ["donor"]),
    });
    const snapshot = await snapshotSegment(ctx, dynamic.id, {});
    expect(snapshot).toMatchObject({
      type: "static",
      memberCount: 2,
      name: expect.stringMatching(/^Donors \(\d{4}-\d{2}-\d{2}\)$/),
    });
    await insertContact({ firstName: "Dee", tags: ["donor"] });
    expect(await memberNames(admin, snapshot.id)).toEqual(["Ada Moreno", "Bob Moreno"]);
    expect((await listMembers(ctx, dynamic.id, page)).total).toBe(3);
  });

  it("files a snapshot under the source's team only for its members", async () => {
    const team = await createTeam();
    const lead = await createUser({ teams: [{ id: team.id, role: "lead" }] });
    const outsider = await createUser();
    const source = await createSegment(contextFor(lead), {
      name: "Team list",
      type: "static",
      teamId: team.id,
    });
    await getDb().insert(objectGrants).values({
      entityType: "segment",
      entityId: source.id,
      principalType: "user",
      principalId: outsider.id,
      level: "read",
    });
    expect((await snapshotSegment(contextFor(lead), source.id, {})).team).toMatchObject({ id: team.id });
    expect((await snapshotSegment(contextFor(outsider), source.id, {})).team).toBeNull();
  });

  it("refreshes counts hourly and shows and protects usage", async () => {
    const admin = await createUser({ role: "admin" });
    const member = await createUser();
    await insertContact({ firstName: "Ada", tags: ["donor"] });
    const ctx = contextFor(admin);
    const segment = await createSegment(ctx, {
      name: "Donors",
      type: "dynamic",
      filters: rule("tags", "in", ["donor"]),
    });
    await insertContact({ firstName: "Bob", tags: ["donor"] });
    expect((await getSegment(ctx, segment.id)).memberCount).toBe(1);
    await runTask("segments.refresh-counts", {});
    expect((await getSegment(ctx, segment.id)).memberCount).toBe(2);

    const audience = { kind: "segment" as const, segmentId: segment.id };
    await getDb()
      .insert(mailings)
      .values([
        { name: "Draft", subject: "Hi", bodyHtml: "<p>Hi</p>", audience, ownerId: admin.id },
        {
          name: "Hidden",
          subject: "Hi",
          bodyHtml: "<p>Hi</p>",
          audience,
          ownerId: admin.id,
          status: "scheduled",
        },
      ]);
    await getDb().insert(objectGrants).values({
      entityType: "segment",
      entityId: segment.id,
      principalType: "user",
      principalId: member.id,
      level: "manage",
    });
    const usage = await segmentUsage(contextFor(member), segment.id);
    expect(usage).toMatchObject({ mailings: [], hidden: 2 });
    expect((await segmentUsage(ctx, segment.id)).mailings.map((mailing) => mailing.name).sort()).toEqual([
      "Draft",
      "Hidden",
    ]);
    // The names of mailings need their own scope.
    for (const [scopes, names] of [
      [["segments:read"], []],
      [
        ["segments:read", "mailings:read"],
        ["Draft", "Hidden"],
      ],
    ] as const) {
      const { token } = await createApiKey({ role: "admin", scopes: [...scopes] });
      const { body } = await request("GET", `/api/v1/segments/${segment.id}/usage`, { token });
      expect(body.mailings.map((mailing: { name: string }) => mailing.name).sort()).toEqual(names);
      expect(body.hidden).toBe(2 - names.length);
    }
    await expect(deleteSegment(ctx, segment.id)).rejects.toMatchObject({ status: 409 });
    await getDb().update(mailings).set({ status: "draft" }).where(eq(mailings.name, "Hidden"));
    await deleteSegment(ctx, segment.id);
    const [row] = await getDb().select().from(segments).where(eq(segments.id, segment.id));
    expect(row!.deletedAt).not.toBeNull();
  });
});
