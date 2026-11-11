import { describe, expect, it } from "vitest";
import { addressHash } from "../core/crypto";
import { readUnsubscribeToken, unsubscribeLink, unsubscribeToken } from "./unsubscribe";

const contactId = "6f1c1a52-2b4c-4f5e-9d61-0c4a5b8f3e21";

describe("unsubscribe tokens", () => {
  it("round-trips the contact and the address hash, without the address", () => {
    const token = unsubscribeToken({ email: "Ada@Example.org", contactId });
    expect(readUnsubscribeToken(token)).toEqual({ contactId, addressHash: addressHash("ada@example.org") });
    expect(Buffer.from(token.split(".")[0]!, "base64url").toString()).not.toContain("example.org");
  });

  it("works without a contact", () => {
    const token = unsubscribeToken({ email: "ada@example.org" });
    expect(readUnsubscribeToken(token)).toEqual({
      contactId: null,
      addressHash: addressHash("ada@example.org"),
    });
  });

  it("rejects forged and damaged tokens", () => {
    const token = unsubscribeToken({ email: "ada@example.org", contactId });
    const [payload, signature] = token.split(".");
    expect(readUnsubscribeToken(`${payload}.${signature!.slice(0, -2)}xx`)).toBeNull();
    const forged = Buffer.from(`v1:${contactId}:${addressHash("grace@example.org")}`).toString("base64url");
    expect(readUnsubscribeToken(`${forged}.${signature}`)).toBeNull();
    expect(readUnsubscribeToken("garbage")).toBeNull();
    expect(readUnsubscribeToken("")).toBeNull();
  });

  it("builds the page URL and one-click headers", () => {
    const link = unsubscribeLink({ email: "ada@example.org", contactId, locale: "de" });
    const url = new URL(link.url);
    expect(url.origin + url.pathname).toBe("http://localhost:3000/public/unsubscribe");
    expect(url.searchParams.get("lang")).toBe("de");
    expect(readUnsubscribeToken(url.searchParams.get("token")!)?.contactId).toBe(contactId);
    expect(link.headers).toEqual({
      "List-Unsubscribe": `<${link.url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});
