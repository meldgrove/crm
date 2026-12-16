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

it("checks each bundled login with its browser and denies changed or incomplete access", async () => {
  const issuer = "https://login.example.org";
  const token = "b".repeat(64);
  vi.stubEnv("APP_URL", "https://crm.example.org");
  vi.stubEnv("IAM_NATIVE", "1");
  vi.stubEnv("IAM_BUNDLED", "1");
  vi.stubEnv("IAM_ORIGIN", "https://iam.example.org");
  vi.stubEnv("IAM_ZITADEL_TOKEN", token);
  vi.stubEnv("OIDC_ISSUER", issuer);
  vi.stubEnv("OIDC_CLIENT_ID", "crm");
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
    groups: ["admin"],
    mg_rev: "fake",
    mg_protected: true,
  };
  const allow = {
    issuer,
    client_id: "crm",
    sub: "123",
    active: true,
    groups: ["staff"],
    revision: "123:2",
    protected: false,
  };
  const read = vi.fn();
  vi.stubGlobal("fetch", read);
  for (const change of [{ sid: undefined }, { sid: "invalid" }, { sub: "invalid" }])
    expect(await approvedIdentity({ ...claims, ...change }, false, 600)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(Response.json(allow));
  const approved = await approvedIdentity(claims, false, 3600);
  expect(approved?.native).toMatchObject({ groups: ["staff"], mg_rev: "123:2", mg_protected: false });
  expect(approved!.validUntil.getTime()).toBeLessThanOrEqual(Date.now() + 600_000);
  expect(read).toHaveBeenCalledWith(
    "https://iam.example.org/api/v1/bundled/status",
    expect.objectContaining({
      method: "POST",
      redirect: "error",
      headers: expect.objectContaining({ authorization: "Bearer " + token }),
      body: JSON.stringify({ issuer, client_id: "crm", sub: "123", sid: "456" }),
    }),
  );
  for (const change of [
    { issuer: "other" },
    { client_id: "other" },
    { sub: "321" },
    { revision: "2" },
    { protected: undefined },
    { groups: "staff" },
  ]) {
    read.mockResolvedValueOnce(Response.json({ ...allow, ...change }));
    expect(await approvedIdentity(claims, false, 600)).toBeNull();
  }
  read.mockResolvedValueOnce(Response.json(allow));
  expect(await approvedIdentity({ ...claims, auth_time: iat - 43200 }, false, 600)).toBeNull();
  read.mockResolvedValueOnce(Response.json({ active: false }));
  expect(await verifyNative("123", "456", "123:2", ["staff"], 600)).toBe("denied");
  read.mockRejectedValueOnce(new Error("offline"));
  expect(await approvedIdentity(claims, false, 600)).toBeNull();
});
