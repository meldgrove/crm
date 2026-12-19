import { and, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { checkUserPrincipal } from "../../auth/resolve";
import { actorOf, systemPrincipal } from "../../auth/principal";
import { auditBy } from "../../core/audit";
import { decryptSecret } from "../../core/crypto";
import { getDb } from "../../db/client";
import { hubSpotRuns as runs } from "../../db/schema";
import { AppError } from "../../http/errors";
import { defineTask } from "../../jobs/define";
import { enqueue } from "../../jobs/queue";
import { logger } from "../../logger";
import { HubSpot } from "./client";
import { importPage } from "./import-page";

/** While the administrator's access can't be confirmed, the next try comes after this time … */
const RETRY_MS = 5 * 60_000;
/** … until it could not be confirmed for this long. */
const WAIT_MS = 24 * 3_600_000;

const accessLost = () => new AppError(403, "forbidden", "The importing administrator no longer has access.");

// Fetch and check the administrator before the transaction: HubSpot and IAM
// can take seconds to answer. Recheck the run under lock before writing so
// that a late retry or a stopped run cannot commit another page.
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
      const { records, cursor } = await api.page(
        object,
        run.properties[object],
        run.cursor,
        object === "contacts" ? Object.keys(run.properties.subscriptions ?? {}) : [],
      );
      const admin = run.adminId && (await checkUserPrincipal(db, run.adminId));
      if (!admin) throw accessLost();
      if ("refused" in admin) {
        const { refused } = admin;
        const gaveUp = run.waitingSince && run.waitingSince.getTime() + WAIT_MS <= Date.now();
        if (refused === "denied" || gaveUp) throw accessLost();
        logger.warn({ importId: id, access: refused }, "HubSpot import waits");
        await db.transaction(async (tx) => {
          const [waiting] = await tx
            .update(runs)
            .set({ waitingSince: sql`coalesce(${runs.waitingSince}, now())` })
            .where(current)
            .returning({ id: runs.id });
          if (waiting)
            await enqueue(tx, "hubspot.page", { id, step }, { runAt: new Date(Date.now() + RETRY_MS) });
        });
        return;
      }
      if (admin.role !== "superadmin") throw accessLost();
      await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(runs).where(current).for("update");
        if (!locked) return;
        // Their account was deleted in the meantime.
        if (locked.adminId !== admin.id) throw accessLost();
        const counts = await importPage(tx, admin, locked, object, records);
        const stage = cursor ? object : object === "companies" ? "contacts" : "completed";
        const done = stage === "completed";
        await tx
          .update(runs)
          .set({
            ...counts,
            step: step + 1,
            cursor,
            stage,
            waitingSince: null,
            ...(done ? { secret: null, owners: {} } : {}),
          })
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
          .set({ stage: "failed", secret: null, owners: {}, waitingSince: null })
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
