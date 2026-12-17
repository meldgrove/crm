import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, contacts, objectGrants, organizations, teams, users } from "../../db/schema";
import type { SharingInput } from "@crm/shared/api/sharing";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  signIn,
} from "../../test/helpers";
import { replaceSharing } from "./service";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("sharing", () => {
  beforeEach(resetDatabase);

  it("shows and replaces the grants of a record", async () => {
    const team = await createTeam("Outreach");
    const owner = await session({ name: "Olivia Owner" });
    const colleague = await session({ name: "Carl Colleague" });
    const [contact] = await getDb()
      .insert(contacts)
      .values({ firstName: "Shared", ownerId: owner.user.id, teamId: team.id })
      .returning();
    const path = `/api/v1/sharing/contact/${contact!.id}`;

    expect((await request("GET", path, { cookie: colleague.cookie })).status).toBe(404);
    const initial = await request("GET", path, { cookie: owner.cookie });
    expect(initial.body).toEqual({
      owner: { id: owner.user.id, label: "Olivia Owner" },
      team: { id: team.id, label: "Outreach" },
      grants: [],
      canManage: true,
    });

    const replaced = await request("PUT", path, {
      cookie: owner.cookie,
      body: {
        grants: [
          { principalType: "user", principalId: colleague.user.id, level: "write" },
          { principalType: "organization", principalId: null, level: "read" },
        ],
      },
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.grants).toEqual([
      { principalType: "organization", principalId: null, label: "Everyone", level: "read" },
      { principalType: "user", principalId: colleague.user.id, label: "Carl Colleague", level: "write" },
    ]);

    const asColleague = await request("GET", path, { cookie: colleague.cookie });
    expect(asColleague.body.canManage).toBe(false);
    expect(
      (
        await request("PATCH", `/api/v1/contacts/${contact!.id}`, {
          cookie: colleague.cookie,
          body: { jobTitle: "X" },
        })
      ).status,
    ).toBe(200);
    const notManager = await request("PUT", path, { cookie: colleague.cookie, body: { grants: [] } });
    expect(notManager.status).toBe(403);

    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "sharing.updated"), eq(auditLog.entityId, contact!.id)));
    expect(entry!.category).toBe("security");
    expect(entry!.changes).toMatchObject({
      before: [],
      after: [{ principalType: "user" }, { principalType: "team", principalId: null }],
    });
  });

  it("validates grants: duplicates, inactive principals, API keys only by administrators", async () => {
    const owner = await session();
    const admin = await session({ role: "admin" });
    const [archived] = await getDb()
      .insert(teams)
      .values({ name: "Old", archivedAt: new Date() })
      .returning();
    const { principal: key } = await createApiKey();
    const [contact] = await getDb()
      .insert(contacts)
      .values({ firstName: "C", ownerId: owner.user.id })
      .returning();
    const path = `/api/v1/sharing/contact/${contact!.id}`;
    const put = (cookie: string, grants: unknown[]) => request("PUT", path, { cookie, body: { grants } });

    const twice = await put(owner.cookie, [
      { principalType: "team", principalId: archived!.id, level: "read" },
      { principalType: "team", principalId: archived!.id, level: "write" },
    ]);
    expect(twice.status).toBe(422);
    const inactive = await put(owner.cookie, [
      { principalType: "team", principalId: archived!.id, level: "read" },
    ]);
    expect(inactive.status).toBe(422);
    const keyGrant = [{ principalType: "api_key", principalId: key.id, level: "read" }];
    expect((await put(owner.cookie, keyGrant)).status).toBe(403);
    expect((await put(admin.cookie, keyGrant)).status).toBe(200);
    // Keeping an existing API key grant is fine for the owner; raising its level is not.
    expect((await put(owner.cookie, keyGrant)).status).toBe(200);
    expect((await put(owner.cookie, [{ ...keyGrant[0], level: "manage" }])).status).toBe(403);
  });

  it("works for other shareable types and adds grants in bulk", async () => {
    const owner = await session();
    const colleague = await session();
    const [mine, other] = await getDb()
      .insert(organizations)
      .values([{ name: "Mine", ownerId: owner.user.id }, { name: "Other" }])
      .returning();
    const bulk = await request("POST", "/api/v1/sharing/organization/bulk", {
      cookie: owner.cookie,
      body: {
        ids: [mine!.id, other!.id],
        grants: [{ principalType: "user", principalId: colleague.user.id, level: "read" }],
      },
    });
    expect(bulk.body).toEqual({ updated: 1, skipped: [other!.id] });
    const sharing = await request("GET", `/api/v1/sharing/organization/${mine!.id}`, {
      cookie: colleague.cookie,
    });
    expect(sharing.status).toBe(200);
    expect(sharing.body.grants).toHaveLength(1);
    // A higher level wins over an existing grant.
    await request("POST", "/api/v1/sharing/organization/bulk", {
      cookie: owner.cookie,
      body: {
        ids: [mine!.id],
        grants: [{ principalType: "user", principalId: colleague.user.id, level: "write" }],
      },
    });
    const again = await request("GET", `/api/v1/sharing/organization/${mine!.id}`, { cookie: owner.cookie });
    expect(again.body.grants).toMatchObject([{ level: "write" }]);
  });

  it("doesn't bring back a grant that another change removes at the same time", async () => {
    const owner = await session();
    const colleague = await session();
    const [contact] = await getDb()
      .insert(contacts)
      .values({ firstName: "Shared", ownerId: owner.user.id })
      .returning();
    const grant = { principalType: "user" as const, principalId: colleague.user.id, level: "read" as const };
    const change = (grants: SharingInput["grants"]) =>
      replaceSharing(contextFor(owner.user), "contact", contact!.id, { grants });
    await change([grant]);

    // The first change has written its grants but not committed when the second starts.
    let second: Promise<unknown> | undefined;
    await getDb().transaction(async (tx) => {
      const ctx = { ...contextFor(owner.user), db: tx as unknown as ReturnType<typeof getDb> };
      await replaceSharing(ctx, "contact", contact!.id, { grants: [{ ...grant, level: "write" }] });
      second = change([]);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await second;
    expect(await getDb().select().from(objectGrants)).toEqual([]);
  });

  it("lists principals to share with", async () => {
    const team = await createTeam("Événements");
    await getDb().insert(teams).values({ name: "Archived team", archivedAt: new Date() });
    const member = await session({ name: "Zoë Member" });
    const gone = await createUser({ name: "Gone User" });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, gone.id));
    const admin = await session({ role: "admin", name: "Ada Admin" });
    await createApiKey({ name: "Sync key" });

    const people = await request("GET", "/api/v1/sharing/principals?q=zoe", { cookie: member.cookie });
    expect(people.body).toEqual([
      { principalType: "user", id: member.user.id, label: "Zoë Member", detail: member.user.email },
    ]);
    const teamsOnly = await request("GET", "/api/v1/sharing/principals?types=team&q=evenement", {
      cookie: member.cookie,
    });
    expect(teamsOnly.body).toEqual([
      { principalType: "team", id: team.id, label: "Événements", detail: null },
    ]);
    const all = await request("GET", "/api/v1/sharing/principals?types=user,team", { cookie: member.cookie });
    expect(all.body.map((entry: { label: string }) => entry.label)).not.toContain("Gone User");
    expect(all.body.map((entry: { label: string }) => entry.label)).not.toContain("Archived team");
    expect(
      (await request("GET", "/api/v1/sharing/principals?types=api_key", { cookie: member.cookie })).status,
    ).toBe(403);
    const keys = await request("GET", "/api/v1/sharing/principals?types=api_key", { cookie: admin.cookie });
    expect(keys.body.map((entry: { label: string }) => entry.label)).toEqual(["Sync key"]);
  });

  it("lists principals to API keys only with metadata:read", async () => {
    const member = await createUser({ name: "Zoë Member" });
    const formsOnly = await createApiKey({ scopes: ["forms:read"] });
    expect(
      (await request("GET", "/api/v1/sharing/principals?q=zoe", { token: formsOnly.token })).status,
    ).toBe(403);
    const metadata = await createApiKey({ scopes: ["metadata:read"] });
    const people = await request("GET", "/api/v1/sharing/principals?q=zoe", { token: metadata.token });
    expect(people.body).toMatchObject([{ principalType: "user", id: member.id }]);
  });

  it("answers a sharing change of a key without the read scope, also when it gives up its own access", async () => {
    const key = await createApiKey({ scopes: ["contacts:write"] });
    const created = await request("POST", "/api/v1/contacts", {
      token: key.token,
      body: { firstName: "Kai" },
    });
    expect(created.status).toBe(200);
    const changed = await request("PUT", `/api/v1/sharing/contact/${created.body.id}`, {
      token: key.token,
      body: { grants: [] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ grants: [], canManage: false });
  });

  it("tells a key without the write scope that it can't change the sharing", async () => {
    const [contact] = await getDb().insert(contacts).values({ firstName: "Kai" }).returning();
    const path = `/api/v1/sharing/contact/${contact!.id}`;
    const reader = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", path, { token: reader.token })).body.canManage).toBe(false);
    const writer = await createApiKey({ role: "admin", scopes: ["contacts:read", "contacts:write"] });
    expect((await request("GET", path, { token: writer.token })).body.canManage).toBe(true);
  });

  it("shares in bulk with ids in any letter case", async () => {
    const owner = await session();
    const colleague = await createUser();
    const [mine] = await getDb()
      .insert(organizations)
      .values({ name: "Mine", ownerId: owner.user.id })
      .returning();
    const bulk = await request("POST", "/api/v1/sharing/organization/bulk", {
      cookie: owner.cookie,
      body: {
        ids: [mine!.id.toUpperCase()],
        grants: [{ principalType: "user", principalId: colleague.id, level: "read" }],
      },
    });
    expect(bulk.body).toEqual({ updated: 1, skipped: [] });
  });
});
