import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { loadUserPrincipal } from "../../auth/resolve";
import { actorOf, systemPrincipal } from "../../auth/principal";
import { auditBy } from "../../core/audit";
import { decryptSecret } from "../../core/crypto";
import { getDb } from "../../db/client";
import { hubSpotRuns as runs } from "../../db/schema";
import { AppError } from "../../http/errors";
import { defineTask } from "../../jobs/define";
import { enqueue } from "../../jobs/queue";
import { HubSpot } from "./client";
import { importPage } from "./import-page";

// Fetch outside the transaction. Recheck under lock before writing so that
// a late retry, a stopped run or a revoked admin cannot commit another page.
const page = defineTask(
  "hubspot.page",
  z.object({ id: z.uuid(), step: z.int().nonnegative() }),
  async ({ id, step }, helpers) => {
    const db = getDb();
    const current = and(eq(runs.id, id), eq(runs.step, step), isNotNull(runs.secret));
    const [run] = await db.select().from(runs).where(current);
    if (!run?.secret || (run.stage !== "companies" && run.stage !== "contacts")) return;
    const object = run.stage;
    try {
      const api = new HubSpot(decryptSecret(run.secret));
      const { records, cursor } = await api.page(object, run.properties[object], run.cursor);
      await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(runs).where(current).for("update");
        if (!locked) return;
        const admin = locked.adminId && (await loadUserPrincipal(tx, locked.adminId));
        if (!admin || admin.role !== "superadmin")
          throw new AppError(403, "forbidden", "The importing administrator no longer has access.");
        const counts = await importPage(tx, admin, locked, object, records);
        const stage = cursor ? object : object === "companies" ? "contacts" : "completed";
        const done = stage === "completed";
        await tx
          .update(runs)
          .set({ ...counts, step: step + 1, cursor, stage, ...(done ? { secret: null, owners: {} } : {}) })
          .where(current);
        if (done)
          await auditBy(tx, actorOf(admin), {
            action: "complete",
            entityType: "hubspot_import",
            entityId: id,
            changes: counts,
          });
        else await enqueue(tx, "hubspot.page", { id, step: step + 1 });
      });
    } catch (error) {
      if (
        helpers.job.attempts < helpers.job.max_attempts &&
        (!(error instanceof AppError) || error.status >= 500)
      )
        throw new Error("HubSpot page failed", { cause: error });
      await db.transaction(async (tx) => {
        const [failed] = await tx
          .update(runs)
          .set({ stage: "failed", secret: null, owners: {} })
          .where(current)
          .returning();
        if (failed)
          await auditBy(tx, actorOf(systemPrincipal("HubSpot")), {
            action: "fail",
            entityType: "hubspot_import",
            entityId: id,
          });
      });
    }
  },
);
export const hubSpotTasks = [page] as const;
