import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ACCESS_LEVELS } from "@crm/shared/roles";
import { getDb } from "../db/client";
import { contacts, objectGrants } from "../db/schema";
import { accessWhere, levelFor, permits } from "./rule";
import { loadScope } from "./records";
import { createApiKey, createTeam, createUser, resetDatabase } from "../test/helpers";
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
});
