import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { deals, organizations } from "../db/schema";
import { exportDeals } from "../modules/deals/listing";
import { pipelineFixture } from "../modules/deals/test-support";
import { organizationWriter } from "../modules/organizations/service";
import { contextFor, createUser, resetDatabase } from "../test/helpers";
import { exportRecords } from "./export";
import { bulkRecords } from "./lifecycle";
import * as listing from "./listing";

beforeEach(resetDatabase);
afterEach(() => vi.restoreAllMocks());

it.each(["organization", "deal"] as const)(
  "exports each %s once if a sort key moves after the first read",
  async (type) => {
    const db = getDb();
    const user = await createUser();
    const ctx = contextFor(user);
    const names = Array.from({ length: 1001 }, (_, i) => "Row" + String(i).padStart(4, "0"));
    if (type === "organization") {
      await db.insert(organizations).values(names.map((name) => ({ name, ownerId: user.id })));
    } else {
      const pipeline = await pipelineFixture();
      await db.insert(deals).values(
        names.map((title) => ({
          title,
          currency: "EUR",
          ownerId: user.id,
          pipelineId: pipeline.id,
          stageId: pipeline.stage("Research"),
        })),
      );
    }

    const read = listing.selectRows;
    vi.spyOn(listing, "selectRows").mockImplementationOnce(async (...args) => {
      const rows = await read(...args);
      // Moving the first entry to the end would shift an OFFSET page by one.
      if (type === "organization") {
        await db.update(organizations).set({ name: "Z" }).where(eq(organizations.id, rows[0]!.id));
      } else {
        await db.update(deals).set({ title: "Z" }).where(eq(deals.id, rows[0]!.id));
      }
      return rows;
    });
    const result =
      type === "organization"
        ? await exportRecords(ctx, type, { sort: "name", columns: ["name"] })
        : await exportDeals(ctx, { sort: "title", columns: ["title"] });
    expect(result.csv.split("\r\n").slice(1)).toEqual(names);
  },
);

it("takes the same locks for opposite bulk edits without reordering skipped IDs", async () => {
  const user = await createUser();
  const ctx = contextFor(user);
  const ids = (
    await getDb()
      .insert(organizations)
      .values(["First", "Second"].map((name) => ({ name, ownerId: user.id })))
      .returning({ id: organizations.id })
  )
    .map((row) => row.id)
    .sort();
  const skipped = [randomUUID(), randomUUID()].sort().reverse();
  const lock = vi.spyOn(organizationWriter, "lock");
  for (const order of [ids, ids.toReversed()]) {
    lock.mockClear();
    const result = await bulkRecords(ctx, organizationWriter, {
      ids: [...skipped, ...order, ids[0]!.toUpperCase()],
      action: { type: "remove_tags", tags: ["obsolete"] },
    });
    expect(result).toEqual({ updated: 2, skipped });
    expect(lock.mock.calls.map(([, id]) => id)).toEqual(ids);
  }
});
