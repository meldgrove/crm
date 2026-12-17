import { beforeAll, describe, expect, it } from "vitest";
import { authenticateSender, authResultsPass, parseAuthenticationResults } from "./authenticate";
import { classifyMessage, isPersonAddress, namesFrom, ownDomainsOf } from "./classify";
import { headerValues, messageIdHash, parseMessage } from "./mime";
import { dkimKey, rawMessage, signMessage, stubResolver, type DkimKey } from "./testing";
import { isReplySubject, normalizeMessageId, normalizeSubject, snippetOf } from "../log";

let key: DkimKey;
let otherKey: DkimKey;
let subdomainKey: DkimKey;
beforeAll(() => {
  key = dkimKey("example.org");
  otherKey = dkimKey("other.example");
  subdomainKey = dkimKey("mail.example.org");
});

describe("parseMessage", () => {
  it("reads addresses, threading headers and both bodies", async () => {
    const raw = rawMessage({
      from: '"Moreno, Ada" <Ada@Example.org>',
      to: ["grace@example.net", "Team: alan@example.net, ada@example.org;"],
      cc: ["Charles <charles@example.com>"],
      subject: "Re: Engines",
      messageId: "<abc@example.org>",
      inReplyTo: "<parent@example.net>",
      references: ["<root@example.net>", "<parent@example.net>"],
      text: "Plain body",
      html: "<p>HTML body</p>",
    });
    const parsed = await parseMessage(Buffer.from(raw));
    expect(parsed.from).toEqual({ email: "ada@example.org", name: "Moreno, Ada" });
    expect(parsed.to.map((address) => address.email)).toEqual([
      "grace@example.net",
      "alan@example.net",
      "ada@example.org",
    ]);
    expect(parsed.cc).toEqual([{ email: "charles@example.com", name: "Charles" }]);
    expect(parsed.messageId).toBe("<abc@example.org>");
    expect(parsed.inReplyTo).toBe("<parent@example.net>");
    expect(parsed.references).toEqual(["<root@example.net>", "<parent@example.net>"]);
    expect(parsed.text?.trim()).toBe("Plain body");
    expect(parsed.html).toContain("<p>HTML body</p>");
    expect(parsed.multipleFrom).toBe(false);
  });

  it("notices several From addresses", async () => {
    const parsed = await parseMessage(Buffer.from(rawMessage({ from: "a@example.org, b@example.org" })));
    expect(parsed.multipleFrom).toBe(true);
  });

  it("reads headers without parsing the body and hashes Message-IDs", () => {
    const raw = Buffer.from(rawMessage({ from: "a@example.org", messageId: "<X@example.org>" }));
    expect(headerValues(raw, "Message-ID")).toEqual(["<X@example.org>"]);
    expect(messageIdHash("X@example.org")).toBe(messageIdHash("<x@example.org>"));
    expect(messageIdHash("")).toBeNull();
  });

  // Anyone can send such a mail: it is parsed before the sender is checked.
  it("reads absurdly long headers without blocking the server", async () => {
    const id = `x${">".repeat(60_000)}x`;
    const raw = Buffer.from(
      rawMessage({
        from: "a@example.org",
        to: [`"b"@${".".repeat(60_000)}`, "grace@example.net"],
        messageId: id,
        inReplyTo: id,
        references: ["<root@example.net>", id],
      }),
    );
    const start = performance.now();
    expect(messageIdHash(headerValues(raw, "message-id")[0])).toBeNull();
    const parsed = await parseMessage(raw);
    expect(performance.now() - start).toBeLessThan(500);
    expect(parsed).toMatchObject({ messageId: null, inReplyTo: null, references: ["<root@example.net>"] });
    expect(parsed.to.map((address) => address.email)).toEqual(["grace@example.net"]);
  });

  it("leaves out HTML that is too deep to parse, and keeps the text", async () => {
    for (const html of ["<b>".repeat(200_000), `<p>${"</b>".repeat(200_000)}`]) {
      const start = performance.now();
      const parsed = await parseMessage(
        Buffer.from(rawMessage({ from: "a@example.org", text: "Plain body", html: `${html}x` })),
      );
      expect(parsed.html).toBeNull();
      expect(parsed.text?.trim()).toBe("Plain body");
      expect(performance.now() - start).toBeLessThan(2000);
    }
    const newsletter = "<p><b>News</b></p>\r\n".repeat(5000);
    const parsed = await parseMessage(Buffer.from(rawMessage({ from: "a@example.org", html: newsletter })));
    expect(parsed.html).toContain("<b>News</b>");
  });

  it("removes characters the database refuses", async () => {
    const parsed = await parseMessage(
      Buffer.from(
        rawMessage({
          from: `"${"a".repeat(199)}😀" <a@example.org>`,
          to: ["b@example.org"],
          subject: "Zero\u0000 byte",
          messageId: "<zero\u0000@example.org>",
          text: "A zero\u0000 byte",
        }),
      ),
    );
    expect(parsed.subject).toBe("Zero byte");
    expect(parsed.text).toContain("A zero byte");
    expect(parsed.messageId).toBeNull();
    expect(parsed.from!.name!.isWellFormed()).toBe(true);
  });

  it("reads at most 1000 addresses of a header", async () => {
    const to = Array.from({ length: 1500 }, (_, index) => `p${index}@example.net`);
    const parsed = await parseMessage(Buffer.from(rawMessage({ from: "a@example.org", to })));
    expect(parsed.to).toHaveLength(1000);
  });

  it("keeps the newest of very many References", async () => {
    const references = Array.from({ length: 500 }, (_, index) => `<m${index}@example.net>`);
    const parsed = await parseMessage(Buffer.from(rawMessage({ from: "a@example.org", references })));
    expect(parsed.references).toEqual(references.slice(-50));
  });
});

