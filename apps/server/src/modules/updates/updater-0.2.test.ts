import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigForTests } from "../../config";
import { callUpdater } from "./client";

/** Answers captured from Updater 0.2 (against GHCR and GitHub). */
const FIXTURES = new URL("../../test/fixtures/updater-0.2/", import.meta.url);
const samples = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json"))
  .map((name) => ({ name, text: readFileSync(new URL(name, FIXTURES), "utf8") }));

describe("the real answers of Updater 0.2", () => {
  beforeEach(() => {
    process.env.UPDATER_URL = "http://updater.test:8080";
    resetConfigForTests();
  });
  afterEach(() => {
    delete process.env.UPDATER_URL;
    resetConfigForTests();
    vi.unstubAllGlobals();
  });

  it("has samples", () => {
    expect(samples.length).toBeGreaterThanOrEqual(7);
  });

  it.each(samples)("reads $name with every field", async ({ name, text }) => {
    const install = name.startsWith("install-");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(text, { status: install ? 202 : 200 })),
    );

    const result = await callUpdater(install ? { call: "install", version: "0.1.3" } : { call: "status" });

    // toEqual: a field the schema does not know would be missing here.
    expect(result).toEqual({ kind: "ok", status: JSON.parse(text) });
  });
});
