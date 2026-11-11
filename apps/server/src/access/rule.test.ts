import { describe, expect, it } from "vitest";
import { levelFor, type RecordScope } from "./rule";
import type { Principal } from "../auth/principal";

const user = (overrides: Partial<Extract<Principal, { kind: "user" }>> = {}): Principal => ({
  kind: "user",
  id: "u1",
  role: "member",
  name: "U",
  email: "u@example.org",
  teamIds: [],
  leadTeamIds: [],
  ...overrides,
});
const scope = (overrides: Partial<RecordScope> = {}): RecordScope => ({
  ownerId: null,
  teamId: null,
  grants: [],
  ...overrides,
});

describe("levelFor", () => {
  it("gives administrators and the system manage on everything", () => {
    expect(levelFor(user({ role: "admin" }), scope())).toBe("manage");
    expect(levelFor({ kind: "system", id: null, role: "admin", name: "S" }, scope())).toBe("manage");
  });

  it("gives owners manage, capped at read for viewers", () => {
    expect(levelFor(user(), scope({ ownerId: "u1" }))).toBe("manage");
    expect(levelFor(user({ role: "viewer" }), scope({ ownerId: "u1" }))).toBe("read");
  });

  it("gives team members write and leads or managers manage", () => {
    expect(levelFor(user({ teamIds: ["t1"] }), scope({ teamId: "t1" }))).toBe("write");
    expect(levelFor(user({ teamIds: ["t1"], leadTeamIds: ["t1"] }), scope({ teamId: "t1" }))).toBe("manage");
    expect(levelFor(user({ role: "manager", teamIds: ["t1"] }), scope({ teamId: "t1" }))).toBe("manage");
    expect(levelFor(user({ teamIds: ["t2"] }), scope({ teamId: "t1" }))).toBeNull();
  });

  it("applies user, team, organization and API key grants", () => {
    expect(
      levelFor(user(), scope({ grants: [{ principalType: "user", principalId: "u1", level: "read" }] })),
    ).toBe("read");
    expect(
      levelFor(
        user({ teamIds: ["t1"] }),
        scope({ grants: [{ principalType: "team", principalId: "t1", level: "write" }] }),
      ),
    ).toBe("write");
    expect(
      levelFor(user(), scope({ grants: [{ principalType: "team", principalId: null, level: "read" }] })),
    ).toBe("read");
    const key: Principal = { kind: "api_key", id: "k1", role: "member", name: "K", scopes: [] };
    expect(
      levelFor(key, scope({ grants: [{ principalType: "api_key", principalId: "k1", level: "write" }] })),
    ).toBe("write");
    expect(
      levelFor(key, scope({ grants: [{ principalType: "user", principalId: "k1", level: "write" }] })),
    ).toBeNull();
  });

  it("takes the highest applicable level", () => {
    const grants = [
      { principalType: "team" as const, principalId: null, level: "read" as const },
      { principalType: "user" as const, principalId: "u1", level: "manage" as const },
    ];
    expect(levelFor(user(), scope({ grants }))).toBe("manage");
  });
});
