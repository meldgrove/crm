import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, emailAccounts } from "../../db/schema";
import { decryptSecret, encryptSecret, sha256 } from "../../core/crypto";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  signIn,
} from "../../test/helpers";
import { insertAccount, mailTo, mailpitMessage, uniqueAddress } from "../../email/test-support";
import { testImapAccount } from "./service";
import type { ImapSession } from "../../email/inbound/imap";

const smtp = { smtpHost: "localhost", smtpPort: 1025, smtpSecurity: "none" as const };

async function adminCookie(email = uniqueAddress("admin")) {
  const admin = await createUser({ role: "superadmin", email, password: "long-enough-password" });
  return { admin, cookie: await signIn(email, "long-enough-password") };
}

describe("email accounts", () => {
  beforeEach(resetDatabase);

  it("stores passwords encrypted and never returns them", async () => {
    const { cookie } = await adminCookie();
    const created = await request("POST", "/api/v1/email-accounts", {
      cookie,
      body: {
        name: "Office",
        fromName: "Example Association",
        fromEmail: "Office@Example.org",
        ...smtp,
        smtpUser: "office",
        smtpPassword: "smtp-secret-123",
        imapEnabled: true,
        imapHost: "imap.example.org",
        imapUser: "log@example.org",
        imapPassword: "imap-secret-456",
        trustedAuthservId: "MX.Example.org",
      },
    });
    expect(created.status).toBe(200);
    const text = JSON.stringify(created.body);
    expect(text).not.toContain("smtp-secret-123");
    expect(text).not.toContain("imap-secret-456");
    expect(created.body).toMatchObject({
      fromEmail: "office@example.org",
      hasSmtpPassword: true,
      hasImapPassword: true,
      hasInboundSecret: false,
      trustedAuthservId: "mx.example.org",
      inboundUrl: `http://localhost:3000/api/v1/inbound-email/${created.body.id}`,
    });
    const [row] = await getDb().select().from(emailAccounts).where(eq(emailAccounts.id, created.body.id));
    expect(row!.smtpPasswordEncrypted).not.toContain("smtp-secret-123");
    expect(decryptSecret(row!.smtpPasswordEncrypted!)).toBe("smtp-secret-123");

    // Leaving a password out keeps it; null removes it.
    const kept = await request("PATCH", `/api/v1/email-accounts/${created.body.id}`, {
      cookie,
      body: { name: "Main" },
    });
    expect(kept.body).toMatchObject({ name: "Main", hasSmtpPassword: true });
    const removed = await request("PATCH", `/api/v1/email-accounts/${created.body.id}`, {
      cookie,
      body: { imapPassword: null },
    });
    expect(removed.body.hasImapPassword).toBe(false);
    const list = await request("GET", "/api/v1/email-accounts", { cookie });
    expect(JSON.stringify(list.body)).not.toMatch(/secret-123|Encrypted/);

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityId, created.body.id));
    expect(JSON.stringify(audits)).not.toContain("smtp-secret-123");
    expect(audits.map((entry) => entry.action)).toContain("email_account.created");
  });

  it("asks for the password again before it goes to another server", async () => {
    const { cookie } = await adminCookie();
    const { account } = await insertAccount({
      imapHost: "imap.example.org",
      imapPasswordEncrypted: encryptSecret("imap-secret-456"),
    });
    const change = (body: Record<string, unknown>) =>
      request("PATCH", `/api/v1/email-accounts/${account.id}`, { cookie, body });
    for (const [host, password] of [
      ["smtpHost", "smtpPassword"],
      ["imapHost", "imapPassword"],
    ] as const) {
      const refused = await change({ [host]: "mail.evil.example" });
      expect(refused.status).toBe(422);
      expect(Object.keys(refused.body.error.fields)).toEqual([password]);
      // The same server, a new password or no password at all are fine.
      expect((await change({ [host]: account[host]!.toUpperCase() })).status).toBe(200);
      expect((await change({ [host]: "new.example.org", [password]: "another-secret" })).status).toBe(200);
      expect((await change({ [host]: "third.example.org", [password]: null })).status).toBe(200);
      expect((await change({ [host]: "fourth.example.org" })).status).toBe(200);
    }
    const [row] = await getDb().select().from(emailAccounts).where(eq(emailAccounts.id, account.id));
    expect(row).toMatchObject({ smtpHost: "fourth.example.org", imapHost: "fourth.example.org" });

    // Removing the host first doesn't help.
    expect((await change({ imapPassword: "imap-secret-456" })).status).toBe(200);
    expect((await change({ imapHost: null })).status).toBe(200);
    expect((await change({ imapHost: "mail.evil.example" })).status).toBe(422);
  });

  it("is for superadmins only, never for API keys", async () => {
    const member = await createUser({ email: "member@example.org", password: "long-enough-password" });
    const cookie = await signIn(member.email, "long-enough-password");
    expect((await request("GET", "/api/v1/email-accounts", { cookie })).status).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/email-accounts", { token })).status).toBe(403);
    expect((await request("GET", "/api/v1/email-accounts")).status).toBe(401);
  });

  it("keeps one default per team and one for the organization", async () => {
    const { cookie } = await adminCookie();
    const team = await createTeam("Youth");
    const create = (name: string, extra: Record<string, unknown>) =>
      request("POST", "/api/v1/email-accounts", {
        cookie,
        body: { name, fromName: name, fromEmail: `${name.toLowerCase()}@example.org`, ...smtp, ...extra },
      });
    const first = await create("First", { isDefault: true });
    const second = await create("Second", { isDefault: true });
    const teamAccount = await create("Team", { isDefault: true, teamId: team.id });
    const rows = await getDb().select().from(emailAccounts);
    const defaults = Object.fromEntries(rows.map((row) => [row.name, row.isDefault]));
    expect(defaults).toEqual({ First: false, Second: true, Team: true });
    // Moving the team default to the organization takes the organization default.
    await request("PATCH", `/api/v1/email-accounts/${teamAccount.body.id}`, {
      cookie,
      body: { teamId: null, isDefault: true },
    });
    const after = Object.fromEntries(
      (await getDb().select().from(emailAccounts)).map((row) => [row.name, row.isDefault]),
    );
    expect(after).toEqual({ First: false, Second: false, Team: true });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
  });

  it("validates IMAP settings and teams", async () => {
    const { cookie } = await adminCookie();
    const response = await request("POST", "/api/v1/email-accounts", {
      cookie,
      body: { name: "X", fromName: "X", fromEmail: "x@example.org", ...smtp, imapEnabled: true },
    });
    expect(response.status).toBe(422);
    expect(response.body.error.fields.imapHost).toBeDefined();
    const team = await request("POST", "/api/v1/email-accounts", {
      cookie,
      body: { name: "X", fromName: "X", fromEmail: "x@example.org", ...smtp, teamId: crypto.randomUUID() },
    });
    expect(team.body.error.fields.teamId).toBeDefined();
  });

  it("generates an inbound secret once and stores only its hash", async () => {
    const { cookie } = await adminCookie();
    const created = await request("POST", "/api/v1/email-accounts", {
      cookie,
      body: { name: "Log", fromName: "Log", fromEmail: "log@example.org", ...smtp },
    });
    const secret = await request("POST", `/api/v1/email-accounts/${created.body.id}/inbound-secret`, {
      cookie,
    });
    expect(secret.status).toBe(200);
    expect(secret.body.secret).toMatch(/^whs_/);
    expect(secret.body.eventsUrl).toBe(`http://localhost:3000/api/v1/email-events/${created.body.id}`);
    const [row] = await getDb().select().from(emailAccounts).where(eq(emailAccounts.id, created.body.id));
    expect(row!.inboundSecretHash).toBe(sha256(secret.body.secret));
    const detail = await request("GET", `/api/v1/email-accounts/${created.body.id}`, { cookie });
    expect(detail.body.hasInboundSecret).toBe(true);
    expect(JSON.stringify(detail.body)).not.toContain(secret.body.secret);
  });

  it("sends a test message to the administrator", async () => {
    const email = uniqueAddress("admin");
    const { cookie } = await adminCookie(email);
    const created = await request("POST", "/api/v1/email-accounts", {
      cookie,
      body: { name: "Office", fromName: "Example Association", fromEmail: "office@example.org", ...smtp },
    });
    const result = await request("POST", `/api/v1/email-accounts/${created.body.id}/test-smtp`, { cookie });
    expect(result.body).toMatchObject({ ok: true });
    const [message] = await mailTo(email);
    expect(message?.Subject).toBe("Test message: Office");
    expect(message?.From.Address).toBe("office@example.org");
    expect((await mailpitMessage(message!.ID)).Text).toContain("sending works");

    const broken = await request("PATCH", `/api/v1/email-accounts/${created.body.id}`, {
      cookie,
      body: { smtpPort: 1 },
    });
    expect(broken.status).toBe(200);
    const failed = await request("POST", `/api/v1/email-accounts/${created.body.id}/test-smtp`, { cookie });
    const refused = "The email was not sent (ECONNREFUSED).";
    expect(failed.body).toEqual({ ok: false, message: refused });
    const detail = await request("GET", `/api/v1/email-accounts/${created.body.id}`, { cookie });
    expect(detail.body.lastTestError).toBe(refused);
  });

  it("tests IMAP by opening the mailbox", async () => {
    const admin = await createUser({ role: "superadmin" });
    const [account] = await getDb()
      .insert(emailAccounts)
      .values({
        name: "Log",
        fromName: "Log",
        fromEmail: "log@example.org",
        smtpHost: "localhost",
        imapEnabled: true,
        imapHost: "imap.example.org",
        imapUser: "log",
        imapMailbox: "Logged",
      })
      .returning();
    let opened = "";
    const session: ImapSession = {
      open: async (mailbox) => {
        opened = mailbox;
        return { uidValidity: "1", uidNext: 8, exists: 7 };
      },
      newUids: async () => [],
      size: async () => null,
      source: async () => null,
      markSeen: async () => undefined,
      close: async () => undefined,
    };
    const result = await testImapAccount(contextFor(admin), account!.id, async () => session);
    expect(result).toMatchObject({ ok: true, messageCount: 7 });
    expect(opened).toBe("Logged");
    const failed = await testImapAccount(contextFor(admin), account!.id, async () => {
      throw Object.assign(new Error("Command failed"), { authenticationFailed: true });
    });
    expect(failed).toMatchObject({
      ok: false,
      message: "The mailbox could not be opened (AUTHENTICATIONFAILED).",
    });
  });

  it("lists the accounts a member may send from", async () => {
    const team = await createTeam("Youth");
    const other = await createTeam("Other");
    const member = await createUser({ teams: [{ id: team.id }] });
    await getDb()
      .insert(emailAccounts)
      .values([
        { name: "Org", fromName: "Org", fromEmail: "org@example.org", smtpHost: "localhost" },
        { name: "Youth", fromName: "Y", fromEmail: "y@example.org", smtpHost: "localhost", teamId: team.id },
        { name: "Other", fromName: "O", fromEmail: "o@example.org", smtpHost: "localhost", teamId: other.id },
        { name: "Off", fromName: "X", fromEmail: "x@example.org", smtpHost: "localhost", isActive: false },
      ]);
    const { senderAccounts } = await import("./service");
    const result = await senderAccounts(contextFor(member));
    expect(result.items.map((item) => item.name)).toEqual(["Org", "Youth"]);
    for (const [scope, status] of [
      ["contacts:read", 403],
      ["mailings:write", 200],
    ] as const) {
      const { token } = await createApiKey({ scopes: [scope] });
      expect((await request("GET", "/api/v1/emails/accounts", { token })).status).toBe(status);
    }
  });
});
