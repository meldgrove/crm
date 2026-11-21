import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { accounts, users } from "../db/schema";
import { resetConfigForTests } from "../config";
import { createUser, request, resetDatabase } from "../test/helpers";

const ORIGIN = { origin: "http://localhost:3000" };

/** A minimal OAuth provider: every code signs in the person in `profile`. */
let profile = {
  id: "subject-1",
  sub: "subject-1",
  email: "someone@example.org",
  email_verified: true,
  name: "Someone",
};
let provider: Server;

beforeAll(async () => {
  provider = createServer((req, res) => {
    const base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/openid-configuration") {
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          userinfo_endpoint: `${base}/userinfo`,
        }),
      );
    } else if (req.url === "/token") {
      res.end(JSON.stringify({ access_token: "access", token_type: "Bearer", expires_in: 3600 }));
    } else if (req.url === "/userinfo") {
      res.end(JSON.stringify(profile));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  process.env.OIDC_ISSUER = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  process.env.OIDC_CLIENT_ID = "crm";
  process.env.OIDC_CLIENT_SECRET = "secret";
  delete process.env.OIDC_AUTO_CREATE_USERS;
  resetConfigForTests();
});

afterAll(async () => {
  await new Promise((resolve) => provider.close(resolve));
});

beforeEach(resetDatabase);

/** Starts a sign-in with the provider and follows its callback; returns where the CRM sends the browser. */
async function signInWithProvider(body: Record<string, unknown>) {
  const started = await request("POST", "/api/auth/sign-in/social", {
    headers: ORIGIN,
    body: { provider: "oidc", callbackURL: "/", ...body },
  });
  expect(started.status).toBe(200);
  const state = new URL(started.body.url).searchParams.get("state")!;
  const cookie = started.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const callback = await request(
    "GET",
    `/api/auth/callback/oidc?code=code&state=${encodeURIComponent(state)}`,
    {
      headers: { cookie },
    },
  );
  return callback.headers.get("location") ?? "";
}

describe("single sign-on without OIDC_AUTO_CREATE_USERS", () => {
  it("creates no account for an unknown person, even when the sign-in asks for one", async () => {
    profile = { ...profile, id: "stranger", sub: "stranger", email: "stranger@example.org" };
    for (const body of [{}, { requestSignUp: true }]) {
      expect(await signInWithProvider(body)).toContain("error=signup_disabled");
    }
    expect(await getDb().select().from(users).where(eq(users.email, "stranger@example.org"))).toEqual([]);
  });

  it("signs in an invited person and links the provider account", async () => {
    const invited = await createUser({ email: "invited@example.org" });
    profile = { ...profile, id: "invited", sub: "invited", email: "invited@example.org" };
    expect(await signInWithProvider({})).toBe("/");
    const linked = await getDb().select().from(accounts).where(eq(accounts.userId, invited.id));
    expect(linked.map((account) => account.providerId)).toEqual(["oidc"]);
  });
});