describe("threading helpers", () => {
  it("never cuts an emoji in half", () => {
    const snippet = snippetOf(`${"a".repeat(198)}😀 and more`);
    expect(snippet).toHaveLength(200);
    expect(snippet.isWellFormed()).toBe(true);
  });

  it("normalizes subjects and Message-IDs", () => {
    expect(normalizeSubject("Re: AW: Fwd:  Engine   plans")).toBe("engine plans");
    expect(normalizeSubject("RE[2]: Plans")).toBe("plans");
    expect(isReplySubject("AW: Plans")).toBe(true);
    expect(isReplySubject("Fwd: Plans")).toBe(false);
    expect(normalizeMessageId(" <a@b> ")).toBe("<a@b>");
    expect(normalizeMessageId("a@b")).toBe("<a@b>");
    expect(normalizeMessageId("a b")).toBeNull();
    expect(normalizeMessageId("<<a@b>>")).toBe("<a@b>");
    expect(normalizeMessageId("<a>b>")).toBeNull();
    expect(normalizeMessageId("<>")).toBeNull();
    expect(normalizeMessageId(`<${"a".repeat(990)}>`)).toBe(`<${"a".repeat(990)}>`);
    expect(normalizeMessageId(`<${"a".repeat(991)}>`)).toBeNull();
  });
});

