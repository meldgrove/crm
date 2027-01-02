import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { ACCESS_LEVELS } from "@crm/shared/roles";
import { getDb } from "../db/client";
import { contacts, objectGrants } from "../db/schema";
import { accessWhere, levelFor, permits } from "./rule";
import { fewVisible, loadScope, visibleCount, visibleWhere } from "./records";
import { contextFor, createApiKey, createTeam, createUser, resetDatabase } from "../test/helpers";
import type { Principal } from "../auth/principal";

/** The SQL rendering of the rule must agree with the in-memory rendering for every case. */
describe("access rule: SQL agrees with memory", () => {
  beforeEach(resetDatabase);

  it("matches across owners, teams, grants and roles", async () => {
    const db = getDb();
    const teamA = await createTeam("A");
    const teamB = await createTeam("B");
    const owner = await createUser();
    const member = await createUser({ teams: [{ id: teamA.id }] });
    const lead = await createUser({ teams: [{ id: teamA.id, role: "lead" }] });
    const viewer = await createUser({ role: "viewer", teams: [{ id: teamA.id }] });
    const outsider = await createUser({ teams: [{ id: teamB.id }] });
    const { principal: key } = await createApiKey();
    const principals: Principal[] = [owner, member, lead, viewer, outsider, key];

    const rows = await db
      .insert(contacts)
      .values([
        { firstName: "Owned", ownerId: owner.id },
        { firstName: "Team", teamId: teamA.id },
        { firstName: "Org-wide" },
        { firstName: "User grant" },
        { firstName: "Key grant" },
        { firstName: "Team B grant" },
        { firstName: "Private" },
      ])
      .returning({ id: contacts.id });
    const id = (index: number) => rows[index]!.id;
    await db.insert(objectGrants).values([
      { entityType: "contact", entityId: id(2), principalType: "team", principalId: null, level: "read" },
      {
        entityType: "contact",
        entityId: id(3),
        principalType: "user",
        principalId: outsider.id,
        level: "write",
      },
      {
        entityType: "contact",
        entityId: id(4),
        principalType: "api_key",
        principalId: key.id,
        level: "manage",
      },
      {
        entityType: "contact",
        entityId: id(5),
        principalType: "team",
        principalId: teamB.id,
        level: "write",
      },
    ]);

    for (const principal of principals) {
      for (const level of ACCESS_LEVELS) {
        const visible = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              accessWhere(
                principal,
                "contact",
                { id: contacts.id, ownerId: contacts.ownerId, teamId: contacts.teamId },
                level,
              ),
            ),
          );
        const sqlIds = new Set(visible.map((row) => row.id));
        for (const row of rows) {
          const scope = (await loadScope(db, "contact", row.id))!;
          expect(sqlIds.has(row.id), `${principal.kind} ${principal.name} ${level} ${row.id}`).toBe(
            permits(principal, scope, level),
          );
        }
      }
    }
    // Spot checks of the expected outcome.
    const team = (await loadScope(db, "contact", id(1)))!;
    expect(levelFor(member, team)).toBe("write");
    expect(levelFor(lead, team)).toBe("manage");
    expect(levelFor(viewer, team)).toBe("read");
    expect(levelFor(outsider, team)).toBeNull();
    const [privateRow] = await db
      .select()
      .from(contacts)
      .where(eq(contacts.id, id(6)));
    expect(privateRow).toBeDefined();
  });

  it("counts a record once, however many rules make it readable", async () => {
    const db = getDb();
    const teamA = await createTeam("A");
    const teamB = await createTeam("B");
    const member = await createUser({ teams: [{ id: teamA.id }, { id: teamB.id }] });
    const viewer = await createUser({ role: "viewer", teams: [{ id: teamA.id }] });
    const outsider = await createUser();
    const admin = await createUser({ role: "admin" });
    const { principal: key } = await createApiKey();

    // Every combination of owner, team, grants and deletion.
    const cases = [null, member.id, viewer.id].flatMap((ownerId) =>
      [null, teamA.id].flatMap((teamId) =>
        [0, 1, 2, 3, 4, 5, 6, 7].flatMap((grants) =>
          [null, new Date()].map((deletedAt) => ({ ownerId, teamId, grants, deletedAt })),
        ),
      ),
    );
    const rows = await db
      .insert(contacts)
      .values(
        cases.map(({ ownerId, teamId, deletedAt }, i) => ({ lastName: `C${i}`, ownerId, teamId, deletedAt })),
      )
      .returning({ id: contacts.id });
    const grant = (
      entityId: string,
      principalType: "user" | "team" | "api_key",
      principalId: string | null,
    ) => ({
      entityType: "contact" as const,
      entityId,
      principalType,
      principalId,
      level: "read" as const,
    });
    await db
      .insert(objectGrants)
      .values(
        cases.flatMap(({ grants }, i) => [
          ...(grants & 1 ? [grant(rows[i]!.id, "user", member.id)] : []),
          ...(grants & 2 ? [grant(rows[i]!.id, "team", teamB.id)] : []),
          ...(grants & 4 ? [grant(rows[i]!.id, "team", null), grant(rows[i]!.id, "api_key", key.id)] : []),
        ]),
      );

    for (const principal of [member, viewer, outsider, admin, key]) {
      const ctx = contextFor(principal);
      for (const also of [undefined, sql`${contacts.lastName} like '%1%'`]) {
        const listed = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(visibleWhere(ctx, "contact"), also));
        const counted = await db.execute<{ n: number }>(
          sql`select ${visibleCount(ctx, "contact", also)} as n`,
        );
        expect(listed.length).toBeGreaterThan(0);
        expect(counted.rows[0]!.n, principal.name).toBe(listed.length);
      }
    }

    const ids = async (ctx: ReturnType<typeof contextFor>) =>
      (await db.select({ id: contacts.id }).from(contacts).where(visibleWhere(ctx, "contact"))).map(
        (row) => row.id,
      );
    for (const principal of [member, viewer, outsider, key]) {
      const ctx = contextFor(principal);
      const few = (await fewVisible(ctx, "contact"))!;
      const picked = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(sql`${contacts.id} = any(${few})`);
      expect(picked.map((row) => row.id).sort(), principal.name).toEqual((await ids(ctx)).sort());
      const none = await db.execute(
        sql`select 1 where gen_random_uuid() = any(${await fewVisible(ctx, "deal")})`,
      );
      expect(none.rows).toEqual([]);
    }
    expect(await fewVisible(contextFor(admin), "contact")).toBeUndefined();
    await db
      .insert(contacts)
      .values(Array.from({ length: 2001 }, (_, i) => ({ lastName: `Many ${i}`, ownerId: outsider.id })));
    expect(await fewVisible(contextFor(outsider), "contact")).toBeUndefined();
  });
});
