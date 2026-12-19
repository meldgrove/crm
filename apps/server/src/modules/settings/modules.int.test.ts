import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  auditLog,
  crmEvents,
  eventDeliveries,
  eventOccurrences,
  eventParticipants,
  deals,
  mailings,
  pipelineStages,
  pipelines,
} from "../../db/schema";
import { rawRequest } from "../../email/test-support";
import { isSuppressed } from "../../email/suppression";
import { unsubscribeToken } from "../../email/unsubscribe";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const password = "correct-horse-battery";

async function session(role: "admin" | "superadmin" = "superadmin") {
  const user = await createUser({ role, password });
  const cookie = await signIn(user.email, password);
  return {
    user,
    cookie,
    get: (path: string) => request("GET", "/api/v1/" + path, { cookie }),
    set: (name: string, enabled: boolean) =>
      request("PUT", "/api/v1/modules/" + name, { cookie, body: { enabled } }),
  };
}

describe("optional modules", () => {
  beforeEach(resetDatabase);

  it("allows only superadmins to change the four switches and audits real changes", async () => {
    const admin = await session("admin");
    expect((await admin.set("mailings", false)).status).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect(
      (await request("PUT", "/api/v1/modules/mailings", { token, body: { enabled: false } })).status,
    ).toBe(403);
    const { get, set } = await session();
    expect((await get("modules")).body).toEqual({
      deals: true,
      events: true,
      mailings: true,
      automation: true,
    });
    expect((await set("segments", false)).status).toBe(422);
    expect((await set("mailings", false)).status).toBe(200);
    expect((await set("mailings", false)).status).toBe(200);
    expect((await admin.get("me")).body.modules).toEqual({
      deals: true,
      events: true,
      mailings: false,
      automation: true,
    });
    expect((await admin.get("segments")).status).toBe(200);
    expect((await admin.get("mailings")).status).toBe(404);
    const observed = await getDb().select().from(auditLog).where(eq(auditLog.action, "module.updated"));
    expect(observed).toMatchObject([{ changes: { mailings: [true, false] } }]);
  });

  it("honours existing unsubscribe links with Mailings turned off", async () => {
    const email = "invitee@example.org";
    const token = unsubscribeToken({ email });
    const { set } = await session();
    expect((await set("mailings", false)).status).toBe(200);
    const result = await rawRequest("POST", "/public/unsubscribe?token=" + encodeURIComponent(token), {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(result.status).toBe(200);
    expect(await isSuppressed(getDb(), email)).toBe(true);
  });

  it("keeps deals out of mixed lists and disables related APIs without losing records", async () => {
    const { get, set, user } = await session();
    const db = getDb();
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants", displayOrder: 0 }).returning();
    const [open] = await db
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "Started", kind: "open", displayOrder: 0 })
      .returning();
    await db.insert(deals).values({
      ownerId: user.id,
      pipelineId: pipeline!.id,
      stageId: open!.id,
      currency: "EUR",
      title: "Magpie",
      searchText: "magpie",
    });
    expect(JSON.stringify((await get("search?q=Magpie")).body)).toContain("Magpie");
    expect((await set("deals", false)).status).toBe(200);
    for (const path of [
      "deals",
      "pipelines",
      "metadata/deal/fields",
      "metadata/%64eal/fields",
      "views?entityType=deal",
      "imports/deal/fields",
    ]) {
      expect((await get(path)).status).toBe(404);
    }
    const search = await get("search?q=Magpie");
    expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).not.toContain("Magpie");
    expect((await get("dashboard")).body).toMatchObject({
      counts: { openDeals: 0 },
      pipeline: null,
      myRecords: [],
      myDeals: { next: [] },
    });
    expect((await set("deals", true)).status).toBe(200);
    expect((await get("dashboard")).body).toMatchObject({
      counts: { openDeals: 1 },
      myRecords: [{ label: "Magpie" }],
    });
  });

  it("keeps Mailings available until scheduled and active sends finish", async () => {
    const { set } = await session();
    await getDb()
      .insert(mailings)
      .values({ name: "Update", subject: "Update", bodyHtml: "<p>Text</p>", status: "scheduled" });
    expect((await set("mailings", false)).status).toBe(409);
    await getDb().update(mailings).set({ status: "sending" });
    expect((await set("mailings", false)).status).toBe(409);
    await getDb().update(mailings).set({ status: "sent" });
    expect((await set("mailings", false)).status).toBe(200);
  });

  it("keeps active events and cancellation notices accessible, and stops only scheduled reminders", async () => {
    const { set, user } = await session();
    const db = getDb();
    const [event] = await db
      .insert(crmEvents)
      .values({ owner: user.id, title: "Meet", visibility: "public", status: "published" })
      .returning();
    const [occurrence] = await db
      .insert(eventOccurrences)
      .values({
        eventId: event!.id,
        title: "Meet",
        capacity: 3,
        starts: new Date(Date.now() + 3600000),
        ends: new Date(Date.now() + 7200000),
      })
      .returning();
    const [guest] = await db
      .insert(eventParticipants)
      .values({ occurrenceId: occurrence!.id, email: "guest@example.org", state: "registered" })
      .returning();
    await db.insert(eventDeliveries).values(
      ["registered", "reminder", "rsvp"].map((kind) => ({
        participantId: guest!.id,
        kind,
        revision: 1,
        due: new Date(),
      })),
    );
    expect((await set("events", false)).status).toBe(409);
    expect((await set("automation", false)).status).toBe(200);
    expect((await set("automation", true)).status).toBe(200);
    expect(
      await db
        .select({ kind: eventDeliveries.kind })
        .from(eventDeliveries)
        .where(eq(eventDeliveries.skipped, false)),
    ).toEqual([{ kind: "registered" }]);
    await db.update(crmEvents).set({ status: "cancelled" });
    await db
      .insert(eventDeliveries)
      .values({ participantId: guest!.id, kind: "cancelled", revision: 1, due: new Date() });
    expect((await set("events", false)).status).toBe(409);
    await db.update(eventDeliveries).set({ sent: new Date() }).where(eq(eventDeliveries.kind, "cancelled"));
    expect((await set("events", false)).status).toBe(200);
  });
});
