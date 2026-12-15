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
  objectGrants,
  organizations,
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

async function insertOrganization(values: Partial<typeof organizations.$inferInsert> & { name: string }) {
  const [row] = await getDb().insert(organizations).values(values).returning();
  return row!;
}

async function insertContact(values: Partial<typeof contacts.$inferInsert>) {
  const [row] = await getDb()
    .insert(contacts)
    .values({ firstName: "Pat", ...values })
    .returning();
  return row!;
}

const names = (body: { items: { values: { name: string } }[] }) => body.items.map((item) => item.values.name);

describe("organizations API", () => {
  beforeEach(resetDatabase);

  it("creates, reads, changes, deletes and restores an organization with audit, timeline and webhooks", async () => {
    await subscribe();
    const { user, cookie } = await session({ name: "Mia Member" });
    const created = await request("POST", "/api/v1/organizations", {
      cookie,
      body: {
        name: "  Riverside Garden Club ",
        legalName: "Riverside Garden Club e.V.",
        website: "riverside.example.org",
        email: "Info@Riverside.example.org",
        addressCity: "Springfield",
        tags: ["Partner", "partner"],
        description: "  ",
      },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: "Riverside Garden Club",
      legalName: "Riverside Garden Club e.V.",
      email: "info@riverside.example.org",
      description: null,
      tags: ["Partner"],
      parent: null,
      owner: { id: user.id, label: "Mia Member" },
      access: "manage",
      version: 1,
      createdBy: { kind: "user", id: user.id, label: "Mia Member" },
    });
    const id = created.body.id as string;
    const [stored] = await getDb().select().from(organizations).where(eq(organizations.id, id));
    expect(stored!.searchText).toContain("riverside garden club");

    const read = await request("GET", `/api/v1/organizations/${id}`, { cookie });
    expect(read.body.website).toBe("https://riverside.example.org");

    const changed = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie,
      body: { version: 1, industry: "Horticulture", tags: ["partner", "Donor"] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ version: 2, industry: "Horticulture", tags: ["Partner", "Donor"] });

    const stale = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie,
      body: { version: 1, industry: "X" },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toContain("changed by someone else");

    const unchanged = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie,
      body: { version: 2, industry: "Horticulture" },
    });
    expect(unchanged.body.version).toBe(2);

    const deleted = await request("DELETE", `/api/v1/organizations/${id}`, { cookie });
    expect(deleted.status).toBe(200);
    expect((await request("GET", `/api/v1/organizations/${id}`, { cookie })).status).toBe(404);
    const list = await request("GET", "/api/v1/organizations", { cookie });
    expect(list.body.total).toBe(0);

    const restored = await request("POST", `/api/v1/organizations/${id}/restore`, { cookie });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ deletedAt: null, version: 4 });

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((entry) => entry.action).sort()).toEqual(["create", "delete", "restore", "update"]);
    const update = audits.find((entry) => entry.action === "update")!;
    expect(update.changes).toMatchObject({
      industry: [null, "Horticulture"],
      tags: [["Partner"], ["Partner", "Donor"]],
    });
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, id));
    expect(timeline.map((entry) => entry.title)).toEqual(["Organization created"]);
    expect(await topics()).toEqual([
      "organization.created",
      "organization.updated",
      "organization.deleted",
      "organization.updated",
    ]);
    const [delivery] = await getDb().select().from(webhookDeliveries).limit(1);
    expect((delivery!.payload as { data: { name: string } }).data.name).toBe("Riverside Garden Club");
  });

  it("validates names, emails, owners, parents and custom fields", async () => {
    const { cookie } = await session();
    await getDb()
      .insert(customFieldDefinitions)
      .values({
        entityType: "organization",
        key: "sector",
        label: "Sector",
        type: "select",
        isRequired: true,
        options: [{ value: "arts", label: "Arts", color: "gray", archived: false }],
      });
    const post = (body: unknown) => request("POST", "/api/v1/organizations", { cookie, body });

    const noName = await post({ name: "   ", customFields: { sector: "arts" } });
    expect(noName.status).toBe(422);
    expect(noName.body.error.fields.name).toBeDefined();

    const badWebsite = await post({
      name: "A",
      website: "ftp://files.example.org",
      customFields: { sector: "arts" },
    });
    expect(badWebsite.status).toBe(422);
    expect(badWebsite.body.error.fields.website).toBeDefined();

    const badEmail = await post({ name: "A", email: "not-an-address", customFields: { sector: "arts" } });
    expect(badEmail.status).toBe(422);
    expect(badEmail.body.error.fields.email).toBeDefined();

    const missingRequired = await post({ name: "A" });
    expect(missingRequired.status).toBe(422);
    expect(missingRequired.body.error.fields["customFields.sector"]).toEqual(["Sector is required"]);

    const unknownField = await post({ name: "A", customFields: { sector: "arts", nope: 1 } });
    expect(unknownField.body.error.fields["customFields.nope"]).toEqual(["Unknown field"]);

    const badOwner = await post({
      name: "A",
      ownerId: "00000000-0000-4000-8000-000000000000",
      customFields: { sector: "arts" },
    });
    expect(badOwner.body.error.fields.ownerId).toEqual(["Choose an active user"]);

    const hidden = await insertOrganization({ name: "Hidden parent" });
    const hiddenParent = await post({ name: "A", parentId: hidden.id, customFields: { sector: "arts" } });
    expect(hiddenParent.status).toBe(422);
    expect(hiddenParent.body.error.fields.parentId).toEqual(["Choose an organization you can see"]);

    const ok = await post({ name: "A", customFields: { sector: "arts" } });
    expect(ok.status).toBe(200);
    const emptyName = await request("PATCH", `/api/v1/organizations/${ok.body.id}`, {
      cookie,
      body: { name: "" },
    });
    expect(emptyName.status).toBe(422);
    const clearRequired = await request("PATCH", `/api/v1/organizations/${ok.body.id}`, {
      cookie,
      body: { customFields: { sector: null } },
    });
    expect(clearRequired.status).toBe(422);
  });

  it("keeps the hierarchy free of cycles and shows deleted parents as deleted", async () => {
    const { cookie } = await session({ role: "admin" });
    const post = async (name: string, parentId?: string) =>
      (await request("POST", "/api/v1/organizations", { cookie, body: { name, parentId } })).body;
    const root = await post("Federation");
    const region = await post("Northern Region", root.id);
    const chapter = await post("Riverside Chapter", region.id);
    expect(chapter.parent).toEqual({ id: region.id, label: "Northern Region", deleted: false });

    const patchParent = (id: string, parentId: string | null) =>
      request("PATCH", `/api/v1/organizations/${id}`, { cookie, body: { parentId } });
    const self = await patchParent(root.id, root.id);
    expect(self.status).toBe(409);
    expect(self.body.error.fields.parentId).toBeDefined();
    const loop = await patchParent(root.id, chapter.id);
    expect(loop.status).toBe(409);
    expect(loop.body.error.fields.parentId).toBeDefined();
    const direct = await patchParent(region.id, chapter.id);
    expect(direct.status).toBe(409);

    // Moving a branch elsewhere is fine.
    const other = await post("Southern Region", root.id);
    const moved = await patchParent(chapter.id, other.id);
    expect(moved.status).toBe(200);
    expect(moved.body.parent.label).toBe("Southern Region");

    const children = await request("GET", `/api/v1/organizations/${root.id}/children`, { cookie });
    expect(children.body).toMatchObject({ total: 2 });
    expect(children.body.items.map((item: { name: string }) => item.name)).toEqual([
      "Northern Region",
      "Southern Region",
    ]);

    // A deleted parent stays the parent; it shows as deleted and a cycle through it is still refused.
    await request("DELETE", `/api/v1/organizations/${other.id}`, { cookie });
    const orphan = await request("GET", `/api/v1/organizations/${chapter.id}`, { cookie });
    expect(orphan.body.parent).toEqual({ id: other.id, label: "Southern Region", deleted: true });
    const [row] = await getDb().select().from(organizations).where(eq(organizations.id, chapter.id));
    expect(row!.parentId).toBe(other.id);
    const deletedChildren = await request("GET", `/api/v1/organizations/${other.id}/children`, { cookie });
    expect(deletedChildren.body.total).toBe(1);
    const toDeleted = await patchParent(region.id, other.id);
    expect(toDeleted.status).toBe(422);

    const cleared = await patchParent(chapter.id, null);
    expect(cleared.body.parent).toBeNull();
  });

  it("enforces record access, roles, field permissions and API key scopes", async () => {
    const team = await createTeam("Programs");
    const member = await session({ teams: [{ id: team.id }] });
    const lead = await session({ teams: [{ id: team.id, role: "lead" }] });
    const viewer = await session({ role: "viewer", teams: [{ id: team.id }] });
    const outsider = await session();
    const created = await request("POST", "/api/v1/organizations", {
      cookie: lead.cookie,
      body: { name: "Team Organization", teamId: team.id },
    });
    const id = created.body.id;

    expect((await request("GET", `/api/v1/organizations/${id}`, { cookie: outsider.cookie })).status).toBe(
      404,
    );
    expect((await request("GET", `/api/v1/organizations/${id}`, { cookie: viewer.cookie })).body.access).toBe(
      "read",
    );
    const viewerEdit = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie: viewer.cookie,
      body: { industry: "X" },
    });
    expect(viewerEdit.status).toBe(403);
    const viewerCreate = await request("POST", "/api/v1/organizations", {
      cookie: viewer.cookie,
      body: { name: "V" },
    });
    expect(viewerCreate.status).toBe(403);

    // Members of the team write; only managers of the record change owner/team or delete.
    const memberEdit = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie: member.cookie,
      body: { industry: "Education" },
    });
    expect(memberEdit.status).toBe(200);
    const memberOwner = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie: member.cookie,
      body: { ownerId: member.user.id },
    });
    expect(memberOwner.status).toBe(403);
    expect((await request("DELETE", `/api/v1/organizations/${id}`, { cookie: member.cookie })).status).toBe(
      403,
    );

    // Owner changes notify the new owner.
    const handover = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie: lead.cookie,
      body: { ownerId: member.user.id },
    });
    expect(handover.status).toBe(200);
    const [notification] = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, member.user.id));
    expect(notification).toMatchObject({
      type: "owner_assigned",
      entityType: "organization",
      entityId: id,
      title: "Team Organization",
    });

    // Field permissions: only managers may change the parent.
    await getDb().insert(fieldPermissions).values({
      entityType: "organization",
      fieldKey: "parentId",
      principalType: "role",
      principalId: "manager",
    });
    const other = await request("POST", "/api/v1/organizations", {
      cookie: member.cookie,
      body: { name: "Umbrella" },
    });
    const restricted = await request("PATCH", `/api/v1/organizations/${id}`, {
      cookie: member.cookie,
      body: { parentId: other.body.id },
    });
    expect(restricted.status).toBe(403);
    expect(restricted.body.error.message).toBe("You can't change the field parentId");

    // API keys need the scope as well as access.
    const reader = await createApiKey({ role: "admin", scopes: ["organizations:read"] });
    expect((await request("GET", `/api/v1/organizations/${id}`, { token: reader.token })).status).toBe(200);
    const denied = await request("PATCH", `/api/v1/organizations/${id}`, {
      token: reader.token,
      body: { industry: "X" },
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toBe("This API key lacks the organizations:write scope");
    const noScope = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/organizations", { token: noScope.token })).status).toBe(403);
    expect(
      (await request("GET", "/api/v1/organizations/similar?name=Team", { token: noScope.token })).status,
    ).toBe(403);
    const writer = await createApiKey({
      role: "member",
      scopes: ["organizations:read", "organizations:write"],
    });
    const byKey = await request("POST", "/api/v1/organizations", {
      token: writer.token,
      body: { name: "Key Organization" },
    });
    expect(byKey.status).toBe(200);
    expect(byKey.body.owner).toBeNull();
    expect(byKey.body.createdBy.kind).toBe("api_key");
  });

  it("shares primary selection and duplicate checks between both link directions", async () => {
    const { user, cookie } = await session();
    await subscribe();
    const contact = await insertContact({ firstName: "Example", ownerId: user.id });
    const first = await insertOrganization({ name: "First", ownerId: user.id });
    const next = await insertOrganization({
      id: "abcdef01-abcd-4123-beef-000000000022",
      name: "Next",
      ownerId: user.id,
    });
    const fromContact = "/api/v1/contacts/" + contact.id + "/organizations";
    const fromOrg = "/api/v1/organizations/" + next.id.toUpperCase() + "/contacts";
    const add = (path: string, body: Record<string, unknown>) => request("POST", path, { cookie, body });
    const created = await add(fromContact, { organizationId: first.id, isPrimary: false });
    expect(created.body.organizations[0].isPrimary).toBe(false);
    const primary = await add(fromOrg, { contactId: contact.id, isPrimary: true });
    expect(primary.status).toBe(200);
    expect((await add(fromOrg, { contactId: contact.id })).status).toBe(409);
    expect((await add(fromContact, { organizationId: next.id.toUpperCase() })).status).toBe(409);
    const result = await request("DELETE", fromContact + "/" + primary.body.linkId, { cookie });
    expect(result.body.version).toBe(contact.version + 3);
    expect(result.body.organizations).toMatchObject([{ organization: { id: first.id }, isPrimary: true }]);
    expect(await topics()).toEqual(Array(3).fill("contact.updated"));
  });

  it("links contacts from the organization with access checks and one primary organization", async () => {
    await subscribe();
    const { user, cookie } = await session();
    const colleague = await createUser();
    const org = await request("POST", "/api/v1/organizations", { cookie, body: { name: "Acme Trust" } });
    const orgId = org.body.id as string;
    const other = await insertOrganization({ name: "Other Org", ownerId: user.id });
    const hiddenOrg = await insertOrganization({ name: "Hidden Org", ownerId: colleague.id });
    // A contact the member can only read (shared with read access).
    const ada = await insertContact({ firstName: "Ada", lastName: "Reader", ownerId: colleague.id });
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: ada.id,
      principalType: "user",
      principalId: user.id,
      level: "read",
    });
    const hiddenContact = await insertContact({
      firstName: "Hidden",
      lastName: "Person",
      ownerId: colleague.id,
    });
    const bea = await insertContact({ firstName: "Bea", lastName: "Own", ownerId: user.id });
    await getDb()
      .insert(contactOrganizations)
      .values([
        { contactId: bea.id, organizationId: other.id, isPrimary: true },
        { contactId: ada.id, organizationId: hiddenOrg.id, isPrimary: true },
        { contactId: hiddenContact.id, organizationId: orgId },
      ]);

    const add = (body: unknown) =>
      request("POST", `/api/v1/organizations/${orgId}/contacts`, { cookie, body });
    const invisible = await add({ contactId: hiddenContact.id });
    expect(invisible.status).toBe(422);
    expect(invisible.body.error.fields.contactId).toEqual(["Choose a contact you can see"]);

    // Read access to the contact is enough; making it primary demotes the hidden organization's link.
    const linked = await add({ contactId: ada.id, role: " Treasurer ", isPrimary: true });
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({
      contact: { id: ada.id, label: "Ada Reader" },
      role: "Treasurer",
      isPrimary: true,
    });
    const adaLinks = await getDb()
      .select()
      .from(contactOrganizations)
      .where(eq(contactOrganizations.contactId, ada.id));
    expect(adaLinks.filter((link) => link.isPrimary).map((link) => link.organizationId)).toEqual([orgId]);
    const [adaRow] = await getDb().select().from(contacts).where(eq(contacts.id, ada.id));
    expect(adaRow!.version).toBe(2);
    expect(await topics()).toContain("contact.updated");

    // Not primary by default when the contact already has a link.
    const second = await add({ contactId: bea.id });
    expect(second.body.isPrimary).toBe(false);
    expect((await add({ contactId: bea.id })).status).toBe(409);
    const badDates = await add({
      contactId: hiddenContact.id,
      startDate: "2026-05-01",
      endDate: "2026-01-01",
    });
    expect(badDates.status).toBe(422);

    const listed = await request("GET", `/api/v1/organizations/${orgId}/contacts`, { cookie });
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(2);
    expect(
      listed.body.items.map((item: { contact: { label: string }; isPrimary: boolean }) => [
        item.contact.label,
        item.isPrimary,
      ]),
    ).toEqual([
      ["Ada Reader", true],
      ["Bea Own", false],
    ]);

    // Change role and primary from the organization's side.
    const beaLink = listed.body.items[1].linkId as string;
    const promoted = await request("PATCH", `/api/v1/organizations/${orgId}/contacts/${beaLink}`, {
      cookie,
      body: { isPrimary: true, role: "Volunteer" },
    });
    expect(promoted.status).toBe(200);
    expect(promoted.body).toMatchObject({ isPrimary: true, role: "Volunteer" });
    const beaContact = await request("GET", `/api/v1/contacts/${bea.id}`, { cookie });
    expect(
      beaContact.body.organizations.map((link: { organization: { label: string }; isPrimary: boolean }) => [
        link.organization.label,
        link.isPrimary,
      ]),
    ).toEqual([
      ["Acme Trust", true],
      ["Other Org", false],
    ]);

    // Removing the primary link promotes the contact's oldest other link.
    const removed = await request("DELETE", `/api/v1/organizations/${orgId}/contacts/${beaLink}`, { cookie });
    expect(removed.status).toBe(200);
    const [otherLink] = await getDb()
      .select()
      .from(contactOrganizations)
      .where(
        and(eq(contactOrganizations.contactId, bea.id), eq(contactOrganizations.organizationId, other.id)),
      );
    expect(otherLink!.isPrimary).toBe(true);

    // The hidden contact's link exists but can't be seen or changed.
    const [hiddenLink] = await getDb()
      .select()
      .from(contactOrganizations)
      .where(eq(contactOrganizations.contactId, hiddenContact.id));
    expect(
      (await request("DELETE", `/api/v1/organizations/${orgId}/contacts/${hiddenLink!.id}`, { cookie }))
        .status,
    ).toBe(404);
    // A link of another organization isn't reachable through this one.
    const [foreignLink] = await getDb()
      .select()
      .from(contactOrganizations)
      .where(eq(contactOrganizations.organizationId, hiddenOrg.id));
    expect(
      (
        await request("PATCH", `/api/v1/organizations/${orgId}/contacts/${foreignLink!.id}`, {
          cookie,
          body: { role: "X" },
        })
      ).status,
    ).toBe(404);

    // Write access to the organization is needed; viewers and readers can only list.
    const readerOnly = await session();
    await getDb()
      .insert(objectGrants)
      .values([
        {
          entityType: "organization",
          entityId: orgId,
          principalType: "user",
          principalId: readerOnly.user.id,
          level: "read",
        },
        {
          entityType: "contact",
          entityId: bea.id,
          principalType: "user",
          principalId: readerOnly.user.id,
          level: "write",
        },
      ]);
    const readerAdd = await request("POST", `/api/v1/organizations/${orgId}/contacts`, {
      cookie: readerOnly.cookie,
      body: { contactId: bea.id },
    });
    expect(readerAdd.status).toBe(403);
    const readerList = await request("GET", `/api/v1/organizations/${orgId}/contacts`, {
      cookie: readerOnly.cookie,
    });
    expect(readerList.body.total).toBe(0);

    // API keys need contacts:read as well.
    const orgOnly = await createApiKey({
      role: "admin",
      scopes: ["organizations:read", "organizations:write"],
    });
    expect(
      (await request("GET", `/api/v1/organizations/${orgId}/contacts`, { token: orgOnly.token })).status,
    ).toBe(403);
    const both = await createApiKey({
      role: "admin",
      scopes: ["organizations:read", "organizations:write", "contacts:read"],
    });
    const viaKey = await request("POST", `/api/v1/organizations/${orgId}/contacts`, {
      token: both.token,
      body: { contactId: bea.id, role: "Advisor" },
    });
    expect(viaKey.status).toBe(200);

    // Field permissions on the contact's organization field apply.
    await getDb().insert(fieldPermissions).values({
      entityType: "contact",
      fieldKey: "organizationId",
      principalType: "role",
      principalId: "manager",
    });
    const blocked = await request("DELETE", `/api/v1/organizations/${orgId}/contacts/${viaKey.body.linkId}`, {
      cookie,
    });
    expect(blocked.status).toBe(403);

    // Deleting the organization keeps its links; restoring brings them back.
    const admin = await session({ role: "admin" });
    await request("DELETE", `/api/v1/organizations/${orgId}`, { cookie: admin.cookie });
    const adaAfter = await request("GET", `/api/v1/contacts/${ada.id}`, { cookie: admin.cookie });
    expect(
      adaAfter.body.organizations.map((link: { organization: { label: string } }) => link.organization.label),
    ).toEqual(["Hidden Org"]);
    const adminList = await request("GET", `/api/v1/organizations/${orgId}/contacts`, {
      cookie: admin.cookie,
    });
    expect(adminList.body.total).toBe(3);
    await request("POST", `/api/v1/organizations/${orgId}/restore`, { cookie: admin.cookie });
    const restoredList = await request("GET", `/api/v1/organizations/${orgId}/contacts`, { cookie });
    expect(restoredList.body.total).toBe(2);
  });

  it("filters and sorts lists on organization fields, including the parent", async () => {
    const { user, cookie } = await session();
    const colleague = await createUser();
    const umbrella = await insertOrganization({ name: "Umbrella Network", ownerId: user.id });
    const hiddenParent = await insertOrganization({ name: "Hidden Network", ownerId: colleague.id });
    await insertOrganization({
      name: "Alpha Choir",
      type: "Association",
      addressCity: "Springfield",
      parentId: umbrella.id,
      tags: ["Music"],
      ownerId: user.id,
    });
    await insertOrganization({
      name: "Beta Library",
      type: "Public body",
      addressCity: "Shelbyville",
      parentId: hiddenParent.id,
      ownerId: user.id,
    });
    await insertOrganization({ name: "Gamma Club", type: "Association", ownerId: user.id });
    const list = async (filter: unknown, extra = "") => {
      const response = await request(
        "GET",
        `/api/v1/organizations?filter=${encodeURIComponent(JSON.stringify(filter))}${extra}`,
        { cookie },
      );
      expect(response.status).toBe(200);
      return response.body;
    };
    const rule = (field: string, operator: string, value?: unknown) => ({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field, operator, ...(value === undefined ? {} : { value }) }] }],
    });

    expect(names(await list(rule("type", "equals", "Association")))).toEqual(["Alpha Choir", "Gamma Club"]);
    expect(names(await list(rule("addressCity", "contains", "spring")))).toEqual(["Alpha Choir"]);
    expect(names(await list(rule("tags", "in", ["music"])))).toEqual(["Alpha Choir"]);
    expect(names(await list(rule("parentId", "equals", umbrella.id)))).toEqual(["Alpha Choir"]);
    expect(names(await list(rule("parentId", "contains", "umbrella")))).toEqual(["Alpha Choir"]);
    // A parent the principal can't read counts as none.
    expect(names(await list(rule("parentId", "is_empty")))).toEqual([
      "Beta Library",
      "Gamma Club",
      "Umbrella Network",
    ]);
    expect(names(await list(rule("parentId", "is_not_empty")))).toEqual(["Alpha Choir"]);

    const withParent = await list(rule("parentId", "is_not_empty"), "&columns=parentId,type");
    expect(withParent.items[0].values).toMatchObject({
      name: "Alpha Choir",
      parentId: { id: umbrella.id, label: "Umbrella Network" },
      type: "Association",
    });
    const sorted = await request("GET", "/api/v1/organizations?sort=addressCity&columns=addressCity", {
      cookie,
    });
    expect(names(sorted.body).slice(0, 2)).toEqual(["Beta Library", "Alpha Choir"]);
    const created = await request("POST", "/api/v1/organizations", {
      cookie,
      body: { name: "Delta Library", legalName: "Delta Public Library Trust" },
    });
    expect(created.status).toBe(200);
    expect(names((await request("GET", "/api/v1/organizations?q=public trust", { cookie })).body)).toEqual([
      "Delta Library",
    ]);

    const catalog = await request("GET", "/api/v1/metadata/organization/fields", { cookie });
    const parentField = catalog.body.fields.find((field: { key: string }) => field.key === "parentId");
    expect(parentField).toMatchObject({ kind: "relation", relation: "organization", writable: true });
  });

  it("exports the list as CSV with the parent's name", async () => {
    const { cookie } = await session({ role: "admin", name: "Erin Admin" });
    const parent = await request("POST", "/api/v1/organizations", { cookie, body: { name: "Umbrella" } });
    await request("POST", "/api/v1/organizations", {
      cookie,
      body: {
        name: "=Formula Club",
        parentId: parent.body.id,
        website: "https://club.example.org",
        tags: ["A", "B"],
      },
    });
    const response = await request("POST", "/api/v1/organizations/export", {
      cookie,
      body: { columns: ["parentId", "website", "tags", "ownerId"], sort: "name" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="organizations-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const lines = (response.body as string).split("\r\n");
    expect(lines[0]).toBe("Name,Parent organization,Website,Tags,Owner");
    expect(lines[1]).toBe("'=Formula Club,Umbrella,https://club.example.org,A; B,Erin Admin");
    expect(lines[2]).toBe("Umbrella,,,,Erin Admin");
    const viewer = await session({ role: "viewer" });
    expect(
      (await request("POST", "/api/v1/organizations/export", { cookie: viewer.cookie, body: {} })).status,
    ).toBe(403);
  });

  it("finds similar organizations by folded name and by website or email domain", async () => {
    const { user, cookie } = await session();
    const colleague = await createUser();
    await insertOrganization({ name: "Müller Stiftung gGmbH", ownerId: user.id });
    await insertOrganization({
      name: "Acme Foundation",
      website: "https://www.acme.example.org/about",
      ownerId: user.id,
    });
    await insertOrganization({
      name: "Quite Different",
      email: "office@acme.example.org",
      ownerId: user.id,
    });
    await insertOrganization({ name: "Free Mail Club", email: "club@gmail.com", ownerId: user.id });
    await insertOrganization({ name: "Mueller Stiftung", ownerId: colleague.id });
    const similar = async (query: string) => {
      const response = await request("GET", `/api/v1/organizations/similar?${query}`, { cookie });
      expect(response.status).toBe(200);
      return response.body.items as { name: string; reasons: string[] }[];
    };

    expect(await similar("name=Mueller%20Stiftung")).toEqual([
      expect.objectContaining({ name: "Müller Stiftung gGmbH", reasons: ["similar_name"] }),
    ]);
    expect((await similar("name=acme")).map((item) => item.name)).toEqual(["Acme Foundation"]);
    const byDomain = await similar("name=Acme%20Foundation&website=acme.example.org");
    expect(byDomain.map((item) => [item.name, item.reasons])).toEqual([
      ["Acme Foundation", ["similar_name", "same_domain"]],
      ["Quite Different", ["same_domain"]],
    ]);
    expect((await similar("email=someone%40gmail.com")).length).toBe(0);
    expect(await similar("name=x")).toEqual([]);
    const acme = await getDb().select().from(organizations).where(eq(organizations.name, "Acme Foundation"));
    expect((await similar(`name=Acme%20Foundation&excludeId=${acme[0]!.id}`)).length).toBe(0);
  });
});
