import { serve } from "@hono/node-server";
import type { Runner } from "graphile-worker";
import { config } from "./config";
import { logger } from "./logger";
import { closeDb, getDb } from "./db/client";
import { runAllMigrations } from "./db/migrate";
import { importSystemEmail } from "./email/system-email";
import { createApp } from "./http/app";
import { startWorker } from "./jobs/worker";
import { flushErrorReports, startErrorReporting } from "./error-reporting";

/**
 * One entry point for every process. APP_ROLE selects what runs:
 *   all      web server and background worker (default, simplest deployment)
 *   web      web server only
 *   worker   background worker only
 *   migrate  apply database migrations, then exit
 */
async function main() {
  const settings = config();
  startErrorReporting();
  const role = settings.APP_ROLE;
  if (role === "migrate") {
    await runAllMigrations();
    await importSystemEmail(getDb());
    await closeDb();
    return;
  }
  if (settings.RUN_MIGRATIONS) await runAllMigrations();
  try {
    await importSystemEmail(getDb());
  } catch (error) {
    // A worker that sent without the system email would fail messages: it starts again instead.
    if (role !== "web") throw error;
    logger.warn({ err: error }, "system email not copied from the environment");
  }
  let runner: Runner | undefined;
  let server: ReturnType<typeof serve> | undefined;
  if (role === "all" || role === "worker") runner = await startWorker();
  if (role === "all" || role === "web") {
    const app = createApp();
    server = serve({ fetch: app.fetch, port: settings.PORT, hostname: settings.HOST }, (info) => {
      logger.info({ port: info.port, url: settings.APP_URL }, "web server listening");
    });
  }
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, "shutting down");
    await Promise.allSettled([
      server ? new Promise<void>((resolve) => server!.close(() => resolve())) : Promise.resolve(),
      runner?.stop(),
    ]);
    await closeDb();
    // Jobs that failed while stopping may have queued reports.
    await flushErrorReports();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

main().catch(async (error: unknown) => {
  logger.fatal({ err: error }, "startup failed");
  await flushErrorReports();
  process.exit(1);
});
