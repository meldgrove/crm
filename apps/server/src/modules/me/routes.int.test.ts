import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { accounts, auditLog, sessions, settings, users } from "../../db/schema";
import { auth } from "../../auth/auth";
import { contextFor, createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { getMe } from "./service";

const PASSWORD = "correct-horse-battery";
const ORIGIN = { origin: "http://localhost:3000" };

/** RFC 4648 base32 → bytes. */
function base32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) for an otpauth:// URI. */
function totp(uri: string, at = Date.now()): string {
  const secret = base32(new URL(uri).searchParams.get("secret")!);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac("sha1", secret).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const code =
    (((digest[offset]! & 127) << 24) |
      (digest[offset + 1]! << 16) |
      (digest[offset + 2]! << 8) |
      digest[offset + 3]!) %
    1_000_000;
  return String(code).padStart(6, "0");
}

/** Name=value pairs of Set-Cookie headers, without deleted cookies. */
function cookiesOf(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((value) => value.split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

async function securityActions(userId: string) {
  const rows = await getDb()
    .select({ action: auditLog.action, changes: auditLog.changes })
    .from(auditLog)
    .where(and(eq(auditLog.subjectUserId, userId), eq(auditLog.category, "security")))
    .orderBy(auditLog.createdAt);
  return rows;
}

describe("account security", () => {
  beforeEach(resetDatabase);

  it("enables TOTP and signs in with a generated code", async () => {
    const person = await createUser({ password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);

    const enabled = await auth().api.enableTwoFactor({
      body: { password: PASSWORD },
      headers: new Headers({ cookie, ...ORIGIN }),
    });
    if (enabled.method !== "totp") throw new Error("expected TOTP");
    expect(enabled.backupCodes.length).toBeGreaterThan(5);
    const uri = enabled.totpURI;
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    // Not active until the first code is confirmed.
    const [before] = await getDb().select().from(users).where(eq(users.id, person.id));
    expect(before!.twoFactorEnabled).toBe(false);

    const confirmed = await auth().api.verifyTOTP({
      body: { code: totp(uri) },
      headers: new Headers({ cookie, ...ORIGIN }),
      asResponse: true,
    });
    expect(confirmed.status).toBe(200);
    const [after] = await getDb().select().from(users).where(eq(users.id, person.id));
    expect(after!.twoFactorEnabled).toBe(true);

    // Password alone no longer signs in: the response asks for the second factor.
    const first = await request("POST", "/api/auth/sign-in/email", {
      body: { email: person.email, password: PASSWORD },
      headers: ORIGIN,
    });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRedirect).toBe(true);
    const challenge = cookiesOf(first.headers);
    expect(challenge).toContain("two_factor");
    expect(challenge).not.toContain("session_token");

    const wrong = await auth().api.verifyTOTP({
      body: { code: totp(uri) === "000000" ? "111111" : "000000" },
      headers: new Headers({ cookie: challenge, ...ORIGIN }),
      asResponse: true,
    });
    expect(wrong.status).toBe(401);

    const second = await request("POST", "/api/auth/two-factor/verify-totp", {
      cookie: challenge,
      body: { code: totp(uri) },
    });
    expect(second.status).toBe(200);
    const session = cookiesOf(second.headers);
    const me = await request("GET", "/api/v1/me", { cookie: session });
    expect(me.status).toBe(200);
    expect(me.body.user.twoFactorEnabled).toBe(true);

    const actions = (await securityActions(person.id)).map((row) => [row.action, row.changes.method]);
    expect(actions).toEqual([
      ["sign_in", "password"],
      ["user.two_factor_enabled", undefined],
      ["sign_in", "two_factor"],
    ]);

    // Recovery: an administrator turns it off; the person is signed out and needs only the password.
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const adminCookie = await signIn(admin.email, PASSWORD);
    expect(
      (await request("POST", `/api/v1/users/${admin.id}/reset-two-factor`, { cookie: adminCookie })).status,
    ).toBe(409);
    const reset = await request("POST", `/api/v1/users/${person.id}/reset-two-factor`, {
      cookie: adminCookie,
    });
    expect(reset.status).toBe(200);
    expect(reset.body.twoFactorEnabled).toBe(false);
    expect((await request("GET", "/api/v1/me", { cookie: session })).status).toBe(401);
    expect((await signIn(person.email, PASSWORD)).length).toBeGreaterThan(0);
    expect(
      (await request("POST", `/api/v1/users/${person.id}/reset-two-factor`, { cookie: adminCookie })).status,
    ).toBe(409);
  });

  it("asks trusted browsers for the second factor again after access was ended", async () => {
    const person = await createUser({ password: PASSWORD });
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const adminCookie = await signIn(admin.email, PASSWORD);
    const headers = new Headers({ cookie: await signIn(person.email, PASSWORD), ...ORIGIN });
    const enabled = await auth().api.enableTwoFactor({ body: { password: PASSWORD }, headers });
    if (enabled.method !== "totp") throw new Error("expected TOTP");
    await auth().api.verifyTOTP({ body: { code: totp(enabled.totpURI) }, headers });

    const password = async (cookie = "") => {
      const response = await auth().api.signInEmail({
        body: { email: person.email, password: PASSWORD },
        headers: new Headers({ cookie, ...ORIGIN }),
        asResponse: true,
      });
      return { headers: response.headers, body: (await response.json()) as { twoFactorRedirect?: boolean } };
    };
    /** Signs in with a code and trusts the browser. Returns its cookies. */
    const trust = async () => {
      const second = await auth().api.verifyTOTP({
        body: { code: totp(enabled.totpURI), trustDevice: true },
        headers: new Headers({ cookie: cookiesOf((await password()).headers), ...ORIGIN }),
        asResponse: true,
      });
      expect(second.status).toBe(200);
      return cookiesOf(second.headers);
    };
    const trusted = (cookies: string) => cookies.split("; ").find((pair) => pair.includes("trust_device"))!;

    // Trusted: the password is enough. The browser gets a new cookie each time.
    let browser = await trust();
    const again = await password(trusted(browser));
    expect(again.body.twoFactorRedirect).toBeUndefined();
    browser = cookiesOf(again.headers);
    expect((await request("GET", "/api/v1/me", { cookie: browser })).status).toBe(200);

    await request("POST", `/api/v1/users/${person.id}/revoke-sessions`, { cookie: adminCookie });
    expect((await password(trusted(browser))).body.twoFactorRedirect).toBe(true);

    browser = await trust();
    expect((await request("POST", "/api/v1/me/sign-out-everywhere", { cookie: browser })).status).toBe(200);
    expect((await password(trusted(browser))).body.twoFactorRedirect).toBe(true);
  });

  it("refuses an ended session at the authentication endpoints too", async () => {
    const person = await createUser({ password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);
    const passkeys = () => request("GET", "/api/auth/passkey/list-user-passkeys", { cookie });
    expect((await passkeys()).status).toBe(200);
    await getDb().delete(sessions).where(eq(sessions.userId, person.id));
    expect((await passkeys()).status).toBe(401);
  });

  it("changes a name only through the API, which limits its length", async () => {
    const person = await createUser({ name: "Ada", password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);
    const body = { name: "x".repeat(5000) };
    expect((await request("POST", "/api/auth/update-user", { cookie, body })).status).toBe(404);
    expect((await request("PATCH", "/api/v1/me", { cookie, body })).status).toBe(422);
    const [user] = await getDb().select().from(users).where(eq(users.id, person.id));
    expect(user!.name).toBe("Ada");
  });

  it("requires two-factor setup when the organization asks for it", async () => {
    const person = await createUser({ password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);
    expect((await request("GET", "/api/v1/me", { cookie })).body.security.twoFactorRequired).toBe(false);

    await getDb().insert(settings).values({ key: "requireTwoFactor", value: true });
    const required = await request("GET", "/api/v1/me", { cookie });
    expect(required.body.security).toEqual({ hasPassword: true, hasSso: false, twoFactorRequired: true });
    expect((await request("GET", "/api/v1/contacts", { cookie })).status).toBe(403);
    expect((await request("GET", "/api/v1/me/sessions", { cookie })).status).toBe(403);
    const { token } = await createApiKey();
    expect((await request("GET", "/api/v1/contacts", { token })).status).toBe(200);

    const enrollment = await request("POST", "/api/auth/two-factor/enable", {
      cookie,
      body: { password: PASSWORD },
    });
    expect(enrollment.status).toBe(200);
    const confirmation = await request("POST", "/api/auth/two-factor/verify-totp", {
      cookie,
      body: { code: totp(enrollment.body.totpURI) },
    });
    expect(confirmation.status).toBe(200);
    const enrolledCookie = cookiesOf(confirmation.headers);
    expect((await request("GET", "/api/v1/contacts", { cookie: enrolledCookie })).status).toBe(200);
    expect(
      (await request("GET", "/api/v1/me", { cookie: enrolledCookie })).body.security.twoFactorRequired,
    ).toBe(false);

    const pending = await createUser({ password: PASSWORD });
    const pendingCookie = await signIn(pending.email, PASSWORD);
    const otherDeviceCookie = await signIn(pending.email, PASSWORD);
    const otherDeviceSession = await request("GET", "/api/v1/me", { cookie: otherDeviceCookie });
    expect(otherDeviceSession.status).toBe(200);
    const [otherDevice] = await getDb()
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, pending.id))
      .orderBy(desc(sessions.createdAt))
      .limit(1);
    expect(
      (await request("DELETE", `/api/v1/me/sessions/${otherDevice!.id}`, { cookie: pendingCookie })).status,
    ).toBe(200);
    expect((await request("GET", "/api/v1/me", { cookie: otherDeviceCookie })).status).toBe(401);
    expect((await request("POST", "/api/v1/me/sign-out-everywhere", { cookie: pendingCookie })).status).toBe(
      200,
    );

    // Single sign-on only: the identity provider handles the second factor.
    const ssoOnly = await createUser();
    await getDb().insert(accounts).values({ accountId: "subject-1", providerId: "oidc", userId: ssoOnly.id });
    const me = await getMe(contextFor(ssoOnly));
    expect(me.security).toEqual({ hasPassword: false, hasSso: true, twoFactorRequired: false });
  });

  it("lists and ends the person's own sessions", async () => {
    const person = await createUser({ password: PASSWORD });
    const other = await createUser({ password: PASSWORD });
    const otherCookie = await signIn(other.email, PASSWORD);
    const laptop = await signIn(person.email, PASSWORD);
    const phone = await signIn(person.email, PASSWORD);

    const listed = await request("GET", "/api/v1/me/sessions", { cookie: laptop });
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(2);
    const current = listed.body.items.find((item: { current: boolean }) => item.current);
    const phoneSession = listed.body.items.find((item: { current: boolean }) => !item.current);
    expect(current).toBeDefined();

    // Someone else's session is not found.
    const [foreign] = await getDb().select().from(sessions).where(eq(sessions.userId, other.id));
    expect((await request("DELETE", `/api/v1/me/sessions/${foreign!.id}`, { cookie: laptop })).status).toBe(
      404,
    );
    expect((await request("GET", "/api/v1/me", { cookie: otherCookie })).status).toBe(200);

    expect(
      (await request("DELETE", `/api/v1/me/sessions/${phoneSession.id}`, { cookie: laptop })).status,
    ).toBe(200);
    expect((await request("GET", "/api/v1/me", { cookie: phone })).status).toBe(401);
    expect((await request("GET", "/api/v1/me", { cookie: laptop })).status).toBe(200);

    const everywhere = await request("POST", "/api/v1/me/sign-out-everywhere", { cookie: laptop });
    expect(everywhere.status).toBe(200);
    expect(everywhere.body).toEqual({ revoked: 1 });
    expect(everywhere.headers.getSetCookie().some((value) => /session_token=;/.test(value))).toBe(true);
    expect((await request("GET", "/api/v1/me", { cookie: laptop })).status).toBe(401);
    expect((await request("GET", "/api/v1/me", { cookie: otherCookie })).status).toBe(200);

    const actions = (await securityActions(person.id)).map((row) => row.action);
    expect(actions.filter((action) => action !== "sign_in")).toEqual([
      "user.session_revoked",
      "user.sessions_revoked",
    ]);
  });

  it("records password changes and failed sign-ins without recording strangers", async () => {
    const person = await createUser({ password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);
    const changed = await request("POST", "/api/auth/change-password", {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: "another-long-password" },
    });
    expect(changed.status).toBe(200);
    const failed = await request("POST", "/api/auth/sign-in/email", {
      body: { email: person.email, password: PASSWORD },
      headers: ORIGIN,
    });
    expect(failed.status).toBe(401);
    await request("POST", "/api/auth/sign-in/email", {
      body: { email: "nobody@example.org", password: PASSWORD },
      headers: ORIGIN,
    });
    const actions = (await securityActions(person.id)).map((row) => row.action);
    expect(actions).toEqual(["sign_in", "user.password_changed", "sign_in.failed"]);
    const all = await getDb().select().from(auditLog);
    expect(JSON.stringify(all)).not.toContain("nobody@example.org");
  });

  it("validates preferences", async () => {
    const person = await createUser({ password: PASSWORD });
    const cookie = await signIn(person.email, PASSWORD);
    const bad = await request("PATCH", "/api/v1/me", {
      cookie,
      body: { preferences: { timeZone: "Mars/Base" } },
    });
    expect(bad.status).toBe(422);
    const good = await request("PATCH", "/api/v1/me", {
      cookie,
      body: { preferences: { timeZone: "America/New_York", dateFormat: "month-first", theme: "dark" } },
    });
    expect(good.body.preferences).toMatchObject({
      timeZone: "America/New_York",
      dateFormat: "month-first",
      theme: "dark",
      locale: "en",
    });
  });
});
