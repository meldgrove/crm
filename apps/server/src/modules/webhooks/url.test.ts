import { describe, expect, it } from "vitest";
import { quotedParts, urlServer } from "./url";

const without = (url: string, text: string) =>
  quotedParts(url).reduce((result, part) => result.replaceAll(part, "***"), text);

describe("quotedParts", () => {
  it("finds the secret part of a URL in a receiver's answer", () => {
    const url = "https://hooks.example.org/in/t%C3%B6ken-4c1d?key=v%20alue-9e2b&v=1";
    for (const [answer, kept] of [
      ["Cannot POST /in/t%C3%B6ken-4c1d?key=v%20alue-9e2b&v=1", "Cannot POST ***"],
      ["Cannot POST /in/t%C3%B6ken-4c1d", "Cannot POST ***"],
      ["Cannot POST /in/töken-4c1d", "Cannot POST ***"],
      ['Unknown webhook "POST töken-4c1d"', 'Unknown webhook "POST ***"'],
      ['{"args":{"key":"v alue-9e2b","v":"1"}}', '{"args":{"key":"***","v":"1"}}'],
      ["Invalid key v%20alue-9e2b", "Invalid key ***"],
      ["in 1 second", "in 1 second"],
    ] as const) {
      expect(without(url, answer)).toBe(kept);
    }
  });

  it("finds tokens with delimiters, as they are and as a receiver reads them", () => {
    const url = "https://hooks.example.org/in/ab=cd&ef12?token=ab/cd+ef==&next=x";
    for (const answer of ["ab=cd&ef12", "ab/cd+ef==", "ab/cd ef=="]) {
      expect(without(url, `Unknown ${answer}`)).toBe("Unknown ***");
    }
  });

  it("has nothing to look for without a path, and never a NUL", () => {
    expect(quotedParts("https://hooks.example.org/")).toEqual([]);
    expect(quotedParts("not a URL")).toEqual([]);
    expect(quotedParts("https://hooks.example.org/a%00bcdefgh")).toEqual(["/a%00bcdefgh", "a%00bcdefgh"]);
  });
});

describe("urlServer", () => {
  it("is the origin, or null without one", () => {
    expect(urlServer("https://user:pass@hooks.example.org:8443/in/token?key=1#x")).toBe(
      "https://hooks.example.org:8443",
    );
    for (const url of ["v1:abc", "not a URL", "", null]) expect(urlServer(url)).toBeNull();
  });
});
