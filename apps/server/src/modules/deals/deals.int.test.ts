import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  customFieldDefinitions,
  dealStageHistory,
  fieldPermissions,
  notifications,
  objectGrants,
} from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase } from "../../test/helpers";
import {
  contactFixture,
  deliveredTopics,
  organizationFixture,
  pipelineFixture,
  session,
  setSetting,
  subscribeAll,
  type PipelineFixture,
} from "./test-support";
import { today } from "./service";

async function newDeal(cookie: string, pipeline: PipelineFixture, body: Record<string, unknown> = {}) {
  const response = await request("POST", "/api/v1/deals", {
    cookie,
    body: { title: "School garden", pipelineId: pipeline.id, stageId: pipeline.stage("Research"), ...body },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { id: string; version: number } & Record<string, unknown>;
}

describe("deals API", () => {
  beforeEach(resetDatabase);

  it("creates, reads, changes, deletes and restores a deal with audit, timeline and webhooks", async () => {
    await subscribeAll();
    await setSetting("defaultCurrency", "CHF");
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session({ name: "Mia Member" });
    const organization = await organizationFixture("Example Garden Trust", user.id);
    const created = await newDeal(cookie, pipeline, {
      title: "  Orchard planting ",
      amount: 1200.5,
      organizationId: organization.id,
      tags: ["Spring", "spring"],
      expectedCloseDate: "2026-12-01",
    });
    expect(created).toMatchObject({
      title: "Orchard planting",
      amount: 1200.5,
      currency: "CHF",
      probability: 10,
      weightedAmount: 120.05,
      closedAt: null,
      expectedCloseDate: "2026-12-01",
      pipeline: { id: pipeline.id, label: "Major gifts" },
      stage: { name: "Research", kind: "open", color: "blue", probability: 10 },
      organization: { id: organization.id, label: "Example Garden Trust" },
      owner: { id: user.id, label: "Mia Member" },
      tags: ["Spring"],
      access: "manage",
      version: 1,
      createdBy: { kind: "user", id: user.id, label: "Mia Member" },
    });
    const id = created.id;

    const read = await request("GET", `/api/v1/deals/${id}`, { cookie });
    expect(read.body.title).toBe("Orchard planting");

    const changed = await request("PATCH", `/api/v1/deals/${id}`, {
      cookie,
      body: { version: 1, amount: 1500, currency: "eur", description: "Twelve apple trees" },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      version: 2,
      amount: 1500,
      currency: "EUR",
      description: "Twelve apple trees",
    });
    const stale = await request("PATCH", `/api/v1/deals/${id}`, { cookie, body: { version: 1, title: "X" } });
    expect(stale.status).toBe(409);
    const unchanged = await request("PATCH", `/api/v1/deals/${id}`, {
      cookie,
      body: { version: 2, amount: 1500 },
    });
    expect(unchanged.body.version).toBe(2);

    expect((await request("DELETE", `/api/v1/deals/${id}`, { cookie })).status).toBe(200);
    expect((await request("GET", `/api/v1/deals/${id}`, { cookie })).status).toBe(404);
    const list = await request("GET", "/api/v1/deals", { cookie });
    expect(list.body.total).toBe(0);
    const restored = await request("POST", `/api/v1/deals/${id}/restore`, { cookie });
    expect(restored.status).toBe(200);
    expect(restored.body.deletedAt).toBeNull();

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((entry) => entry.action).sort()).toEqual(["create", "delete", "restore", "update"]);
    expect(audits.find((entry) => entry.action === "update")!.changes).toMatchObject({
      amount: ["1200.50", "1500.00"],
      currency: ["CHF", "EUR"],
    });
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, id));
    expect(timeline.map((entry) => entry.title)).toEqual(["Deal created"]);
    const history = await getDb().select().from(dealStageHistory).where(eq(dealStageHistory.dealId, id));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ fromStageId: null, toStageId: pipeline.stage("Research") });
    expect((await deliveredTopics()).map((row) => row.topic)).toEqual([
      "deal.created",
      "deal.updated",
      "deal.deleted",
      "deal.updated",
    ]);
  });

  it("validates placement, close dates, currencies, owners, organizations and custom fields", async () => {
    const pipeline = await pipelineFixture();
    const other = await pipelineFixture("Grants");
    const { cookie } = await session();
    await getDb().insert(customFieldDefinitions).values({
      entityType: "deal",
      key: "fund",
      label: "Fund",
      type: "text",
      isRequired: true,
    });
    const post = (body: Record<string, unknown>) =>
      request("POST", "/api/v1/deals", {
        cookie,
        body: {
          title: "T",
          pipelineId: pipeline.id,
          stageId: pipeline.stage("Research"),
          customFields: { fund: "General" },
          ...body,
        },
      });

    expect((await post({ title: "" })).status).toBe(422);
    expect((await post({ stageId: undefined })).status).toBe(422);
    const foreign = await post({ stageId: other.stage("Research") });
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.fields.stageId).toEqual(["This stage belongs to another pipeline"]);
    const closedOpen = await post({ closedAt: "2026-01-01" });
    expect(closedOpen.body.error.fields.closedAt).toEqual(["Only won or lost deals have a close date"]);
    expect((await post({ currency: "EURO" })).status).toBe(422);
    expect((await post({ probability: 101 })).status).toBe(422);
    // numeric(15,2) holds 13 digits before the point.
    expect((await post({ amount: 1e13 })).status).toBe(422);
    expect((await post({ amount: 9_999_999_999_999.99 })).status).toBe(200);
    const missing = await post({ customFields: {} });
    expect(missing.body.error.fields["customFields.fund"]).toEqual(["Fund is required"]);
    const inactive = await createUser({ name: "Gone" });
    await getDb().execute(`update users set is_active = false where id = '${inactive.id}'`);
    expect((await post({ ownerId: inactive.id })).body.error.fields.ownerId).toEqual([
      "Choose an active user",
    ]);
    const hidden = await organizationFixture("Hidden Trust");
    expect((await post({ organizationId: hidden.id })).body.error.fields.organizationId).toEqual([
      "Choose an organization you can see",
    ]);

    const won = await post({ stageId: pipeline.stage("Won") });
    expect(won.status).toBe(200);
    expect(won.body).toMatchObject({ closedAt: await today(getDb()), probability: 100 });
    const backdated = await post({ stageId: pipeline.stage("Won"), closedAt: "2026-03-01", probability: 80 });
    expect(backdated.body).toMatchObject({ closedAt: "2026-03-01", probability: 80 });
    const cleared = await request("PATCH", `/api/v1/deals/${won.body.id}`, {
      cookie,
      body: { closedAt: null },
    });
    expect(cleared.body.error.fields.closedAt).toEqual(["Won and lost deals need a close date"]);
    const switchPipeline = await request("PATCH", `/api/v1/deals/${won.body.id}`, {
      cookie,
      body: { pipelineId: other.id },
    });
    expect(switchPipeline.body.error.fields.stageId).toEqual(["Choose a stage of the new pipeline"]);
  });

  it("moves deals: history, timeline, close date, probability and webhooks", async () => {
    await subscribeAll();
    const pipeline = await pipelineFixture();
    const grants = await pipelineFixture("Grants", [
      { name: "Idea", probability: 5 },
      { name: "Awarded", kind: "won", probability: 100 },
    ]);
    const { user, cookie } = await session({ name: "Mia Member" });
    const deal = await newDeal(cookie, pipeline);
    const move = (body: Record<string, unknown>) =>
      request("POST", `/api/v1/deals/${deal.id}/move`, { cookie, body });

    const toProposal = await move({ stageId: pipeline.stage("Proposal"), version: 1 });
    expect(toProposal.status).toBe(200);
    expect(toProposal.body).toMatchObject({
      stage: { name: "Proposal" },
      probability: 50,
      closedAt: null,
      version: 2,
    });
    expect(new Date(toProposal.body.stageChangedAt).getTime()).toBeGreaterThan(
      new Date(deal.stageChangedAt as string).getTime(),
    );
    expect((await move({ stageId: pipeline.stage("Research"), version: 1 })).status).toBe(409);

    // A probability set by hand stays when the deal moves on.
    await request("PATCH", `/api/v1/deals/${deal.id}`, { cookie, body: { probability: 70 } });
    const won = await move({ stageId: pipeline.stage("Won") });
    expect(won.body).toMatchObject({
      stage: { kind: "won" },
      probability: 70,
      closedAt: await today(getDb()),
    });
    const reopened = await move({ stageId: pipeline.stage("Proposal") });
    expect(reopened.body).toMatchObject({ closedAt: null, probability: 70 });

    const otherPipeline = await move({ stageId: grants.stage("Idea") });
    expect(otherPipeline.status).toBe(422);
    const moved = await move({ pipelineId: grants.id, stageId: grants.stage("Idea") });
    expect(moved.body).toMatchObject({ pipelineId: grants.id, stage: { name: "Idea" } });

    // PATCH with a stage moves too.
    const patched = await request("PATCH", `/api/v1/deals/${deal.id}`, {
      cookie,
      body: { stageId: grants.stage("Awarded"), title: "School garden grant" },
    });
    expect(patched.body).toMatchObject({
      title: "School garden grant",
      stage: { name: "Awarded" },
      closedAt: await today(getDb()),
    });

    const history = await request("GET", `/api/v1/deals/${deal.id}/history/stages`, { cookie });
    expect(history.status).toBe(200);
    expect(
      history.body.items.map(
        (entry: { from: { name: string } | null; to: { name: string } }) =>
          `${entry.from?.name ?? "∅"}→${entry.to.name}`,
      ),
    ).toEqual([
      "Idea→Awarded",
      "Proposal→Idea",
      "Won→Proposal",
      "Proposal→Won",
      "Research→Proposal",
      "∅→Research",
    ]);
    expect(history.body.items[0]).toMatchObject({
      durationSeconds: null,
      actor: { kind: "user", id: user.id },
      to: { pipelineName: "Grants", kind: "won" },
    });
    expect(history.body.items[1].durationSeconds).toBeGreaterThanOrEqual(0);

    const timeline = await getDb()
      .select()
      .from(activities)
      .where(and(eq(activities.entityId, deal.id), eq(activities.type, "stage_change")));
    expect(timeline.map((entry) => entry.title)).toEqual(
      expect.arrayContaining([
        "Research → Proposal",
        "Proposal → Won",
        "Major gifts › Proposal → Grants › Idea",
        "Idea → Awarded",
      ]),
    );
    const deliveries = await deliveredTopics();
    const stageChanges = deliveries.filter((row) => row.topic === "deal.stage_changed");
    expect(stageChanges).toHaveLength(5);
    expect(stageChanges[0]!.payload.data).toMatchObject({
      id: deal.id,
      stage: { name: "Proposal" },
      previousStage: { name: "Research", kind: "open", pipelineId: pipeline.id },
    });
    expect(deliveries.filter((row) => row.topic === "deal.updated")).toHaveLength(6);
  });

  it("enforces roles, record access, field permissions and API key scopes", async () => {
    const pipeline = await pipelineFixture();
    const owner = await session();
    const deal = await newDeal(owner.cookie, pipeline);
    const other = await session();
    expect((await request("GET", `/api/v1/deals/${deal.id}`, { cookie: other.cookie })).status).toBe(404);
    expect(
      (
        await request("POST", `/api/v1/deals/${deal.id}/move`, {
          cookie: other.cookie,
          body: { stageId: pipeline.stage("Proposal") },
        })
      ).status,
    ).toBe(404);

    await getDb().insert(objectGrants).values({
      entityType: "deal",
      entityId: deal.id,
      principalType: "user",
      principalId: other.user.id,
      level: "write",
    });
    const viaGrant = await request("POST", `/api/v1/deals/${deal.id}/move`, {
      cookie: other.cookie,
      body: { stageId: pipeline.stage("Proposal") },
    });
    expect(viaGrant.status).toBe(200);
    const ownerChange = await request("PATCH", `/api/v1/deals/${deal.id}`, {
      cookie: other.cookie,
      body: { ownerId: other.user.id },
    });
    expect(ownerChange.status).toBe(403);
    expect((await request("DELETE", `/api/v1/deals/${deal.id}`, { cookie: other.cookie })).status).toBe(403);

    const viewer = await session({ role: "viewer" });
    await getDb().insert(objectGrants).values({
      entityType: "deal",
      entityId: deal.id,
      principalType: "user",
      principalId: viewer.user.id,
      level: "write",
    });
    expect((await request("GET", `/api/v1/deals/${deal.id}`, { cookie: viewer.cookie })).body.access).toBe(
      "read",
    );
    expect(
      (
        await request("POST", "/api/v1/deals", {
          cookie: viewer.cookie,
          body: { title: "X", pipelineId: pipeline.id, stageId: pipeline.stage("Research") },
        })
      ).status,
    ).toBe(403);

    await getDb()
      .insert(fieldPermissions)
      .values({ entityType: "deal", fieldKey: "stageId", principalType: "role", principalId: "manager" });
    const restricted = await request("POST", `/api/v1/deals/${deal.id}/move`, {
      cookie: owner.cookie,
      body: { stageId: pipeline.stage("Won") },
    });
    expect(restricted.status).toBe(403);
    expect(restricted.body.error.message).toBe("You can't change the field stageId");
    const amountStillWritable = await request("PATCH", `/api/v1/deals/${deal.id}`, {
      cookie: owner.cookie,
      body: { amount: 10 },
    });
    expect(amountStillWritable.status).toBe(200);

    const reader = await createApiKey({ role: "admin", scopes: ["deals:read"] });
    expect((await request("GET", `/api/v1/deals/${deal.id}`, { token: reader.token })).status).toBe(200);
    expect(
      (await request("GET", "/api/v1/deals/board?pipelineId=" + pipeline.id, { token: reader.token })).status,
    ).toBe(200);
    const write = await request("POST", `/api/v1/deals/${deal.id}/move`, {
      token: reader.token,
      body: { stageId: pipeline.stage("Lost") },
    });
    expect(write.status).toBe(403);
    expect(write.body.error.message).toBe("This API key lacks the deals:write scope");
    const contactsOnly = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/deals", { token: contactsOnly.token })).status).toBe(403);
    expect(
      (await request("GET", "/api/v1/deals/board?pipelineId=" + pipeline.id, { token: contactsOnly.token }))
        .status,
    ).toBe(403);

    const writer = await createApiKey({ role: "admin", scopes: ["deals:read", "deals:write"] });
    const byKey = await request("POST", "/api/v1/deals", {
      token: writer.token,
      body: {
        title: "Via API",
        pipelineId: pipeline.id,
        stageId: pipeline.stage("Research"),
        ownerId: owner.user.id,
      },
    });
    expect(byKey.status).toBe(200);
    expect(byKey.body.createdBy).toMatchObject({ kind: "api_key" });
    const notified = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, owner.user.id));
    expect(notified.map((row) => row.title)).toContain("Via API");
  });

  it("links a contact once, in any letter case of its id", async () => {
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session();
    const contact = await contactFixture("Ada", user.id);
    const ids = [contact.id, contact.id.toUpperCase()];
    const deal = await newDeal(cookie, pipeline, { contacts: ids.map((contactId) => ({ contactId })) });
    expect(deal.contacts).toHaveLength(1);
    const again = await request("POST", `/api/v1/deals/${deal.id}/contacts`, {
      cookie,
      body: { contactId: contact.id.toUpperCase() },
    });
    expect(again.status).toBe(409);
  });

  it("links contacts with roles", async () => {
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session();
    const ada = await contactFixture("Ada", user.id);
    const grace = await contactFixture("Grace", user.id);
    const hidden = await contactFixture("Hidden");
    const deal = await newDeal(cookie, pipeline, { contacts: [{ contactId: ada.id, role: "Board chair" }] });
    expect(deal.contacts).toEqual([
      { linkId: expect.any(String), contact: { id: ada.id, label: "Ada Example" }, role: "Board chair" },
    ]);

    const added = await request("POST", `/api/v1/deals/${deal.id}/contacts`, {
      cookie,
      body: { contactId: grace.id, role: " Treasurer " },
    });
    expect(added.body.contacts.map((link: { role: string }) => link.role)).toEqual([
      "Board chair",
      "Treasurer",
    ]);
    expect(added.body.version).toBe(2);
    const duplicate = await request("POST", `/api/v1/deals/${deal.id}/contacts`, {
      cookie,
      body: { contactId: grace.id },
    });
    expect(duplicate.status).toBe(409);
    const invisible = await request("POST", `/api/v1/deals/${deal.id}/contacts`, {
      cookie,
      body: { contactId: hidden.id },
    });
    expect(invisible.status).toBe(422);
    const graceLink = added.body.contacts[1].linkId as string;
    const role = await request("PATCH", `/api/v1/deals/${deal.id}/contacts/${graceLink}`, {
      cookie,
      body: { role: "Donor" },
    });
    expect(role.body.contacts[1].role).toBe("Donor");
    const removed = await request("DELETE", `/api/v1/deals/${deal.id}/contacts/${graceLink}`, { cookie });
    expect(removed.body.contacts).toHaveLength(1);
    const audits = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, deal.id), eq(auditLog.action, "update")));
    expect(audits.map((entry) => entry.changes)).toEqual(
      expect.arrayContaining([
        { contactIds: [[ada.id], [ada.id, grace.id]] },
        { contactIds: [[ada.id, grace.id], [ada.id]] },
      ]),
    );

    // The list can filter by a linked contact.
    const filter = JSON.stringify({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "contactIds", operator: "equals", value: ada.id }] }],
    });
    const listed = await request(
      "GET",
      `/api/v1/deals?filter=${encodeURIComponent(filter)}&columns=title,contactIds`,
      {
        cookie,
      },
    );
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0].values.contactIds).toEqual({ id: ada.id, label: "Ada Example" });
  });

  it("lists the deals of a contact or an organization that the principal can read", async () => {
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session();
    const colleague = await session();
    const organization = await organizationFixture("Example Garden Trust", user.id);
    const ada = await contactFixture("Ada", user.id);
    const mine = await newDeal(cookie, pipeline, {
      title: "Mine",
      organizationId: organization.id,
      contacts: [{ contactId: ada.id, role: "Sponsor" }],
    });
    const closed = await newDeal(cookie, pipeline, {
      title: "Closed",
      stageId: pipeline.stage("Won"),
      organizationId: organization.id,
    });
    // A colleague's deal on the same organization and contact stays hidden.
    await getDb()
      .insert(objectGrants)
      .values([
        {
          entityType: "organization",
          entityId: organization.id,
          principalType: "user",
          principalId: colleague.user.id,
          level: "write",
        },
        {
          entityType: "contact",
          entityId: ada.id,
          principalType: "user",
          principalId: colleague.user.id,
          level: "write",
        },
      ]);
    await newDeal(colleague.cookie, pipeline, {
      title: "Theirs",
      organizationId: organization.id,
      contacts: [{ contactId: ada.id }],
    });

    const byOrganization = await request("GET", `/api/v1/deals/related?organizationId=${organization.id}`, {
      cookie,
    });
    expect(byOrganization.body.total).toBe(2);
    expect(byOrganization.body.items.map((item: { title: string }) => item.title)).toEqual([
      "Mine",
      "Closed",
    ]);
    const byContact = await request("GET", `/api/v1/deals/related?contactId=${ada.id}`, { cookie });
    expect(byContact.body.items).toEqual([
      expect.objectContaining({
        id: mine.id,
        role: "Sponsor",
        stage: expect.objectContaining({ name: "Research" }),
      }),
    ]);
    expect(closed.id).toBeDefined();

    const stranger = await session();
    expect(
      (await request("GET", `/api/v1/deals/related?contactId=${ada.id}`, { cookie: stranger.cookie })).status,
    ).toBe(404);
    expect(
      (
        await request("GET", `/api/v1/deals/related?contactId=${ada.id}&organizationId=${organization.id}`, {
          cookie,
        })
      ).status,
    ).toBe(422);
    expect((await request("GET", "/api/v1/deals/related", { cookie })).status).toBe(422);
  });

  it("lists and exports deals of one pipeline", async () => {
    const pipeline = await pipelineFixture();
    const grants = await pipelineFixture("Grants");
    const { cookie } = await session();
    await newDeal(cookie, pipeline, { title: "Roof", amount: 100, currency: "USD", tags: ["A"] });
    await newDeal(cookie, pipeline, { title: "Bench", amount: 50 });
    const elsewhere = await newDeal(cookie, grants, { title: "Fence" });

    const scoped = await request(
      "GET",
      `/api/v1/deals?pipelineId=${pipeline.id}&columns=title,amount&sort=title`,
      {
        cookie,
      },
    );
    expect(scoped.body.total).toBe(2);
    expect(scoped.body.items.map((row: { values: { title: string } }) => row.values.title)).toEqual([
      "Bench",
      "Roof",
    ]);
    expect(scoped.body.items[1].values).toMatchObject({ amount: 100, currency: "USD" });

    const catalog = await request("GET", "/api/v1/metadata/deal/fields", { cookie });
    const stage = catalog.body.fields.find((field: { key: string }) => field.key === "stageId");
    expect(stage.options.map((option: { label: string }) => option.label)).toContain("Grants · Proposal");
    expect(stage.options[0]).toMatchObject({ value: pipeline.stage("Research"), color: "blue" });
    const stageFilter = JSON.stringify({
      connector: "and",
      groups: [
        {
          connector: "and",
          rules: [{ field: "stageId", operator: "in", value: [grants.stage("Research")] }],
        },
      ],
    });
    const filtered = await request("GET", `/api/v1/deals?filter=${encodeURIComponent(stageFilter)}`, {
      cookie,
    });
    expect(filtered.body.items.map((row: { id: string }) => row.id)).toEqual([elsewhere.id]);

    const csv = await request("POST", "/api/v1/deals/export", {
      cookie,
      body: { pipelineId: pipeline.id, columns: ["title", "stageId", "amount"], sort: "title" },
    });
    expect(csv.status).toBe(200);
    // Amounts come with their currency, also when the currency column is hidden.
    expect(String(csv.body).trim().split("\r\n")).toEqual([
      "Title,Stage,Amount,Currency",
      "Bench,Major gifts · Research,50,EUR",
      "Roof,Major gifts · Research,100,USD",
    ]);
    const shown = await request("POST", "/api/v1/deals/export", {
      cookie,
      body: { pipelineId: pipeline.id, columns: ["currency", "title", "amount"], sort: "title" },
    });
    expect(String(shown.body).trim().split("\r\n")[0]).toBe("Title,Currency,Amount");
  });
});
