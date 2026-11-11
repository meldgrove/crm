import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, contacts, objectGrants, teamMembers } from "../../db/schema";
import { loadUserPrincipal } from "../../auth/resolve";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "correct-horse-battery";

async function signedIn(role: "admin" | "member" | "viewer" = "admin") {
  const user = await createUser({ role, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("teams", () => {
  beforeEach(resetDatabase);

  it("creates, renames, lists and shows teams with members", async () => {
    const { cookie } = await signedIn();
    const created = await request("POST", "/api/v1/teams", {
      cookie,
      body: { name: "Volunteers", description: "Weekend helpers", color: "green" },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: "Volunteers",
      color: "green",
      archived: false,
      memberCount: 0,
    });
    const id = created.body.id;

    const duplicate = await request("POST", "/api/v1/teams", { cookie, body: { name: "volunteers" } });
    expect(duplicate.status).toBe(422);

    const renamed = await request("PATCH", `/api/v1/teams/${id}`, {
      cookie,
      body: { name: "Helpers", color: null },
    });
    expect(renamed.body).toMatchObject({ name: "Helpers", color: null, description: "Weekend helpers" });

    const lead = await createUser({ name: "Lea Lead" });
    const member = await createUser({ name: "Mo Member" });
    await request("PUT", `/api/v1/teams/${id}/members/${member.id}`, { cookie, body: {} });
    const withLead = await request("PUT", `/api/v1/teams/${id}/members/${lead.id}`, {
      cookie,
      body: { role: "lead" },
    });
    expect(withLead.body.memberCount).toBe(2);
    expect(withLead.body.members.map((m: { name: string; role: string }) => [m.name, m.role])).toEqual([
      ["Lea Lead", "lead"],
      ["Mo Member", "member"],
    ]);

    // Every signed-in person can read teams; API keys need metadata:read.
    const viewer = await signedIn("viewer");
    const listed = await request("GET", "/api/v1/teams", { cookie: viewer.cookie });
    expect(listed.body.items).toEqual([expect.objectContaining({ id, name: "Helpers", memberCount: 2 })]);
    expect((await request("GET", `/api/v1/teams/${id}`, { cookie: viewer.cookie })).status).toBe(200);
    expect(
      (await request("POST", "/api/v1/teams", { cookie: viewer.cookie, body: { name: "X" } })).status,
    ).toBe(403);
    const withScope = await createApiKey({ scopes: ["metadata:read"] });
    expect((await request("GET", "/api/v1/teams", { token: withScope.token })).status).toBe(200);
    const withoutScope = await createApiKey({ scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/teams", { token: withoutScope.token })).status).toBe(403);
    const adminKey = await createApiKey({ role: "admin" });
    expect(
      (await request("POST", "/api/v1/teams", { token: adminKey.token, body: { name: "K" } })).status,
    ).toBe(403);

    const removed = await request("DELETE", `/api/v1/teams/${id}/members/${member.id}`, { cookie });
    expect(removed.body.memberCount).toBe(1);
    expect((await request("DELETE", `/api/v1/teams/${id}/members/${member.id}`, { cookie })).status).toBe(
      404,
    );

    const actions = await getDb()
      .select({ action: auditLog.action, subject: auditLog.subjectUserId })
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(auditLog.createdAt);
    expect(actions.map((row) => row.action)).toEqual([
      "team.created",
      "team.updated",
      "team.member_added",
      "team.member_added",
      "team.member_removed",
    ]);
    expect(actions[4]!.subject).toBe(member.id);
  });

  it("archived teams keep members but grant no access, and accept no new members", async () => {
    const { cookie } = await signedIn();
    const team = (await request("POST", "/api/v1/teams", { cookie, body: { name: "Events" } })).body;
    const person = await createUser();
    await request("PUT", `/api/v1/teams/${team.id}/members/${person.id}`, { cookie, body: { role: "lead" } });
    expect((await loadUserPrincipal(getDb(), person.id))!.teamIds).toEqual([team.id]);

    const archived = await request("POST", `/api/v1/teams/${team.id}/archive`, { cookie });
    expect(archived.body).toMatchObject({ archived: true, memberCount: 1 });
    expect((await loadUserPrincipal(getDb(), person.id))!.teamIds).toEqual([]);
    expect(await getDb().select().from(teamMembers).where(eq(teamMembers.teamId, team.id))).toHaveLength(1);

    const other = await createUser();
    const blocked = await request("PUT", `/api/v1/teams/${team.id}/members/${other.id}`, {
      cookie,
      body: {},
    });
    expect(blocked.status).toBe(409);

    const activeOnly = await request("GET", "/api/v1/teams?archived=false", { cookie });
    expect(activeOnly.body.items).toEqual([]);
    const archivedOnly = await request("GET", "/api/v1/teams?archived=true", { cookie });
    expect(archivedOnly.body.items).toHaveLength(1);

    const back = await request("POST", `/api/v1/teams/${team.id}/unarchive`, { cookie });
    expect(back.body.archived).toBe(false);
    expect((await loadUserPrincipal(getDb(), person.id))!.leadTeamIds).toEqual([team.id]);
  });

  it("deletes only teams nothing refers to", async () => {
    const { cookie, user } = await signedIn();
    const used = (await request("POST", "/api/v1/teams", { cookie, body: { name: "Used" } })).body;
    const shared = (await request("POST", "/api/v1/teams", { cookie, body: { name: "Shared" } })).body;
    const empty = (await request("POST", "/api/v1/teams", { cookie, body: { name: "Empty" } })).body;
    await getDb().insert(contacts).values({ firstName: "Ann", teamId: used.id });
    const [contact] = await getDb().select().from(contacts);
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: contact!.id,
      principalType: "team",
      principalId: shared.id,
      level: "read",
    });
    const member = await createUser();
    await request("PUT", `/api/v1/teams/${empty.id}/members/${member.id}`, { cookie, body: {} });

    const refused = await request("DELETE", `/api/v1/teams/${used.id}`, { cookie });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/Archive it instead/);
    expect((await request("DELETE", `/api/v1/teams/${shared.id}`, { cookie })).status).toBe(409);

    const deleted = await request("DELETE", `/api/v1/teams/${empty.id}`, { cookie });
    expect(deleted.status).toBe(200);
    expect((await request("GET", `/api/v1/teams/${empty.id}`, { cookie })).status).toBe(404);
    const removal = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "team.member_removed"), eq(auditLog.subjectUserId, member.id)));
    expect(removal).toHaveLength(1);
    expect(user.id).toBeDefined();
  });
});
