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

  it("leave the existing public pages alone", async () => {
    const events = await request("GET", "/public/events", { headers: { accept: "text/html" } });
    expect(events.status).toBe(200);
  });
});
