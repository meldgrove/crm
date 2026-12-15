import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import { mailingRecipients, mailings, staffLinks, staffPolicies, users } from "../../db/schema";
import { insertAccount, insertContact } from "../../email/test-support";
import { contextFor, createUser, request, resetDatabase, runTask, systemContext } from "../../test/helpers";
import { loadUserPrincipal } from "../../auth/resolve";
import type { UserPrincipal } from "../../auth/principal";
import { backToDraft, createMailing, getMailing, sendMailing } from "./service";

const ISSUER = "https://login.example.org";
const HOUR = 3_600_000;

/** Sign-in through a provider: the CRM knows the person's rights for a limited time only. */
async function signInThrough(provider: "external" | "iam", user: UserPrincipal) {
  vi.stubEnv("OIDC_ISSUER", ISSUER);
  vi.stubEnv("OIDC_CLIENT_ID", "crm");
  vi.stubEnv("OIDC_CLIENT_SECRET", "example");
  vi.stubEnv("IAM_NATIVE", provider === "iam" ? "1" : "0");
  resetConfigForTests();
  await getDb().update(staffPolicies).set({ active: false });
  const [policy] = await getDb()
    .insert(staffPolicies)
    .values({
      policy: {
        mode: "groups",
        issuer: ISSUER,
        clientId: "crm",
        maxAgeSeconds: 600,
        claim: "groups",
        roles: [{ group: "managers", role: "manager" }],
        teams: [],
        ...(provider === "iam" ? { native: true as const } : {}),
      },
    })
    .returning();
  await getDb()
    .insert(staffLinks)
    .values({
      revision: policy!.id,
      userId: user.id,
      subject: "subject-1",
      directoryRole: "manager",
      memberships: [],
      validUntil: new Date(Date.now() + 600_000),
      ...(provider === "iam" ? { nativeRevision: "v1", nativeGroups: ["managers"] } : {}),
    });
}

const setLink = (values: Partial<typeof staffLinks.$inferInsert>) => getDb().update(staffLinks).set(values);
const setMailing = (id: string, values: Partial<typeof mailings.$inferInsert>) =>
  getDb().update(mailings).set(values).where(eq(mailings.id, id));
const read = async (id: string) => (await getDb().select().from(mailings).where(eq(mailings.id, id)))[0]!;
const startDue = () => runTask("mailings.start-due", {});
/** The waiting time of a mailing that could not start is over. */
const nextAttempt = (id: string) => setMailing(id, { nextAttemptAt: new Date(Date.now() - 1000) });

async function scheduleDue(user: UserPrincipal, name = "News", dueSince = 1000) {
  const ctx = contextFor(user);
  const contact = await insertContact({ email: `${name.toLowerCase()}@example.org`, ownerId: user.id });
  const draft = await createMailing(ctx, {
    name,
    subject: "Hello",
    bodyHtml: "<p>Hello</p>",
    audience: { kind: "contacts", contactIds: [contact.id] },
  });
  await sendMailing(ctx, draft.id, { scheduledAt: new Date(Date.now() + HOUR).toISOString() });
  await setMailing(draft.id, { scheduledAt: new Date(Date.now() - dueSince) });
  return draft.id;
}

