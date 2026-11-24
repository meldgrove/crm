import { afterEach, describe, expect, it } from "vitest";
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