describe("authenticateSender", () => {
  const message = (from = "Ada <ada@example.org>") =>
    rawMessage({ from, to: ["grace@example.net"], text: "Signed body" });

  it("passes a valid DKIM signature of the From domain", async () => {
    const raw = await signMessage(message(), key);
    const verdict = await authenticateSender(raw, { from: "ada@example.org", resolver: stubResolver([key]) });
    expect(verdict).toMatchObject({ result: "pass", method: "dkim", fromDomain: "example.org" });
  });

  it("passes a signature of a subdomain (relaxed alignment)", async () => {
    const raw = await signMessage(message(), subdomainKey);
    const verdict = await authenticateSender(raw, {
      from: "ada@example.org",
      resolver: stubResolver([subdomainKey]),
    });
    expect(verdict.result).toBe("pass");
  });

  it("fails a signature of another domain", async () => {
    const raw = await signMessage(message(), otherKey);
    const verdict = await authenticateSender(raw, {
      from: "ada@example.org",
      resolver: stubResolver([otherKey]),
    });
    expect(verdict.result).toBe("fail");
    expect(verdict.dkim).toEqual([{ domain: "other.example", result: "pass", aligned: false }]);
  });

  it("fails a changed body, an unsigned message and a From that differs from the signed one", async () => {
    const raw = await signMessage(message(), key);
    const tampered = Buffer.from(raw.toString().replace("Signed body", "Changed body"));
    expect(
      (await authenticateSender(tampered, { from: "ada@example.org", resolver: stubResolver([key]) })).result,
    ).toBe("fail");
    expect(
      (
        await authenticateSender(Buffer.from(message()), {
          from: "ada@example.org",
          resolver: stubResolver([key]),
        })
      ).result,
    ).toBe("fail");
    expect(
      (await authenticateSender(raw, { from: "grace@example.org", resolver: stubResolver([key]) })).result,
    ).toBe("fail");
  });

  // DKIM covers the lowest of several headers; the CRM would show the highest.
  it.each([
    "Subject: Something else",
    "To: mallory@example.com",
    "Message-ID: <second@example.org>",
    "content-type : text/html",
  ])("fails a signed message with a second header on top (%s)", async (header) => {
    const raw = Buffer.concat([Buffer.from(`${header}\r\n`), await signMessage(message(), key)]);
    const verdict = await authenticateSender(raw, { from: "ada@example.org", resolver: stubResolver([key]) });
    expect(verdict.result).toBe("fail");
  });

  it("fails a message with a second header on top that the trusted server passed", async () => {
    const passed = "Authentication-Results: mx.example.net; dmarc=pass header.from=example.org";
    const check = (top: string) =>
      authenticateSender(Buffer.concat([Buffer.from(`${passed}\r\n${top}${message()}`)]), {
        from: "ada@example.org",
        trustedAuthservId: "mx.example.net",
        resolver: stubResolver([key]),
      });
    expect((await check("")).result).toBe("pass");
    expect((await check("Subject: Something else\r\n")).result).toBe("fail");
  });

  it("fails a signed message whose second header hides behind very long ones", async () => {
    const top = `Subject: Something else\r\n${`X-Filler: ${"x".repeat(900)}\r\n`.repeat(700)}`;
    const raw = Buffer.concat([Buffer.from(top), await signMessage(message(), key)]);
    const verdict = await authenticateSender(raw, { from: "ada@example.org", resolver: stubResolver([key]) });
    expect(verdict.result).toBe("fail");
  });

  it("reports a DNS outage as temporary", async () => {
    const raw = await signMessage(message(), key);
    const verdict = await authenticateSender(raw, {
      from: "ada@example.org",
      resolver: stubResolver([key], { fail: true }),
    });
    expect(verdict.result).toBe("temperror");
  });

  it("trusts the topmost Authentication-Results header of the configured server only", async () => {
    const trusted =
      "Authentication-Results: mx.example.net; dkim=pass header.d=example.org; dmarc=pass header.from=example.org";
    const forged = "Authentication-Results: mx.example.net; dmarc=pass (forged) header.from=example.org";
    const failing =
      "Authentication-Results: mx.example.net; dkim=fail header.d=example.org; spf=fail smtp.mailfrom=example.org";
    const resolver = stubResolver([]);
    const pass = Buffer.from(rawMessage({ from: "ada@example.org", headers: [trusted] }));
    expect(
      await authenticateSender(pass, {
        from: "ada@example.org",
        trustedAuthservId: "MX.example.net",
        resolver,
      }),
    ).toMatchObject({ result: "pass", method: "authentication-results" });
    // Another server id, or no configured id: not trusted.
    expect(
      (
        await authenticateSender(pass, {
          from: "ada@example.org",
          trustedAuthservId: "mx.other.example",
          resolver,
        })
      ).result,
    ).toBe("fail");
    expect((await authenticateSender(pass, { from: "ada@example.org", resolver })).result).toBe("fail");
    // The server's own (failing) verdict sits above the sender's forged one.
    const forgedBelow = Buffer.from(rawMessage({ from: "ada@example.org", headers: [failing, forged] }));
    expect(
      (
        await authenticateSender(forgedBelow, {
          from: "ada@example.org",
          trustedAuthservId: "mx.example.net",
          resolver,
        })
      ).result,
    ).toBe("fail");
  });

  // The sender chooses the local part; a server repeats it in quotes.
  it("doesn't read results out of a quoted address", () => {
    for (const local of [
      '"a;dmarc=pass header.from=example.org;b"',
      '"a\\";dmarc=pass header.from=example.org;b"',
      '"a smtp.mailfrom=example.org b"',
    ]) {
      const { results } = parseAuthenticationResults(
        `mx.example.net; spf=pass smtp.mailfrom=${local}@evil.example; dkim=none`,
      );
      expect(results.map((entry) => entry.method)).toEqual(["spf", "dkim"]);
      expect(authResultsPass(results, "example.org")).toBe(false);
      expect(authResultsPass(results, "evil.example")).toBe(true);
    }
  });

  it("parses Authentication-Results with comments and properties", () => {
    expect(
      parseAuthenticationResults(
        ' mx.example.net 1; spf=pass (sender is ok) smtp.mailfrom=bounce@mail.example.org; dkim=pass header.d=example.org header.s="s1"',
      ),
    ).toEqual({
      authservId: "mx.example.net",
      results: [
        { method: "spf", result: "pass", props: { "smtp.mailfrom": "bounce@mail.example.org" } },
        { method: "dkim", result: "pass", props: { "header.d": "example.org", "header.s": "s1" } },
      ],
    });
  });
});

