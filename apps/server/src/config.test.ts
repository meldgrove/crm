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

describe("Staff provider configuration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });
  it("requires a complete client, issuer without credentials and the openid scope", () => {
    vi.stubEnv("OIDC_ISSUER", "https://id.example.org");
    resetConfigForTests();
    expect(config).toThrow(/OIDC_ISSUER/);
    vi.stubEnv("OIDC_CLIENT_ID", "staff");
    vi.stubEnv("OIDC_CLIENT_SECRET", "example");
    for (const invalid of [
      "http://id.example.org",
      "https://name@id.example.org",
      "https://id.example.org?q=1",
      "https://id.example.org/#test",
    ]) {
      vi.stubEnv("OIDC_ISSUER", invalid);
      resetConfigForTests();
      expect(config).toThrow(/OIDC_ISSUER/);
    }
    vi.stubEnv("OIDC_ISSUER", "https://id.example.org");
    vi.stubEnv("OIDC_SCOPES", "profile email");
    resetConfigForTests();
    expect(config).toThrow(/OIDC_SCOPES/);
  });
  it("permits loopback HTTP only in local development and tests", () => {
    vi.stubEnv("OIDC_CLIENT_ID", "staff");
    vi.stubEnv("OIDC_CLIENT_SECRET", "example");
    vi.stubEnv("OIDC_ISSUER", "http://127.0.0.1:8080/realm");
    resetConfigForTests();
    expect(config().oidcEnabled).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    resetConfigForTests();
    expect(config).toThrow(/OIDC_ISSUER/);
  });
});

describe("native IAM registration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });
  it("pins the bare issuer and disallows fallback or custom scopes", () => {
    vi.stubEnv("IAM_NATIVE", "1");
    resetConfigForTests();
    expect(config).toThrow(/OIDC_ISSUER/);
    vi.stubEnv("OIDC_CLIENT_ID", "crm");
    vi.stubEnv("OIDC_CLIENT_SECRET", "example");
    for (const issuer of [
      "https://login.example.org/",
      "https://login.example.org/realm",
      "http://login.example.org",
    ]) {
      vi.stubEnv("OIDC_ISSUER", issuer);
      resetConfigForTests();
      expect(config).toThrow(/OIDC_ISSUER/);
    }
    vi.stubEnv("OIDC_ISSUER", "https://login.example.org");
    vi.stubEnv("OIDC_SCOPES", "openid custom");
    vi.stubEnv("DISABLE_PASSWORD_LOGIN", "false");
    resetConfigForTests();
    expect(config()).toMatchObject({
      IAM_NATIVE: true,
      OIDC_SCOPES: "openid profile email groups",
      DISABLE_PASSWORD_LOGIN: true,
    });
    vi.stubEnv("IAM_NATIVE", "maybe");
    resetConfigForTests();
    expect(config).toThrow(/IAM_NATIVE/);
  });
});

describe("bundled ZITADEL registration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigForTests();
  });

  it("only enables the bundle with dedicated credentials and separate canonical HTTPS origins", () => {
    const registration = {
      APP_URL: "https://crm.example.org",
      IAM_NATIVE: "1",
      IAM_BUNDLED: "1",
      IAM_ORIGIN: "https://iam.example.org",
      IAM_ZITADEL_TOKEN: "b".repeat(64),
      OIDC_ISSUER: "https://login.example.org",
      OIDC_CLIENT_ID: "crm",
      OIDC_CLIENT_SECRET: "different",
    };
    for (const [field, value] of Object.entries(registration)) vi.stubEnv(field, value);
    resetConfigForTests();
    expect(config()).toMatchObject({ IAM_BUNDLED: true, OIDC_SCOPES: "openid profile email" });
    for (const [field, invalid] of [
      ["IAM_BUNDLED", "0"],
      ["IAM_BUNDLED", "yes"],
      ["IAM_NATIVE", "0"],
      ["IAM_ZITADEL_TOKEN", ""],
      ["IAM_ZITADEL_TOKEN", "B".repeat(64)],
      ["OIDC_CLIENT_SECRET", registration.IAM_ZITADEL_TOKEN],
      ["IAM_ORIGIN", registration.OIDC_ISSUER],
      ["OIDC_ISSUER", registration.APP_URL],
      ["APP_URL", registration.IAM_ORIGIN],
      ["IAM_ORIGIN", ""],
    ] as const) {
      vi.stubEnv(field, invalid);
      resetConfigForTests();
      expect(config).toThrow();
      vi.stubEnv(field, registration[field]);
    }
    for (const field of ["APP_URL", "OIDC_ISSUER", "IAM_ORIGIN"] as const) {
      for (const invalid of [
        "http://service.example.org",
        "https://127.0.0.2",
        "https://[::1]",
        "https://localhost",
        "https://login.localhost",
        "https://iam.example.org.",
        "https://SERVICE.example.org",
        "https://service.example.org:443",
        "https://service.example.org:8443",
        "https://service.example.org/",
        "https://user@service.example.org",
        "https://service.example.org/path",
        "https://service.example.org?next",
        "https://service.example.org#next",
        " https://service.example.org",
      ]) {
        vi.stubEnv(field, invalid);
        resetConfigForTests();
        expect(config).toThrow();
      }
      vi.stubEnv(field, registration[field]);
    }
  });
});
