import { beforeEach, describe, expect, it } from "vitest";
import { request, resetDatabase } from "../test/helpers";

describe("unknown public addresses", () => {
  beforeEach(resetDatabase);

  it("show the public page-not-found page in the visitor's language", async () => {
    const english = await request("GET", "/public/no-such-page", { headers: { accept: "text/html" } });
    expect(english.status).toBe(404);
    expect(english.body).toContain("<h1>Page not found</h1>");

    const german = await request("GET", "/public/events/x/y/z?lang=de", { headers: { accept: "text/html" } });
    expect(german.status).toBe(404);
    expect(german.body).toContain("Seite nicht gefunden");
  });

  it("retire event pages including private links", async () => {
    for (const path of [
      "/public/events",
      "/public/events/example",
      "/public/events/confirm?token=invalid",
      "/public/events/manage?token=invalid",
    ]) {
      expect((await request("GET", path)).status).toBe(404);
    }
    expect((await request("POST", "/public/events/example/register", { body: {} })).status).toBe(404);
  });
});
