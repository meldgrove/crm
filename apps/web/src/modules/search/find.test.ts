import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi } from "@/components/records/test-utils";
import { findRecords } from "./find";

const CONTACT = "66666666-6666-4666-8666-666666666666";
const SEGMENT = "77777777-7777-4777-8777-777777777777";

afterEach(() => vi.unstubAllGlobals());

const kind = (type: string) => `kind:${type}`;

describe("findRecords", () => {
  it("finds records the person can see, best first, with what tells them apart", async () => {
    const calls = stubApi({
      "GET /search": () => ({
        results: [
          { type: "contact", id: CONTACT, title: "Ada Example", subtitle: "ada@example.org" },
          { type: "segment", id: SEGMENT, title: "Volunteers", subtitle: null },
        ],
      }),
    });
    const signal = new AbortController().signal;
    expect(await findRecords("ada", signal, kind)).toEqual([
      { href: `/contacts/${CONTACT}`, title: "Ada Example · ada@example.org", kind: "kind:contact" },
      { href: `/segments/${SEGMENT}`, title: "Volunteers", kind: "kind:segment" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get("q")).toBe("ada");
    expect(calls[0]!.url.searchParams.get("limit")).toBe("10");
  });

  it("waits for 2 characters", async () => {
    const calls = stubApi({ "GET /search": () => ({ results: [] }) });
    expect(await findRecords("a", new AbortController().signal, kind)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("fails when the search does, so the frame can say so", async () => {
    stubApi({ "GET /search": () => new Response("{}", { status: 500 }) });
    await expect(findRecords("ada", new AbortController().signal, kind)).rejects.toThrow();
  });
});
