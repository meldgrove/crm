import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/client";
import { rateLimitBuckets } from "../db/schema";
import { resetConfigForTests } from "../config";
import { sha256 } from "../core/crypto";
import { request, resetDatabase } from "../test/helpers";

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
});
