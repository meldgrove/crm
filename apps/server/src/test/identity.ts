import { vi } from "vitest";
import type { UserPrincipal } from "../auth/principal";
import { resetConfigForTests } from "../config";
import { getDb } from "../db/client";
import { staffLinks, staffPolicies } from "../db/schema";

const ISSUER = "https://login.example.org";

/**
 * Sign-in through a provider: the CRM knows the person's rights for a limited
 * time only. Undo with `vi.unstubAllEnvs()` and `resetConfigForTests()`.
 */
export async function signInThrough(provider: "external" | "iam", user: UserPrincipal) {
  vi.stubEnv("OIDC_ISSUER", ISSUER);
  vi.stubEnv("OIDC_CLIENT_ID", "crm");
  vi.stubEnv("OIDC_CLIENT_SECRET", "example");
  vi.stubEnv("IAM_NATIVE", provider === "iam" ? "1" : "0");
  resetConfigForTests();
  await getDb().update(staffPolicies).set({ active: false });
  const [policy] = await getDb()
    .insert(staffPolicies)
    .values({
      policy: {
        mode: "groups",
        issuer: ISSUER,
        clientId: "crm",
        maxAgeSeconds: 600,
        claim: "groups",
        roles: [{ group: "staff", role: user.role }],
        teams: [],
        ...(provider === "iam" ? { native: true as const } : {}),
      },
    })
    .returning();
  await getDb()
    .insert(staffLinks)
    .values({
      revision: policy!.id,
      userId: user.id,
      subject: "subject-1",
      directoryRole: user.role,
      memberships: [],
      validUntil: new Date(Date.now() + 600_000),
      ...(provider === "iam" ? { nativeRevision: "v1", nativeGroups: ["staff"] } : {}),
    });
}

/** Changes what the CRM stored about the person's rights. */
export const setLink = (values: Partial<typeof staffLinks.$inferInsert>) =>
  getDb().update(staffLinks).set(values);

/** IAM's answer about a person it lets in. */
export const iamAnswer = (body: Record<string, unknown> = {}) =>
  Response.json({
    active: true,
    sub: "subject-1",
    groups: ["staff"],
    revision: "v1",
    protected: false,
    ...body,
  });
