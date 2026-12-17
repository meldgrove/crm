import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { auditLog, rateLimitBuckets } from "../db/schema";
import { resetConfigForTests } from "../config";
import { sha256 } from "../core/crypto";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../test/helpers";

const ADDRESS = "203.0.113.7";

beforeAll(() => {
  process.env.TRUST_PROXY = "1";
  resetConfigForTests();
});

afterAll(() => {
  delete process.env.TRUST_PROXY;
  resetConfigForTests();
});

beforeEach(resetDatabase);

it("records a change when the proxy forwards an address with a port", async () => {
  const admin = await createUser({ role: "admin", password: "long-enough-password" });
  const cookie = await signIn(admin.email, "long-enough-password");
  const created = await request("POST", "/api/v1/contacts", {
    cookie,
    headers: { "x-forwarded-for": `${ADDRESS}:4711` },
    body: { firstName: "Ada" },
  });
  expect(created.status).toBe(200);
  const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.entityId, created.body.id));
  expect(entry).toMatchObject({ action: "create", ipAddress: null });
});

// None of these can be stored or compared: the request is wrong, not the server.
it.each([
  "/api/v1/contacts?q=%00",
  "/api/v1/search?q=a%00b",
  `/api/v1/contacts?filter=${encodeURIComponent(
    JSON.stringify({
      connector: "and",
      groups: [
        {
          connector: "and",
          rules: [{ field: "createdAt", operator: "gt", value: "2026-02-30T00:00:00Z" }],
        },
      ],
    }),
  )}`,
])("answers 422 to a value PostgreSQL refuses (%s)", async (path) => {
  const { token } = await createApiKey({ role: "admin" });
  const response = await request("GET", path, { token });
  expect(response.status).toBe(422);
  expect(response.body.error.code).toBe("validation_error");
});

describe("rate limits of public pages", () => {
  it("count by a keyed hash of the client address, never the address", async () => {
    const headers = { "x-forwarded-for": ADDRESS };
    await request("GET", "/public/unsubscribe?token=nope", { headers });
    await request("GET", "/public/captcha/challenge", { headers });
    const keys = (await getDb().select({ key: rateLimitBuckets.key }).from(rateLimitBuckets)).map(
      (row) => row.key,
    );
    expect(keys).toHaveLength(2);
    // A plain hash of an IP address is reversed by trying every address.
    const plain = sha256(`address:${ADDRESS}`).slice(0, 32);
    for (const key of keys) {
      expect(key).not.toContain(ADDRESS);
      expect(key).not.toContain(plain);
    }
  });

  it("count an IPv6 network as one client", async () => {
    for (const address of ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:3::1"]) {
      await request("GET", "/public/captcha/challenge", { headers: { "x-forwarded-for": address } });
    }
    const counts = await getDb().select({ count: rateLimitBuckets.count }).from(rateLimitBuckets);
    expect(counts.map((row) => row.count).sort()).toEqual([1, 2]);
  });
});