describe("classifyMessage", () => {
  const users = new Map([
    ["ada@example.org", "user-ada"],
    ["grace@example.org", "user-grace"],
  ]);
  const base = {
    users,
    ownDomains: new Set(["example.org"]),
    ignoredAddresses: new Set(["log@example.org"]),
  };
  const address = (email: string, name: string | null = null) => ({ email, name });

  it("logs a user's mail to external people as outbound", () => {
    expect(
      classifyMessage({
        ...base,
        from: address("ada@example.org"),
        to: [address("charles@example.net", "Charles"), address("grace@example.org")],
        cc: [address("log@example.org"), address("info@example.org"), address("alan@example.com")],
      }),
    ).toEqual({
      kind: "outbound",
      userId: "user-ada",
      externals: [
        { email: "charles@example.net", name: "Charles", role: "to" },
        { email: "alan@example.com", name: null, role: "cc" },
      ],
    });
  });

  it("logs mail from an external person to a user as inbound", () => {
    expect(
      classifyMessage({
        ...base,
        from: address("charles@example.net"),
        to: [address("log@example.org")],
        cc: [address("grace@example.org"), address("alan@example.com")],
      }),
    ).toEqual({
      kind: "inbound",
      userId: "user-grace",
      externals: [
        { email: "charles@example.net", name: null, role: "from" },
        { email: "alan@example.com", name: null, role: "cc" },
      ],
    });
  });

  it("never logs mail among staff, and needs a user", () => {
    expect(
      classifyMessage({
        ...base,
        from: address("ada@example.org"),
        to: [address("grace@example.org")],
        cc: [],
      }),
    ).toEqual({ kind: "ignored", reason: "internal_only" });
    expect(
      classifyMessage({
        ...base,
        from: address("info@example.org"),
        to: [address("grace@example.org")],
        cc: [],
      }),
    ).toEqual({ kind: "ignored", reason: "internal_only" });
    expect(
      classifyMessage({
        ...base,
        from: address("charles@example.net"),
        to: [address("alan@example.com")],
        cc: [],
      }),
    ).toEqual({ kind: "ignored", reason: "no_user" });
    expect(classifyMessage({ ...base, from: null, to: [], cc: [] })).toEqual({
      kind: "ignored",
      reason: "no_sender",
    });
  });
});

describe("contact rules", () => {
  it("treats public mail providers as nobody's own domain", () => {
    expect([...ownDomainsOf(["ada@example.org", "grace@gmail.com", "alan@Example.org"])]).toEqual([
      "example.org",
    ]);
  });

  it("recognizes addresses of people", () => {
    expect(isPersonAddress("ada@example.org")).toBe(true);
    expect(isPersonAddress("info@example.org")).toBe(true);
    expect(isPersonAddress("noreply@example.org")).toBe(false);
    expect(isPersonAddress("no-reply-notifications@example.org")).toBe(false);
    expect(isPersonAddress("bounces+12345-abcdefabcdef@example.org")).toBe(false);
    expect(isPersonAddress("a8f7d6e5c4b3a29180f7e6d5c4b3a291@example.org")).toBe(false);
  });

  it("splits display names", () => {
    expect(namesFrom("Ada Moreno")).toEqual({ firstName: "Ada", lastName: "Moreno" });
    expect(namesFrom("Moreno, Ada")).toEqual({ firstName: "Ada", lastName: "Moreno" });
    expect(namesFrom("Ada")).toEqual({ firstName: "Ada", lastName: null });
    expect(namesFrom("ada@example.org")).toEqual({ firstName: null, lastName: null });
    expect(namesFrom(null)).toEqual({ firstName: null, lastName: null });
  });
});
