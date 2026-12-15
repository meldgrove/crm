import { afterEach, expect, it, vi } from "vitest";
import { config, resetConfigForTests } from "../config";
import { approvedIdentity, verifyNative } from "./native";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConfigForTests();
});

it("uses the reviewed IAM groups and checks the exact ZITADEL issuer, client and subject", async () => {
  const issuer = "https://login.localhost";
  const client = "pilot";
  const token = "b".repeat(64);
  vi.stubEnv("APP_URL", "https://crm.localhost");
  vi.stubEnv("IAM_NATIVE", "1");
  vi.stubEnv("IAM_ORIGIN", "https://iam.localhost");
  vi.stubEnv("IAM_ZITADEL_TOKEN", token);
  vi.stubEnv("OIDC_ISSUER", issuer);
  vi.stubEnv("OIDC_CLIENT_ID", client);
  vi.stubEnv("OIDC_CLIENT_SECRET", "different");
  resetConfigForTests();
  const iat = Math.floor(Date.now() / 1000);
  const claims = {
    sub: "123",
    sid: "456",
    iss: issuer,
    auth_time: iat,
    iat,
    exp: iat + 3600,
    groups: ["ignored"],
  };
  const allow = {
    issuer,
    client_id: client,
    sub: claims.sub,
    active: true,
    groups: ["staff"],
    revision: "1",
    protected: false,
  };
  const read = vi.fn().mockResolvedValueOnce(Response.json(allow));
  vi.stubGlobal("fetch", read);
  const approved = await approvedIdentity(claims, false, 600);
  expect(approved?.native).toMatchObject({ groups: ["staff"], mg_rev: "1", mg_protected: false });
  expect(read).toHaveBeenCalledWith(
    "https://iam.localhost/pilot/status",
    expect.objectContaining({
      redirect: "error",
      headers: expect.objectContaining({ authorization: "Bearer " + token }),
      body: JSON.stringify({ issuer, client_id: client, sub: claims.sub, sid: claims.sid }),
    }),
  );
  for (const [change, refusal] of [
    [{ issuer: "other" }, "unknown"],
    [{ client_id: "other" }, "unknown"],
    [{ sub: "other" }, "unknown"],
    [{ active: false }, "denied"],
    [{ revision: "2" }, "expired"],
    [{ groups: [] }, "expired"],
  ] as const) {
    read.mockResolvedValueOnce(Response.json({ ...allow, ...change }));
    expect(await verifyNative("123", "456", "1", ["staff"], 600)).toBe(refusal);
  }
  read.mockRejectedValueOnce(new Error("offline"));
  expect(await approvedIdentity(claims, false, 600)).toBeNull();
  vi.stubEnv("OIDC_CLIENT_SECRET", token);
  resetConfigForTests();
  expect(config).toThrow(/IAM_ZITADEL_TOKEN/);
  vi.stubEnv("OIDC_CLIENT_SECRET", "different");
  vi.stubEnv("IAM_ORIGIN", "https://other.localhost");
  resetConfigForTests();
  expect(config).toThrow(/IAM_ZITADEL_TOKEN/);
});
