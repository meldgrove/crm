import { beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { systemEmailSchema } from "@crm/shared/api/system-email";
import { getDb } from "../../db/client";
import { auditLog, settings } from "../../db/schema";
import { decryptSecret } from "../../core/crypto";
import { mailTo, mailpitMessage, uniqueAddress } from "../../email/test-support";
import { clearTransportCache } from "../../email/transport";
import { fakeSmtp } from "../mailings/test-support";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";
const PATH = "/api/v1/system-email";

async function adminCookie(email = uniqueAddress("admin")) {
  const admin = await createUser({ role: "superadmin", email, password: PASSWORD });
  return { admin, cookie: await signIn(email, PASSWORD) };
}

describe("system email", () => {
  beforeEach(resetDatabase);

  it("stores the SMTP URL encrypted, shows only its server and keeps it when left out", async () => {
    const { admin, cookie } = await adminCookie();
    const empty = await request("GET", PATH, { cookie });
    expect(empty.status).toBe(200);
    expect(systemEmailSchema.parse(empty.body)).toEqual({
      hasSmtpUrl: false,
      smtpUrlHint: null,
      smtpUrlReadable: true,
      from: null,
      sender: { name: "Meldgrove CRM", email: "no-reply@localhost" },
    });

    // Nothing changed, nothing recorded.
    await request("PUT", PATH, { cookie, body: { from: null } });

    const url = "smtps://crm%40example.org:smtp-secret-123@smtp.example.org:465?requireTLS=true";
    const saved = await request("PUT", PATH, {
      cookie,
      body: { smtpUrl: url, from: "Example Nonprofit <crm@example.org>" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      hasSmtpUrl: true,
      smtpUrlHint: "smtps://…@smtp.example.org:465",
      from: "Example Nonprofit <crm@example.org>",
      sender: { name: "Example Nonprofit", email: "crm@example.org" },
    });
    expect(JSON.stringify(saved.body)).not.toContain("secret-123");
    const stored = async () => {
      const [row] = await getDb().select().from(settings).where(eq(settings.key, "systemEmail"));
      return row!;
    };
    expect(JSON.stringify(await stored())).not.toContain("secret-123");
    expect((await stored()).updatedBy).toBe(admin.id);
    const encrypted = ((await stored()).value as { smtpUrlEncrypted: string }).smtpUrlEncrypted;
    expect(decryptSecret(encrypted)).toBe(url);

    const kept = await request("PUT", PATH, { cookie, body: { from: "crm@example.org" } });
    expect(kept.body).toMatchObject({
      hasSmtpUrl: true,
      sender: { name: "Meldgrove CRM", email: "crm@example.org" },
    });
    const removed = await request("PUT", PATH, { cookie, body: { smtpUrl: null, from: "" } });
    expect(removed.body).toMatchObject({ hasSmtpUrl: false, smtpUrlHint: null, from: null });

    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, "system_email"))
      .orderBy(asc(auditLog.createdAt));
    expect(entries.map((entry) => [entry.action, entry.category, entry.changes])).toEqual([
      [
        "system_email.updated",
        "security",
        { smtpUrl: "(set)", from: [null, "Example Nonprofit <crm@example.org>"] },
      ],
      [
        "system_email.updated",
        "security",
        { from: ["Example Nonprofit <crm@example.org>", "crm@example.org"] },
      ],
      ["system_email.updated", "security", { smtpUrl: "(removed)", from: ["crm@example.org", null] }],
    ]);
    // The organization settings neither show nor take it.
    expect((await request("GET", "/api/v1/settings", { cookie })).body.values).not.toHaveProperty(
      "systemEmail",
    );
    expect((await request("PUT", "/api/v1/settings", { cookie, body: { systemEmail: {} } })).status).toBe(
      422,
    );
  });

  it("refuses a URL nodemailer would do something else with, and a sender that is none", async () => {
    const { cookie } = await adminCookie();
    const refused = await request("PUT", PATH, {
      cookie,
      body: { smtpUrl: "smtp://smtp.example.org?sendmail=true&path=/bin/sh", from: "nobody" },
    });
    expect(refused.status).toBe(422);
    expect(Object.keys(refused.body.error.fields).sort()).toEqual(["from", "smtpUrl"]);
    expect((await request("PUT", PATH, { cookie, body: { smtpUrl: "" } })).status).toBe(422);
    expect(await getDb().select().from(settings)).toHaveLength(0);
  });

  it("sends a test message to the administrator, and says why it could not", async () => {
    const { admin, cookie } = await adminCookie();
    const unset = await request("POST", `${PATH}/test`, { cookie });
    expect(unset.body).toEqual({
      ok: false,
      message: "No SMTP server is set up for the system email.",
    });
    await request("PUT", PATH, {
      cookie,
      body: { smtpUrl: "smtp://localhost:1025", from: "Example <system@example.org>" },
    });
    const sent = await request("POST", `${PATH}/test`, {
      cookie,
      // A request never names the recipient.
      body: { to: "elsewhere@example.org", email: "elsewhere@example.org" },
    });
    expect(sent.body).toEqual({ ok: true, message: `A test message was sent to ${admin.email}.` });
    const [message] = await mailTo(admin.email);
    expect(message).toMatchObject({
      Subject: "Test message: system email",
      From: { Address: "system@example.org", Name: "Example" },
    });
    expect((await mailpitMessage(message!.ID)).Text).toContain("through the system email");

    await request("PUT", PATH, { cookie, body: { smtpUrl: "smtp://127.0.0.1:1" } });
    const failed = await request("POST", `${PATH}/test`, { cookie });
    expect(failed.body).toEqual({ ok: false, message: "The email was not sent (ECONNREFUSED)." });
  });

  it("shows what the mail server answered a test message, without the login", async () => {
    const { cookie } = await adminCookie();
    const smtp = await fakeSmtp(() => "550 5.7.1 Sender address rejected: not owned by user relay-user");
    try {
      const smtpUrl = `smtp://relay-user@127.0.0.1:${smtp.port}`;
      await request("PUT", PATH, { cookie, body: { smtpUrl } });
      const failed = await request("POST", `${PATH}/test`, { cookie });
      expect(failed.body).toEqual({
        ok: false,
        message:
          'The email was not sent: the mail server answered "550 5.7.1 Sender address rejected: not owned by user ***".',
      });
    } finally {
      clearTransportCache();
      await smtp.close();
    }
  });

  it("is for superadmins only, never for API keys", async () => {
    await createUser({ role: "manager", email: "manager@example.org", password: PASSWORD });
    const cookie = await signIn("manager@example.org", PASSWORD);
    const { token } = await createApiKey({ role: "admin" });
    for (const [method, path] of [
      ["GET", PATH],
      ["PUT", PATH],
      ["POST", `${PATH}/test`],
    ] as const) {
      const body = method === "PUT" ? { from: "crm@example.org" } : undefined;
      expect((await request(method, path, { cookie, body })).status).toBe(403);
      expect((await request(method, path, { token, body })).status).toBe(403);
      expect((await request(method, path, { body })).status).toBe(401);
    }
  });
});
