import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import { getDb } from "../../db/client";
import { sessions, users } from "../../db/schema";
import { switchLinks } from "../../db/schema/switcher";
import { resetConfigForTests } from "../../config";
import { resetDatabase, createUser } from "../../test/helpers";
import { command, receive, status } from "./service";

const origin = "https://crm.example.org",
  peer = "https://hub.example.org";
const nonce = () => randomBytes(32).toString("base64url");
const issue = "mg_switch_" + nonce();
const db = getDb();

async function login() {
  const user = await createUser({});
  const [session] = await db
    .insert(sessions)
    .values({ userId: user.id, token: nonce(), expiresAt: new Date(Date.now() + 3600_000) })
    .returning();
  return { userId: user.id, id: session!.id };
}
const request = () => {
  const verifier = nonce();
  return { verifier, state: nonce(), challenge: createHash("sha256").update(verifier).digest("base64url") };
};

beforeEach(async () => {
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("HUB_ORIGIN", peer);
  resetConfigForTests();
  await resetDatabase();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConfigForTests();
});

describe("session app switching", () => {
  it("hides standalone, stale, unavailable and malformed destinations and consumes the initiating session's request once", async () => {
    const { id, userId } = await login(),
      other = await login();
    vi.stubEnv("HUB_ORIGIN", "");
    resetConfigForTests();
    expect(await status(id)).toMatchObject({ configured: false, target: null });
    await expect(command(id, { action: "start" })).rejects.toMatchObject({ status: 403 });
    vi.stubEnv("HUB_ORIGIN", peer);
    resetConfigForTests();
    expect((await status(id)).target).toBeNull();
    const url = new URL((await command(id, { action: "start" })).redirect!);
    expect(url.origin).toBe(peer);
    const state = url.searchParams.get("state")!,
      challenge = url.searchParams.get("challenge")!;
    const approve = { action: "approve", state, challenge };
    await expect(receive("https://wrong.example.org", origin, approve)).rejects.toMatchObject({
      status: 403,
    });
    await expect(receive(peer, origin, { ...approve, challenge: nonce() })).rejects.toMatchObject({
      status: 403,
    });
    await receive(peer, origin, approve);
    await expect(receive(peer, origin, approve)).rejects.toMatchObject({ status: 403 });
    const finish = { action: "finish" as const, code: nonce(), state };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ token: issue }));
    vi.stubGlobal("fetch", fetch);
    await expect(command(other.id, finish)).rejects.toMatchObject({ status: 403 });
    expect(fetch).not.toHaveBeenCalled();
    await command(id, finish);
    expect(fetch).toHaveBeenCalledWith(
      peer + "/api/v1/hooks/switcher",
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
    await expect(command(id, finish)).rejects.toMatchObject({ status: 403 });
    expect((await status(other.id)).target).toBeNull();
    expect(JSON.stringify(await db.select().from(switchLinks))).not.toContain(issue);
    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    expect((await status(id)).target).toEqual({ id: "hub", label: "Meldgrove Hub", href: peer });
    fetch.mockRejectedValueOnce(new Error("offline"));
    expect((await status(id)).target).toBeNull();
    fetch.mockResolvedValueOnce(Response.json({ ok: true, href: "https://other.example.org" }));
    expect((await status(id)).target).toBeNull();
    await db.update(users).set({ isActive: false }).where(eq(users.id, userId));
    expect((await status(id)).target).toBeNull();
    await command(id, { action: "disconnect" });
    expect(await db.select().from(switchLinks)).toEqual([]);
  });

  it("only authorizes the reviewed session and accepts the code and verifier together once", async () => {
    const { id, userId } = await login(),
      other = await login();
    const { state, challenge, verifier } = request();
    const fetch = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const { approval, origin: source } = await command(id, { action: "review", state, challenge });
    expect(source).toBe(peer);
    const accept = { action: "decide" as const, approval: approval!, state, challenge, allow: true };
    await expect(command(other.id, accept)).rejects.toMatchObject({ status: 403 });
    await expect(command(id, { ...accept, challenge: nonce() })).rejects.toMatchObject({ status: 403 });
    const url = new URL((await command(id, accept)).redirect!);
    expect(url.origin).toBe(peer);
    expect(url.search).toBe("");
    const code = new URLSearchParams(url.hash.slice(1)).get("code")!;
    await expect(command(id, accept)).rejects.toMatchObject({ status: 403 });
    const exchange = { action: "exchange", code, verifier };
    await expect(receive(peer, origin, { ...exchange, verifier: nonce() })).rejects.toMatchObject({
      status: 403,
    });
    const both = await Promise.allSettled([receive(peer, origin, exchange), receive(peer, origin, exchange)]);
    const success = both.filter((r) => r.status === "fulfilled");
    expect(success).toHaveLength(1);
    const { token } = success[0]!.value as { token: string };
    const check = { action: "check", token };
    expect(await receive(peer, origin, check)).toEqual({ ok: true });
    await expect(receive(peer, origin, { ...check, token: "hub_at_" + nonce() })).rejects.toMatchObject({
      status: 403,
    });
    await expect(receive(peer, origin, { ...check, scope: "contacts:lookup" })).rejects.toMatchObject({
      status: 403,
    });
    await db.update(users).set({ isActive: false }).where(eq(users.id, userId));
    await expect(receive(peer, origin, check)).rejects.toMatchObject({ status: 403 });
    await receive(peer, origin, { action: "revoke", token });
    expect(await db.select().from(switchLinks)).toEqual([]);
  });

  it("does not restore access when a late exchange arrives after local revocation", async () => {
    const { id } = await login();
    const url = new URL((await command(id, { action: "start" })).redirect!);
    const state = url.searchParams.get("state")!;
    await receive(peer, origin, { action: "approve", state, challenge: url.searchParams.get("challenge")! });
    vi.stubGlobal("fetch", async () => {
      await command(id, { action: "disconnect" });
      return Response.json({ token: issue });
    });
    await expect(command(id, { action: "finish", state, code: nonce() })).rejects.toMatchObject({
      status: 403,
    });
    expect((await status(id)).target).toBeNull();
  });

  it("refuses expired or reconfigured approvals", async () => {
    const { id } = await login();
    const url = new URL((await command(id, { action: "start" })).redirect!);
    const approve = {
      action: "approve",
      state: url.searchParams.get("state"),
      challenge: url.searchParams.get("challenge"),
    };
    const variable = "HUB_ORIGIN";
    vi.stubEnv(variable, "https://replacement.example.org");
    resetConfigForTests();
    await expect(receive("https://replacement.example.org", origin, approve)).rejects.toMatchObject({
      status: 403,
    });
    vi.stubEnv(variable, peer);
    resetConfigForTests();
    await db
      .update(switchLinks)
      .set({ expiresAt: new Date(0) })
      .where(eq(switchLinks.sessionId, id));
    await expect(receive(peer, origin, approve)).rejects.toMatchObject({ status: 403 });
  });

  it("issues nothing after decline or logout", async () => {
    const { id } = await login();
    const { state, challenge } = request();
    vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
    const { approval } = await command(id, { action: "review", state, challenge });
    await command(id, { action: "decide", approval: approval!, state, challenge, allow: false });
    expect((await status(id)).sharing).toBe(false);
    await expect(
      command(id, { action: "decide", approval: approval!, state, challenge, allow: true }),
    ).rejects.toMatchObject({ status: 403 });
    await db.delete(sessions).where(eq(sessions.id, id));
    expect(await db.select().from(switchLinks)).toEqual([]);
    await expect(command(id, { action: "start" })).rejects.toMatchObject({ status: 403 });
  });
});
