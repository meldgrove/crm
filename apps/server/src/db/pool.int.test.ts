import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetConfigForTests } from "../config";
import {
  addSegmentMembers,
  createSegment,
  removeSegmentMembers,
  snapshotSegment,
  updateSegment,
} from "../modules/segments/service";
import { createMailing, sendMailing, startDueMailings } from "../modules/mailings/service";
import { insertAccount, insertContact } from "../email/test-support";
import { contextFor, createUser, resetDatabase } from "../test/helpers";
import { closeDb, getDb, getPool } from "./client";
import { mailings } from "./schema";

/**
 * With a single connection, a service that asks the pool for a second one
 * while its transaction holds the first never gets it. Under load the same
 * happens with every pool size, and the whole app stands still.
 */
async function usePool(size: string | undefined) {
  await closeDb();
  vi.stubEnv("DATABASE_POOL_SIZE", size);
  resetConfigForTests();
}

beforeAll(() => usePool("1"));
afterAll(() => usePool(undefined));
beforeEach(resetDatabase);

const filters = (value: string) => ({
  connector: "and" as const,
  groups: [
    { connector: "and" as const, rules: [{ field: "addressCity", operator: "equals" as const, value }] },
  ],
});

it("gives up after a while when no connection is free", () => {
  expect(getPool().options).toMatchObject({ max: 1, connectionTimeoutMillis: 10_000 });
});

it("changes segments on one connection", async () => {
  const ctx = contextFor(await createUser());
  const ownerId = ctx.principal.kind === "user" ? ctx.principal.id : null;
  const ada = await insertContact({ ownerId, addressCity: "Springfield" });
  const bob = await insertContact({ ownerId, addressCity: "Shelbyville" });
  const list = await createSegment(ctx, { name: "List", type: "static", contactIds: [ada.id] });
  expect(await addSegmentMembers(ctx, list.id, { contactIds: [bob.id] })).toMatchObject({ memberCount: 2 });
  expect(await removeSegmentMembers(ctx, list.id, { contactIds: [bob.id] })).toMatchObject({
    memberCount: 1,
  });
  const dynamic = await createSegment(ctx, {
    name: "City",
    type: "dynamic",
    filters: filters("Springfield"),
  });
  expect(dynamic.memberCount).toBe(1);
  expect(await updateSegment(ctx, dynamic.id, { filters: filters("Nowhere") })).toMatchObject({
    memberCount: 0,
  });
  expect(await snapshotSegment(ctx, list.id, {})).toMatchObject({ memberCount: 1 });
});

it("sends, schedules and starts mailings on one connection", async () => {
  await insertAccount();
  const manager = await createUser({ role: "manager" });
  const ctx = contextFor(manager);
  await insertContact({ ownerId: manager.id, email: "ada@example.org", addressCity: "Springfield" });
  const segment = await createSegment(ctx, {
    name: "City",
    type: "dynamic",
    filters: filters("Springfield"),
  });
  const draft = (audience: Parameters<typeof createMailing>[1]["audience"]) =>
    createMailing(ctx, { name: "News", subject: "News", bodyHtml: "<p>News</p>", audience });
  const bySegment = await draft({ kind: "segment", segmentId: segment.id });
  expect(await sendMailing(ctx, bySegment.id, {})).toMatchObject({ status: "sending" });
  const byFilter = await draft({ kind: "filter", filters: filters("Springfield") });
  const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
  expect(await sendMailing(ctx, byFilter.id, { scheduledAt })).toMatchObject({ status: "scheduled" });
  await getDb()
    .update(mailings)
    .set({ scheduledAt: new Date(Date.now() - 1000) })
    .where(eq(mailings.id, byFilter.id));
  expect(await startDueMailings()).toBe(1);
  const [started] = await getDb().select().from(mailings).where(eq(mailings.id, byFilter.id));
  expect(started).toMatchObject({ status: "sending", recipientCount: 1 });
});
