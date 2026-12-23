import { desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubSpotScopes } from "@crm/shared/api/hubspot";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import {
  auditLog,
  contacts,
  contactOrganizations,
  customFieldDefinitions,
  emailSuppressions,
  hubSpotRuns,
  organizations,
  users,
} from "../../db/schema";
import {
  contextFor,
  createApiKey,
  createUser,
  drainJobs,
  pendingJobs,
  request,
  resetDatabase,
  runTask,
  signIn,
} from "../../test/helpers";
import { setLink, signInThrough } from "../../test/identity";
import { suppress } from "../../email/suppression";
import { createContact } from "../contacts/service";
import { mergeContacts } from "../contacts/merge";
import { mergeOrganizations, previewOrganizationMerge } from "../organizations/merge";
import { createOrganization } from "../organizations/service";
import { extraKey } from "./mapping";
import { latestRun, startHubSpot, stopHubSpot } from "./service";

const token = "private-test-token";
const input = { token, hubId: "42", contacts: ["favorite_color"], companies: ["area"] };
const company = {
  id: "10",
  properties: {
    name: "Garden",
    domain: "garden.example.org",
    hubspot_owner_id: "7",
    area: "West",
    industry: "Education",
  },
};
const contact = {
  id: "11",
  properties: {
    firstname: "Casey",
    lastname: "Example",
    phone: "123",
    email: "casey@example.org",
    hs_additional_emails: "other@example.org",
    hubspot_owner_id: "7",
    favorite_color: "Blue",
    hs_email_optout: "true",
  },
};
const next = { next: { after: "next", link: "https://example.org/ignored" } };
type RecordInput = { id: string; properties: Record<string, string> };
function fixture(
  companies: RecordInput[] = [company],
  people: RecordInput[] = [contact],
  subscription = false,
) {
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const more = searchParams.has("after");
    if (searchParams.has("propertiesWithHistory") && Number(searchParams.get("limit")) > 50)
      return new Response(null, { status: 400 });
    if (pathname.startsWith("/oauth/")) return Response.json({ hubId: 42, scopes: hubSpotScopes });
    if (pathname.includes("/properties/"))
      return Response.json({
        results: [
          ...(subscription && pathname.endsWith("contacts")
            ? [
                { name: "hs_email_optout_123", label: "News" },
                { name: "hs_email_optout_456", label: "Unused" },
              ]
            : []),
          { name: "address", label: "Street" },
          { name: "private", label: "Hidden", dataSensitivity: "sensitive" },
          pathname.endsWith("companies")
            ? { name: "area", label: "Area" }
            : { name: "favorite_color", label: "Favorite color" },
        ],
      });
    if (pathname.includes("/owners/"))
      return Response.json(
        more ? { results: [{ id: "7", email: "OWNER@example.org" }] } : { results: [], paging: next },
      );
    if (pathname.includes("/associations/")) {
      const { inputs } = JSON.parse(String(options.body)) as { inputs: { id: string; after?: string }[] };
      const links = inputs
        .filter((i) => i.id === "11")
        .map((i) => ({
          from: { id: i.id },
          paging: i.after ? undefined : next,
          to: [
            {
              toObjectId: i.after ? "10" : "20",
              associationTypes: [{ category: "HUBSPOT_DEFINED", typeId: i.after ? 1 : 279 }],
            },
          ],
        }));
      return Response.json({ results: links, status: "COMPLETE" });
    }
    if (pathname.endsWith("/companies"))
      return Response.json(
        more
          ? { results: [{ id: "20", properties: { name: "Club" } }] }
          : { results: companies, paging: next },
      );
    if (pathname.endsWith("/contacts")) return Response.json({ results: people });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("HubSpot import", () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigForTests();
  });

  it("only lets signed-in admins inspect or start an import and checks the selected fields again", async () => {
    const password = "long-enough-password";
    const member = await createUser({ password });
    const user = await createUser({ role: "superadmin", password });
    const cookie = await signIn(user.email, password);
    const memberCookie = await signIn(member.email, password);
    const key = await createApiKey({ role: "admin" });
    const fetch = fixture();
    expect(
      (await request("POST", "/api/v1/hubspot/properties", { cookie: memberCookie, body: { token } })).status,
    ).toBe(403);
    expect((await request("POST", "/api/v1/hubspot/imports", { token: key.token, body: input })).status).toBe(
      403,
    );
    expect((await request("GET", "/api/v1/hubspot/imports/latest")).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    const inspected = await request("POST", "/api/v1/hubspot/properties", { cookie, body: { token } });
    expect(inspected.body).toEqual({
      hubId: "42",
      companies: [{ name: "area", label: "Area" }],
      contacts: [{ name: "favorite_color", label: "Favorite color" }],
    });
    const bad = await request("POST", "/api/v1/hubspot/imports", {
      cookie,
      body: { ...input, contacts: ["private"] },
    });
    expect(bad.status).toBe(422);
    expect(await getDb().select().from(customFieldDefinitions)).toEqual([]);
    const run = await request("POST", "/api/v1/hubspot/imports", { cookie, body: input });
    expect(run.status).toBe(200);
    expect((await request("GET", "/api/v1/hubspot/imports/latest", { cookie })).body).toEqual(run.body);
    expect(JSON.stringify(run.body)).not.toContain(token);
    expect(
      (await request("POST", `/api/v1/hubspot/imports/${run.body.id}/stop`, { cookie })).body.stage,
    ).toBe("stopped");
  });

  it("pages through companies, owners and links, keeps primary links and can safely replay jobs and runs", async () => {
    const db = getDb();
    const admin = await createUser({ role: "superadmin" });
    const owner = await createUser({ email: "owner@example.org" });
    const ctx = contextFor(admin);
    const fetch = fixture(
      [company],
      [contact, { id: "12", properties: { email: "nameless@example.org" } }, { id: "13", properties: {} }],
    );
    const run = await startHubSpot(ctx, input);
    expect((await db.select().from(hubSpotRuns))[0]?.secret).not.toContain(token);
    expect(await pendingJobs("hubspot.page")).toEqual([{ id: run.id, step: 0 }]);
    await expect(startHubSpot(ctx, input)).rejects.toMatchObject({ status: 409 });
    await runTask("hubspot.page", { id: run.id, step: 0 });
    await drainJobs(["hubspot.page"]);
    expect(await latestRun(ctx, 1)).toMatchObject({ stage: "completed", created: 5, matched: 0, review: 0 });
    expect((await db.select().from(hubSpotRuns))[0]?.secret).toBeNull();
    const [garden] = await db.select().from(organizations).where(eq(organizations.name, "Garden"));
    expect(garden).toMatchObject({
      website: "https://garden.example.org",
      ownerId: owner.id,
      customFields: { [extraKey("42", "area")]: "West" },
    });
    const people = await db.select().from(contacts);
    const casey = people.find((c) => c.firstName === "Casey")!;
    expect(casey).toMatchObject({
      emailStatus: "unsubscribed",
      ownerId: owner.id,
      additionalEmails: ["other@example.org"],
      createdByKind: "import",
      customFields: { [extraKey("42", "favorite_color")]: "Blue" },
    });
    expect(people.find((c) => c.lastName === "HubSpot #13")?.ownerId).toBe(admin.id);
    expect(people.find((c) => c.lastName === "nameless@example.org")).toBeDefined();
    const links = await db.select().from(contactOrganizations);
    expect(links).toHaveLength(2);
    expect(links.find((link) => link.isPrimary)?.organizationId).toBe(garden!.id);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(token);
    expect(
      fetch.mock.calls.every(
        ([url, options]) =>
          url.startsWith("https://api.hubapi.com/") && !url.includes(token) && options.redirect === "error",
      ),
    ).toBe(true);
    expect(
      fetch.mock.calls.some(
        ([url]) => url.includes("/contacts?") && url.includes("favorite_color") && !url.includes("private"),
      ),
    ).toBe(true);
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect(await latestRun(ctx, 1)).toMatchObject({ stage: "completed", created: 0, matched: 5, review: 0 });
    expect(await db.select().from(contactOrganizations)).toHaveLength(2);
    expect(await db.select().from(customFieldDefinitions)).toHaveLength(2);
  });

  it("fills gaps only on clear matches and flags conflicts and invalid rows", async () => {
    const db = getDb();
    const admin = await createUser({ role: "superadmin" });
    const ctx = contextFor(admin);
    const org = await createOrganization(ctx, { name: "Existing", website: "www.garden.example.org/about" });
    const original = await createContact(ctx, {
      firstName: "Keep",
      email: "main@example.org",
      additionalEmails: ["casey@example.org"],
      organizations: [{ organizationId: org.id }],
    });
    await createContact(ctx, { firstName: "Second", email: "second@example.org" });
    const unclear = await createOrganization(ctx, { name: "Example Team" });
    fixture(
      [company, { id: "30", properties: { name: "Example Team", phone: "123" } }],
      [
        contact,
        { id: "31", properties: { email: "main@example.org", hs_additional_emails: "second@example.org" } },
        { id: "32", properties: { email: "invalid" } },
        { id: "33", properties: { firstname: "Valid" } },
      ],
    );
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    const run = await latestRun(ctx, 1);
    expect(run).toMatchObject({ stage: "completed", matched: 2, created: 2, review: 3 });
    expect(run?.issues).toMatchObject([
      { sourceId: "30", reason: "ambiguous", candidates: [unclear.id] },
      { sourceId: "31", reason: "ambiguous" },
      { sourceId: "32", reason: "invalid", fields: ["email"] },
    ]);
    expect((await db.select().from(organizations).where(eq(organizations.id, org.id)))[0]).toMatchObject({
      name: "Existing",
      industry: "Education",
    });
    expect((await db.select().from(contacts).where(eq(contacts.id, original.id)))[0]).toMatchObject({
      firstName: "Keep",
      lastName: "Example",
      phone: "123",
      email: "main@example.org",
      additionalEmails: ["casey@example.org"],
      ownerId: admin.id,
    });
    expect(await db.select().from(contactOrganizations)).toHaveLength(2);
    fixture(
      [],
      [
        {
          ...contact,
          id: "11",
          properties: { ...contact.properties, firstname: "Changed", favorite_color: "Red" },
        },
      ],
    );
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect((await db.select().from(contacts).where(eq(contacts.id, original.id)))[0]?.customFields).toEqual({
      [extraKey("42", "favorite_color")]: "Blue",
    });
  });

  it("reconciles duplicates and preserves preference changes without granting consent", async () => {
    const password = "long-enough-password";
    const admin = await createUser({ role: "superadmin", password });
    const cookie = await signIn(admin.email, password);
    const ordinary = await createUser({ role: "admin", password });
    const other = await signIn(ordinary.email, password);
    const ctx = contextFor(admin);
    const at = "2026-03-19T00:00:00Z";
    const person = {
      id: "50",
      properties: { email: "reader@example.org", hs_email_optout_123: "false" },
      propertiesWithHistory: { hs_email_optout_123: [{ timestamp: at, value: "true", sourceId: "private" }] },
    };
    const fetch = fixture(
      [],
      [person, { id: "51", properties: { email: "reader@example.org", hs_email_optout_123: "true" } }],
      true,
    );
    const run = await startHubSpot(ctx, input);
    const path = `/api/v1/hubspot/imports/${run.id}/report`;
    expect((await request("GET", path, { cookie })).status).toBe(409);
    await drainJobs(["hubspot.page"]);
    expect(
      fetch.mock.calls.some(
        ([url]) =>
          new URL(url).searchParams.get("propertiesWithHistory") ===
          "hs_email_optout,hs_email_optout_123,hs_email_optout_456",
      ),
    ).toBe(true);
    expect((await latestRun(ctx, 1))?.reconciliation?.contacts).toEqual({
      created: 1,
      matched: 0,
      skipped: 1,
      duplicates: 1,
      suppressed: 1,
    });
    expect((await request("GET", path, { cookie: other })).status).toBe(403);
    const report = await request("GET", path, { cookie });
    expect(report.body).toMatchObject({
      more: false,
      rows: [
        { object: "companies", outcome: "created" },
        {
          sourceId: "50",
          outcome: "created",
          preferences: [
            { optedOut: null },
            { label: "News", optedOut: false, history: [{ at, optedOut: true }] },
          ],
        },
        { sourceId: "51", outcome: "skipped", issue: { reason: "duplicate" }, suppression: "unsubscribed" },
      ],
    });
    expect(JSON.stringify(report.body)).not.toMatch(/private|reader@/);
    fixture([], [person], true);
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect((await latestRun(ctx, 1))?.reconciliation?.contacts.matched).toBe(1);
    expect((await getDb().select().from(contacts)).map((c) => c.emailStatus)).toEqual(["unsubscribed"]);
    expect((await request("GET", path, { cookie })).body).toEqual(report.body);
  });

  it("suppresses every reported address, also when the record itself isn't imported", async () => {
    const db = getDb();
    const admin = await createUser({ role: "superadmin" });
    const ctx = contextFor(admin);
    const people = (reported: Record<string, string>) => [
      { id: "40", properties: { email: "moved@example.org", ...reported } },
      { id: "41", properties: { email: "deleted@example.org", ...reported } },
    ];
    fixture([], people({}));
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    await db
      .update(contacts)
      .set({ email: "elsewhere@example.org", additionalEmails: ["other@example.org"] })
      .where(eq(contacts.email, "moved@example.org"));
    await db.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.email, "deleted@example.org"));
    const first = await createContact(ctx, { firstName: "First", email: "first@example.org" });
    const second = await createContact(ctx, { firstName: "Second", email: "second@example.org" });
    const clear = await createContact(ctx, { firstName: "Clear", email: "clear@example.org" });
    await suppress(db, { email: "complained@example.org", reason: "complained", source: "delivery_event" });

    const optout = { hs_email_optout: "true" };
    const bounced = { hs_email_hard_bounce_reason: "UNKNOWN_USER" };
    fixture(
      [],
      [
        ...people(optout),
        {
          id: "42",
          properties: { email: "First@example.org", hs_additional_emails: "second@example.org", ...optout },
        },
        {
          id: "43",
          properties: { email: "incomplete@example.org", date_of_birth: "unknown", ...optout, ...bounced },
        },
        { id: "44", properties: { email: "no address", ...optout } },
        { id: "45", properties: { email: "clear@example.org", phone: "123", ...bounced } },
        { id: "46", properties: { email: "complained@example.org", ...bounced } },
        { id: "47", properties: { email: "fine@example.org", hs_email_optout: "false" } },
      ],
    );
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect(await latestRun(ctx, 1)).toMatchObject({
      stage: "completed",
      issues: [
        { sourceId: "41", reason: "deleted" },
        { sourceId: "42", reason: "ambiguous" },
        { sourceId: "43", reason: "invalid", fields: ["birthday"] },
        { sourceId: "44", reason: "invalid", fields: ["email"] },
      ],
    });
    const rows = await db.select().from(emailSuppressions);
    expect(rows.map((row) => [row.email, row.reason, row.source]).sort()).toEqual([
      ["clear@example.org", "bounced", "hubspot"],
      ["complained@example.org", "complained", "delivery_event"],
      ["deleted@example.org", "unsubscribed", "hubspot"],
      ["first@example.org", "unsubscribed", "hubspot"],
      ["incomplete@example.org", "bounced", "hubspot"],
      ["moved@example.org", "unsubscribed", "hubspot"],
    ]);
    const saved = new Map((await db.select().from(contacts)).map((row) => [row.id, row]));
    expect(saved.get(first.id)?.emailStatus).toBe("unsubscribed");
    expect(saved.get(second.id)?.emailStatus).toBe("active");
    expect(saved.get(clear.id)).toMatchObject({ emailStatus: "bounced", phone: "123" });
    expect([...saved.values()].find((row) => row.email === "complained@example.org")?.emailStatus).toBe(
      "complained",
    );
  });

  it("leaves ambiguous domains alone, reports missing links and never resurrects a deleted match", async () => {
    const db = getDb();
    const admin = await createUser({ role: "superadmin" });
    const ctx = contextFor(admin);
    const owner = await createUser({ email: "owner@example.org" });
    await db.update(users).set({ isActive: false }).where(eq(users.id, owner.id));
    for (const name of ["North", "South"])
      await createOrganization(ctx, { name, website: "garden.example.org" });
    fixture();
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect((await latestRun(ctx, 1))?.issues).toMatchObject([
      { sourceId: "10", reason: "ambiguous" },
      { sourceId: "11", reason: "missingCompany" },
    ]);
    const [saved] = await db.select().from(contacts);
    expect(saved?.ownerId).toBe(admin.id);
    await db.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, saved!.id));
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect((await latestRun(ctx, 1))?.issues).toContainEqual(
      expect.objectContaining({ sourceId: "11", reason: "deleted" }),
    );
    expect(await db.select().from(contacts)).toHaveLength(1);
  });

  it("discards credentials on stop, permission loss and terminal failures, and retries temporary failures", async () => {
    const db = getDb();
    const admin = await createUser({ role: "superadmin" });
    const ctx = contextFor(admin);
    const fetch = fixture();
    const stopped = await startHubSpot(ctx, input);
    await stopHubSpot(ctx, stopped.id);
    await drainJobs(["hubspot.page"]);
    expect(await db.select().from(organizations)).toHaveLength(0);
    const run = await startHubSpot(ctx, input);
    fetch.mockResolvedValue(new Response(token, { status: 429 }));
    await expect(runTask("hubspot.page", { id: run.id, step: 0 })).rejects.toThrow("HubSpot page failed");
    await runTask("hubspot.page", { id: run.id, step: 0 }, 10);
    expect(await latestRun(ctx, 1)).toMatchObject({ stage: "failed" });
    fixture();
    await startHubSpot(ctx, input);
    await db.update(users).set({ role: "member" }).where(eq(users.id, admin.id));
    await drainJobs(["hubspot.page"]);
    expect((await db.select().from(hubSpotRuns)).every((r) => !r.secret)).toBe(true);
    expect(await db.select().from(organizations)).toHaveLength(0);
  });

  describe("while the administrator's access can't be confirmed", () => {
    /** An import whose administrator's sign-in through a provider has expired. */
    async function interrupted() {
      const admin = await createUser({ role: "superadmin" });
      const ctx = contextFor(admin);
      fixture();
      await startHubSpot(ctx, input);
      await signInThrough("external", admin);
      await setLink({ validUntil: new Date(Date.now() - 1000) });
      return ctx;
    }
    const secret = async () => (await getDb().select().from(hubSpotRuns))[0]!.secret;

    it("pauses, keeps the token and continues once it is confirmed", async () => {
      const ctx = await interrupted();
      await drainJobs(["hubspot.page"], 1);
      const paused = await latestRun(ctx, 1);
      expect(paused).toMatchObject({ stage: "companies", waitingSince: expect.any(String) });
      expect(await secret()).not.toBeNull();
      expect(await getDb().select().from(organizations)).toHaveLength(0);
      const [job] = await pendingJobs("hubspot.page");
      expect(job).toBeDefined();

      // Another try in vain: the pause still counts from its beginning.
      await drainJobs(["hubspot.page"], 1);
      expect((await latestRun(ctx, 1))!.waitingSince).toBe(paused!.waitingSince);

      await setLink({ validUntil: new Date(Date.now() + 600_000) });
      await drainJobs(["hubspot.page"]);
      expect(await latestRun(ctx, 1)).toMatchObject({ stage: "completed", waitingSince: null, created: 3 });
      expect(await secret()).toBeNull();
    });

    it("gives up after 24 hours and discards the token", async () => {
      const ctx = await interrupted();
      await drainJobs(["hubspot.page"], 1);
      await getDb()
        .update(hubSpotRuns)
        .set({ waitingSince: new Date(Date.now() - 25 * 3_600_000) });
      await drainJobs(["hubspot.page"], 1);
      expect(await latestRun(ctx, 1)).toMatchObject({ stage: "failed" });
      expect(await secret()).toBeNull();
      expect(await pendingJobs("hubspot.page")).toEqual([]);
    });

    it("stops at once when the access was withdrawn", async () => {
      const ctx = await interrupted();
      await setLink({ validUntil: null, memberships: null });
      await drainJobs(["hubspot.page"], 1);
      expect(await latestRun(ctx, 1)).toMatchObject({ stage: "failed" });
      expect(await secret()).toBeNull();
    });
  });

  it("keeps updating a merged contact and links merged companies once", async () => {
    const db = getDb();
    const ctx = contextFor(await createUser({ role: "superadmin" }));
    // HubSpot contact 11 belongs to the companies 10 and 20.
    fixture();
    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    const [imported] = await db.select().from(contacts);
    const kept = await createContact(ctx, { firstName: "Casey", lastName: "Kept" });
    await mergeContacts(ctx, { sourceId: imported!.id, targetId: kept.id });
    const [garden, club] = await db.select().from(organizations).orderBy(desc(organizations.name));
    const pair = { sourceId: club!.id, targetId: garden!.id };
    const { revision } = await previewOrganizationMerge(ctx, pair);
    await mergeOrganizations(ctx, { ...pair, revision, takeFromSource: [] });
    await db.delete(contactOrganizations);
    await db.update(contacts).set({ phone: null }).where(eq(contacts.id, kept.id));

    await startHubSpot(ctx, input);
    await drainJobs(["hubspot.page"]);
    expect(await latestRun(ctx, 1)).toMatchObject({ created: 0, matched: 3, issues: [] });
    expect(await db.select().from(contacts).where(eq(contacts.id, kept.id))).toMatchObject([
      { lastName: "Kept", phone: "123" },
    ]);
    expect(await db.select().from(contactOrganizations)).toMatchObject([
      { contactId: kept.id, organizationId: garden!.id },
    ]);
  });
});
