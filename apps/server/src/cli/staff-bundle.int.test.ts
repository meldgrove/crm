import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirmStaffIdentity, staffAccess } from "../auth/staff";
import { resetConfigForTests } from "../config";
import { getDb, getPool } from "../db/client";
import {
  auditLog,
  contacts,
  hubGrants,
  sessions,
  staffLinks,
  staffPolicies,
  switcherPairs,
  teamMembers,
  users,
} from "../db/schema";
import { createTeam, resetDatabase } from "../test/helpers";
import { runCli } from "./main";

const issuer = "https://login.example.org";
const client_id = "1234";
const first = { name: "First admin", email: "first@example.org", subject: "101" };
const grants = new Map<string, { groups: string[]; protected: boolean; revision: string }>();

beforeEach(async () => {
  vi.stubEnv("APP_URL", "https://crm.example.org");
  vi.stubEnv("IAM_NATIVE", "1");
  vi.stubEnv("IAM_BUNDLED", "1");
  vi.stubEnv("IAM_ORIGIN", "https://iam.example.org");
  vi.stubEnv("IAM_ZITADEL_TOKEN", "a".repeat(64));
  vi.stubEnv("OIDC_ISSUER", issuer);
  vi.stubEnv("OIDC_CLIENT_ID", client_id);
  vi.stubEnv("OIDC_CLIENT_SECRET", "separate-secret");
  resetConfigForTests();
  await resetDatabase();
  await getDb().delete(staffPolicies);
  grants.clear();
  grants.set(first.subject, { revision: "1:1", protected: true, groups: [] });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { sub } = JSON.parse(String(init.body)) as { sub: string };
    return Response.json(
      grants.has(sub) ? { active: true, issuer, client_id, sub, ...grants.get(sub) } : { active: false },
    );
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConfigForTests();
});

async function cli(args: string[], input: unknown = {}, refusal?: RegExp) {
  let out = "",
    error = "";
  const result = await runCli(["staff", ...args], {
    readStdin: async () => JSON.stringify(input),
    out: (s) => {
      out += s;
    },
    err: (s) => {
      error += s;
    },
  });
  if (refusal) {
    expect(result).not.toBe(0);
    expect(error).toMatch(refusal);
    expect(out).toBe("");
  } else expect(result, error).toBe(0);
  return JSON.parse(out || "{}") as {
    people: { id: string; to: string | null; role: string | null; reviewed: boolean; groups: string[] }[];
    review: string;
    revision: string;
  };
}

it("reviews the protected first administrator against the exact target and IAM approval", async () => {
  const db = getDb();
  const cmd = ["bundle-first"];
  await cli(cmd, { ...first, subject: "102" }, /approve/i);
  const grant = grants.get(first.subject)!;
  grant.protected = false;
  await cli(cmd, first, /protected/i);
  grant.protected = true;
  const { review } = await cli(cmd, first);
  expect(await db.select().from(users)).toHaveLength(0);
  grant.revision = "1:2";
  await cli([...cmd, "--review", review], first, /review/i);
  const fresh = await cli(cmd, first);
  const { revision } = await cli([...cmd, "--review", fresh.review], first);
  expect(await db.select().from(staffLinks)).toMatchObject([
    { revision, subject: first.subject, superadmin: true },
  ]);
  await cli(cmd, first, /empty/i);
  await cli(["bundle-inventory"], {}, /external/i);
});

async function source(local = false) {
  const db = getDb();
  const team = await createTeam();
  const [admin, member, disabled, never] = await db
    .insert(users)
    .values(
      ["admin", "member", "disabled", "never"].map((name) => ({
        name,
        email: name + "@example.org",
        isActive: name !== "disabled",
        role: (name === (local ? "admin" : "member") ? "admin" : "member") as "member" | "admin",
      })),
    )
    .returning();
  await db.insert(teamMembers).values({ teamId: team.id, userId: member!.id, role: "lead" });
  const base = { issuer: "https://id.example.org/org", clientId: "crm", maxAgeSeconds: 600 };
  const [policy] = await db
    .insert(staffPolicies)
    .values({
      policy: local
        ? { ...base, mode: "local" }
        : {
            ...base,
            mode: "groups",
            claim: "groups",
            roles: [
              { group: "owners", role: "superadmin" },
              { group: "staff", role: "member" },
            ],
            teams: [{ group: "leads", teamId: team.id, role: "lead" }],
          },
    })
    .returning();
  const revision = policy!.id;
  await db.insert(staffLinks).values([
    {
      revision,
      userId: admin!.id,
      subject: "owner",
      superadmin: local,
      directoryRole: local ? null : "superadmin",
      memberships: local ? null : [],
    },
    {
      revision,
      userId: member!.id,
      subject: "staff",
      directoryRole: local ? null : "member",
      memberships: local ? null : [{ teamId: team.id, role: "lead" }],
    },
    { revision, userId: disabled!.id, subject: "disabled" },
    { revision, userId: never!.id, subject: "never" },
  ]);
  const [contact] = await db
    .insert(contacts)
    .values({ firstName: "Example", ownerId: member!.id })
    .returning();
  const expiresAt = new Date(Date.now() + 60_000);
  await db.insert(sessions).values({ userId: member!.id, expiresAt, token: "old", staffRevision: revision });
  await db.insert(hubGrants).values({
    userId: member!.id,
    expiresAt,
    challenge: "old",
    codeHash: "hash",
    crmOrigin: "https://crm.example.org",
    hubOrigin: "https://hub.example.org",
  });
  await db.insert(switcherPairs).values({
    id: "hub",
    origin: "https://crm.example.org",
    peer: "https://hub.example.org",
    issuer: base.issuer,
    proof: "old",
  });
  const inventory = await cli(["bundle-inventory"]);
  for (const person of inventory.people) {
    person.reviewed = true;
    if (person.id === admin!.id) person.to = first.subject;
    if (person.id === member!.id) person.to = "102";
  }
  grants.set("102", { revision: "2:1", protected: true, groups: ["crm-staff", "crm-" + team.id + "-lead"] });
  return {
    inventory,
    revision,
    admin: admin!,
    member: member!,
    team,
    contact: contact!,
    disabled: disabled!,
    never: never!,
  };
}

