import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  fieldPermissions,
  notifications,
  organizations,
  tags,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

async function subscribe() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

async function topics() {
  const rows = await getDb().select({ topic: webhookDeliveries.topic }).from(webhookDeliveries);
  return rows.map((row) => row.topic);
}

describe("contacts API", () => {
  beforeEach(resetDatabase);

  it("creates, reads, changes and deletes a contact with audit, timeline and webhooks", async () => {
    await subscribe();
    const { user, cookie } = await session({ name: "Mia Member" });
    const created = await request("POST", "/api/v1/contacts", {
      cookie,
      body: {
        firstName: "  Ada ",
        lastName: "Moreno",
        email: "Ada@Example.org",
        additionalEmails: ["ada@example.org", "ADA.L@example.org"],
        tags: ["Donor", "donor", "VIP"],
      },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: "Ada Moreno",
      firstName: "Ada",
      email: "ada@example.org",
      additionalEmails: ["ada.l@example.org"],
      tags: ["Donor", "VIP"],
      owner: { id: user.id, label: "Mia Member" },
      access: "manage",
      version: 1,
      createdBy: { kind: "user", id: user.id, label: "Mia Member" },
    });
    const id = created.body.id as string;
    const tagRows = await getDb().select({ name: tags.name }).from(tags);
    expect(tagRows.map((row) => row.name).sort()).toEqual(["Donor", "VIP"]);

    const read = await request("GET", `/api/v1/contacts/${id}`, { cookie });
    expect(read.body.email).toBe("ada@example.org");

    const changed = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie,
      body: { version: 1, jobTitle: "Mathematician", tags: ["vip"] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ version: 2, jobTitle: "Mathematician", tags: ["VIP"] });

    const stale = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie,
      body: { version: 1, jobTitle: "X" },
    });
    expect(stale.status).toBe(409);

    const unchanged = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie,
      body: { version: 2, jobTitle: "Mathematician" },
    });
    expect(unchanged.body.version).toBe(2);

    const deleted = await request("DELETE", `/api/v1/contacts/${id}`, { cookie });
    expect(deleted.status).toBe(200);
    expect((await request("GET", `/api/v1/contacts/${id}`, { cookie })).status).toBe(404);

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((entry) => entry.action).sort()).toEqual(["create", "delete", "update"]);
    const update = audits.find((entry) => entry.action === "update")!;
    expect(update.changes).toMatchObject({
      jobTitle: [null, "Mathematician"],
      tags: [["Donor", "VIP"], ["VIP"]],
    });
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, id));
    expect(timeline.map((entry) => entry.title)).toEqual(["Contact created"]);
    expect(await topics()).toEqual(["contact.created", "contact.updated", "contact.deleted"]);
  });

  it("validates names, emails, owners and custom fields", async () => {
    const { cookie } = await session();
    await getDb()
      .insert(customFieldDefinitions)
      .values([
        {
          entityType: "contact",
          key: "region",
          label: "Region",
          type: "select",
          isRequired: true,
          options: [
            { value: "north", label: "North", color: "gray", archived: false },
            { value: "south", label: "South", color: "gray", archived: true },
          ],
        },
        { entityType: "contact", key: "old", label: "Old", type: "text", isArchived: true },
      ]);
    const post = (body: unknown) => request("POST", "/api/v1/contacts", { cookie, body });

    const noName = await post({ email: "x@example.org", customFields: { region: "north" } });
    expect(noName.status).toBe(422);
    expect(noName.body.error.fields.firstName).toBeDefined();

    const missingRequired = await post({ firstName: "A" });
    expect(missingRequired.status).toBe(422);
    expect(missingRequired.body.error.fields["customFields.region"]).toEqual(["Region is required"]);

    const archivedOption = await post({ firstName: "A", customFields: { region: "south" } });
    expect(archivedOption.body.error.fields["customFields.region"]).toEqual(["South is archived"]);

    const unknownField = await post({ firstName: "A", customFields: { region: "north", nope: 1 } });
    expect(unknownField.body.error.fields["customFields.nope"]).toEqual(["Unknown field"]);

    const archivedField = await post({ firstName: "A", customFields: { region: "north", old: "x" } });
    expect(archivedField.body.error.fields["customFields.old"]).toEqual(["Old is archived"]);

    const badOwner = await post({
      firstName: "A",
      ownerId: "00000000-0000-4000-8000-000000000000",
      customFields: { region: "north" },
    });
    expect(badOwner.body.error.fields.ownerId).toEqual(["Choose an active user"]);

    const first = await post({ firstName: "A", email: "a@example.org", customFields: { region: "north" } });
    expect(first.status).toBe(200);
    const duplicate = await post({
      firstName: "B",
      email: "A@example.org",
      customFields: { region: "north" },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.fields.email).toEqual(["Another contact uses a@example.org"]);
    const asAdditional = await post({
      firstName: "B",
      additionalEmails: ["a@example.org"],
      customFields: { region: "north" },
    });
    expect(asAdditional.status).toBe(409);
    expect(asAdditional.body.error.fields.additionalEmails).toBeDefined();

    // Archived options a record holds may be kept, but required fields stay required on change.
    await getDb()
      .update(contacts)
      .set({ customFields: { region: "south" } })
      .where(eq(contacts.id, first.body.id));
    const keep = await request("PATCH", `/api/v1/contacts/${first.body.id}`, {
      cookie,
      body: { customFields: { region: "south" }, jobTitle: "Lead" },
    });
    expect(keep.status).toBe(200);
    const clear = await request("PATCH", `/api/v1/contacts/${first.body.id}`, {
      cookie,
      body: { customFields: { region: null } },
    });
    expect(clear.status).toBe(422);
  });

  it("clears custom values and restores deleted contacts unless their address is taken", async () => {
    const { cookie } = await session({ role: "admin" });
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "nick", label: "Nick", type: "text" });
    const created = await request("POST", "/api/v1/contacts", {
      cookie,
      body: { firstName: "A", email: "a@example.org", customFields: { nick: "Al" } },
    });
    const id = created.body.id;
    const cleared = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie,
      body: { customFields: { nick: "" } },
    });
    expect(cleared.body.customFields).toEqual({});
    expect(cleared.body.version).toBe(2);

    await request("DELETE", `/api/v1/contacts/${id}`, { cookie });
    const asAdmin = await request("GET", `/api/v1/contacts/${id}`, { cookie });
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.deletedAt).toBeTruthy();
    const deletedList = await request("GET", "/api/v1/contacts?deleted=true", { cookie });
    expect(deletedList.body.items.map((item: { id: string }) => item.id)).toEqual([id]);

    const other = await request("POST", "/api/v1/contacts", {
      cookie,
      body: { firstName: "B", email: "a@example.org" },
    });
    expect(other.status).toBe(200);
    expect((await request("POST", `/api/v1/contacts/${id}/restore`, { cookie })).status).toBe(409);
    await request("DELETE", `/api/v1/contacts/${other.body.id}`, { cookie });
    const restored = await request("POST", `/api/v1/contacts/${id}/restore`, { cookie });
    expect(restored.status).toBe(200);
    expect(restored.body.deletedAt).toBeNull();
  });

  it("enforces record access, roles, field permissions and API key scopes", async () => {
    const team = await createTeam("Programs");
    const member = await session({ teams: [{ id: team.id }] });
    const lead = await session({ teams: [{ id: team.id, role: "lead" }] });
    const viewer = await session({ role: "viewer", teams: [{ id: team.id }] });
    const outsider = await session();
    const created = await request("POST", "/api/v1/contacts", {
      cookie: lead.cookie,
      body: { firstName: "Team", lastName: "Contact", teamId: team.id },
    });
    const id = created.body.id;

    expect((await request("GET", `/api/v1/contacts/${id}`, { cookie: outsider.cookie })).status).toBe(404);
    expect((await request("GET", `/api/v1/contacts/${id}`, { cookie: viewer.cookie })).body.access).toBe(
      "read",
    );
    const viewerEdit = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie: viewer.cookie,
      body: { jobTitle: "X" },
    });
    expect(viewerEdit.status).toBe(403);
    const viewerCreate = await request("POST", "/api/v1/contacts", {
      cookie: viewer.cookie,
      body: { firstName: "V" },
    });
    expect(viewerCreate.status).toBe(403);

    // Members of the team write; only managers of the record change owner/team or delete.
    expect(
      (
        await request("PATCH", `/api/v1/contacts/${id}`, {
          cookie: member.cookie,
          body: { jobTitle: "Lead" },
        })
      ).status,
    ).toBe(200);
    const memberOwner = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie: member.cookie,
      body: { ownerId: member.user.id },
    });
    expect(memberOwner.status).toBe(403);
    expect((await request("DELETE", `/api/v1/contacts/${id}`, { cookie: member.cookie })).status).toBe(403);

    // Field permissions: only managers may change the email.
    await getDb()
      .insert(fieldPermissions)
      .values({ entityType: "contact", fieldKey: "email", principalType: "role", principalId: "manager" });
    const restricted = await request("PATCH", `/api/v1/contacts/${id}`, {
      cookie: member.cookie,
      body: { email: "t@example.org" },
    });
    expect(restricted.status).toBe(403);
    expect(restricted.body.error.message).toBe("You can't change the field email");
    const catalog = await request("GET", "/api/v1/metadata/contact/fields", { cookie: member.cookie });
    const field = (key: string) =>
      catalog.body.fields.find((candidate: { key: string }) => candidate.key === key);
    expect(field("email").writable).toBe(false);
    expect(field("phone").writable).toBe(true);
    expect(field("createdAt").writable).toBe(false);
    const viewerCatalog = await request("GET", "/api/v1/metadata/contact/fields", { cookie: viewer.cookie });
    expect(viewerCatalog.body.fields.every((entry: { writable: boolean }) => !entry.writable)).toBe(true);

    // API keys need the scope as well as access.
    const reader = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", `/api/v1/contacts/${id}`, { token: reader.token })).status).toBe(200);
    const denied = await request("PATCH", `/api/v1/contacts/${id}`, {
      token: reader.token,
      body: { jobTitle: "X" },
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toBe("This API key lacks the contacts:write scope");
    const noScope = await createApiKey({ role: "admin", scopes: ["deals:read"] });
    expect((await request("GET", "/api/v1/contacts", { token: noScope.token })).status).toBe(403);
    const writer = await createApiKey({ role: "member", scopes: ["contacts:read", "contacts:write"] });
    const byKey = await request("POST", "/api/v1/contacts", {
      token: writer.token,
      body: { firstName: "Key" },
    });
    expect(byKey.status).toBe(200);
    expect(byKey.body.owner).toBeNull();
    expect(byKey.body.createdBy.kind).toBe("api_key");
  });

  it("applies bulk actions to the contacts the principal may change", async () => {
    const { user, cookie } = await session();
    const own = await request("POST", "/api/v1/contacts", {
      cookie,
      body: { firstName: "Own", tags: ["A"] },
    });
    const [foreign] = await getDb().insert(contacts).values({ firstName: "Foreign" }).returning();
    const team = await createTeam();
    const added = await request("POST", "/api/v1/contacts/bulk", {
      cookie,
      body: { ids: [own.body.id, foreign!.id], action: { type: "add_tags", tags: ["b", "A"] } },
    });
    expect(added.body).toEqual({ updated: 1, skipped: [foreign!.id] });
    const after = await request("GET", `/api/v1/contacts/${own.body.id}`, { cookie });
    expect(after.body.tags).toEqual(["A", "b"]);
    const removed = await request("POST", "/api/v1/contacts/bulk", {
      cookie,
      body: { ids: [own.body.id], action: { type: "remove_tags", tags: ["a"] } },
    });
    expect(removed.body.updated).toBe(1);
    const teamSet = await request("POST", "/api/v1/contacts/bulk", {
      cookie,
      body: { ids: [own.body.id], action: { type: "set_team", teamId: team.id } },
    });
    expect(teamSet.body.updated).toBe(1);
    const final = await request("GET", `/api/v1/contacts/${own.body.id}`, { cookie });
    expect(final.body).toMatchObject({ tags: ["b"], team: { id: team.id }, owner: { id: user.id } });
    expect(await getDb().select().from(notifications)).toEqual([]);
    const colleague = await createUser({ name: "Cleo Colleague" });
    const ownerSet = await request("POST", "/api/v1/contacts/bulk", {
      cookie,
      body: { ids: [own.body.id], action: { type: "set_owner", ownerId: colleague.id } },
    });
    expect(ownerSet.body.updated).toBe(1);
    const [notification] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, colleague.id));
    expect(notification).toMatchObject({
      type: "owner_assigned",
      entityType: "contact",
      entityId: own.body.id,
      title: "Own",
    });
    const deleted = await request("POST", "/api/v1/contacts/bulk", {
      cookie: (await session({ role: "admin" })).cookie,
      body: { ids: [own.body.id], action: { type: "delete" } },
    });
    expect(deleted.body.updated).toBe(1);
    expect((await request("GET", `/api/v1/contacts/${own.body.id}`, { cookie })).status).toBe(404);
  });

  it("links organizations with one primary", async () => {
    const { user, cookie } = await session();
    const [orgA, orgB, hidden] = await getDb()
      .insert(organizations)
      .values([{ name: "Alpha", ownerId: user.id }, { name: "Beta", ownerId: user.id }, { name: "Hidden" }])
      .returning();
    const contact = await request("POST", "/api/v1/contacts", {
      cookie,
      body: { firstName: "Linked", organizations: [{ organizationId: orgA!.id, role: "Chair" }] },
    });
    expect(contact.body.organizations).toMatchObject([
      { organization: { label: "Alpha" }, isPrimary: true, role: "Chair" },
    ]);
    const id = contact.body.id;
    const second = await request("POST", `/api/v1/contacts/${id}/organizations`, {
      cookie,
      body: { organizationId: orgB!.id, isPrimary: true },
    });
    expect(
      second.body.organizations.map((link: { organization: { label: string }; isPrimary: boolean }) => [
        link.organization.label,
        link.isPrimary,
      ]),
    ).toEqual([
      ["Beta", true],
      ["Alpha", false],
    ]);
    expect(second.body.version).toBe(2);
    const again = await request("POST", `/api/v1/contacts/${id}/organizations`, {
      cookie,
      body: { organizationId: orgB!.id },
    });
    expect(again.status).toBe(409);
    const invisible = await request("POST", `/api/v1/contacts/${id}/organizations`, {
      cookie,
      body: { organizationId: hidden!.id },
    });
    expect(invisible.status).toBe(422);
    const badDates = await request(
      "PATCH",
      `/api/v1/contacts/${id}/organizations/${second.body.organizations[1].linkId}`,
      {
        cookie,
        body: { startDate: "2026-05-01", endDate: "2026-01-01" },
      },
    );
    expect(badDates.status).toBe(422);
    const primaryLink = second.body.organizations[0].linkId;
    const removed = await request("DELETE", `/api/v1/contacts/${id}/organizations/${primaryLink}`, {
      cookie,
    });
    expect(removed.body.organizations).toMatchObject([{ organization: { label: "Alpha" }, isPrimary: true }]);
    const links = await getDb()
      .select()
      .from(contactOrganizations)
      .where(eq(contactOrganizations.contactId, id));
    expect(links).toHaveLength(1);
  });

  it("exports the list as CSV with guarded headers and values, ISO dates and columns in order", async () => {
    const { cookie } = await session({ role: "admin", name: "Erin Admin" });
    await getDb()
      .insert(customFieldDefinitions)
      .values({
        entityType: "contact",
        key: "region",
        label: "＝Region",
        type: "select",
        options: [
          { value: "north", label: "North", color: "gray", archived: false },
          { value: "south", label: "South", color: "gray", archived: true },
        ],
      });
    await request("POST", "/api/v1/contacts", {
      cookie,
      body: {
        firstName: "Ann",
        email: "ann@example.org",
        birthday: "1990-04-02",
        tags: ["A", "B"],
        customFields: { region: "north" },
      },
    });
    const second = await request("POST", "/api/v1/contacts", { cookie, body: { firstName: "=Bob" } });
    await getDb()
      .update(contacts)
      .set({ customFields: { region: "south" } })
      .where(eq(contacts.id, second.body.id));
    const response = await request("POST", "/api/v1/contacts/export", {
      cookie,
      body: { columns: ["custom.region", "email", "birthday", "tags", "ownerId"], sort: "firstName" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="contacts-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const lines = (response.body as string).split("\r\n");
    expect(lines[0]).toBe("Name,'＝Region,Email,Birthday,Tags,Owner");
    expect(lines[1]).toBe("Ann,North,ann@example.org,1990-04-02,A; B,Erin Admin");
    expect(lines[2]).toBe("'=Bob,South (Archived),,,,Erin Admin");
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "export"), eq(auditLog.entityType, "contact")));
    expect(entry!.changes).toMatchObject({ rowCount: 2 });

    const viewer = await session({ role: "viewer" });
    expect(
      (await request("POST", "/api/v1/contacts/export", { cookie: viewer.cookie, body: {} })).status,
    ).toBe(403);
  });

  it("refuses exports above the row limit", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const rows = Array.from({ length: 10_001 }, (_, index) => ({ firstName: `P${index}`, ownerId: user.id }));
    for (let start = 0; start < rows.length; start += 2000) {
      await getDb()
        .insert(contacts)
        .values(rows.slice(start, start + 2000));
    }
    const response = await request("POST", "/api/v1/contacts/export", { cookie, body: {} });
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe(
      "This view has 10001 contacts; exports are limited to 10000. Narrow the search or filters first.",
    );
  });
});
