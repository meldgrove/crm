import { createServer, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { accountSender, clearTransportCache, loginOf, sendMessage, type EmailAccount } from "./transport";
import { encryptSecret } from "../core/crypto";
import { smtpReply } from "./smtp-reply";

const login = { user: "crm@example.org", pass: "pass word+1" };
const base64 = (text: string) => Buffer.from(text).toString("base64");
const failure = (response: unknown) => Object.assign(new Error("Message failed"), { response });

describe("smtpReply", () => {
  it("is the server's answer on one line", () => {
    expect(
      smtpReply(failure("550-5.7.1 Sender address rejected\r\n550 5.7.1\tsee the docs\u0007"), login),
    ).toBe("550-5.7.1 Sender address rejected 550 5.7.1 see the docs");
  });

  it("holds no login, also encoded", () => {
    const reply = smtpReply(
      failure(
        `535 5.7.8 ${login.user} ${login.pass} ${base64(login.user)} ${base64(login.pass)} ${base64(`\0${login.user}\0${login.pass}`)}`,
      ),
      login,
    );
    expect(reply).toBe("535 5.7.8 *** *** *** *** ***");
    // Broken over two lines, or with other spaces.
    expect(smtpReply(failure("535-pass\r\nword+1\r\n535 pass  word+1"), login)).toBe("535-*** 535 ***");
  });

  it("hides a login before it cuts the line", () => {
    const reply = smtpReply(failure(`535 ${"x".repeat(190)}${login.pass}`), login)!;
    expect(reply).toHaveLength(197);
    expect(reply.endsWith("x***")).toBe(true);
    expect(smtpReply(failure(`535 ${"x".repeat(500)}`), login)).toHaveLength(200);
  });

  it("is the code when the server sends no text", () => {
    expect(smtpReply(failure("550"), login)).toBe("550");
  });

  it("works without a login", () => {
    expect(smtpReply(failure("550 5.1.1 No such user"), { user: "", pass: "" })).toBe(
      "550 5.1.1 No such user",
    );
  });

  it.each([
    ["no answer", failure(undefined)],
    ["an answer that is no refusal", failure("220 ftp.example.org ready")],
    ["another kind of server", failure("HTTP/1.1 400 Bad Request")],
    ["a longer number", failure("4501")],
    ["a server that does not know EHLO", { ...failure("500 what?"), command: "HELO" }],
    ["no error", null],
  ])("is null for %s", (_, error) => {
    expect(smtpReply(error, login)).toBeNull();
  });
});

describe("a failed message", () => {
  let stop = async () => {};
  afterEach(async () => {
    clearTransportCache();
    await stop();
  });

  /** A server that greets, then answers each line with `answer`; its port. */
  async function listen(greeting: string, answer: (line: string) => string): Promise<number> {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.write(`${greeting}\r\n`);
      socket.on("data", (data) => socket.write(`${answer(String(data).trim())}\r\n`));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stop = async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    };
    return (server.address() as AddressInfo).port;
  }

  /** The reply to a message through an account on the port, with its real login. */
  async function replyOf(port: number) {
    const sender = accountSender({
      id: "account",
      updatedAt: new Date(),
      smtpHost: "127.0.0.1",
      smtpPort: port,
      smtpSecurity: "none",
      smtpUser: login.user,
      smtpPasswordEncrypted: encryptSecret(login.pass),
      fromEmail: "crm@example.org",
      fromName: "CRM",
    } as EmailAccount);
    expect(loginOf(sender)).toEqual(login);
    const message = {
      to: [{ email: "ada@example.org" }],
      subject: "Test",
      text: "Test",
      html: "<p>Test</p>",
    };
    const error: unknown = await sendMessage(sender, message).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    return smtpReply(error, loginOf(sender));
  }

  it("holds what the mail server answered, without the login", async () => {
    const port = await listen("220 mail.example.org ESMTP", (line) =>
      line.startsWith("EHLO")
        ? "250-mail.example.org\r\n250 AUTH PLAIN"
        : `535 5.7.8 Authentication failed: ${line} is not ${login.pass}`,
    );
    expect(await replyOf(port)).toBe("535 5.7.8 Authentication failed: AUTH PLAIN *** is not ***");
  });

  it.each([
    ["HTTP/1.1 400 internal-only text", ""],
    ["220 FTP server ready", "500 internal-only text"],
  ])("quotes nothing of a server that is no mail server (%s)", async (greeting, answer) => {
    expect(await replyOf(await listen(greeting, () => answer))).toBeNull();
  });
});
