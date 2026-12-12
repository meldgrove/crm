import { afterEach, describe, expect, it, vi } from "vitest";
import { config, resetConfigForTests } from "./config";

function withUpdaterToken(value: string | undefined) {
  if (value === undefined) delete process.env.UPDATER_TOKEN;
  else process.env.UPDATER_TOKEN = value;
  resetConfigForTests();
  return () => config().UPDATER_TOKEN;
}

describe("UPDATER_TOKEN", () => {
  afterEach(() => withUpdaterToken(undefined));

  it("is optional, and blank counts as unset", () => {
    for (const value of [undefined, "", "  "]) expect(withUpdaterToken(value)()).toBeUndefined();
  });

  it("takes a token such as openssl rand makes", () => {
    const hex = "0123456789abcdef".repeat(4);
    expect(withUpdaterToken(hex)()).toBe(hex);
    expect(withUpdaterToken("q8+/Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eA=")()).toBe(
      "q8+/Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eA=",
    );
  });

  it("refuses spaces inside the token", () => {
    expect(withUpdaterToken("two words")).toThrow(/UPDATER_TOKEN: Only visible ASCII/);
  });
});

describe("Hub registration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });

  it("accepts only a single exact HTTPS origin", () => {
    for (const invalid of [
      "http://hub.example.org",
      "https://user@hub.example.org",
      "https://hub.example.org/",
      "https://hub.example.org/path",
      "https://hub.example.org?next=test",
      "https://hub.example.org#other",
    ]) {
      vi.stubEnv("HUB_ORIGIN", invalid);
      resetConfigForTests();
      expect(config).toThrow(/HUB_ORIGIN/);
    }
    vi.stubEnv("HUB_ORIGIN", "https://hub.example.org:8443");
    resetConfigForTests();
    expect(config().HUB_ORIGIN).toBe("https://hub.example.org:8443");
  });

  it("requires a path-free HTTPS staff origin in production", () => {
    vi.stubEnv("HUB_ORIGIN", "https://hub.example.org");
    vi.stubEnv("NODE_ENV", "production");
    for (const invalid of [
      "http://localhost:3000",
      "https://crm.example.org/path",
      "https://user@crm.example.org",
    ]) {
      vi.stubEnv("APP_URL", invalid);
      resetConfigForTests();
      expect(config).toThrow(/APP_URL/);
    }
  });
});
