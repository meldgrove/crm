import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  auditLog,
  invitations,
  outboundMessages,
  sessions,
  teamMembers,
  teams,
  users,
} from "../../db/schema";
import { updateUser } from "./service";
import { auth } from "../../auth/auth";
import { logger } from "../../logger";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  signIn,
} from "../../test/helpers";

const PASSWORD = "correct-horse-battery";

async function admin() {
  const user = await createUser({ role: "admin", password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

function cookiesOf(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((value) => value.split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

function tokenFrom(url: string): string {
  return url.split("/invite/")[1]!;
}

async function auditActions(subjectUserId: string) {
  const rows = await getDb()
    .select({ action: auditLog.action, category: auditLog.category, changes: auditLog.changes })
    .from(auditLog)
    .where(eq(auditLog.subjectUserId, subjectUserId))
    .orderBy(auditLog.createdAt);
  return rows;
}

describe("users and invitations", () => {
  beforeEach(resetDatabase);

  it("invites a person who accepts, sets a password and is signed in", async () => {
    const { cookie } = await admin();
    const team = await createTeam("Fundraising");
    const invited = await request("POST", "/api/v1/users", {
      cookie,
      body: {
        name: "Grace Example",
        email: "Grace@Example.org",
        role: "member",
        teams: [{ id: team.id, lead: true }],
      },
    });
    expect(invited.status).toBe(200);
    expect(invited.body.user).toMatchObject({
      email: "grace@example.org",
      role: "member",
      status: "invited",
      hasPassword: false,
      teams: [{ id: team.id, role: "lead" }],
    });
    expect(invited.body.user.invitation).toMatchObject({ expired: false });
    const token = tokenFrom(invited.body.invitationUrl);
    expect(invited.body.invitationUrl).toBe(`http://localhost:3000/invite/${token}`);

    // Only the hash is stored; the email carries the link.
    const [stored] = await getDb().select().from(invitations);
    expect(stored!.tokenHash).not.toContain(token);
    const expiresInDays = (stored!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(expiresInDays).toBeGreaterThan(6.9);
    expect(expiresInDays).toBeLessThanOrEqual(7);
    const [mail] = await getDb().select().from(outboundMessages);
    expect(mail).toMatchObject({ kind: "invitation", toEmail: "grace@example.org" });
    expect(mail!.bodyText).toContain(invited.body.invitationUrl);
    const jobs = await getDb().execute(
      sql`select 1 from graphile_worker.jobs where task_identifier = 'email.send-outbound'`,
    );
    expect(jobs.rows).toHaveLength(1);

    const listed = await request("GET", "/api/v1/users?status=invited", { cookie });
    expect(listed.body.items.map((user: { email: string }) => user.email)).toEqual(["grace@example.org"]);

    const requestLog = vi.spyOn(logger, "info");
    const { info, log } = await request("GET", `/api/v1/invitations/${token}`)
      .then((info) => ({ info, log: requestLog.mock.lastCall }))
      .finally(() => requestLog.mockRestore());
    expect(info.status).toBe(200);
    expect(log?.[0]).toMatchObject({ route: "/api/v1/invitations/:token", status: 200 });
    expect(JSON.stringify(log)).not.toContain(token);
    expect(info.headers.get("cache-control")).toBe("no-store");
    expect(info.body).toMatchObject({
      name: "Grace Example",
      email: "grace@example.org",
      passwordLogin: true,
    });

    const short = await request("POST", `/api/v1/invitations/${token}/accept`, {
      body: { password: "short" },
    });
    expect(short.status).toBe(422);

    const accepted = await request("POST", `/api/v1/invitations/${token}/accept`, {
      body: { name: "Grace E.", password: PASSWORD },
      headers: { "user-agent": "vitest-browser", "x-crm-client-ip": "203.0.113.9" },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ ok: true, twoFactorRedirect: false });
    const session = cookiesOf(accepted.headers);
    const me = await request("GET", "/api/v1/me", { cookie: session });
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect(me.body.user).toMatchObject({ name: "Grace E.", email: "grace@example.org" });
    expect(me.body.security).toMatchObject({ hasPassword: true, twoFactorRequired: false });

    const [person] = await getDb().select().from(users).where(eq(users.email, "grace@example.org"));
    expect(person!.emailVerified).toBe(true);
    expect(person!.lastLoginAt).not.toBeNull();
    const actions = (await auditActions(person!.id)).map((row) => row.action);
    // Entries of one transaction share a timestamp.
    expect(actions.slice(0, 2).sort()).toEqual(["team.member_added", "user.invited"]);
    expect(actions.slice(2)).toEqual(["user.invitation_accepted", "sign_in"]);
    // The client can't choose the IP address stored for its session and sign-in.
    const signIns = await getDb().select().from(auditLog).where(eq(auditLog.action, "sign_in"));
    expect(signIns.map((row) => row.ipAddress)).not.toContain("203.0.113.9");
    const sessionRows = await getDb().select().from(sessions).where(eq(sessions.userId, person!.id));
    expect(sessionRows.map((row) => row.ipAddress)).not.toContain("203.0.113.9");

    // The link works once.
    expect((await request("GET", `/api/v1/invitations/${token}`)).status).toBe(404);
    const again = await request("POST", `/api/v1/invitations/${token}/accept`, {
      body: { password: PASSWORD },
    });
    expect(again.status).toBe(404);

    const after = await request("GET", `/api/v1/users/${person!.id}`, { cookie });
    expect(after.body).toMatchObject({ status: "active", hasPassword: true, invitation: null });
  });

  it("rejects expired, unknown and revoked links and resends new ones", async () => {
    const { cookie } = await admin();
    const invited = await request("POST", "/api/v1/users", {
      cookie,
      body: { name: "Ada", email: "ada@example.org", role: "viewer" },
    });
    const first = tokenFrom(invited.body.invitationUrl);
    const id = invited.body.user.id;

    expect((await request("GET", "/api/v1/invitations/not-a-real-token-at-all")).status).toBe(404);

    const resent = await request("POST", `/api/v1/users/${id}/invitation`, { cookie });
    expect(resent.status).toBe(200);
    const second = tokenFrom(resent.body.invitationUrl);
    expect(second).not.toBe(first);
    expect((await request("GET", `/api/v1/invitations/${first}`)).status).toBe(404);
    expect((await request("GET", `/api/v1/invitations/${second}`)).status).toBe(200);
    expect(await getDb().select().from(outboundMessages)).toHaveLength(2);

    await getDb()
      .update(invitations)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(invitations.userId, id));
    expect((await request("GET", `/api/v1/invitations/${second}`)).status).toBe(404);
    const late = await request("POST", `/api/v1/invitations/${second}/accept`, {
      body: { password: PASSWORD },
    });
    expect(late.status).toBe(404);
    const listed = await request("GET", `/api/v1/users/${id}`, { cookie });
    expect(listed.body).toMatchObject({ status: "invited", invitation: { expired: true } });

    // People who already have a password reset it instead.
    const member = await createUser({ password: PASSWORD });
    const refused = await request("POST", `/api/v1/users/${member.id}/invitation`, { cookie });
    expect(refused.status).toBe(409);
  });

  it("closes the invitation once the person has a password", async () => {
    const { cookie } = await admin();
    const invited = await request("POST", "/api/v1/users", {
      cookie,
      body: { name: "Ada", email: "ada@example.org", role: "member" },
    });
    const path = `/api/v1/invitations/${tokenFrom(invited.body.invitationUrl)}`;
    expect((await request("GET", path)).status).toBe(200);

    // They used "Forgot your password?" instead of the link.
    const context = await auth().$context;
    await context.internalAdapter.createAccount({
      accountId: invited.body.user.id,
      userId: invited.body.user.id,
      providerId: "credential",
      password: await context.password.hash(PASSWORD),
    });
    expect((await request("GET", path)).status).toBe(404);
    const other = { password: "somebody-elses-password" };
    expect((await request("POST", `${path}/accept`, { body: other })).status).toBe(404);
    expect((await signIn("ada@example.org", PASSWORD)).length).toBeGreaterThan(0);
  });

  it("refuses duplicate email addresses and inactive or archived teams", async () => {
    const { cookie } = await admin();
    await createUser({ email: "taken@example.org" });
    const duplicate = await request("POST", "/api/v1/users", {
      cookie,
      body: { name: "X", email: "TAKEN@example.org", role: "member" },
    });
    expect(duplicate.status).toBe(422);
    expect(duplicate.body.error.fields.email).toBeDefined();

    const archived = await createTeam("Old");
    await request("POST", `/api/v1/teams/${archived.id}/archive`, { cookie });
    const withArchived = await request("POST", "/api/v1/users", {
      cookie,
      body: { name: "Y", email: "y@example.org", role: "member", teams: [{ id: archived.id }] },
    });
    expect(withArchived.status).toBe(422);
    expect(await getDb().select().from(users).where(eq(users.email, "y@example.org"))).toHaveLength(0);
  });

  it("only lets administrators with a session manage people", async () => {
    const member = await createUser({ role: "manager", password: PASSWORD });
    const memberCookie = await signIn(member.email, PASSWORD);
    expect((await request("GET", "/api/v1/users", { cookie: memberCookie })).status).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/users", { token })).status).toBe(403);
    expect(
      (
        await request("POST", "/api/v1/users", {
          token,
          body: { name: "Z", email: "z@example.org", role: "admin" },
        })
      ).status,
    ).toBe(403);
    expect((await request("GET", "/api/v1/users")).status).toBe(401);
  });

  it("filters the list by text, role and status", async () => {
    const { cookie } = await admin();
    await createUser({ name: "Lin Viewer", role: "viewer", email: "lin@example.org" });
    const gone = await createUser({ name: "Max Gone", role: "member" });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, gone.id));
    await request("POST", "/api/v1/users", {
      cookie,
      body: { name: "Ines", email: "ines@example.org", role: "member" },
    });

    const names = async (query: string) =>
      (await request("GET", `/api/v1/users?${query}`, { cookie })).body.items.map(
        (user: { name: string }) => user.name,
      );
    expect(await names("q=lin%40")).toEqual(["Lin Viewer"]);
    expect(await names("role=viewer")).toEqual(["Lin Viewer"]);
    expect(await names("status=inactive")).toEqual(["Max Gone"]);
    expect(await names("status=invited")).toEqual(["Ines"]);
    expect(await names("status=active")).toHaveLength(2);
    expect(await names("q=%25")).toEqual([]);
  });

  it("protects the last active administrator and the administrator's own account", async () => {
    const { user: me, cookie } = await admin();
    const self = await request("PATCH", `/api/v1/users/${me.id}`, { cookie, body: { role: "member" } });
    expect(self.status).toBe(409);
    const selfOff = await request("PATCH", `/api/v1/users/${me.id}`, { cookie, body: { isActive: false } });
    expect(selfOff.status).toBe(409);
    // Renaming oneself is fine.
    expect(
      (await request("PATCH", `/api/v1/users/${me.id}`, { cookie, body: { name: "Root" } })).status,
    ).toBe(200);

    const other = await createUser({ role: "admin" });
    const demoted = await request("PATCH", `/api/v1/users/${other.id}`, {
      cookie,
      body: { role: "manager" },
    });
    expect(demoted.status).toBe(200);
    expect(demoted.body.role).toBe("manager");
    const promoted = await request("PATCH", `/api/v1/users/${other.id}`, { cookie, body: { role: "admin" } });
    expect(promoted.body.role).toBe("admin");

    // Someone else demoted me meanwhile (a concurrent change): I can't remove the last one.
    await getDb().update(users).set({ role: "member" }).where(eq(users.id, me.id));
    const last = await request("PATCH", `/api/v1/users/${other.id}`, { cookie, body: { isActive: false } });
    // My session now belongs to a member.
    expect(last.status).toBe(403);
    await getDb().update(users).set({ role: "admin", isActive: false }).where(eq(users.id, me.id));
    await expect(
      updateUser(contextFor({ ...me, role: "admin" }), other.id, { role: "member" }),
    ).rejects.toMatchObject({
      status: 409,
    });

    const roles = (await auditActions(other.id)).filter((row) => row.action === "user.role_changed");
    expect(roles.map((row) => row.changes)).toEqual([
      { role: ["admin", "manager"] },
      { role: ["manager", "admin"] },
    ]);
    expect(roles.every((row) => row.category === "security")).toBe(true);
  });

  it("deactivation ends sessions and invitations; reactivation restores neither", async () => {
    const { cookie } = await admin();
    const person = await createUser({ password: PASSWORD });
    const personCookie = await signIn(person.email, PASSWORD);
    expect((await request("GET", "/api/v1/me", { cookie: personCookie })).status).toBe(200);
    await getDb()
      .insert(invitations)
      .values({ userId: person.id, tokenHash: "x".repeat(64), expiresAt: new Date(Date.now() + 86_400_000) });

    const off = await request("PATCH", `/api/v1/users/${person.id}`, { cookie, body: { isActive: false } });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({
      isActive: false,
      status: "inactive",
      activeSessions: 0,
      invitation: null,
    });
    expect(await getDb().select().from(sessions).where(eq(sessions.userId, person.id))).toHaveLength(0);
    expect((await request("GET", "/api/v1/me", { cookie: personCookie })).status).toBe(401);
    await expect(signIn(person.email, PASSWORD)).rejects.toThrow();

    const on = await request("PATCH", `/api/v1/users/${person.id}`, { cookie, body: { isActive: true } });
    expect(on.body.isActive).toBe(true);
    expect((await request("GET", "/api/v1/me", { cookie: personCookie })).status).toBe(401);
    expect((await signIn(person.email, PASSWORD)).length).toBeGreaterThan(0);

    const actions = (await auditActions(person.id)).map((row) => row.action);
    expect(actions).toEqual(["sign_in", "user.deactivated", "sign_in.blocked", "user.activated", "sign_in"]);
  });

  it("revokes all sessions of a person immediately", async () => {
    const { cookie } = await admin();
    const person = await createUser({ password: PASSWORD });
    const first = await signIn(person.email, PASSWORD);
    const second = await signIn(person.email, PASSWORD);
    const listed = await request("GET", `/api/v1/users/${person.id}`, { cookie });
    expect(listed.body.activeSessions).toBe(2);
    const revoked = await request("POST", `/api/v1/users/${person.id}/revoke-sessions`, { cookie });
    expect(revoked.body).toEqual({ revoked: 2 });
    expect((await request("GET", "/api/v1/me", { cookie: first })).status).toBe(401);
    expect((await request("GET", "/api/v1/me", { cookie: second })).status).toBe(401);
    const [entry] = (await auditActions(person.id)).filter((row) => row.action === "user.sessions_revoked");
    expect(entry).toMatchObject({ category: "security", changes: { count: 2 } });
  });

  it("replaces team memberships of active teams and audits each change", async () => {
    const { cookie } = await admin();
    const north = await createTeam("North");
    const south = await createTeam("South");
    const old = await createTeam("Old");
    const person = await createUser({ teams: [{ id: north.id }, { id: old.id }] });
    await getDb().update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, old.id));

    const changed = await request("PATCH", `/api/v1/users/${person.id}`, {
      cookie,
      body: { teams: [{ id: south.id, lead: true }] },
    });
    expect(changed.status).toBe(200);
    const memberships = await getDb().select().from(teamMembers).where(eq(teamMembers.userId, person.id));
    expect(memberships.map((row) => [row.teamId, row.role]).sort()).toEqual(
      [
        [old.id, "member"],
        [south.id, "lead"],
      ].sort(),
    );
    const lead = await request("PATCH", `/api/v1/users/${person.id}`, {
      cookie,
      body: { teams: [{ id: south.id, lead: false }] },
    });
    expect(lead.body.teams.find((team: { id: string }) => team.id === south.id).role).toBe("member");
    const entries = await getDb()
      .select({ action: auditLog.action, entityId: auditLog.entityId })
      .from(auditLog)
      .where(and(eq(auditLog.subjectUserId, person.id), eq(auditLog.entityType, "team")))
      .orderBy(auditLog.createdAt);
    // The first two come from one transaction and share a timestamp.
    expect(entries.slice(0, 2)).toEqual(
      expect.arrayContaining([
        { action: "team.member_added", entityId: south.id },
        { action: "team.member_removed", entityId: north.id },
      ]),
    );
    expect(entries.slice(2)).toEqual([{ action: "team.member_role_changed", entityId: south.id }]);
  });
});