it.each([true, false])(
  "preserves verified roles and ownership and retires old credentials (local=%s)",
  async (local) => {
    const db = getDb();
    const { inventory, admin, member, team, contact } = await source(local);
    const { review } = await cli(["bundle"], inventory);
    expect(await db.select().from(sessions)).toHaveLength(1);
    const { revision } = await cli(["bundle", "--review", review], inventory);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(await db.select().from(switcherPairs)).toHaveLength(0);
    expect((await db.select().from(hubGrants))[0]?.revokedAt).toBeInstanceOf(Date);
    expect(await db.select().from(contacts)).toMatchObject([{ id: contact.id, ownerId: member.id }]);
    expect(await db.select().from(users)).toHaveLength(4);
    expect(await db.select().from(staffLinks).where(eq(staffLinks.revision, revision))).toHaveLength(2);
    expect(await db.select().from(auditLog)).toMatchObject([{ action: "staff.bundle" }]);
    expect(await staffAccess(db, member.id)).toBeNull();
    const now = Math.floor(Date.now() / 1000);
    for (const [sub, id] of [
      [first.subject, admin.id],
      ["102", member.id],
    ] as const) {
      const signedIn = await db.transaction((tx) =>
        confirmStaffIdentity(tx, revision, {
          iss: issuer,
          sub,
          sid: "456",
          iat: now,
          auth_time: now,
          exp: now + 3600,
        }),
      );
      expect(signedIn?.userId).toBe(id);
    }
    expect(await staffAccess(db, admin.id)).toMatchObject({ role: "superadmin" });
    expect(await staffAccess(db, member.id)).toMatchObject({
      role: "member",
      memberships: [{ teamId: team.id, role: "lead" }],
    });
    await cli(["bundle", "--review", review], inventory, /external/i);
    await cli(["rollback", "--revision", revision], {}, /roll back/i);
  },
);

it("refuses changed permissions, incomplete evidence, stale plans and live database clients", async () => {
  const { inventory, revision, member, never, disabled } = await source();
  const cmd = ["bundle"];
  const { review } = await cli(cmd, inventory);
  const apply = [...cmd, "--review", review];
  for (const user of [never, disabled]) {
    const row = inventory.people.find((p) => p.id === user.id)!;
    row.to = "103";
    await cli(cmd, inventory, /unassigned/i);
    row.to = null;
  }
  const row = inventory.people.find((p) => p.id === member.id)!;
  row.role = "admin";
  await cli(cmd, inventory, /inventory/i);
  row.role = "member";
  row.reviewed = false;
  await cli(cmd, inventory, /review/i);
  row.reviewed = true;
  const grant = grants.get("102")!;
  grant.groups = ["crm-staff"];
  await cli(cmd, inventory, /groups/i);
  grant.groups = row.groups;
  grant.revision = "2:2";
  await cli(apply, inventory, /review/i);
  grant.revision = "2:1";
  vi.stubEnv("IAM_ORIGIN", "https://different.example.org");
  resetConfigForTests();
  await cli(apply, inventory, /inventory/i);
  vi.stubEnv("IAM_ORIGIN", "https://iam.example.org");
  resetConfigForTests();
  const other = await getPool().connect();
  try {
    await cli(apply, inventory, /offline/i);
  } finally {
    other.release(true);
  }
  expect(await getDb().select().from(staffPolicies)).toMatchObject([{ id: revision, active: true }]);
  expect(await getDb().select().from(sessions)).toHaveLength(1);
});

it("holds an ordinary user back without changing the source privileges or transferring a dormant account", async () => {
  const { inventory, member, admin } = await source();
  const held = inventory.people.find((p) => p.id === member.id)!;
  const owner = inventory.people.find((p) => p.id === admin.id)!;
  owner.to = null;
  await cli(["bundle"], inventory, /superadmin/i);
  owner.to = first.subject;
  held.to = null;
  const { review } = await cli(["bundle"], inventory);
  const { revision } = await cli(["bundle", "--review", review], inventory);
  expect(await getDb().select().from(staffLinks).where(eq(staffLinks.revision, revision))).toMatchObject([
    { userId: admin.id },
  ]);
  expect(await staffAccess(getDb(), member.id)).toBeNull();
});
