import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, settings } from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "correct-horse-battery";

describe("organization settings", () => {
  beforeEach(resetDatabase);

  it("returns every catalog entry with defaults and saves partial changes", async () => {
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const cookie = await signIn(admin.email, PASSWORD);
    const current = await request("GET", "/api/v1/settings", { cookie });
    expect(current.status).toBe(200);
    expect(current.body.values).toMatchObject({
      defaultCurrency: "EUR",
      brandColor: "#2563eb",
      requireTwoFactor: false,
      publicEventsPage: true,
    });
    expect(Object.keys(current.body.defaults)).toEqual(Object.keys(current.body.values));

    const saved = await request("PUT", "/api/v1/settings", {
      cookie,
      body: {
        organizationName: "Example Friends",
        defaultTimeZone: "Pacific/Auckland",
        requireTwoFactor: true,
        emailSignatureHtml:
          '<p onclick="x()">Kind regards<script>alert(1)</script> <a href="javascript:alert(1)">x</a></p>',
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.values).toMatchObject({
      organizationName: "Example Friends",
      defaultTimeZone: "Pacific/Auckland",
      requireTwoFactor: true,
      defaultCurrency: "EUR",
    });
    const signature = saved.body.values.emailSignatureHtml as string;
    expect(signature).toContain("Kind regards");
    expect(signature).not.toMatch(/script|onclick|javascript/);

    const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.action, "settings.updated"));
    expect(entry!.category).toBe("security");
    expect(entry!.changes).toMatchObject({
      requireTwoFactor: [false, true],
      organizationName: [expect.any(String), "Example Friends"],
    });

    // Saving the same values changes nothing and writes no entry.
    await request("PUT", "/api/v1/settings", { cookie, body: { organizationName: "Example Friends" } });
    expect(await getDb().select().from(auditLog).where(eq(auditLog.action, "settings.updated"))).toHaveLength(
      1,
    );
    expect((await request("GET", "/api/v1/me", { cookie })).body.organization.name).toBe("Example Friends");
  });

  it("validates every key and rejects unknown ones without saving anything", async () => {
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const cookie = await signIn(admin.email, PASSWORD);
    const response = await request("PUT", "/api/v1/settings", {
      cookie,
      body: {
        organizationName: "Fine",
        brandColor: "blue",
        defaultCurrency: "euro",
        defaultTimeZone: "Nowhere/Town",
        logoUrl: "not a url",
        publicEventsPage: "yes",
        madeUp: 1,
      },
    });
    expect(response.status).toBe(422);
    expect(Object.keys(response.body.error.fields).sort()).toEqual(
      ["brandColor", "defaultCurrency", "defaultTimeZone", "logoUrl", "madeUp", "publicEventsPage"].sort(),
    );
    expect(await getDb().select().from(settings)).toHaveLength(0);
    const cleared = await request("PUT", "/api/v1/settings", { cookie, body: { logoUrl: "" } });
    expect(cleared.status).toBe(200);
  });

  it("is for signed-in administrators only", async () => {
    const member = await createUser({ role: "manager", password: PASSWORD });
    const cookie = await signIn(member.email, PASSWORD);
    expect((await request("GET", "/api/v1/settings", { cookie })).status).toBe(403);
    expect(
      (await request("PUT", "/api/v1/settings", { cookie, body: { organizationName: "X" } })).status,
    ).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/settings", { token })).status).toBe(403);
  });
});