describe("a due mailing and the access of the person who scheduled it", () => {
  let manager: UserPrincipal;
  beforeEach(async () => {
    await resetDatabase();
    await insertAccount();
    manager = await createUser({ role: "manager" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetConfigForTests();
  });

  it("waits while their sign-in has expired, sends nothing, and starts after they signed in again", async () => {
    await signInThrough("external", manager);
    const id = await scheduleDue(manager);
    await setLink({ validUntil: new Date(Date.now() - 1000) });
    expect(await loadUserPrincipal(getDb(), manager.id)).toBeNull();

    await startDue();
    const waiting = await getMailing(systemContext(), id);
    expect(waiting).toMatchObject({
      status: "scheduled",
      lastError: expect.stringContaining("sign in"),
    });
    expect(await getDb().select().from(mailingRecipients)).toEqual([]);
    expect((await read(id)).nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    await setLink({ validUntil: new Date(Date.now() + 600_000) });
    await startDue();
    expect((await read(id)).status).toBe("scheduled");
    await nextAttempt(id);
    await startDue();
    expect(await getMailing(systemContext(), id)).toMatchObject({
      status: "sending",
      lastError: null,
      counts: { pending: 1 },
    });
  });

  it("gives up after 24 hours, with the reason", async () => {
    await signInThrough("external", manager);
    const id = await scheduleDue(manager, "News", 25 * HOUR);
    await setLink({ validUntil: new Date(Date.now() - 1000) });
    // The CRM itself was down until now: the first attempt is never the last one.
    await startDue();
    expect((await read(id)).status).toBe("scheduled");
    await nextAttempt(id);
    await startDue();
    expect(await read(id)).toMatchObject({
      status: "failed",
      lastError: expect.stringContaining("24 hours"),
      startedAt: null,
    });
  });

  it("waits while IAM does not answer or the person's groups changed, and fails at once when IAM refuses them", async () => {
    await signInThrough("iam", manager);
    const id = await scheduleDue(manager);
    const answer = (body: Record<string, unknown>) =>
      Response.json({
        active: true,
        sub: "subject-1",
        groups: ["managers"],
        revision: "v1",
        protected: false,
        ...body,
      });
    const iam = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", iam);
    const attempt = async () => {
      await setLink({ validUntil: new Date(Date.now() - 1000) });
      await nextAttempt(id);
      await startDue();
      return read(id);
    };

    iam.mockRejectedValueOnce(new Error("offline"));
    expect(await attempt()).toMatchObject({
      status: "scheduled",
      lastError: expect.stringContaining("could not be checked"),
    });
    iam.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    expect((await attempt()).status).toBe("scheduled");
    iam.mockResolvedValueOnce(answer({ revision: "v2" }));
    expect(await attempt()).toMatchObject({
      status: "scheduled",
      lastError: expect.stringContaining("sign in"),
    });
    iam.mockResolvedValueOnce(Response.json({ active: false }));
    expect(await attempt()).toMatchObject({
      status: "failed",
      lastError: "The person who scheduled this mailing can no longer send it.",
    });
    expect(await getDb().select().from(mailingRecipients)).toEqual([]);
  });

  // IAM signs a person out of the CRM after every change of their groups.
  it("asks IAM whether a person it signed out may still use the CRM", async () => {
    await signInThrough("iam", manager);
    const id = await scheduleDue(manager);
    await setLink({ validUntil: null, memberships: null, nativeRevision: null, nativeGroups: null });
    const iam = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", iam);
    iam.mockResolvedValueOnce(
      Response.json({
        active: true,
        sub: "subject-1",
        groups: ["managers", "more"],
        revision: "v2",
        protected: false,
      }),
    );
    await startDue();
    expect(await read(id)).toMatchObject({
      status: "scheduled",
      lastError: expect.stringContaining("sign in"),
    });
    expect(await loadUserPrincipal(getDb(), manager.id)).toBeNull();
    expect(iam).toHaveBeenCalledTimes(1);

    iam.mockResolvedValueOnce(Response.json({ active: false }));
    await nextAttempt(id);
    await startDue();
    expect((await read(id)).status).toBe("failed");
  });

  it("fails at once when their access was withdrawn or they were deactivated", async () => {
    await signInThrough("external", manager);
    const withdrawn = await scheduleDue(manager, "Withdrawn");
    await setLink({ validUntil: null, memberships: null });
    await startDue();
    expect((await read(withdrawn)).status).toBe("failed");

    await setLink({ validUntil: new Date(Date.now() + 600_000), memberships: [] });
    const deactivated = await scheduleDue(manager, "Deactivated");
    await setLink({ validUntil: new Date(Date.now() - 1000) });
    await getDb().update(users).set({ isActive: false });
    await startDue();
    expect((await read(deactivated)).status).toBe("failed");
  });

  it("starts other mailings while many wait", async () => {
    await signInThrough("external", manager);
    const waiting = await scheduleDue(manager, "Waiting", HOUR);
    const { id: _id, ...row } = await read(waiting);
    await getDb()
      .insert(mailings)
      .values(Array.from({ length: 60 }, () => row));
    await setLink({ validUntil: new Date(Date.now() - 1000) });
    await startDue();
    await startDue();

    // Scheduled by someone whose rights the CRM still knows.
    const other = await createUserWithAccess();
    const id = await scheduleDue(other, "Ready");
    await startDue();
    expect((await read(id)).status).toBe("sending");
  });

  async function createUserWithAccess() {
    const [policy] = await getDb().select().from(staffPolicies).where(eq(staffPolicies.active, true));
    const [user] = await getDb()
      .insert(users)
      .values({ name: "Other", email: "other@example.org", role: "manager" })
      .returning();
    await getDb()
      .insert(staffLinks)
      .values({
        revision: policy!.id,
        userId: user!.id,
        subject: "subject-2",
        directoryRole: "manager",
        memberships: [],
        validUntil: new Date(Date.now() + 600_000),
      });
    return (await loadUserPrincipal(getDb(), user!.id))!;
  }
});

describe("a mailing that failed before it started", () => {
  beforeEach(async () => {
    await resetDatabase();
    await insertAccount();
  });

  it("goes back to draft, for managers with write access", async () => {
    const manager = await createUser({
      role: "manager",
      email: "m@example.org",
      password: "a-long-password-1",
    });
    const member = await createUser();
    const id = await scheduleDue(manager);
    await getDb().update(users).set({ role: "member" }).where(eq(users.id, manager.id));
    await startDue();
    expect(await read(id)).toMatchObject({ status: "failed", startedAt: null });
    await getDb().update(users).set({ role: "manager" }).where(eq(users.id, manager.id));

    await expect(backToDraft(contextFor(member), id)).rejects.toMatchObject({ status: 403 });
    const draft = await backToDraft(contextFor(manager), id);
    expect(draft).toMatchObject({
      status: "draft",
      subject: "Hello",
      audience: { kind: "contacts" },
      scheduledAt: null,
      completedAt: null,
      lastError: null,
      sentBy: null,
    });
    await expect(backToDraft(contextFor(manager), id)).rejects.toMatchObject({ status: 409 });
    expect((await sendMailing(contextFor(manager), id, {})).status).toBe("sending");
    // One that started keeps its report.
    await setMailing(id, { status: "failed" });
    await expect(backToDraft(contextFor(manager), id)).rejects.toMatchObject({ status: 409 });
    expect((await request("POST", `/api/v1/mailings/${id}/back-to-draft`)).status).toBe(401);
  });
});
