import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ImportType } from "@crm/shared/api/imports";
import { getDb } from "../../db/client";
import {
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  dealContacts,
  deals,
  importIdentities,
  importReceipts,
  organizations,
  pipelines,
  pipelineStages,
} from "../../db/schema";
import { createUser, request, resetDatabase, signIn } from "../../test/helpers";

const source = "sheet";
type Cells = Record<string, string>;

async function setup() {
  const password = "long-enough-password";
  const user = await createUser({ role: "admin", password });
  const cookie = await signIn(user.email, password);
  const post = (path: string, body: unknown) => request("POST", "/api/v1/imports/" + path, { cookie, body });
  async function review(type: ImportType, cells: Cells, from = source) {
    const body = {
      source: from,
      mapping: Object.fromEntries(Object.keys(cells).map((key) => [key, key])),
      rows: [{ row: 1, values: cells }],
    };
    const response = await post(type + "/review", body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const preview = response.body.results[0];
    const start = async () => {
      const run = await post("runs", { type, source: from, totalRows: 1 });
      const commit = {
        ...body,
        runId: run.body.id,
        rows: [{ ...body.rows[0], reviewToken: preview.reviewToken }],
      };
      return {
        save: () => post(type + "/commit", commit),
        finish: () => post("runs/" + run.body.id + "/finish", {}),
        commit,
      };
    };
    return { preview, start };
  }
  async function save(type: ImportType, cells: Cells, expected = "created", from = source) {
    const { preview, start } = await review(type, cells, from);
    expect(preview.reviewToken, JSON.stringify(preview)).toBeTruthy();
    const run = await start();
    const response = await run.save();
    expect(response.body.results[0], JSON.stringify(response.body)).toMatchObject({ status: expected });
    await run.finish();
    return response.body.results[0].id as string;
  }
  async function merge(type: "contacts" | "organizations", sourceId: string, targetId: string) {
    const call = (path: string, body: unknown) =>
      request("POST", `/api/v1/${type}/merge${path}`, { cookie, body });
    const pair = { sourceId, targetId };
    const revision = type === "organizations" ? (await call("/preview", pair)).body.revision : undefined;
    const response = await call("", { ...pair, revision, takeFromSource: [] });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }
  return { post, merge, review, save };
}

describe("repeat CSV imports", () => {
  beforeEach(resetDatabase);
  it("imports linked files twice, then counts a changed amount once even if the response was lost", async () => {
    const { save, review } = await setup();
    const db = getDb();
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants" }).returning();
    await db.insert(pipelineStages).values([
      { pipelineId: pipeline!.id, name: "Idea" },
      { pipelineId: pipeline!.id, name: "Applied", displayOrder: 1 },
    ]);
    const org = { externalId: "001", name: "River Club" };
    const person = {
      externalId: "001",
      firstName: "Lee",
      email: "lee@example.org",
      organizationExternalId: "001",
    };
    const deal = {
      externalId: "001",
      title: "Grant",
      amount: "50",
      organizationExternalId: "001",
      contactExternalIds: "001",
      stageId: "Applied",
    };
    for (const status of ["created", "unchanged"]) {
      await save("organization", org, status);
      await save("contact", person, status);
      await save("deal", deal, status);
    }
    const { preview, start } = await review("deal", { externalId: "001", amount: "60", stageId: "" });
    expect(preview).toMatchObject({ status: "update", changes: { amount: [50, 60] } });
    const run = await start();
    const [first, retry] = await Promise.all([run.save(), run.save()]);
    expect(first.body).toEqual(retry.body);
    expect(first.body.results[0].status).toBe("updated");
    expect((await run.finish()).body).toMatchObject({ createdCount: 0, updatedCount: 1 });
    const [organization] = await db.select().from(organizations);
    const [contact] = await db.select().from(contacts);
    const records = await db.select().from(deals);
    expect(records).toMatchObject([
      { title: "Grant", amount: "60.00", organizationId: organization!.id, version: 2 },
    ]);
    expect(
      await db.select().from(pipelineStages).where(eq(pipelineStages.id, records[0]!.stageId)),
    ).toMatchObject([{ name: "Applied" }]);
    expect(await db.select().from(contactOrganizations)).toMatchObject([
      { contactId: contact!.id, organizationId: organization!.id },
    ]);
    expect(await db.select().from(dealContacts)).toMatchObject([
      { contactId: contact!.id, dealId: records[0]!.id },
    ]);
    expect(await db.select().from(auditLog).where(eq(auditLog.entityId, records[0]!.id))).toHaveLength(2);
  });

  it("previews cleared custom fields without changing them during review", async () => {
    const { save, review } = await setup();
    const db = getDb();
    await db.insert(customFieldDefinitions).values({
      entityType: "contact",
      key: "topics",
      label: "Topics",
      type: "multi_select",
      options: [{ value: "water", label: "Water", color: "blue", archived: false }],
    });
    await save("contact", { externalId: "A", firstName: "Lee", "custom.topics": '["Water"]' });
    const clear = { externalId: "A", "custom.topics": "[]" };
    const { preview, start } = await review("contact", clear);
    expect(preview.changes).toEqual({ "custom.topics": [["water"], null] });
    expect((await db.select().from(contacts))[0]!.customFields).toEqual({ topics: ["water"] });
    const run = await start();
    expect((await run.save()).body.updated).toBe(1);
    expect((await db.select().from(contacts))[0]!.customFields).toEqual({});
    expect((await review("contact", clear)).preview.status).toBe("unchanged");
  });

  it("explains which field a new ID needs when importing a partial update", async () => {
    const { review } = await setup();
    const [pipeline] = await getDb().insert(pipelines).values({ name: "Pipeline" }).returning();
    await getDb().insert(pipelineStages).values({ pipelineId: pipeline!.id, name: "Start" });
    expect((await review("deal", { externalId: "new", amount: "4" })).preview).toMatchObject({
      status: "error",
      fields: { title: ["Enter a title for a new deal."] },
    });
  });

  it("rejects repeated IDs, missing links and collisions without claiming existing records", async () => {
    const { save, review, post } = await setup();
    await save("organization", { externalId: "A", name: "North" });
    await save("organization", { externalId: "B", name: "South" });
    await save("contact", { externalId: "C", firstName: "Lee", email: "lee@example.org" });
    const duplicate = await post("contact/review", {
      source,
      mapping: { ID: "externalId", Name: "firstName" },
      rows: [1, 2].map((row) => ({ row, values: { ID: "D", Name: "Jo" } })),
    });
    expect(duplicate.body.errors).toBe(2);
    const across = await post("contact/review", {
      source,
      mapping: { ID: "externalId", Name: "firstName" },
      seen: { "id:C": 1 },
      rows: [{ row: 501, values: { ID: "C", Name: "Kim" } }],
    });
    expect(across.body.errors).toBe(1);
    expect((await review("organization", { externalId: "B", name: " NORTH " })).preview.status).toBe("error");
    expect(
      (await review("contact", { externalId: "C", organizationExternalId: "missing" })).preview.status,
    ).toBe("error");
    expect((await review("contact", { externalId: "", firstName: "Kim" })).preview.status).toBe("error");
    expect(
      (await review("contact", { externalId: "C", firstName: "Kim", email: "LEE@example.org" }, "other"))
        .preview.status,
    ).toBe("error");
    expect(
      (await review("contact", { externalId: "C", firstName: "Kim", organizationExternalId: "A" }, "other"))
        .preview.status,
    ).toBe("error");
    expect(await getDb().select().from(importIdentities)).toHaveLength(3);
    await save("contact", { externalId: "C", firstName: "Kim" }, "created", "other");
    expect(await getDb().select().from(contacts)).toHaveLength(2);
  });

  it("checks reviewed versions, reserves deleted IDs, and refuses changed retries", async () => {
    const { review, save, post } = await setup();
    const id = await save("contact", { externalId: "C", firstName: "Lee", email: "lee@example.org" });
    const pending = await review("contact", { externalId: "C", firstName: "Pat" });
    const run = await pending.start();
    expect((await post("contact/commit", { ...run.commit, source: "other" })).status).toBe(422);
    expect((await post("contact/commit", { ...run.commit, runId: undefined })).status).toBe(422);
    expect(
      (await post("contact/commit", { ...run.commit, rows: [{ row: 1, values: { externalId: "C" } }] }))
        .status,
    ).toBe(422);
    await save("contact", { externalId: "C", firstName: "Sam", email: " " }, "updated");
    const result = await run.save();
    expect(result.body.results[0]).toMatchObject({
      status: "error",
      message: expect.stringContaining("changed since review"),
    });
    expect((await run.finish()).body.errorCount).toBe(1);
    expect((await run.save()).body).toEqual(result.body);
    expect(
      (
        await post("contact/commit", {
          ...run.commit,
          mapping: { externalId: "externalId", firstName: "lastName" },
        })
      ).status,
    ).toBe(409);
    expect(await getDb().select().from(contacts)).toMatchObject([
      { firstName: "Sam", email: "lee@example.org" },
    ]);
    await getDb().update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, id));
    expect((await review("contact", { externalId: "C", firstName: "Pat" })).preview.status).toBe("error");
    const receipts = await getDb().select().from(importReceipts);
    expect(receipts).toHaveLength(3);
    expect(JSON.stringify(receipts)).not.toContain("lee@example.org");
  });

  it("adds missing links, keeps primary links and distinguishes deals with the same title", async () => {
    const { review, save } = await setup();
    const db = getDb();
    const [pipeline] = await db.insert(pipelines).values({ name: "Pipeline" }).returning();
    await db.insert(pipelineStages).values({ pipelineId: pipeline!.id, name: "Start" });
    const a = await save("organization", { externalId: "A", name: "North" });
    const b = await save("organization", { externalId: "B", name: "East", parentExternalId: "A" });
    await save("organization", { externalId: "B", name: "South" }, "updated");
    const c = await save("contact", { externalId: "C", firstName: "Lee", organizationExternalId: "A" });
    const d = await save("contact", { externalId: "D", firstName: "Pat" });
    await save("contact", { externalId: "C", organizationExternalId: "B" }, "updated");
    await save("contact", { externalId: "C", organizationExternalId: "B" }, "unchanged");
    expect(await db.select().from(contactOrganizations)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contactId: c, organizationId: a, isPrimary: true }),
        expect.objectContaining({ contactId: c, organizationId: b, isPrimary: false }),
      ]),
    );
    const deal = await save("deal", {
      externalId: "D1",
      title: "Grant",
      contactExternalIds: "C",
      organizationExternalId: "A",
    });
    await save("deal", { externalId: "D2", title: "Grant" });
    const links = { externalId: "D1", contactExternalIds: "C;D;D" };
    expect((await review("deal", links)).preview.changes).toEqual({
      contactExternalIds: [["Lee"], ["Lee", "Pat"]],
    });
    expect(await db.select().from(dealContacts)).toHaveLength(1);
    await save("deal", links, "updated");
    await save("deal", { externalId: "D1", contactExternalIds: "D" }, "unchanged");
    expect((await review("deal", { externalId: "D1", organizationExternalId: "B" })).preview.status).toBe(
      "error",
    );
    expect(await db.select().from(deals)).toHaveLength(2);
    expect(
      (await db.select().from(dealContacts).where(eq(dealContacts.dealId, deal)))
        .map((link) => link.contactId)
        .sort(),
    ).toEqual([c, d].sort());
  });

  it("updates the kept record after a merge, once per file, and resolves links to it", async () => {
    const { post, merge, review, save } = await setup();
    const kept = await save("contact", { externalId: "C1", firstName: "Ada", email: "ada@example.org" });
    const merged = await save("contact", { externalId: "C2", firstName: "A.", email: "a@example.org" });
    const club = await save("organization", { externalId: "O1", name: "River Club" });
    const old = await save("organization", { externalId: "O2", name: "River Club e.V." });
    await merge("contacts", merged, kept);
    await merge("organizations", old, club);

    // The address of the merged contact becomes the primary one. The former one is not lost.
    const cells = { externalId: "C2", email: "a@example.org", phone: "123", organizationExternalId: "O2" };
    expect(await save("contact", cells, "updated")).toBe(kept);
    expect(await getDb().select().from(contacts).where(eq(contacts.id, kept))).toMatchObject([
      { email: "a@example.org", additionalEmails: ["ada@example.org"], phone: "123" },
    ]);
    expect(await getDb().select().from(contactOrganizations)).toMatchObject([
      { contactId: kept, organizationId: club },
    ]);
    expect((await review("contact", cells)).preview.status).toBe("unchanged");

    const both = await post("contact/review", {
      source,
      mapping: { externalId: "externalId", phone: "phone" },
      rows: ["C1", "C2"].map((externalId, index) => ({
        row: index + 1,
        values: { externalId, phone: "45" + index },
      })),
    });
    expect(both.body.results).toMatchObject([
      { status: "update", id: kept },
      { status: "error", message: expect.stringContaining("updates the same record") },
    ]);

    const db = getDb();
    const [pipeline] = await db.insert(pipelines).values({ name: "Pipeline" }).returning();
    await db.insert(pipelineStages).values({ pipelineId: pipeline!.id, name: "Start" });
    await save("deal", { externalId: "D1", title: "Grant", contactExternalIds: "C1;C2" });
    expect(await db.select().from(dealContacts)).toMatchObject([{ contactId: kept }]);
  });
});
