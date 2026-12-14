import { describe, expect, it } from "vitest";
import {
  buildMessage,
  clickToken,
  openToken,
  readTrackingToken,
  trackableLinks,
  withUnsubscribeFooter,
} from "./render";
import { isPermanentFailure } from "./delivery";

const recipientId = "0b7a2c8e-4f1d-4c3a-9e5b-2d6f8a1c3e5b";

describe("mailing messages", () => {
  it("signs tracking tokens and rejects tampered ones", () => {
    expect(readTrackingToken(openToken(recipientId))).toEqual({ kind: "open", recipientId });
    expect(readTrackingToken(clickToken(recipientId, 3))).toEqual({ kind: "click", recipientId, index: 3 });
    const token = clickToken(recipientId, 0);
    const [payload, signature] = token.split(".");
    const forged = `${Buffer.from(`c:${recipientId}:1`).toString("base64url")}.${signature}`;
    expect(readTrackingToken(forged)).toBeNull();
    expect(readTrackingToken(`${payload}.${signature!.slice(1)}`)).toBeNull();
    expect(readTrackingToken("")).toBeNull();
  });

  it("adds an unsubscribe footer only when the body has no unsubscribe link", () => {
    expect(withUnsubscribeFooter("<p>Hi</p>", "Garden <Club>", "en")).toBe(
      '<p>Hi</p><hr><p>You receive this email from Garden &lt;Club&gt;. <a href="{{unsubscribe.url}}">Unsubscribe</a></p>',
    );
    expect(
      withUnsubscribeFooter('<p><a href="{{ unsubscribe.url }}">Abmelden</a></p>', "X", "de"),
    ).not.toContain("<hr>");
    expect(withUnsubscribeFooter("<p>Hallo</p>", "X", "de")).toContain("Abmelden");
  });

  it("tracks http links but not mail links or the unsubscribe link", () => {
    const content = {
      subject: "Hi {{contact.firstName}}",
      bodyHtml:
        '<p><a href="https://example.org/?a=1&amp;b=2">One</a> <a href="mailto:x@example.org">Mail</a> <a href="http://example.org/two">Two</a></p>',
      trackOpens: true,
      trackClicks: true,
    };
    const options = { organizationName: "Club", locale: "en" as const };
    const plain = buildMessage(content, { "contact.firstName": "Ada" }, options);
    expect(trackableLinks(plain.html)).toEqual(["https://example.org/?a=1&b=2", "http://example.org/two"]);
    expect(plain.subject).toBe("Hi Ada");
    expect(plain.headers).toEqual({});

    const tracked = buildMessage(
      content,
      {},
      {
        ...options,
        trackingId: recipientId,
        unsubscribe: { email: "ada@example.org", contactId: null },
      },
    );
    expect(tracked.html.match(/\/public\/t\/c\//g)).toHaveLength(2);
    expect(tracked.html).toContain('href="mailto:x@example.org"');
    expect(tracked.html).toContain("/public/t/o/");
    expect(tracked.logged.html).not.toContain("/public/t/");
    expect(tracked.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    // The unsubscribe link of the footer is left alone and not counted.
    expect(trackableLinks(tracked.logged.html)).toHaveLength(2);
    // The email log shows everyone who reads the contact a link that does nothing.
    const token = tracked.html.match(/\/public\/unsubscribe\?token=([^"&]+)/)?.[1];
    expect(token).toBeTruthy();
    expect(token).not.toBe("test");
    expect(tracked.logged.html).toContain("/public/unsubscribe?token=test");
    expect(tracked.logged.html + tracked.logged.text).not.toContain(token);
  });

  it("classifies SMTP failures", () => {
    expect(isPermanentFailure({ responseCode: 550, code: "EENVELOPE" })).toBe(true);
    expect(isPermanentFailure({ responseCode: 451 })).toBe(false);
    expect(isPermanentFailure({ code: "ECONNECTION" })).toBe(false);
    expect(isPermanentFailure({ code: "EAUTH", responseCode: 535 })).toBe(false);
    expect(isPermanentFailure(new Error("socket hang up"))).toBe(false);
  });
});
